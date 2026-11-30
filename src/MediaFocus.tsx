import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Ref } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react';
import { clamp, drawStrokes } from './model';
import type { MediaInk, MediaPlacement, Page, Stroke, Tool } from './model';
import { getPdf } from './pdf';
import type { InkPriority, InputPreferences, PencilTool } from './input';
import type { PencilDiagnostics } from './pencil-diagnostics';
import Stage from './Stage';
import './media-focus.css';

export type MediaFocusOrigin = {
  pageId: string;
  mediaId: string;
  anchor: HTMLElement;
  rect: DOMRect;
  thumbnail: string;
};

export type MediaFocusControls = {
  close: () => void;
  undoRedo: (redo?: boolean) => void;
  navigate: (delta: number) => void;
};
export type MediaFocusHistory = { undo: boolean; redo: boolean };

type Size = { width: number; height: number };
type Rect = Size & { left: number; top: number };

const noAction = () => {};
const historyLimit = 60;

function containedRect(area: Rect, media: Size): Rect {
  const scale = Math.min(area.width / media.width, area.height / media.height);
  const width = media.width * scale;
  const height = media.height * scale;
  return {
    left: area.left + (area.width - width) / 2,
    top: area.top + (area.height - height) / 2,
    width,
    height,
  };
}

function placeZoomLayer(layer: HTMLElement, to: Rect, area: Rect) {
  layer.style.left = `${to.left - area.left}px`;
  layer.style.top = `${to.top - area.top}px`;
  layer.style.width = `${to.width}px`;
  layer.style.height = `${to.height}px`;
}

function relativeTransform(from: Rect, to: Rect) {
  return `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`;
}

function animateZoom(
  layer: HTMLElement,
  backdrop: HTMLElement,
  from: Rect,
  to: Rect,
  area: Rect,
  closing: boolean,
) {
  placeZoomLayer(layer, to, area);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const duration = reduced || !layer.animate || from.width <= 0 || from.height <= 0 ? 0 : 280;
  if (!duration) return [];
  const zoom = layer.animate([{ transform: relativeTransform(from, to) }, { transform: 'none' }], {
    duration,
    easing: 'cubic-bezier(.2,.7,.2,1)',
    direction: closing ? 'reverse' : 'normal',
    fill: 'both',
  });
  const fade = backdrop.animate([{ opacity: 0 }, { opacity: 1 }], {
    duration,
    easing: 'ease-out',
    direction: closing ? 'reverse' : 'normal',
    fill: 'both',
  });
  return [zoom, fade];
}

function TransitionInk({ ink }: { ink?: MediaInk }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas || !ink) return;
    const scale = Math.min(2, 1000 / Math.max(ink.width, ink.height));
    canvas.width = Math.max(1, Math.round(ink.width * scale));
    canvas.height = Math.max(1, Math.round(ink.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(canvas.width / ink.width, canvas.height / ink.height);
    drawStrokes(ctx, ink.strokes);
  }, [ink]);
  return ink?.strokes.length ? <canvas ref={ref} /> : null;
}

