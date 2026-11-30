import {
  clip,
  concatTransformationMatrix,
  drawObject,
  endPath,
  PDFName,
  PDFPageEmbedder,
  PDFRawStream,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  type PDFImage,
  type PDFPage,
  type PDFRef,
} from 'pdf-lib';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { MediaPlacement } from './model';
import type { readVectorSource } from './pdf-background';
import { drawPdfInk } from './pdf-ink';
import { getAsset } from './storage';

type Source = Awaited<ReturnType<typeof readVectorSource>>;
type MediaContent = { image: PDFImage } | { vector: PDFRef; width: number; height: number };

async function embedVectorPage(page: PDFPageProxy, source: NonNullable<Source>) {
  const original = source.pdf.getPage(page.pageNumber - 1).node;
  const [left, bottom, right, top] = page.view;
  const view = page.getViewport({ scale: 1 });
  const [a, b, c, d, e, f] = view.transform;
  const embedder = await PDFPageEmbedder.for(original, { left, bottom, right, top }, [
    a,
    -b,
    c,
    -d,
    e,
    view.height - f,
  ]);
  const context = source.pdf.context;
  const ref = await embedder.embedIntoContext(context);
  try {
    const form = context.lookup(ref);
    const group = original.get(PDFName.of('Group'));
    if (group && form instanceof PDFRawStream) form.dict.set(PDFName.of('Group'), group);
    // Copy the drawing and resources without copying the source page's actions or links.
    return { vector: source.copier.copy(ref), width: view.width, height: view.height };
  } finally {
    context.delete(ref);
  }
}

async function embedRenderedPage(out: PDFPage, page: PDFPageProxy) {
  const natural = page.getViewport({ scale: 1 });
  // Keep rare raster fallbacks sharp without exceeding the iPad canvas budget.
  const scale = Math.min(
    4,
    4096 / Math.max(natural.width, natural.height),
    Math.sqrt(8000000 / (natural.width * natural.height)),
  );
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  try {
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error('差し込んだPDFページの表示画像を作成できませんでした。'));
      }),
    );
    return { image: await out.doc.embedPng(await blob.arrayBuffer()) };
  } finally {
    canvas.width = canvas.height = 1;
  }
}

export function createPdfMediaPainter(
  getSource: (id: string) => Promise<Source>,
  getPdf: (id: string) => Promise<PDFDocumentProxy>,
) {
  const contents = new Map<string, MediaContent>();

  async function prepare(out: PDFPage, placement: MediaPlacement): Promise<MediaContent> {
    if (placement.kind === 'image') {
      const bytes = await getAsset(placement.assetId);
      const image = await (placement.mimeType === 'image/jpeg'
        ? out.doc.embedJpg(bytes)
        : out.doc.embedPng(bytes));
      return { image };
    }
    const page = await (await getPdf(placement.assetId)).getPage(placement.sourcePage);
    const source = await getSource(placement.assetId);
    if (source) {
      const annotations = await page.getAnnotations({ intent: 'display' });
      const hasVisualAnnotation = annotations.some(
        (item) => item.subtype !== 'Popup' && (item.hasAppearance || item.subtype !== 'Link'),
      );
      if (!hasVisualAnnotation) {
        try {
          return await embedVectorPage(page, source);
        } catch {
          // PDF.js can still display pages whose native drawing streams cannot be embedded.
        }
      }
    }
    return embedRenderedPage(out, page);
  }

  return async (out: PDFPage, placements: MediaPlacement[]) => {
    if (!placements.length) return;
    const { width: pageWidth, height: pageHeight } = out.getSize();
    out.pushOperators(
      pushGraphicsState(),
      rectangle(0, 0, pageWidth, pageHeight),
      clip(),
      endPath(),
    );
    for (const placement of placements) {
      const { x, y, width, height } = placement;
      if (x >= pageWidth || x + width <= 0 || y >= pageHeight || y + height <= 0) continue;
      const bottom = pageHeight - y - height;
      const key =
        placement.kind === 'pdf'
          ? `${placement.assetId}/${placement.sourcePage}`
          : placement.assetId;
      let content = contents.get(key);
      if (!content) {
        content = await prepare(out, placement);
        contents.set(key, content);
      }
      if ('image' in content) {
        out.drawImage(content.image, { x, y: bottom, width, height });
      } else {
        out.drawRectangle({ x, y: bottom, width, height, color: rgb(1, 1, 1) });
        const name = out.node.newXObject('InsertedPage', content.vector);
        out.pushOperators(
          pushGraphicsState(),
          concatTransformationMatrix(
            width / content.width,
            0,
            0,
            height / content.height,
            x,
            bottom,
          ),
          drawObject(name),
          popGraphicsState(),
        );
      }
      if (placement.ink)
        drawPdfInk(out, placement.ink.strokes, { ...placement, ink: placement.ink });
    }
    out.pushOperators(popGraphicsState());
  };
}
