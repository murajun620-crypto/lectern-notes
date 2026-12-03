import { useLayoutEffect, useRef } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import './video-screen.css';

export default function VideoScreen({
  expanded,
  onMinimize,
  aspectRatio,
  children,
  controls,
  status,
}: {
  expanded: boolean;
  onMinimize: () => void;
  aspectRatio: number;
  children: ReactNode;
  controls: ReactNode;
  status?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const swipe = useRef<{ id: number; x: number; y: number } | null>(null);
  const dragged = useRef(false);

  // The top layer escapes the PDF's zoom and clipping without moving the live iframe.
  useLayoutEffect(() => {
    const element = dialog.current;
    if (expanded) element?.showModal();
    return () => {
      if (element?.open) element.close();
      swipe.current = null;
    };
  }, [expanded]);

  const startSwipe = (event: PointerEvent<HTMLDialogElement>) => {
    event.stopPropagation();
    const target = event.target;
    if (!expanded || !(target instanceof Element)) return;
    if (!event.isPrimary) {
      swipe.current = null;
      return;
    }
    if (event.button !== 0 || target.closest('.video-screen-controls, .video-status')) return;
    dragged.current = false;
    swipe.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    if (event.nativeEvent.isTrusted) target.setPointerCapture(event.pointerId);
  };
  const endSwipe = (event: PointerEvent<HTMLDialogElement>) => {
    event.stopPropagation();
    const start = swipe.current;
    if (!start || start.id !== event.pointerId) return;
    swipe.current = null;
    const dx = Math.abs(event.clientX - start.x);
    const dy = event.clientY - start.y;
    dragged.current = Math.max(dx, Math.abs(dy)) > 10;
    if (dy >= 48 && dy > dx * 1.25) {
      event.preventDefault();
      onMinimize();
    }
  };

  return (
    <dialog
      ref={dialog}
      className="video-screen"
      data-video-control=""
      aria-label={expanded ? '動画の全画面表示' : 'ページ内の動画'}
      style={{ '--video-aspect': aspectRatio } as CSSProperties}
      onPointerDown={startSwipe}
      onPointerMove={(event) => event.stopPropagation()}
      onPointerUp={endSwipe}
      onPointerCancel={(event) => {
        event.stopPropagation();
        swipe.current = null;
      }}
      onClick={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()}
      onTouchCancel={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onMinimize();
      }}
    >
      {expanded && (
        <div className="video-screen-header">
          <button
            type="button"
            className="video-screen-grip"
            title="下にスワイプしてPDFに戻る"
            onClick={(event) => {
              if (event.detail === 0 || !dragged.current) onMinimize();
            }}
          >
            PDFに戻る
          </button>
        </div>
      )}
      <div className="video-screen-area">
        <div className="video-screen-picture">{children}</div>
      </div>
      {status}
      {expanded && (
        <div className="video-screen-controls" role="group" aria-label="動画の再生操作">
          {controls}
        </div>
      )}
    </dialog>
  );
}
