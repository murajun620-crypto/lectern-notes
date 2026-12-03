import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { VideoLoopRange } from './model';

function readSeconds(input: string) {
  const value = input.trim().normalize('NFKC');
  if (/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)) return Number(value);
  const time = /^(\d+):([0-5]?\d(?:\.\d+)?)$/.exec(value);
  return time ? Number(time[1]) * 60 + Number(time[2]) : NaN;
}

function timeLabel(seconds: number) {
  const milliseconds = Math.floor(seconds * 1000);
  const minutes = Math.floor(milliseconds / 60000);
  const remainder = (milliseconds % 60000) / 1000;
  return minutes ? `${minutes}:${remainder < 10 ? '0' : ''}${remainder}` : String(remainder);
}

export default function VideoLoopEditor({
  range,
  getDuration,
  getCurrentTime,
  onSave,
  onClose,
}: {
  range?: VideoLoopRange;
  getDuration: () => number;
  getCurrentTime: () => number | null;
  onSave: (range: VideoLoopRange | undefined) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [start, setStart] = useState(() => String(range?.start ?? 0));
  const [end, setEnd] = useState(() => (range ? String(range.end) : ''));
  const [error, setError] = useState('');
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const mark = (setTime: (value: string) => void) => {
    const time = getCurrentTime();
    if (time === null || !Number.isFinite(time) || time < 0) {
      setError('動画を再生すると、現在の位置を指定できます。');
      return;
    }
    setTime(timeLabel(time));
    setError('');
  };
  const duration = getDuration();
  const canMark = getCurrentTime() !== null;

  return createPortal(
    <dialog
      ref={dialog}
      className="video-loop-editor"
      data-video-control=""
      aria-labelledby={`${id}-title`}
      onPointerDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="modal-top">
        <h2 id={`${id}-title`}>区間リピートの設定</h2>
        <button className="icon-button" aria-label="閉じる" onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const from = readSeconds(start);
          const to = readSeconds(end);
          const limit = getDuration();
          if (!Number.isFinite(from) || !Number.isFinite(to)) {
            setError('開始位置と終了位置を、秒数または分:秒で入力してください。');
          } else if (to <= from) {
            setError('終了位置は開始位置より後にしてください。');
          } else if (Number.isFinite(limit) && limit > 0 && to > limit) {
            setError(`終了位置は動画の長さ（${timeLabel(limit)}）までで指定してください。`);
          } else {
            onSave({ start: from, end: to });
          }
        }}
      >
        {[
          { key: 'start', label: '開始位置', value: start, setValue: setStart },
          { key: 'end', label: '終了位置', value: end, setValue: setEnd },
        ].map(({ key, label, value, setValue }) => (
          <div className="video-loop-position" key={key}>
            <label htmlFor={`${id}-${key}`} className="field-label">
              {label}
            </label>
            <input
              id={`${id}-${key}`}
              className="text-input"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
                setError('');
              }}
              aria-describedby={`${id}-format`}
            />
            <button
              type="button"
              className="secondary"
              disabled={!canMark}
              aria-label={`現在の再生位置を${label}に設定`}
              onClick={() => mark(setValue)}
            >
              現在の再生位置
            </button>
          </div>
        ))}
        <p className="form-note" id={`${id}-format`}>
          秒数（3.5）または分:秒（1:03.5）で入力できます。
          {Number.isFinite(duration) && duration > 0 && ` 動画の長さ ${timeLabel(duration)}`}
        </p>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          {range && (
            <button type="button" className="secondary" onClick={() => onSave(undefined)}>
              区間を解除
            </button>
          )}
          <button type="submit" className="primary">
            区間を保存
          </button>
        </div>
      </form>
    </dialog>,
    document.fullscreenElement ?? document.body,
  );
}