export default function MediaFocus({
  media,
  origin,
  preferences,
  tool,
  pencilTool,
  color,
  width,
  fingerInk,
  trail,
  onToggleEraser,
  onInkScaleChange,
  inkClipboard,
  onCopyInk,
  pencilDiagnostics,
  inkPriority,
  controlsRef,
  onHistoryChange,
  onInkChange,
  onClose,
}: {
  media: MediaPlacement;
  origin: MediaFocusOrigin;
  preferences: InputPreferences;
  tool: Tool;
  pencilTool: PencilTool;
  color: string;
  width: number;
  fingerInk: boolean;
  trail: boolean;
  onToggleEraser: () => void;
  onInkScaleChange: (scale: number) => void;
  inkClipboard: Stroke[];
  onCopyInk: (strokes: Stroke[]) => void;
  pencilDiagnostics: PencilDiagnostics | null;
  inkPriority: InkPriority;
  controlsRef: Ref<MediaFocusControls>;
  onHistoryChange: (history: MediaFocusHistory) => void;
  onInkChange: (ownerId: string, mediaId: string, sourcePage: number, ink: MediaInk) => void;
  onClose: () => void;
}) {
  const focusSurface = useRef<HTMLElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const finishPendingInk = useRef<() => void>(null);
  const [phase, setPhase] = useState<'opening' | 'open' | 'closing'>('opening');
  const [pageIndex, setPageIndex] = useState(0);
  const [paintedId, setPaintedId] = useState('');
  const [pdfSize, setPdfSize] = useState<{ sourcePage: number; width: number; height: number }>();
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(1);
  const firstPage = media.kind === 'pdf' ? media.sourcePage : 0;
  const pageCount = media.kind === 'pdf' ? (media.pageCount ?? 1) : 1;
  const sourcePage = firstPage + pageIndex;
  const frameId = `media-${media.id}-${sourcePage}`;
  const ink =
    pageIndex === 0 ? media.ink : media.kind === 'pdf' ? media.pageInks?.[sourcePage] : undefined;
  const imageScale = 840 / Math.max(media.width, media.height);
  const dimensions =
    ink ??
    (media.kind === 'image'
      ? { width: media.width * imageScale, height: media.height * imageScale }
      : pdfSize?.sourcePage === sourcePage
        ? pdfSize
        : undefined);
  const widthOfPage = dimensions?.width;
  const heightOfPage = dimensions?.height;
  const loaded = dimensions !== undefined;
  const history = useRef(new Map<number, { undo: Stroke[][]; redo: Stroke[][] }>());
  const historyAvailability = useRef<MediaFocusHistory>({ undo: false, redo: false });
  const updateHistoryAvailability = useCallback(
    (sourcePage: number) => {
      const entry = history.current.get(sourcePage);
      const undo = !!entry?.undo.length;
      const redo = !!entry?.redo.length;
      if (historyAvailability.current.undo === undo && historyAvailability.current.redo === redo)
        return;
      historyAvailability.current = { undo, redo };
      onHistoryChange(historyAvailability.current);
    },
    [onHistoryChange],
  );
  const frame = useMemo<Page | undefined>(() => {
    if (widthOfPage === undefined || heightOfPage === undefined) return;
    return {
      id: frameId,
      width: widthOfPage,
      height: heightOfPage,
      ...(media.kind === 'pdf'
        ? { assetId: media.assetId, sourcePage }
        : { image: { assetId: media.assetId, mimeType: media.mimeType } }),
      strokes: ink?.strokes ?? [],
      videos: [],
    };
  }, [frameId, widthOfPage, heightOfPage, media, sourcePage, ink]);
  const latestFrame = useRef(frame);
  useLayoutEffect(() => {
    latestFrame.current = frame;
  }, [frame]);
  useEffect(() => {
    if (media.kind !== 'pdf' || loaded) return;
    let cancelled = false;
    void (async () => {
      const page = await (await getPdf(media.assetId)).getPage(sourcePage);
      const { width, height } = page.getViewport({ scale: 1 });
      if (cancelled) return;
      setPdfSize({ sourcePage, width, height });
    })().catch((reason: unknown) => {
      if (!cancelled)
        setError(reason instanceof Error ? reason.message : 'PDFページを表示できませんでした。');
    });
    return () => {
      cancelled = true;
    };
  }, [loaded, media.kind, media.assetId, sourcePage]);

  const changeStrokes = useCallback(
    (strokes: Stroke[]) => {
      const previous = latestFrame.current;
      if (!previous) return;
      latestFrame.current = { ...previous, strokes };
      onInkChange(origin.pageId, origin.mediaId, sourcePage, {
        width: previous.width,
        height: previous.height,
        strokes,
      });
    },
    [onInkChange, origin, sourcePage],
  );
  const onChange = useCallback(
    (id: string, edit: (previous: Page) => Page) => {
      const previous = latestFrame.current;
      if (!previous || previous.id !== id) return;
      const next = edit(previous);
      if (previous.strokes === next.strokes) return;
      const entry = history.current.get(sourcePage) ?? { undo: [], redo: [] };
      entry.undo.push(previous.strokes);
      if (entry.undo.length > historyLimit) entry.undo.shift();
      entry.redo = [];
      history.current.set(sourcePage, entry);
      changeStrokes(next.strokes);
      updateHistoryAvailability(sourcePage);
    },
    [changeStrokes, sourcePage, updateHistoryAvailability],
  );
  const undoRedo = useCallback(
    (redo = false) => {
      const previous = latestFrame.current;
      if (!previous || phase !== 'open') return;
      const entry = history.current.get(sourcePage);
      if (!entry) return;
      const { undo, redo: restore } = entry;
      const next = (redo ? restore : undo).pop();
      if (!next) return;
      (redo ? undo : restore).push(previous.strokes);
      changeStrokes(next);
      updateHistoryAvailability(sourcePage);
    },
    [changeStrokes, phase, sourcePage, updateHistoryAvailability],
  );
  const close = useCallback(() => {
    finishPendingInk.current?.();
    setPhase((current) => (current === 'open' ? 'closing' : current));
  }, []);
  const navigate = useCallback(
    (delta: number) => {
      const nextIndex = clamp(pageIndex + delta, 0, pageCount - 1);
      if (phase !== 'open' || nextIndex === pageIndex) return;
      finishPendingInk.current?.();
      if (inkPriority.blocksControls('mouse')) return;
      setPageIndex(nextIndex);
      setPaintedId('');
      setZoom(1);
      setError('');
      updateHistoryAvailability(firstPage + nextIndex);
    },
    [firstPage, inkPriority, pageCount, pageIndex, phase, updateHistoryAvailability],
  );
  useImperativeHandle(controlsRef, () => ({ close, undoRedo, navigate }), [
    close,
    undoRedo,
    navigate,
  ]);
  const ready = useCallback(() => setPaintedId(frameId), [frameId]);
  const painted = paintedId === frameId;

  useLayoutEffect(() => {
    if (phase === 'open') {
      const active = document.activeElement;
      if (!active || active === document.body || origin.anchor.contains(active))
        back.current?.focus({ preventScroll: true });
      return;
    }
    const overlay = focusSurface.current;
    const surface = layer.current;
    const fade = backdrop.current;
    const area = viewport.current?.getBoundingClientRect();
    if (!surface || !fade || !area) return;
    const closing = phase === 'closing';
    const shown = closing
      ? viewport.current?.querySelector('.pdf-page')?.getBoundingClientRect()
      : undefined;
    const target =
      shown && shown.width > 0 && shown.height > 0
        ? shown
        : containedRect(area, { width: media.width, height: media.height });
    const from =
      closing && origin.anchor.isConnected ? origin.anchor.getBoundingClientRect() : origin.rect;
    let animations: Animation[];
    if (closing && pageIndex !== 0) {
      // Only the first page has a matching thumbnail in the parent document.
      animations =
        overlay?.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches
          ? [overlay.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, fill: 'both' })]
          : [];
    } else {
      animations = animateZoom(surface, fade, from, target, area, closing);
    }
    let cancelled = false;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (cancelled) return;
      if (closing) {
        onClose();
        requestAnimationFrame(() => {
          const active = document.activeElement;
          if (!active || active === document.body || overlay?.contains(active))
            origin.anchor.focus({ preventScroll: true });
        });
      } else setPhase('open');
    });
    return () => {
      cancelled = true;
      for (const animation of animations) animation.cancel();
    };
  }, [phase, origin, media.width, media.height, onClose, pageIndex]);

  useLayoutEffect(() => {
    if (phase !== 'open' || pageIndex !== 0 || painted || !viewport.current || !layer.current)
      return;
    const area = viewport.current;
    const surface = layer.current;
    const fit = () => {
      const bounds = area.getBoundingClientRect();
      placeZoomLayer(
        surface,
        containedRect(bounds, {
          width: widthOfPage ?? media.width,
          height: heightOfPage ?? media.height,
        }),
        bounds,
      );
    };
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(area);
    return () => resize.disconnect();
  }, [phase, painted, pageIndex, widthOfPage, heightOfPage, media.width, media.height]);

  const showing = painted && (phase === 'open' || (phase === 'closing' && pageIndex !== 0));
  return (
    <section
      ref={focusSurface}
      className="media-focus"
      aria-label={`${media.name}の拡大表示`}
      data-testid="media-focus"
      data-phase={phase}
    >
      <div className="media-focus-matte" ref={backdrop} aria-hidden="true" />
      <button
        ref={back}
        className="media-focus-back"
        data-ink-controls=""
        type="button"
        disabled={phase !== 'open'}
        onClick={close}
      >
        <ArrowLeft size={18} /> 元のページに戻る
      </button>
      {pageCount > 1 && phase === 'open' && (
        <div
          className="media-focus-pages"
          role="group"
          aria-label="添付PDFのページ送り"
          data-ink-controls=""
        >
          <button
            type="button"
            aria-label="前の添付ページ"
            disabled={pageIndex === 0}
            onClick={() => navigate(-1)}
          >
            <ChevronLeft size={20} />
          </button>
          <span role="status" aria-label="添付PDFのページ">
            {pageIndex + 1} / {pageCount}
          </span>
          <button
            type="button"
            aria-label="次の添付ページ"
            disabled={pageIndex === pageCount - 1}
            onClick={() => navigate(1)}
          >
            <ChevronRight size={20} />
          </button>
        </div>
      )}
      <div
        ref={viewport}
        className="media-focus-viewport"
        data-ready={showing}
        inert={!showing || phase !== 'open'}
      >
        {frame && (
          <Stage
            key={frame.id}
            mediaFocus
            onSwipeDown={close}
            onMediaPageSwipe={pageCount > 1 ? navigate : undefined}
            finishPendingInkRef={finishPendingInk}
            page={frame}
            onMediaReady={ready}
            tool={tool}
            penKind={preferences.penStyle}
            color={color}
            width={width}
            laserWidth={preferences.laserWidth}
            eraserWidth={preferences.eraserWidth}
            fingerInk={fingerInk}
            pencilPressure={preferences.pencilPressure}
            pencilTool={pencilTool}
            palmRejection={preferences.palmRejection}
            twoFingerTap={preferences.twoFingerTap}
            onToggleEraser={onToggleEraser}
            trail={trail}
            registerPlayback={noAction}
            fitWidth={false}
            showFooter={false}
            onInkScaleChange={onInkScaleChange}
            zoom={zoom}
            setZoom={setZoom}
            inkClipboard={inkClipboard}
            inkPriority={inkPriority}
            pencilDiagnostics={pencilDiagnostics}
            onCopyInk={onCopyInk}
            onInsertPdfVideo={noAction}
            onOpenMedia={noAction}
            onChange={onChange}
            onNavigate={noAction}
            onFocusPage={noAction}
            onError={setError}
          />
        )}
      </div>
      <div
        className="media-focus-zoom-layer"
        ref={layer}
        hidden={showing || pageIndex !== 0}
        aria-hidden="true"
      >
        {origin.thumbnail && <img src={origin.thumbnail} alt="" draggable={false} />}
        {!showing && <TransitionInk ink={media.ink} />}
      </div>
      {phase === 'open' && pageIndex !== 0 && !painted && !error && (
        <p className="media-focus-status" role="status">
          ページを読み込み中…
        </p>
      )}
      {error && (
        <p className="media-focus-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
