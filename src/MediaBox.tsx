import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis, FileText, GripHorizontal, Image, Maximize2, Trash2 } from 'lucide-react';
import { mediaThumbnail } from './media-files';
import { clamp, drawStrokes } from './model';
import type { MediaInk, MediaPlacement, Page } from './model';
import { videoPlacementBounds } from './video-layout';
import type { VideoBounds } from './video-layout';

type EditMode = 'move' | 'resize';
type Geometry = Pick<MediaPlacement, 'x' | 'y' | 'width' | 'height'>;

const handleSize = 44;
const editWidth = 90;

const MediaInkThumbnail = memo(function MediaInkThumbnail({
  ink,
  deferInk,
}: {
  ink: MediaInk;
  deferInk: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scale = Math.min(1, 768 / Math.max(ink.width, ink.height));
  const width = Math.max(1, Math.round(ink.width * scale));
  const height = Math.max(1, Math.round(ink.height * scale));
  useLayoutEffect(() => {
    if (deferInk) return;
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    context.resetTransform();
    context.clearRect(0, 0, width, height);
    context.setTransform(width / ink.width, 0, 0, height / ink.height, 0, 0);
    drawStrokes(context, ink.strokes);
  }, [deferInk, height, ink, width]);
  return (
    <canvas
      ref={canvas}
      className="media-thumbnail-ink"
      width={width}
      height={height}
      aria-hidden="true"
    />
  );
});

function changeGeometry(
  placement: MediaPlacement,
  page: Page,
  mode: EditMode,
  dx: number,
  dy: number,
): Geometry {
  const { x, y, width, height } = placement;
  const bounds = videoPlacementBounds(page);
  if (mode === 'move') {
    return {
      x: clamp(x + dx, bounds.left, bounds.right - width),
      y: clamp(y + dy, bounds.top, bounds.bottom - height),
      width,
      height,
    };
  }
  const maxScale = Math.min(
    page.width / width,
    page.height / height,
    (bounds.right - x) / width,
    (bounds.bottom - y) / height,
  );
  const minScale = Math.min(1, 56 / Math.max(width, height), maxScale);
  const scale = clamp(
    1 + (dx * width + dy * height) / (width ** 2 + height ** 2),
    minScale,
    maxScale,
  );
  return { x, y, width: width * scale, height: height * scale };
}

export default function MediaBox({
  placement,
  page,
  deferInk = false,
  selected,
  controls,
  scale,
  zoom,
  visibleBounds,
  onSelect,
  onOpen,
  onChange,
  onDelete,
}: {
  placement: MediaPlacement;
  page: Page;
  deferInk?: boolean;
  selected: boolean;
  controls: HTMLElement | null;
  scale: number;
  zoom: number;
  visibleBounds: VideoBounds;
  onSelect: () => void;
  onOpen: (anchor: HTMLElement, thumbnail: string) => void;
  onChange: (placement: MediaPlacement) => void;
  onDelete: () => void;
}) {
  const [thumbnail, setThumbnail] = useState('');
  const [thumbnailError, setThumbnailError] = useState(false);
  const sourcePage = placement.kind === 'pdf' ? placement.sourcePage : undefined;
  const mimeType = placement.kind === 'image' ? placement.mimeType : undefined;
  useEffect(() => {
    let cancelled = false;
    let url = '';
    setThumbnail('');
    setThumbnailError(false);
    void mediaThumbnail(placement).then(
      (file) => {
        if (cancelled) return;
        url = URL.createObjectURL(file);
        setThumbnail(url);
      },
      () => {
        if (!cancelled) setThumbnailError(true);
      },
    );
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
    // File identity stays the same when only the placement geometry changes.
  }, [placement.assetId, placement.kind, sourcePage, mimeType]);

  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    id: number;
    mode: EditMode;
    clientX: number;
    clientY: number;
    scaleX: number;
    scaleY: number;
    latest?: Geometry;
  } | null>(null);
  const [preview, setPreview] = useState<Geometry | null>(null);
  const shown = preview ?? placement;
  const start = (mode: EditMode, event: PointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (event.button !== 0 || !event.isPrimary || drag.current) return;
    const rect = box.current?.parentElement?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      id: event.pointerId,
      mode,
      clientX: event.clientX,
      clientY: event.clientY,
      scaleX: page.width / rect.width,
      scaleY: page.height / rect.height,
    };
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const active = drag.current;
    if (active?.id !== event.pointerId) return;
    active.latest = changeGeometry(
      placement,
      page,
      active.mode,
      (event.clientX - active.clientX) * active.scaleX,
      (event.clientY - active.clientY) * active.scaleY,
    );
    setPreview(active.latest);
  };
  const finish = (event: PointerEvent<HTMLButtonElement>, commit = false) => {
    const active = drag.current;
    if (active?.id !== event.pointerId) return;
    drag.current = null;
    setPreview(null);
    if (commit && active.latest) onChange({ ...placement, ...active.latest });
  };
  const keyboardEdit = (mode: EditMode, event: KeyboardEvent<HTMLButtonElement>) => {
    const steps: Record<string, [number, number]> = {
      ArrowUp: [0, -1],
      ArrowRight: [1, 0],
      ArrowDown: [0, 1],
      ArrowLeft: [-1, 0],
    };
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    const nudge = (event.shiftKey ? 20 : 5) / scale;
    onChange({
      ...placement,
      ...changeGeometry(placement, page, mode, step[0] * nudge, step[1] * nudge),
    });
  };

  const left = (shown.x - visibleBounds.left) * scale;
  const top = (shown.y - visibleBounds.top) * scale;
  const right = left + shown.width * scale;
  const bottom = top + shown.height * scale;
  const screenWidth = (visibleBounds.right - visibleBounds.left) * scale;
  const screenHeight = (visibleBounds.bottom - visibleBounds.top) * scale;
  const onScreen = right > 0 && left < screenWidth && bottom > 0 && top < screenHeight;
  const menuSize = 34 / zoom;
  const editOutside = Math.min(shown.width, shown.height) * scale < 64;
  const editX = clamp(left, 4, Math.max(4, screenWidth - editWidth - 4));
  const editY = clamp(
    top >= handleSize ? top - handleSize + 6 : bottom + 4,
    4,
    Math.max(4, screenHeight - handleSize - 4),
  );
  // Keep the resize handle from covering a small preview. Screen-space controls stay
  // large enough for a finger independently of the page scale and attachment size.
  const resizeX = editOutside
    ? right + handleSize + 4 <= screenWidth
      ? right + 4
      : left - handleSize - 4
    : right - handleSize / 2;
  const resizeLeft = clamp(resizeX, 4, Math.max(4, screenWidth - handleSize - 4));
  const resizeY = bottom - handleSize / 2;
  const clearEdit =
    resizeLeft < editX + editWidth &&
    resizeLeft + handleSize > editX &&
    resizeY < editY + handleSize &&
    resizeY + handleSize > editY;
  const resizeTop = clamp(
    clearEdit
      ? editY + 2 * handleSize + 4 <= screenHeight
        ? editY + handleSize + 4
        : editY - handleSize - 4
      : resizeY,
    4,
    Math.max(4, screenHeight - handleSize - 4),
  );
  const typeLabel = placement.kind === 'pdf' ? 'PDFページ' : '画像';
  const pageCount = placement.kind === 'pdf' ? (placement.pageCount ?? 1) : 1;
  const PreviewIcon = placement.kind === 'pdf' ? FileText : Image;

  return (
    <div
      ref={box}
      className={`media-box${selected ? ' selected' : ''}`}
      data-testid="media-box"
      data-media-kind={placement.kind}
      style={{
        left: `${(shown.x / page.width) * 100}%`,
        top: `${(shown.y / page.height) * 100}%`,
        width: `${(shown.width / page.width) * 100}%`,
        height: `${(shown.height / page.height) * 100}%`,
        outlineWidth: selected ? 1 / zoom : undefined,
      }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="media-thumbnail"
        aria-label={`${typeLabel}を拡大`}
        aria-description={
          pageCount > 1 ? `${placement.name}、全${pageCount}ページ` : placement.name
        }
        title={`${typeLabel}を拡大 · ${placement.name}`}
        onClick={(event) => onOpen(event.currentTarget, thumbnailError ? '' : thumbnail)}
      >
        {thumbnail && !thumbnailError ? (
          <img src={thumbnail} alt="" draggable={false} onError={() => setThumbnailError(true)} />
        ) : (
          <span className="media-thumbnail-placeholder">
            <PreviewIcon size={20} />
            <span>{thumbnailError ? 'プレビューなし' : typeLabel}</span>
          </span>
        )}
        {placement.ink?.strokes.length ? (
          <MediaInkThumbnail ink={placement.ink} deferInk={deferInk} />
        ) : null}
        {pageCount > 1 && (
          <span
            className="media-thumbnail-page-count"
            style={{ fontSize: 10 / zoom }}
            aria-hidden="true"
          >
            {pageCount}ページ
          </span>
        )}
      </button>
      <button
        type="button"
        className="media-menu-toggle"
        title="配置を編集"
        aria-label="配置を編集"
        aria-expanded={selected}
        style={{
          width: menuSize,
          height: menuSize,
          top: 3 / zoom,
          right: (editOutside ? -24 : 3) / zoom,
        }}
        onClick={onSelect}
      >
        <Ellipsis />
      </button>
      {selected &&
        controls &&
        (onScreen || preview) &&
        createPortal(
          <div
            className="media-edit-controls"
            data-media-control=""
            role="group"
            aria-label="配置の編集"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <div className="media-edit-strip" style={{ left: editX, top: editY }}>
              <button
                type="button"
                className="media-move"
                title="配置を移動"
                aria-label="配置を移動"
                onPointerDown={(event) => start('move', event)}
                onPointerMove={move}
                onPointerUp={(event) => finish(event, true)}
                onPointerCancel={finish}
                onLostPointerCapture={finish}
                onKeyDown={(event) => keyboardEdit('move', event)}
              >
                <GripHorizontal size={20} />
              </button>
              <button
                type="button"
                className="media-delete"
                title="配置を削除"
                aria-label="配置を削除"
                onClick={onDelete}
              >
                <Trash2 size={17} />
              </button>
            </div>
            <button
              type="button"
              className="media-resize"
              title="配置のサイズ変更"
              aria-label="配置のサイズ変更"
              style={{ left: resizeLeft, top: resizeTop }}
              onPointerDown={(event) => start('resize', event)}
              onPointerMove={move}
              onPointerUp={(event) => finish(event, true)}
              onPointerCancel={finish}
              onLostPointerCapture={finish}
              onKeyDown={(event) => keyboardEdit('resize', event)}
            >
              <Maximize2 size={17} />
            </button>
          </div>,
          controls,
        )}
    </div>
  );
}
