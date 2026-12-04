import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Play,
  Pause,
  X,
  Eye,
  EyeOff,
  GripHorizontal,
  ExternalLink,
  Trash2,
  Maximize2,
  Minimize2,
  Minus,
  RotateCw,
  PanelTopClose,
  PanelTopOpen,
  Repeat,
  Timer,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { Video, VideoLoopRange, Page } from './model';
import VideoLoopEditor from './VideoLoopEditor';
import { clamp } from './model';
import {
  enlargedVideoRect,
  playerViewport,
  positionVideo,
  resizeVideo,
  rotateVideo,
} from './video-layout';
import type { VideoBounds } from './video-layout';

export type PlaybackActions = {
  enlarged: boolean;
  canResize: boolean;
  toggleSize: () => void;
  muted: boolean | null;
  toggleMute: () => void;
  loop: boolean | null;
  toggleLoop: () => void;
  editLoopRange: () => void;
  controlsHidden: boolean | null;
  toggleControls: () => void;
  playingWithoutControls: boolean | null;
  togglePlayback: () => void;
  notice: ReactNode;
  close: () => void;
};
export type RegisterPlayback = (key: string, actions: PlaybackActions | null) => void;

export function PlaybackButtons({ actions }: { actions: PlaybackActions }) {
  const {
    enlarged,
    canResize,
    toggleSize,
    muted,
    toggleMute,
    loop,
    toggleLoop,
    editLoopRange,
    controlsHidden,
    toggleControls,
    playingWithoutControls,
    togglePlayback,
    notice,
    close,
  } = actions;
  const audioLabel = muted ? '動画のミュートを解除' : '動画をミュート';
  const playbackLabel = playingWithoutControls ? '動画を一時停止' : '動画を再生';
  return (
    <>
      {playingWithoutControls !== null && (
        <button
          type="button"
          title={playbackLabel}
          aria-label={playbackLabel}
          onClick={togglePlayback}
        >
          {playingWithoutControls ? <Pause size={18} /> : <Play size={18} />}
        </button>
      )}
      {canResize && (
        <button
          type="button"
          title={enlarged ? '配置サイズに戻す' : '動画を拡大'}
          onClick={toggleSize}
        >
          {enlarged ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
      )}
      {muted !== null && (
        <button type="button" title={audioLabel} aria-label={audioLabel} onClick={toggleMute}>
          {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
        </button>
      )}
      {loop !== null && (
        <>
          <button
            type="button"
            title="繰り返し再生"
            aria-label="繰り返し再生"
            aria-pressed={loop}
            onClick={toggleLoop}
          >
            <Repeat size={18} />
          </button>
          <button
            type="button"
            title="区間リピートの設定"
            aria-label="区間リピートの設定"
            onClick={editLoopRange}
          >
            <Timer size={18} />
          </button>
        </>
      )}
      {controlsHidden !== null && (
        <button
          type="button"
          title={controlsHidden ? 'YouTubeの操作バーを表示' : 'YouTubeの操作バーを隠す'}
          aria-label="YouTubeの操作バーを隠す"
          aria-pressed={controlsHidden}
          onClick={toggleControls}
        >
          {controlsHidden ? <Eye size={18} /> : <EyeOff size={18} />}
        </button>
      )}
      <button
        type="button"
        className="video-close"
        title="動画を閉じる"
        aria-label="動画を閉じる"
        onClick={close}
      >
        <X size={18} />
        閉じる
      </button>
      {notice && <div className="video-status video-status-toolbar">{notice}</div>}
    </>
  );
}

type VideoStart = { videoId: string; startSeconds: number };
type PlaybackSnapshot = { seconds: number; playing: boolean; muted: boolean; volume: number };
type PlaybackFailure = { message: string; retryable: boolean };
const playerOrigin = 'https://www.youtube-nocookie.com';
const playerPermissions = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
const playbackErrors: Record<number, PlaybackFailure> = {
  2: { message: '動画URLが無効です。', retryable: false },
  5: { message: 'このブラウザで動画の再生を開始できませんでした。', retryable: true },
  100: { message: '動画が削除されたか非公開です。', retryable: false },
  101: { message: 'この動画は埋め込み再生が許可されていません。', retryable: false },
  150: { message: 'この動画は埋め込み再生が許可されていません。', retryable: false },
  153: { message: 'YouTubeがLecternを再生元として確認できませんでした。', retryable: true },
};
type Player = {
  destroy(): void;
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  loadVideoById(start: VideoStart): void;
  cueVideoById(start: VideoStart): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  getVolume(): number;
  setVolume(volume: number): void;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
};
type YT = { Player: new (el: HTMLElement, options: Record<string, unknown>) => Player };
declare global {
  interface Window {
    YT?: YT;
    onYouTubeIframeAPIReady?: () => void;
  }
}
let loading: Promise<YT> | undefined;
let prepared = false;
function loadApi(): Promise<YT> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!loading)
    loading = new Promise<YT>((resolve, reject) => {
      const previous = window.onYouTubeIframeAPIReady;
      const script = document.createElement('script');
      const cleanup = () => {
        clearTimeout(timer);
        script.remove();
        if (window.onYouTubeIframeAPIReady === ready) window.onYouTubeIframeAPIReady = previous;
      };
      const fail = (message: string) => {
        cleanup();
        reject(new Error(message));
      };
      const ready = () => {
        if (!window.YT?.Player) {
          fail('YouTubeプレーヤーを読み込めませんでした。');
          return;
        }
        cleanup();
        resolve(window.YT);
        previous?.();
      };
      const timer = setTimeout(() => fail('YouTubeへの接続がタイムアウトしました。'), 15000);
      window.onYouTubeIframeAPIReady = ready;
      script.src = 'https://www.youtube.com/iframe_api';
      script.onerror = () => fail('YouTubeの読み込みに失敗しました。');
      document.head.append(script);
    }).catch((e) => {
      loading = undefined;
      throw e;
    });
  return loading;
}
function prepareYouTube() {
  if (prepared || !navigator.onLine) return;
  prepared = true;
  const connection = document.createElement('link');
  connection.rel = 'preconnect';
  connection.href = playerOrigin;
  document.head.append(connection);
  void loadApi().catch(() => {});
}
export default function VideoBox({
  video: v,
  page,
  selected,
  playing,
  playbackKey,
  controls,
  onSelect,
  onDeselect,
  onPlay,
  onClosePlayback,
  registerPlayback,
  pageScale,
  displayZoom = 1,
  visibleBounds,
  onChange,
  onDelete,
}: {
  video: Video;
  page: Page;
  selected: boolean;
  playing: boolean;
  playbackKey: string;
  controls: HTMLDivElement | null;
  onSelect: () => void;
  onDeselect: () => void;
  onPlay: () => void;
  onClosePlayback: (key: string) => void;
  registerPlayback: RegisterPlayback;
  pageScale: number;
  displayZoom?: number;
  visibleBounds: VideoBounds;
  onChange: (v: Video) => void;
  onDelete: () => void;
}) {
  const [enlarged, setEnlarged] = useState(false),
    [failure, setFailure] = useState<PlaybackFailure | null>(null),
    [slow, setSlow] = useState(false),
    [blocked, setBlocked] = useState(false),
    [muted, setMuted] = useState<boolean | null>(null),
    [playbackState, setPlaybackState] = useState(-1);
  const [attempt, setAttempt] = useState(0);
  const error = failure?.message;
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const box = useRef<HTMLDivElement>(null),
    host = useRef<HTMLDivElement>(null),
    player = useRef<Player | undefined>(undefined);
  const resumePlayback = useRef<PlaybackSnapshot | undefined>(undefined);
  const [editingRange, setEditingRange] = useState(false);
  const editLoopRange = useCallback(() => setEditingRange(true), []);
  const getDuration = useCallback(() => player.current?.getDuration?.() || 0, []);
  const getCurrentTime = useCallback(() => {
    const target = player.current;
    return target && typeof target.getCurrentTime === 'function' ? target.getCurrentTime() : null;
  }, []);
  // YouTube's callbacks use the latest settings without recreating the active player.
  const currentVideo = useRef({ video: v, onChange, playing, editingRange });
  useLayoutEffect(() => {
    currentVideo.current = { video: v, onChange, playing, editingRange };
  }, [v, onChange, playing, editingRange]);
  const drag = useRef<{
    x: number;
    y: number;
    video: Video;
    rect: DOMRect;
  } | null>(null);
  const [preview, setPreview] = useState<Video | null>(null),
    previewRef = useRef<Video | null>(null);
  const scale = pageScale * displayZoom;
  const larger = playing ? enlargedVideoRect(v, page, scale, visibleBounds) : v;
  const collapsed = v.collapsed && !playing;
  const placement = preview ?? v;
  const collapsedSize = 44 / scale;
  const shown = collapsed
    ? { ...placement, width: collapsedSize, height: collapsedSize }
    : playing && enlarged
      ? larger
      : placement;
  const canResize = (enlarged || larger.width > v.width + 0.01) && !error;
  const toggleSize = useCallback(() => setEnlarged((value) => !value), []);
  const toggleMute = useCallback(() => {
    if (!player.current || muted === null) return;
    if (muted) player.current.unMute();
    else player.current.mute();
    setMuted(!muted);
  }, [muted]);
  const updateLoop = useCallback((next: Video) => {
    currentVideo.current.video = next;
    currentVideo.current.onChange(next);
    const target = player.current;
    if (next.loop && next.loopRange && target && typeof target.getCurrentTime === 'function') {
      const { start, end } = next.loopRange;
      const time = target.getCurrentTime();
      const duration = target.getDuration();
      const state = target.getPlayerState();
      if (state === 0 && (duration <= 0 || start < duration)) {
        target.seekTo(start, true);
        target.playVideo();
      } else if (
        (state === 1 || state === 2 || state === 3) &&
        (duration <= 0 || start < duration) &&
        (time < start || time >= end)
      ) {
        target.seekTo(start, true);
      }
    }
  }, []);
  const toggleLoop = useCallback(() => {
    const { video } = currentVideo.current;
    updateLoop({ ...video, loop: !video.loop });
  }, [updateLoop]);
  const finishLoopEdit = () => {
    setEditingRange(false);
    if (!currentVideo.current.video.loop && player.current?.getPlayerState?.() === 0) close();
  };
  const saveLoopRange = (range?: VideoLoopRange) => {
    const { video } = currentVideo.current;
    updateLoop({ ...video, loopRange: range, loop: range ? true : video.loop });
    finishLoopEdit();
  };
  const toggleControls = useCallback(() => {
    const { video, onChange } = currentVideo.current;
    const next = { ...video, hideControls: video.hideControls !== true };
    currentVideo.current.video = next;
    onChange(next);
  }, []);
  const hideControls = v.hideControls === true;
  const videoPlaying = !blocked && (playbackState === 1 || playbackState === 3);
  const togglePlayback = useCallback(() => {
    if (videoPlaying) player.current?.pauseVideo();
    else player.current?.playVideo();
  }, [videoPlaying]);
  const close = useCallback(() => onClosePlayback(playbackKey), [playbackKey, onClosePlayback]);
  const compact = shown.width * scale < 180;
  const align =
    shown.x + shown.width / 2 > (visibleBounds.left + visibleBounds.right) / 2 ? 'right' : 'left';
  const editWidth = collapsed ? 142 : 210;
  const editHeight = 36;
  const screenWidth = (visibleBounds.right - visibleBounds.left) * scale;
  const screenHeight = (visibleBounds.bottom - visibleBounds.top) * scale;
  const left = (shown.x - visibleBounds.left) * scale;
  const top = (shown.y - visibleBounds.top) * scale;
  const right = left + shown.width * scale;
  const bottom = top + shown.height * scale;
  // On a small thumbnail the corner handle can cover the central play button.
  const handleSize = 28;
  let handleLeft = right - handleSize;
  if (Math.min(right - left, bottom - top) < 2 * handleSize) {
    handleLeft = right + 4 + handleSize <= screenWidth ? right + 4 : left - 4 - handleSize;
  }
  const onScreen = right > 0 && left < screenWidth && bottom > 0 && top < screenHeight;
  useEffect(() => {
    if (onScreen && !playing) prepareYouTube();
  }, [onScreen, playing]);
  const alignX = (width: number) =>
    Math.round(
      clamp(align === 'right' ? right - width : left, 4, Math.max(4, screenWidth - width - 4)),
    );
  const menuY = Math.round(
    clamp(
      top >= editHeight + 8 ? top - editHeight - 4 : bottom + 4,
      4,
      Math.max(4, screenHeight - editHeight - 4),
    ),
  );
  const audioState = error ? null : muted;
  const loopState = error ? null : v.loop === true;
  const controlsState = audioState === null ? null : hideControls;
  const playingWithoutControls = controlsState === true ? videoPlaying : null;
  const offerNativePlay = !error && (blocked || (slow && muted !== null));
  const playbackWidth =
    84 +
    44 *
      (Number(canResize) +
        Number(audioState !== null) +
        2 * Number(loopState !== null) +
        Number(controlsState !== null) +
        Number(playingWithoutControls !== null));
  const playbackHeight = 44;
  const playbackY = top >= playbackHeight + 10 ? top - playbackHeight - 6 : bottom + 6;
  const roomForPlayback =
    !!controls &&
    onScreen &&
    screenWidth >= playbackWidth + 8 &&
    playbackY + playbackHeight <= screenHeight - 4;
  const statusWidth = Math.min(246, Math.max(0, screenWidth - 8));
  const toolbarAbove = roomForPlayback && playbackY < top;
  const toolbarBelow = roomForPlayback && !toolbarAbove;
  const statusTop = top - (toolbarAbove ? playbackHeight + 12 : 6);
  const statusBottom = bottom + (toolbarBelow ? playbackHeight + 12 : 6);
  const statusPosition =
    statusTop > screenHeight - statusBottom
      ? { bottom: Math.round(screenHeight - statusTop) }
      : { top: Math.round(statusBottom) };
  const notice = useMemo(() => {
    if (!error && !blocked && !slow) return null;
    const message =
      error ??
      (blocked
        ? hideControls
          ? '自動再生が止められました。動画内の再生ボタンを表示してタップしてください。'
          : '自動再生が止められました。動画内の ▶ をタップしてください。'
        : '動画の読み込みに時間がかかっています。');
    return (
      <>
        <p role={error ? 'alert' : 'status'}>
          {message}
          {offerNativePlay && !blocked && !hideControls && ' 動画内に ▶ があればタップできます。'}
        </p>
        <div className="video-status-actions">
          {offerNativePlay && hideControls && (
            <button type="button" onClick={toggleControls}>
              動画内の再生ボタンを表示
            </button>
          )}
          {(failure?.retryable || (!error && slow && !blocked)) && (
            <button type="button" onClick={retry}>
              再読み込み
            </button>
          )}
          <a
            href={`https://www.youtube.com/watch?v=${v.videoId}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            YouTubeで開く <ExternalLink size={14} />
          </a>
        </div>
      </>
    );
  }, [
    error,
    blocked,
    slow,
    hideControls,
    offerNativePlay,
    failure?.retryable,
    toggleControls,
    retry,
    v.videoId,
  ]);
  // Keep the recovery actions accessible when a zoomed video fills its PDF viewport.
  const noticeInToolbar = Boolean(
    notice && (!controls || !onScreen || Math.max(statusTop, screenHeight - statusBottom) < 112),
  );
  const showLocalPlayback = roomForPlayback && !noticeInToolbar;
  const toolbarNotice = noticeInToolbar ? notice : null;
  const actions = useMemo<PlaybackActions>(
    () => ({
      enlarged,
      canResize,
      toggleSize,
      muted: audioState,
      toggleMute,
      loop: loopState,
      toggleLoop,
      editLoopRange,
      controlsHidden: controlsState,
      toggleControls,
      playingWithoutControls,
      togglePlayback,
      notice: toolbarNotice,
      close,
    }),
    [
      enlarged,
      canResize,
      toggleSize,
      audioState,
      toggleMute,
      loopState,
      toggleLoop,
      editLoopRange,
      controlsState,
      toggleControls,
      playingWithoutControls,
      togglePlayback,
      toolbarNotice,
      close,
    ],
  );
  useEffect(() => {
    if (!playing || showLocalPlayback) return;
    registerPlayback(playbackKey, actions);
    return () => registerPlayback(playbackKey, null);
  }, [playing, showLocalPlayback, playbackKey, actions, registerPlayback]);
  const startPlayback = () => {
    onDeselect();
    resumePlayback.current = undefined;
    setEnlarged(false);
    setMuted(null);
    setPlaybackState(-1);
    onPlay();
  };
  const playSize =
    Math.min(compact ? 29 : 44, shown.width * scale * 0.68, shown.height * scale * 0.68) /
    displayZoom;
  const badgeStyle = { width: playSize, height: playSize };
  const showPreview = (next: Video | null) => {
    previewRef.current = next;
    setPreview(next);
  };
  useEffect(() => {
    const container = host.current;
    if (!playing || !container) return;
    const resume = resumePlayback.current;
    resumePlayback.current = undefined;
    let cancelled = false,
      ready = false,
      audioPoll: ReturnType<typeof setInterval> | undefined;
    setFailure(null);
    setSlow(false);
    setBlocked(false);
    setMuted(null);
    setPlaybackState(-1);
    const slowNotice = setTimeout(() => setSlow(true), 5000);
    const readyTimeout = setTimeout(
      () =>
        setFailure({
          message: 'YouTubeプレーヤーから応答がありません。',
          retryable: true,
        }),
      18000,
    );
    const playerVars = {
      enablejsapi: 1,
      playsinline: 1,
      controls: hideControls ? 0 : 1,
      rel: 0,
      origin: location.origin,
    };
    const embed = new URL(`/embed/${v.videoId}`, playerOrigin);
    for (const [key, value] of Object.entries(playerVars))
      embed.searchParams.set(key, String(value));
    const iframe = document.createElement('iframe');
    iframe.title = 'YouTube動画';
    iframe.allow = playerPermissions;
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.src = embed.href;
    container.append(iframe);
    void loadApi()
      .then((YT) => {
        if (cancelled) return;
        player.current = new YT.Player(iframe, {
          host: playerOrigin,
          videoId: v.videoId,
          width: '100%',
          height: '100%',
          playerVars,
          events: {
            onReady: ({ target }: { target: Player }) => {
              if (cancelled) return;
              ready = true;
              clearTimeout(readyTimeout);
              setFailure(null);
              const muted = resume?.muted ?? true;
              if (muted) target.mute();
              else target.unMute();
              setMuted(muted);
              if (resume) {
                target.setVolume(resume.volume);
                const start = { videoId: v.videoId, startSeconds: resume.seconds };
                if (resume.playing) target.loadVideoById(start);
                else {
                  target.cueVideoById(start);
                  clearTimeout(slowNotice);
                }
              } else if (currentVideo.current.video.loop && currentVideo.current.video.loopRange) {
                target.loadVideoById({
                  videoId: v.videoId,
                  startSeconds: currentVideo.current.video.loopRange.start,
                });
              } else {
                target.playVideo();
              }
              // YouTube has no mute-change event. Reflect changes from its own controls.
              audioPoll = setInterval(() => {
                const value = target.isMuted();
                if (typeof value === 'boolean') setMuted(value);
              }, 500);
            },
            onError: (e: { data: number }) => {
              if (cancelled) return;
              clearTimeout(readyTimeout);
              clearTimeout(slowNotice);
              clearInterval(audioPoll);
              setFailure(
                playbackErrors[e.data] ?? {
                  message: `再生できませんでした（${e.data}）。`,
                  retryable: true,
                },
              );
            },
            onAutoplayBlocked: () => {
              if (cancelled) return;
              clearTimeout(slowNotice);
              setSlow(false);
              setBlocked(true);
            },
            onStateChange: (e: { data: number }) => {
              if (cancelled) return;
              setPlaybackState(e.data);
              if (e.data === 0) {
                const target = player.current;
                if (currentVideo.current.video.loop && target) {
                  const range = currentVideo.current.video.loopRange;
                  const start = range && range.start < target.getDuration() ? range.start : 0;
                  target.seekTo(start, true);
                  target.playVideo();
                } else if (!currentVideo.current.editingRange) {
                  close();
                }
              }
              if (e.data === 1 || e.data === 2) {
                clearTimeout(slowNotice);
                setSlow(false);
                setBlocked(false);
              }
            },
          },
        });
      })
      .catch((e) => {
        if (cancelled) return;
        clearTimeout(readyTimeout);
        clearTimeout(slowNotice);
        setFailure({ message: (e as Error).message, retryable: true });
      });
    return () => {
      cancelled = true;
      clearTimeout(readyTimeout);
      clearTimeout(slowNotice);
      clearInterval(audioPoll);
      const target = player.current;
      const next = currentVideo.current;
      if (
        next.playing &&
        next.video.videoId === v.videoId &&
        (next.video.hideControls === true) !== hideControls
      ) {
        // Switching YouTube's startup parameter requires a fresh iframe.
        if (ready && target) {
          const state = target.getPlayerState();
          const time = target.getCurrentTime();
          const restarting = state === 0 && next.video.loop === true;
          const hasPosition =
            Number.isFinite(time) && (time !== 0 || (state !== -1 && state !== 5));
          resumePlayback.current = {
            seconds: restarting
              ? (next.video.loopRange?.start ?? 0)
              : hasPosition
                ? Math.max(0, time)
                : (resume?.seconds ?? 0),
            playing: restarting || state === 1 || state === 3,
            muted: target.isMuted(),
            volume: target.getVolume(),
          };
        } else {
          resumePlayback.current = resume;
        }
      }
      target?.destroy();
      player.current = undefined;
      container.replaceChildren();
    };
  }, [playing, v.videoId, hideControls, close, attempt]);
  useEffect(() => {
    const range = v.loopRange;
    const target = player.current;
    if (!playing || !videoPlaying || error || !v.loop || !range || !target) return;
    let lastSeek = -Infinity;
    const check = () => {
      if (target !== player.current || target.getPlayerState() !== 1) return;
      const { video } = currentVideo.current;
      if (!video.loop || video.loopRange !== range) return;
      const time = target.getCurrentTime();
      if (time < range.end) {
        lastSeek = -Infinity;
      } else if (performance.now() - lastSeek >= 1000) {
        // A seek is asynchronous. Give the player time to report its new position.
        lastSeek = performance.now();
        target.seekTo(range.start, true);
      }
    };
    const timer = setInterval(check, 75);
    return () => clearInterval(timer);
  }, [playing, videoPlaying, error, v.loop, v.loopRange, hideControls]);
  return (
    <div
      ref={box}
      className={`video-box ${playing ? 'playing' : ''} ${selected ? 'selected' : ''} ${collapsed ? 'collapsed' : ''}`}
      data-testid="video-box"
      data-player-state={playing ? playbackState : -1}
      style={{
        left: `${(shown.x / page.width) * 100}%`,
        top: `${(shown.y / page.height) * 100}%`,
        width: `${(shown.width / page.width) * 100}%`,
        height: `${(shown.height / page.height) * 100}%`,
        outlineWidth: selected ? 1 / displayZoom : undefined,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onLostPointerCapture={() => {
        showPreview(null);
        drag.current = null;
      }}
    >
      {playing ? (
        <div
          ref={host}
          className="player-host"
          style={playerViewport(shown, pageScale, displayZoom)}
        />
      ) : (
        <>
          <button
            type="button"
            className="video-thumbnail"
            aria-label="サムネイルを選択"
            aria-pressed={selected}
            onClick={onSelect}
          >
            {!collapsed && (
              <img
                src={`https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`}
                alt="YouTube動画のサムネイル"
                draggable={false}
                onError={(e) => {
                  e.currentTarget.style.visibility = 'hidden';
                }}
              />
            )}
          </button>
          <button
            type="button"
            className="play-badge"
            style={badgeStyle}
            aria-label="動画をページ内で再生"
            title="動画をページ内で再生"
            onClick={startPlayback}
          >
            <Play fill="currentColor" />
          </button>
        </>
      )}
      {playing &&
        controls &&
        notice &&
        !noticeInToolbar &&
        createPortal(
          <div
            className="video-status"
            data-video-control=""
            style={{ left: alignX(statusWidth), width: statusWidth, ...statusPosition }}
          >
            {notice}
          </div>,
          controls,
        )}
      {playing &&
        showLocalPlayback &&
        controls &&
        createPortal(
          <div
            className="video-playback-actions"
            data-video-control=""
            role="group"
            aria-label="動画の再生操作"
            style={{
              left: alignX(playbackWidth),
              top: Math.round(playbackY),
              width: playbackWidth,
            }}
          >
            <PlaybackButtons actions={actions} />
          </div>,
          controls,
        )}
      {selected &&
        !playing &&
        onScreen &&
        controls &&
        createPortal(
          <>
            <div
              className="video-handle"
              data-video-control=""
              style={{
                left: alignX(editWidth),
                top: menuY,
                width: editWidth,
                height: editHeight,
              }}
              onPointerDown={(e) => {
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = {
                  x: e.clientX,
                  y: e.clientY,
                  video: v,
                  rect: box.current!.closest('[data-video-paper]')!.getBoundingClientRect(),
                };
              }}
              onPointerMove={(e) => {
                const d = drag.current;
                if (!d) return;
                showPreview(
                  positionVideo(
                    d.video,
                    page,
                    d.video.x + ((e.clientX - d.x) * page.width) / d.rect.width,
                    d.video.y + ((e.clientY - d.y) * page.height) / d.rect.height,
                  ),
                );
              }}
              onPointerUp={() => {
                if (previewRef.current) onChange(previewRef.current);
                showPreview(null);
                drag.current = null;
              }}
              onPointerCancel={() => {
                showPreview(null);
                drag.current = null;
              }}
            >
              <span className="video-grip" title="動画を移動">
                <GripHorizontal size={18} />
              </span>
              {!collapsed && (
                <>
                  <button
                    title={v.width >= v.height ? '動画を縦長にする' : '動画を横長にする'}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => onChange(rotateVideo(v, page))}
                  >
                    <RotateCw size={17} />
                  </button>
                  <button
                    title="サムネイルを小さく"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => onChange(resizeVideo(v, page, 0.7))}
                  >
                    <Minus size={17} />
                  </button>
                </>
              )}
              <button
                type="button"
                title="区間リピートの設定"
                aria-label="区間リピートの設定"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={editLoopRange}
              >
                <Timer size={17} />
              </button>
              <button
                type="button"
                title={collapsed ? '折りたたみを解除' : '動画を折りたたむ'}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => onChange({ ...v, collapsed: !v.collapsed })}
              >
                {collapsed ? <PanelTopOpen size={17} /> : <PanelTopClose size={17} />}
              </button>
              <button
                title="動画を削除"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => {
                  onDeselect();
                  onDelete();
                }}
              >
                <Trash2 size={17} />
              </button>
            </div>
            <button
              className="video-resize"
              data-video-control=""
              style={{
                left: Math.round(clamp(handleLeft, 0, screenWidth - handleSize)),
                top: Math.round(clamp(bottom - handleSize, 0, screenHeight - handleSize)),
              }}
              hidden={collapsed}
              title="動画のサイズ変更"
              onPointerDown={(e) => {
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = {
                  x: e.clientX,
                  y: e.clientY,
                  video: v,
                  rect: box.current!.closest('[data-video-paper]')!.getBoundingClientRect(),
                };
              }}
              onPointerMove={(e) => {
                const d = drag.current;
                if (!d) return;
                const dx = ((e.clientX - d.x) * page.width) / d.rect.width;
                const dy = ((e.clientY - d.y) * page.height) / d.rect.height;
                const { width, height } = d.video;
                const factor = 1 + (dx * width + dy * height) / (width ** 2 + height ** 2);
                showPreview(resizeVideo(d.video, page, factor));
              }}
              onPointerUp={() => {
                if (previewRef.current) onChange(previewRef.current);
                showPreview(null);
                drag.current = null;
              }}
              onPointerCancel={() => {
                showPreview(null);
                drag.current = null;
              }}
            >
              <Maximize2 size={15} />
            </button>
          </>,
          controls,
        )}
      {editingRange && (
        <VideoLoopEditor
          range={v.loopRange}
          getDuration={getDuration}
          getCurrentTime={getCurrentTime}
          onSave={saveLoopRange}
          onClose={finishLoopEdit}
        />
      )}
    </div>
  );
}
