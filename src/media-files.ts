import { PDFDocument } from 'pdf-lib';
import { AnnotationMode, getDocument, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import { getPdf } from './pdf';
import { drawPdfBackground, readVectorSource } from './pdf-background';
import { getAsset } from './storage';
import { maxPdfPages } from './model';
import type { MediaPlacement, Page } from './model';

export type MediaSource = { name: string; width: number; height: number; data: ArrayBuffer } & (
  | { kind: 'image'; mimeType: 'image/png' | 'image/jpeg' }
  | { kind: 'pdf'; sourcePage: number; pageCount?: number }
);

export const mediaFileTypes =
  'image/png,image/jpeg,image/webp,application/pdf,.png,.jpg,.jpeg,.webp,.pdf';
const thumbnailLimit = 48;
const thumbnails = new Map<string, Promise<Blob>>();

function canvasBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) =>
      blob ? resolve(blob) : reject(new Error('画像を作成できませんでした。')),
    );
  });
}

async function withImage<T>(blob: Blob, use: (image: HTMLImageElement) => T | Promise<T>) {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight)
      throw new Error('画像を読み込めませんでした。');
    return await use(image);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function imageCanvas(image: HTMLImageElement, maxEdge: number) {
  const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function isMediaPdf(file: File) {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}

export async function readMediaImage(file: File): Promise<MediaSource> {
  if (file.size > 40 * 1024 * 1024) throw new Error('画像は40 MB以下にしてください。');
  const raw = await file.arrayBuffer();
  const head = new Uint8Array(raw, 0, Math.min(12, raw.byteLength));
  const webp =
    String.fromCharCode(...head.subarray(0, 4)) === 'RIFF' &&
    String.fromCharCode(...head.subarray(8, 12)) === 'WEBP';
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => head[index] === byte);
  const jpeg = head[0] === 255 && head[1] === 216 && head[2] === 255;
  if (!png && !jpeg && !webp) throw new Error('PNG・JPEG・WebP画像を選んでください。');
  const name = file.name.trim().slice(0, 200) || '画像';
  const mimeType = jpeg ? 'image/jpeg' : 'image/png';
  return withImage(new Blob([raw], { type: webp ? 'image/webp' : mimeType }), async (image) => {
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (width * height > 64_000_000) throw new Error('画像は6400万画素以下にしてください。');
    // Normalize formats and camera orientation into the same pixels used by PDF export.
    if (webp || jpeg) {
      const canvas = imageCanvas(image, 4096);
      try {
        const normalized = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (blob) => (blob ? resolve(blob) : reject(new Error('画像を変換できませんでした。'))),
            mimeType,
            0.94,
          );
        });
        return {
          kind: 'image',
          name,
          width: canvas.width,
          height: canvas.height,
          data: await normalized.arrayBuffer(),
          mimeType,
        };
      } finally {
        canvas.width = 0;
      }
    }
    return { kind: 'image', name, width, height, data: raw, mimeType };
  });
}

export async function openMediaPdf(file: File) {
  if (file.size > 300 * 1024 * 1024) throw new Error('PDFは300 MB以下にしてください。');
  const task = getDocument({
    data: await file.arrayBuffer(),
    cMapUrl: `${import.meta.env.BASE_URL}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${import.meta.env.BASE_URL}standard_fonts/`,
    isEvalSupported: false,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > maxPdfPages)
      throw new Error(`PDFは${maxPdfPages}ページ以下にしてください。`);
    return pdf;
  } catch (error) {
    await task.destroy().catch(() => {});
    throw error;
  }
}

export async function readMediaPdfPages(
  file: File,
  source: PDFDocumentProxy,
  selection: ReadonlySet<number>,
): Promise<MediaSource> {
  const pages = [...selection].sort((a, b) => a - b);
  if (!pages.length || pages.some((n) => !Number.isInteger(n) || n < 1 || n > source.numPages))
    throw new Error('表示するページを選んでください。');
  const pdf = await PDFDocument.create();
  const vector = await readVectorSource(await file.arrayBuffer(), pdf);
  // Pack the selected pages in order, sharing resources and keeping displayed annotations.
  for (const number of pages) {
    const page = await source.getPage(number);
    const { width, height } = page.getViewport({ scale: 1 });
    await drawPdfBackground(pdf.addPage([width, height]), page, vector, false);
    page.cleanup();
  }
  const { width, height } = pdf.getPage(0).getSize();
  const pageLabel = pages.length === 1 ? `${pages[0]}ページ` : `${pages.length}ページ分`;
  return {
    kind: 'pdf',
    data: new Uint8Array(await pdf.save()).buffer,
    name: `${file.name.slice(0, 175)}・${pageLabel}`,
    sourcePage: 1,
    ...(pages.length > 1 && { pageCount: pages.length }),
    width,
    height,
  };
}

export function initialMediaRect(page: Pick<Page, 'width' | 'height'>, source: MediaSource) {
  const scale = Math.min(
    Math.min(158, page.width * 0.42) / source.width,
    Math.min(158, page.height * 0.32) / source.height,
  );
  const width = source.width * scale;
  const height = source.height * scale;
  return { x: (page.width - width) / 2, y: (page.height - height) / 2, width, height };
}

export async function mediaPdfImage(page: PDFPageProxy, maxEdge: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const original = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: maxEdge / Math.max(original.width, original.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const task = page.render({
    canvasContext: canvas.getContext('2d')!,
    viewport,
    annotationMode: AnnotationMode.DISABLE,
  });
  const cancel = () => task.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    await task.promise;
    signal?.throwIfAborted();
    return await canvasBlob(canvas);
  } finally {
    signal?.removeEventListener('abort', cancel);
    canvas.width = 0;
  }
}

export function mediaThumbnail(placement: MediaPlacement): Promise<Blob> {
  const key = `${placement.assetId}:${placement.kind === 'pdf' ? placement.sourcePage : 0}`;
  const cached = thumbnails.get(key);
  if (cached) return cached;
  const load = async () => {
    if (placement.kind === 'pdf') {
      const page = await (await getPdf(placement.assetId)).getPage(placement.sourcePage);
      return mediaPdfImage(page, 560);
    }
    const blob = new Blob([await getAsset(placement.assetId)], { type: placement.mimeType });
    return withImage(blob, async (image) => {
      const canvas = imageCanvas(image, 560);
      try {
        return await canvasBlob(canvas);
      } finally {
        canvas.width = 0;
      }
    });
  };
  const result = load().catch((error: unknown) => {
    if (thumbnails.get(key) === result) thumbnails.delete(key);
    throw error;
  });
  if (thumbnails.size >= thumbnailLimit) thumbnails.delete(thumbnails.keys().next().value!);
  thumbnails.set(key, result);
  return result;
}
