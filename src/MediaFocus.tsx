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
import { ArrowLeft } from 'lucide-react';
import { drawStrokes } from './model';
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
  onInkChange: (ownerId: string, mediaId: string, ink: MediaInk) => void;
  onClose: () => void;
}) {
  const focusSurface = useRef<HTMLElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const [phase, setPhase] = useState<'opening' | 'open' | 'closing'>('opening');
  const [painted, setPainted] = useState(false);
  const [size, setSize] = useState<Size>(() => {
    if (media.ink) return { width: media.ink.width, height: media.ink.height };
    const scale = 840 / Math.max(media.width, media.height);
    return { width: media.width * scale, height: media.height * scale };
  });
  const [loaded, setLoaded] = useState(media.kind === 'image' || !!media.ink);
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(1);
  const history = useRef<{ undo: Stroke[][]; redo: Stroke[][] }>({ undo: [], redo: [] });
  const historyAvailability = useRef<MediaFocusHistory>({ undo: false, redo: false });
  const updateHistoryAvailability = useCallback(() => {
    const undo = history.current.undo.length > 0;
    const redo = history.current.redo.length > 0;
    if (historyAvailability.current.undo === undo && historyAvailability.current.redo === redo)
      return;
    historyAvailability.current = { undo, redo };
    onHistoryChange(historyAvailability.current);
  }, [onHistoryChange]);
  const frame = useMemo<Page | undefined>(() => {
    if (!loaded) return;
    return {
      id: `media-${media.id}`,
      ...size,
      ...(media.kind === 'pdf'
        ? { assetId: media.assetId, sourcePage: media.sourcePage }
        : { image: { assetId: media.assetId, mimeType: media.mimeType } }),
      strokes: media.ink?.strokes ?? [],
      videos: [],
    };
  }, [loaded, size, media]);
  const latestFrame = useRef(frame);
  useLayoutEffect(() => {
    latestFrame.current = frame;
  }, [frame]);
  useEffect(() => {
    if (media.kind !== 'pdf' || loaded) return;
    let cancelled = false;
    void (async () => {
      const page = await (await getPdf(media.assetId)).getPage(media.sourcePage);
      const { width, height } = page.getViewport({ scale: 1 });
      if (cancelled) return;
      setSize({ width, height });
      setLoaded(true);
    })().catch((reason: unknown) => {
      if (!cancelled)
        setError(reason instanceof Error ? reason.message : 'PDFページを表示できませんでした。');
    });
    return () => {
      cancelled = true;
    };
  }, [loaded, media]);

  const changeStrokes = useCallback(
    (strokes: Stroke[]) => {
      const previous = latestFrame.current;
      if (!previous) return;
      latestFrame.current = { ...previous, strokes };
      onInkChange(origin.pageId, origin.mediaId, {
        width: previous.width,
        height: previous.height,
        strokes,
      });
    },
    [onInkChange, origin],
  );
  const onChange = useCallback(
    (_id: string, edit: (previous: Page) => Page) => {
      const previous = latestFrame.current;
      if (!previous) return;
      const next = edit(previous);
      if (previous.strokes === next.strokes) return;
      const entry = history.current;
      entry.undo.push(previous.strokes);
      if (entry.undo.length > historyLimit) entry.undo.shift();
      entry.redo = [];
      changeStrokes(next.strokes);
      updateHistoryAvailability();
    },
    [changeStrokes, updateHistoryAvailability],
  );
  const undoRedo = useCallback(
    (redo = false) => {
      const previous = latestFrame.current;
      if (!previous || phase !== 'open') return;
      const { undo, redo: restore } = history.current;
      const next = (redo ? restore : undo).pop();
      if (!next) return;
      (redo ? undo : restore).push(previous.strokes);
      changeStrokes(next);
      updateHistoryAvailability();
    },
    [changeStrokes, phase, updateHistoryAvailability],
  );
  const close = useCallback(() => {
    setPhase((current) => (current === 'open' ? 'closing' : current));
  }, []);
  useImperativeHandle(controlsRef, () => ({ close, undoRedo }), [close, undoRedo]);
  const ready = useCallback(() => setPainted(true), []);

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
    const animations = animateZoom(surface, fade, from, target, area, closing);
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
  }, [phase, origin, media.width, media.height, onClose]);

  useLayoutEffect(() => {
    if (phase !== 'open' || painted || !viewport.current || !layer.current) return;
    const area = viewport.current;
    const surface = layer.current;
    const fit = () => {
      const bounds = area.getBoundingClientRect();
      placeZoomLayer(surface, containedRect(bounds, size), bounds);
    };
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(area);
    return () => resize.disconnect();
  }, [phase, painted, size]);

  const showing = phase === 'open' && painted;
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
      <div ref={viewport} className="media-focus-viewport" data-ready={showing} inert={!showing}>
        {frame && (
          <Stage
            mediaFocus
            onSwipeDown={close}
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
      <div className="media-focus-zoom-layer" ref={layer} hidden={showing} aria-hidden="true">
        {origin.thumbnail && <img src={origin.thumbnail} alt="" draggable={false} />}
        {!showing && <TransitionInk ink={media.ink} />}
      </div>
      {error && (
        <p className="media-focus-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
