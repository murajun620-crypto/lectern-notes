import { useCallback, useEffect, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ArrowLeft, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import type { MediaPlacement } from './model';
import {
  isMediaPdf,
  mediaFileTypes,
  mediaPdfImage,
  mediaPreview,
  openMediaPdf,
  readMediaImage,
  readMediaPdfPage,
} from './media-files';
import type { MediaSource } from './media-files';
import './media-dialogs.css';

function errorMessage(error: unknown) {
  if (error instanceof Error && error.name === 'PasswordException') {
    return 'パスワード保護を解除したPDFを選んでください。';
  }
  return error instanceof Error ? error.message : 'ファイルを読み込めませんでした。';
}

function usePreview(load: (signal: AbortSignal) => Promise<Blob>) {
  const [result, setResult] = useState<{
    load: typeof load;
    url?: string;
    error?: string;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    void load(controller.signal).then(
      (blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setResult({ load, url });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setResult({ load, error: errorMessage(error) });
      },
    );
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [load]);
  return result?.load === load ? result : undefined;
}

function PreviewImage({
  load,
  name,
}: {
  load: (signal: AbortSignal) => Promise<Blob>;
  name: string;
}) {
  const preview = usePreview(load);
  return preview?.url ? (
    <img src={preview.url} alt={name} />
  ) : preview?.error ? (
    <p className="field-error" role="alert">
      {preview.error}
    </p>
  ) : (
    <p role="status" className="subtle">
      表示を準備中…
    </p>
  );
}

type ChosenMedia = { file: File } & (
  { kind: 'image'; source: MediaSource } | { kind: 'pdf'; document: PDFDocumentProxy }
);

export function MediaInsertForm({
  saving,
  onInsert,
  onCancel,
}: {
  saving: boolean;
  onInsert: (prepare: () => Promise<MediaSource>) => Promise<void>;
  onCancel: () => void;
}) {
  const [file, setFile] = useState<File>();
  const [chosen, setChosen] = useState<ChosenMedia>();
  const [error, setError] = useState('');
  const [pageText, setPageText] = useState('1');
  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    let document: PDFDocumentProxy | undefined;
    const read = async (): Promise<ChosenMedia> => {
      if (isMediaPdf(file)) {
        document = await openMediaPdf(file);
        if (cancelled) void document.destroy().catch(() => {});
        return { file, kind: 'pdf', document };
      }
      return { file, kind: 'image', source: await readMediaImage(file) };
    };
    void read().then(
      (next) => {
        if (!cancelled) setChosen(next);
      },
      (reason: unknown) => {
        if (!cancelled) setError(errorMessage(reason));
      },
    );
    return () => {
      cancelled = true;
      void document?.destroy().catch(() => {});
    };
  }, [file]);
  const pageNumber = Number(pageText);
  const valid =
    chosen?.kind === 'pdf' &&
    Number.isInteger(pageNumber) &&
    pageNumber > 0 &&
    pageNumber <= chosen.document.numPages;

  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        if (!chosen || saving || (chosen.kind === 'pdf' && !valid)) return;
        setError('');
        try {
          await onInsert(async () =>
            chosen.kind === 'image'
              ? chosen.source
              : readMediaPdfPage(chosen.file, chosen.document, pageNumber),
          );
        } catch (reason) {
          setError(errorMessage(reason));
        }
      }}
    >
      <label htmlFor="media-insert-file" className="field-label">
        画像またはPDF
      </label>
      <input
        id="media-insert-file"
        className="text-input"
        type="file"
        accept={mediaFileTypes}
        disabled={saving}
        onChange={(event) => {
          setFile(event.currentTarget.files?.[0]);
          setChosen(undefined);
          setPageText('1');
          setError('');
        }}
      />
      {file && !chosen && !error && (
        <p role="status" className="form-note">
          ファイルを読み込み中…
        </p>
      )}
      {chosen?.kind === 'pdf' && (
        <>
          <div className="media-page-picker">
            <label htmlFor="media-source-page">挿入するページ</label>
            <button
              type="button"
              className="icon-button"
              aria-label="前の候補ページ"
              disabled={saving || !valid || pageNumber <= 1}
              onClick={() => setPageText(String(pageNumber - 1))}
            >
              <ChevronLeft size={18} />
            </button>
            <input
              id="media-source-page"
              className="text-input"
              type="number"
              min={1}
              max={chosen.document.numPages}
              step={1}
              required
              value={pageText}
              disabled={saving}
              onChange={(event) => setPageText(event.target.value)}
            />
            <span>/ {chosen.document.numPages}</span>
            <button
              type="button"
              className="icon-button"
              aria-label="次の候補ページ"
              disabled={saving || !valid || pageNumber >= chosen.document.numPages}
              onClick={() => setPageText(String(pageNumber + 1))}
            >
              <ChevronRight size={18} />
            </button>
          </div>
          {valid && <PdfChoicePreview document={chosen.document} pageNumber={pageNumber} />}
        </>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="modal-actions">
        <button type="button" className="secondary" disabled={saving} onClick={onCancel}>
          キャンセル
        </button>
        <button
          type="submit"
          className="primary"
          disabled={saving || !chosen || (chosen.kind === 'pdf' && !valid)}
        >
          <Plus size={17} /> {saving ? '配置中…' : 'このページに配置'}
        </button>
      </div>
    </form>
  );
}

function PdfChoicePreview({
  document,
  pageNumber,
}: {
  document: PDFDocumentProxy;
  pageNumber: number;
}) {
  const load = useCallback(
    async (signal: AbortSignal) => mediaPdfImage(await document.getPage(pageNumber), 640, signal),
    [document, pageNumber],
  );
  return (
    <div className="media-choice-preview">
      <PreviewImage load={load} name={`PDFの${pageNumber}ページ目`} />
    </div>
  );
}

export function MediaViewer({ media, onClose }: { media: MediaPlacement; onClose: () => void }) {
  const load = useCallback((signal: AbortSignal) => mediaPreview(media, signal), [media]);
  return (
    <>
      <div className="media-view-figure">
        <PreviewImage load={load} name={media.name} />
      </div>
      <div className="modal-actions">
        <button type="button" className="secondary" onClick={onClose}>
          <ArrowLeft size={18} /> 元のページに戻る
        </button>
      </div>
    </>
  );
}
