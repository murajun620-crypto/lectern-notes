import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { clamp } from './model';
import type { VideoBounds } from './video-layout';

type Offset = { x: number; y: number };
export type PageView = { zoom: number; pan: Offset };
export type StageLocation = {
  pageId: string;
  center: Offset; // Viewport center in this page's unscaled PDF coordinates.
  zoom: number;
  fitWidth: boolean;
};

const maxPageZoom = 10;
export const pageZoomSteps = [1, 1.25, 1.5, 2, 3, 4, 5, 6, 8, maxPageZoom];
export const clampPageZoom = (zoom: number) => clamp(zoom, 1, maxPageZoom);
export const zoomRasterReserve = (zoom: number) => Math.min(1.35, maxPageZoom / zoom);

// Bound both the texture dimensions and total pixel memory of each canvas.
export function rasterScaleLimit(width: number, height: number) {
  return Math.min(4096 / Math.max(width, height), Math.sqrt(8_000_000 / (width * height)));
}

/** Give the final gesture position a paint opportunity before queuing raster work. */
export function afterViewportFrame(callback: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const frame = requestAnimationFrame(() => {
    timer = setTimeout(callback, 0);
  });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}

/** The compositor follows the fingers; React and canvas resolution settle after release. */
export function usePageViewport({
  viewport,
  paper,
  backdrop,
  detail,
  pageId,
  width,
  height,
  contentBounds,
  size,
  fit,
  zoom,
  restoreLocation,
  setZoom,
  showInkPreview,
  paintOverlays,
  paintStack,
  captureLocation,
  pagePosition,
  settleStack,
  takePagePan,
}: {
  viewport: RefObject<HTMLDivElement | null>;
  paper: RefObject<HTMLDivElement | null>;
  backdrop: RefObject<HTMLDivElement | null>;
  detail: RefObject<HTMLDivElement | null>;
  pageId: string;
  width: number;
  height: number;
  contentBounds: VideoBounds;
  size: { w: number; h: number };
  fit: number;
  zoom: number;
  restoreLocation?: StageLocation | null;
  setZoom: (z: number) => void;
  showInkPreview: () => void;
  paintOverlays: (view: PageView) => void;
  paintStack: (view: PageView) => void;
  captureLocation: (view: PageView) => StageLocation;
  pagePosition: (id: string) => { fit: number; offset: number } | undefined;
  settleStack: (view: PageView) => void;
  takePagePan: (pageId: string) => Offset | undefined;
}) {
  const [pan, setPan] = useState<Offset>({ x: 0, y: 0 });
  const [settled, setSettled] = useState(0);
  const view = useRef<PageView>({ zoom, pan: { x: 0, y: 0 } });
  const detailViews = useRef<
    Array<{
      canvas: HTMLCanvasElement;
      surface: HTMLDivElement;
      view: PageView;
      pageId: string;
      fit: number;
      w: number;
      h: number;
    }>
  >([]);
  const interacting = useRef(false),
    moved = useRef(false),
    frame = useRef<number | null>(null),
    idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    previousPage = useRef(pageId);
  const coastFrame = useRef<number | null>(null);
  const appliedLocation = useRef<StageLocation | null>(null);
  const coastSpeed = useRef(0);
  const previousGeometry = useRef({ size, fit, captureLocation, pagePosition });
  const fitScale = fit * Math.min(devicePixelRatio || 1, 2);
  const maxScale = rasterScaleLimit(width, height);
  const rasterScale = Math.min(
    maxScale,
    Math.max(
      fitScale,
      Math.min(fitScale * zoomRasterReserve(1), Math.sqrt(5_000_000 / (width * height))),
    ),
  );
  const limit = useCallback(
    (next: Offset, z = view.current.zoom): Offset => ({
      x: clamp(
        next.x,
        Math.min(0, (size.w - 40) / 2 - (contentBounds.right - width / 2) * fit * z),
        Math.max(0, (width / 2 - contentBounds.left) * fit * z - (size.w - 40) / 2),
      ),
      y: clamp(
        next.y,
        Math.min(0, (size.h - 40) / 2 - (contentBounds.bottom - height / 2) * fit * z),
        Math.max(0, (height / 2 - contentBounds.top) * fit * z - (size.h - 40) / 2),
      ),
    }),
    [
      width,
      height,
      fit,
      size,
      contentBounds.left,
      contentBounds.right,
      contentBounds.top,
      contentBounds.bottom,
    ],
  );
  const paint = useCallback(() => {
    const current = view.current;
    const transform = `translate3d(${current.pan.x}px, ${current.pan.y}px, 0) scale(${current.zoom})`;
    if (paper.current) paper.current.style.transform = transform;
    if (backdrop.current) backdrop.current.style.transform = `translate(-50%, -50%) ${transform}`;
    paintStack(current);
    paintOverlays(current);
    for (const previous of detailViews.current) {
      const position =
        previous.pageId === pageId ? { fit, offset: 0 } : pagePosition(previous.pageId);
      if (!position) {
        previous.surface.hidden = true;
        continue;
      }
      const ratio = (position.fit * current.zoom) / (previous.fit * previous.view.zoom);
      const x = size.w / 2 + current.pan.x - (previous.w / 2 + previous.view.pan.x) * ratio;
      const y =
        size.h / 2 +
        current.pan.y +
        position.offset * current.zoom -
        (previous.h / 2 + previous.view.pan.y) * ratio;
      previous.surface.hidden = false;
      previous.surface.style.transform =
        ratio === 1 && x === 0 && y === 0 ? '' : `translate3d(${x}px, ${y}px, 0) scale(${ratio})`;
    }
  }, [backdrop, fit, pageId, paper, paintOverlays, paintStack, pagePosition, size.w, size.h]);
  const releaseDetail = useCallback((item: (typeof detailViews.current)[number]) => {
    item.surface.remove();
    item.canvas.width = item.canvas.height = 1;
  }, []);
  const showDetail = useCallback(
    (canvas: HTMLCanvasElement, sample: PageView) => {
      const layer = detail.current;
      if (!layer) return;
      const keep = detailViews.current.find((item) => item.pageId !== pageId);
      const retained =
        keep && keep.canvas.width * keep.canvas.height + canvas.width * canvas.height <= 12_000_000
          ? [keep]
          : [];
      const surface = document.createElement('div');
      surface.className = 'pdf-detail-surface';
      surface.dataset.page = pageId;
      surface.append(canvas);
      layer.append(surface);
      for (const item of detailViews.current) if (!retained.includes(item)) releaseDetail(item);
      detailViews.current = [
        { canvas, surface, view: sample, pageId, fit, w: size.w, h: size.h },
        ...retained,
      ];
      paint();
    },
    [detail, fit, pageId, paint, releaseDetail, size.w, size.h],
  );
  const clearDetail = useCallback(() => {
    for (const item of detailViews.current) releaseDetail(item);
    detailViews.current = [];
  }, [releaseDetail]);
  const stopCoast = useCallback(() => {
    if (coastFrame.current === null) return false;
    cancelAnimationFrame(coastFrame.current);
    coastFrame.current = null;
    coastSpeed.current = 0;
    return true;
  }, []);
  const begin = useCallback(() => {
    stopCoast();
    interacting.current = true;
    clearTimeout(idle.current);
  }, [stopCoast]);
  const applyView = useCallback(
    (z: number, next: Offset) => {
      const zoom = clampPageZoom(z);
      const current = view.current;
      if (current.zoom === zoom && current.pan.x === next.x && current.pan.y === next.y)
        return false;
      view.current = { zoom, pan: next };
      moved.current = true;
      showInkPreview();
      return true;
    },
    [showInkPreview],
  );
  const move = useCallback(
    (z: number, next: Offset) => {
      if (!applyView(z, next)) return;
      if (frame.current === null)
        frame.current = requestAnimationFrame(() => {
          frame.current = null;
          paint();
        });
    },
    [applyView, paint],
  );
  const commit = useCallback(
    (focusPage = true) => {
      stopCoast();
      interacting.current = false;
      clearTimeout(idle.current);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      paint();
      const current = view.current;
      setPan((previous) =>
        previous.x === current.pan.x && previous.y === current.pan.y ? previous : current.pan,
      );
      setZoom(current.zoom);
      if (moved.current || viewport.current?.hasAttribute('data-ink-preview'))
        setSettled((v) => v + 1);
      if (moved.current) {
        moved.current = false;
        if (focusPage) settleStack(current);
      }
    },
    [paint, setZoom, settleStack, stopCoast, viewport],
  );
  const coast = useCallback(
    (velocity: Offset) => {
      const { zoom, pan } = view.current;
      const reachable = limit({ x: pan.x + velocity.x * 32, y: pan.y + velocity.y * 32 }, zoom);
      const speed = Math.hypot(velocity.x, velocity.y);
      if ((reachable.x === pan.x && reachable.y === pan.y) || speed === 0) return false;
      begin();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      coastSpeed.current = speed;
      paint();
      const start = performance.now();
      const damping = 250;
      const advance = (now: number) => {
        const elapsed = now - start;
        if (elapsed <= 0) {
          coastFrame.current = requestAnimationFrame(advance);
          return;
        }
        const remaining = Math.exp(-elapsed / damping);
        coastSpeed.current = speed * remaining;
        const distance = damping * (1 - remaining);
        const next = limit(
          { x: pan.x + velocity.x * distance, y: pan.y + velocity.y * distance },
          zoom,
        );
        if (!applyView(zoom, next) || coastSpeed.current < 0.055 || elapsed > 1100) {
          commit();
          return;
        }
        paint();
        coastFrame.current = requestAnimationFrame(advance);
      };
      coastFrame.current = requestAnimationFrame(advance);
      return true;
    },
    [applyView, begin, commit, limit, paint],
  );
  const commitSoon = useCallback(() => {
    clearTimeout(idle.current);
    idle.current = setTimeout(() => commit(), 120);
  }, [commit]);
  useLayoutEffect(() => {
    const changed = previousPage.current !== pageId;
    const previous = previousGeometry.current;
    const resized =
      previous.size.w !== size.w || previous.size.h !== size.h || previous.fit !== fit;
    previousGeometry.current = { size, fit, captureLocation, pagePosition };
    // A return can coincide with a sidebar resize or a newly mounted stage.
    // Wait for the measured fit before converting the saved PDF point to pixels.
    const target =
      restoreLocation &&
      restoreLocation !== appliedLocation.current &&
      restoreLocation.pageId === pageId &&
      restoreLocation.zoom === zoom &&
      viewport.current?.clientWidth === size.w &&
      viewport.current.clientHeight === size.h
        ? restoreLocation
        : null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    if (changed || target) {
      stopCoast();
      const carriedPan = takePagePan(pageId);
      if (changed && !carriedPan) clearDetail();
      previousPage.current = pageId;
      interacting.current = false;
      moved.current = false;
      clearTimeout(idle.current);
      let pan = carriedPan ?? { x: 0, y: 0 };
      if (target) {
        appliedLocation.current = target;
        pan = limit(
          {
            x: (width / 2 - target.center.x) * fit * zoom,
            y: (height / 2 - target.center.y) * fit * zoom,
          },
          zoom,
        );
        if (viewport.current?.hasAttribute('data-ink-preview')) setSettled((v) => v + 1);
      }
      view.current = { zoom, pan };
      setPan(pan);
    } else {
      const interrupted = stopCoast() || (resized && interacting.current);
      if (interrupted) {
        interacting.current = false;
        moved.current = false;
        clearTimeout(idle.current);
        setSettled((v) => v + 1);
      }
      if (!interacting.current) {
        const oldView = view.current;
        let pan = oldView.pan;
        if (resized) {
          // Preserve the PDF point under the viewport center, even between stacked sheets.
          const anchor = previous.captureLocation(oldView).pageId;
          const before = previous.pagePosition(anchor) ?? { fit: previous.fit, offset: 0 };
          const after = pagePosition(anchor) ?? { fit, offset: 0 };
          const scale = (after.fit * zoom) / (before.fit * oldView.zoom);
          pan = {
            x: pan.x * scale,
            y: (pan.y + before.offset * oldView.zoom) * scale - after.offset * zoom,
          };
        }
        view.current = { zoom, pan: limit(pan, zoom) };
        setPan((p) =>
          p.x === view.current.pan.x && p.y === view.current.pan.y ? p : { ...view.current.pan },
        );
        if (interrupted || resized) settleStack(view.current);
      }
    }
    paint();
  }, [
    pageId,
    zoom,
    limit,
    paint,
    clearDetail,
    takePagePan,
    stopCoast,
    captureLocation,
    pagePosition,
    settleStack,
    restoreLocation,
    viewport,
    size,
    width,
    height,
    fit,
  ]);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      clearTimeout(idle.current);
      stopCoast();
      clearDetail();
    },
    [clearDetail, stopCoast],
  );
  return {
    view,
    pan,
    interacting,
    coastSpeed,
    rasterScale,
    settled,
    showDetail,
    limit,
    begin,
    move,
    commit,
    commitSoon,
    coast,
    stopCoast,
  };
}
