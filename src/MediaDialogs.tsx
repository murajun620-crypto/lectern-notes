import { useCallback, useEffect, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import {
  isMediaPdf,
  mediaFileTypes,
  mediaPdfImage,
  openMediaPdf,
  readMediaImage,
  readMediaPdfPages,
} from './media-files';
import type { MediaSource } from './media-files';
import './media-dialogs.css';

const pageChoicesPerGroup = 24;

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
  const [selectedPages, setSelectedPages] = useState<Set<number>>(() => new Set([1]));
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
  const pageCount = chosen?.kind === 'pdf' ? chosen.document.numPages : 0;
  const pageNumber = Number(pageText);
  const valid = Number.isInteger(pageNumber) && pageNumber > 0 && pageNumber <= pageCount;
  const firstChoice =
    1 + Math.floor(((valid ? pageNumber : 1) - 1) / pageChoicesPerGroup) * pageChoicesPerGroup;
  const lastChoice = Math.min(pageCount, firstChoice + pageChoicesPerGroup - 1);
  const canInsert = !!chosen && (chosen.kind === 'image' || selectedPages.size > 0);

  return (
    <form
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        if (!chosen || !canInsert || saving) return;
        setError('');
        try {
          await onInsert(async () =>
            chosen.kind === 'image'
              ? chosen.source
              : readMediaPdfPages(chosen.file, chosen.document, selectedPages),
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
          setSelectedPages(new Set([1]));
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
          {pageCount > 1 && (
            <fieldset className="media-page-selection" disabled={saving}>
              <legend>表示するページ</legend>
              <div className="media-selection-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={selectedPages.size === pageCount}
                  onClick={() =>
                    setSelectedPages(new Set(Array.from({ length: pageCount }, (_, i) => i + 1)))
                  }
                >
                  すべて選択
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={!selectedPages.size}
                  onClick={() => setSelectedPages(new Set())}
                >
                  選択を解除
                </button>
                <span role="status">
                  {selectedPages.size} / {pageCount}ページ選択中
                </span>
              </div>
              {pageCount > pageChoicesPerGroup && (
                <div className="media-choice-range">
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="前のページ一覧"
                    disabled={firstChoice === 1}
                    onClick={() => setPageText(String(firstChoice - pageChoicesPerGroup))}
                  >
                    <ChevronLeft size={18} />
                  </button>
                  <span>
                    {firstChoice}〜{lastChoice}ページ
                  </span>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="次のページ一覧"
                    disabled={lastChoice === pageCount}
                    onClick={() => setPageText(String(lastChoice + 1))}
                  >
                    <ChevronRight size={18} />
                  </button>
                </div>
              )}
              <div className="media-page-choices" key={firstChoice}>
                {Array.from(
                  { length: lastChoice - firstChoice + 1 },
                  (_, i) => firstChoice + i,
                ).map((number) => (
                  <label className="media-page-choice" key={number}>
                    <input
                      type="checkbox"
                      checked={selectedPages.has(number)}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setSelectedPages((current) => {
                          const next = new Set(current);
                          if (checked) next.add(number);
                          else next.delete(number);
                          return next;
                        });
                        setPageText(String(number));
                      }}
                    />
                    {number}ページ目
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <div className="media-page-picker">
            <label htmlFor="media-source-page">プレビューするページ</label>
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
              max={pageCount}
              step={1}
              value={pageText}
              disabled={saving}
              onChange={(event) => setPageText(event.target.value)}
            />
            <span>/ {pageCount}</span>
            <button
              type="button"
              className="icon-button"
              aria-label="次の候補ページ"
              disabled={saving || !valid || pageNumber >= pageCount}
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
        <button type="submit" className="primary" disabled={saving || !canInsert}>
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
