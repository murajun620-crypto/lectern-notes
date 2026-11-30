import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Eraser, Hand, Highlighter, PenLine, Redo2, Undo2 } from 'lucide-react';
import { drawStrokes } from './model';
import type { MediaInk, MediaPlacement, Page, Stroke } from './model';
import { getPdf } from './pdf';
import type { InkPriority, PencilTool } from './input';
import type { InputPreferences } from './input';
import Stage from './Stage';
import './media-focus.css';

export type MediaFocusOrigin = {
  pageId: string;
  mediaId: string;
  anchor: HTMLElement;
  rect: DOMRect;
  thumbnail: string;
};

type Size = { width: number; height: number };
type Rect = Size & { left: number; top: number };

const noAction = () => {};
const skipVideo = () => false;
const historyLimit = 60;
const tools = [
  { tool: 'pen', name: 'ペン', Icon: PenLine },
  { tool: 'highlighter', name: '蛍光ペン', Icon: Highlighter },
  { tool: 'eraser', name: '消しゴム', Icon: Eraser },
  { tool: 'hand', name: '移動', Icon: Hand },
] as const;
type FocusTool = (typeof tools)[number]['tool'];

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

function placeZoomLayer(layer: HTMLElement, to: Rect) {
  layer.style.left = `${to.left}px`;
  layer.style.top = `${to.top}px`;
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
  closing: boolean,
) {
  placeZoomLayer(layer, to);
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
  penColor,
  highlighterColor,
  inkPriority,
  onInkChange,
  onClose,
}: {
  media: MediaPlacement;
  origin: MediaFocusOrigin;
  preferences: InputPreferences;
  penColor: string;
  highlighterColor: string;
  inkPriority: InkPriority;
  onInkChange: (ownerId: string, mediaId: string, ink: MediaInk) => void;
  onClose: () => void;
}) {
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
  const [tool, setTool] = useState<FocusTool>('pen');
  const previousWriteTool = useRef<'pen' | 'highlighter'>('pen');
  const history = useRef<{ undo: Stroke[][]; redo: Stroke[][] }>({ undo: [], redo: [] });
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
    },
    [changeStrokes],
  );
  const undoRedo = (redo = false) => {
    const previous = latestFrame.current;
    if (!previous) return;
    const { undo, redo: restore } = history.current;
    const next = (redo ? restore : undo).pop();
    if (!next) return;
    (redo ? undo : restore).push(previous.strokes);
    changeStrokes(next);
  };
  const close = () => {
    if (phase === 'open') setPhase('closing');
  };
  const ready = useCallback(() => setPainted(true), []);

  useLayoutEffect(() => {
    if (phase === 'open') {
      back.current?.focus({ preventScroll: true });
      return;
    }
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
    const animations = animateZoom(surface, fade, from, target, closing);
    let cancelled = false;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (cancelled) return;
      if (closing) {
        onClose();
        requestAnimationFrame(() => origin.anchor.focus({ preventScroll: true }));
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
    const fit = () => placeZoomLayer(surface, containedRect(area.getBoundingClientRect(), size));
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(area);
    return () => resize.disconnect();
  }, [phase, painted, size]);

  const select = (next: FocusTool) => {
    if (next === 'pen' || next === 'highlighter') previousWriteTool.current = next;
    setTool(next);
  };
  const pencilTool: PencilTool = tool === 'hand' ? previousWriteTool.current : tool;
  const selectEraser = () =>
    setTool((current) => (current === 'eraser' ? previousWriteTool.current : 'eraser'));
  const showing = phase === 'open' && painted;
  return (
    <section
      className="media-focus"
      aria-label={`${media.name}の拡大表示`}
      data-testid="media-focus"
      data-phase={phase}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
        } else if (
          (event.metaKey || event.ctrlKey) &&
          ['z', 'y'].includes(event.key.toLowerCase())
        ) {
          event.preventDefault();
          undoRedo(event.shiftKey || event.key.toLowerCase() === 'y');
        }
      }}
    >
      <div className="media-focus-matte" ref={backdrop} aria-hidden="true" />
      <div className="media-focus-toolbar" data-ink-controls="">
        <button
          ref={back}
          className="media-focus-back"
          type="button"
          disabled={phase !== 'open'}
          onClick={close}
        >
          <ArrowLeft size={20} /> <span>元のページに戻る</span>
        </button>
        <div className="media-focus-tools" role="group" aria-label="拡大表示の筆記ツール">
          {tools.map(({ tool: choice, name, Icon }) => (
            <button
              key={choice}
              type="button"
              title={name}
              aria-label={name}
              aria-pressed={tool === choice}
              onClick={() => select(choice)}
            >
              <Icon size={20} />
            </button>
          ))}
          <button
            type="button"
            title="元に戻す"
            aria-label="元に戻す"
            disabled={!history.current.undo.length}
            onClick={() => undoRedo()}
          >
            <Undo2 size={20} />
          </button>
          <button
            type="button"
            title="やり直す"
            aria-label="やり直す"
            disabled={!history.current.redo.length}
            onClick={() => undoRedo(true)}
          >
            <Redo2 size={20} />
          </button>
        </div>
      </div>
      <div ref={viewport} className="media-focus-viewport" data-ready={showing} inert={!showing}>
        {frame && (
          <Stage
            mediaFocus
            page={frame}
            onMediaReady={ready}
            tool={tool}
            penKind={preferences.penStyle}
            color={previousWriteTool.current === 'highlighter' ? highlighterColor : penColor}
            width={
              previousWriteTool.current === 'highlighter'
                ? preferences.highlighterWidth
                : preferences.penWidth
            }
            laserWidth={preferences.laserWidth}
            eraserWidth={preferences.eraserWidth}
            fingerInk={preferences.fingerInk}
            pencilPressure={preferences.pencilPressure}
            pencilTool={pencilTool}
            palmRejection={preferences.palmRejection}
            twoFingerTap={preferences.twoFingerTap}
            onToggleEraser={selectEraser}
            trail={false}
            registerPlayback={noAction}
            fitWidth={false}
            showFooter={false}
            onInkScaleChange={noAction}
            zoom={zoom}
            setZoom={setZoom}
            inkClipboard={[]}
            inkPriority={inkPriority}
            pencilDiagnostics={null}
            onCopyInk={noAction}
            onInsertPdfVideo={skipVideo}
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
