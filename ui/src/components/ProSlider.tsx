/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 게인·HPF·컴프·센드·감도용 정밀 가로 슬라이더입니다.
 * 위 줄: 짧은 이름 + 값(고정폭 숫자). 아래 줄: 어두운 홈 + 작은 손잡이.
 * 40ms마다 보내고 손을 떼면 한 번 더 보냅니다(useSliderValue). 더블탭은 기본값으로 돌아갑니다.
 */

import { useCallback } from 'react';
import { type ScaleKind, fromPos, snap, toPos } from './scale';
import { usePointerDrag } from './usePointerDrag';
import { useSliderValue } from './useSliderValue';

const CAP = 14;

interface ProSliderProps {
  label: string;
  value: number;
  onCommit: (value: number) => void;
  min: number;
  max: number;
  step: number;
  scale?: ScaleKind;
  format: (value: number) => string;
  /** 더블탭했을 때 돌아갈 값 */
  resetValue?: number;
  /** 채움이 시작되는 값(예: EQ 0 dB). 없으면 최솟값부터 채웁니다 */
  origin?: number;
  testId?: string;
  /** 이름 줄 없이 한 줄로(폰 채널 목록) */
  inline?: boolean;
  className?: string;
  /** 끄는 동안 엔진의 옛 값을 무시할 때 쓰는 키(dragGuard) */
  guardKey?: string;
}

export function ProSlider({
  label,
  value,
  onCommit,
  min,
  max,
  step,
  scale = 'linear',
  format,
  resetValue,
  origin,
  testId,
  inline = false,
  className = '',
  guardKey,
}: ProSliderProps) {
  const { shown, change, end } = useSliderValue(value, onCommit, guardKey);
  const pos = toPos(shown, min, max, scale);
  const originPos = toPos(origin ?? min, min, max, scale);

  const setPos = useCallback(
    (next: number) => {
      const raw = fromPos(next, min, max, scale);
      change(Math.min(max, Math.max(min, snap(raw, step))));
    },
    [change, max, min, scale, step],
  );
  const reset = useCallback(() => {
    if (resetValue === undefined) return;
    change(resetValue);
    end();
  }, [change, end, resetValue]);
  const { trackRef, handlers } = usePointerDrag({
    vertical: false,
    pos,
    capSize: CAP,
    onPos: setPos,
    onEnd: end,
    onReset: resetValue === undefined ? undefined : reset,
  });

  const onKeyDown = (event: React.KeyboardEvent) => {
    const big = (max - min) / 10;
    const steps: Record<string, number> = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, PageUp: big, PageDown: -big };
    let next: number | null = null;
    const delta = steps[event.key];
    if (delta !== undefined) next = Math.min(max, Math.max(min, snap(shown + delta, step)));
    if (event.key === 'Home') next = min;
    if (event.key === 'End') next = max;
    if (next === null) return;
    event.preventDefault();
    change(next);
  };

  const fillLeft = Math.min(pos, originPos);
  const fillWidth = Math.abs(pos - originPos);
  const at = (p: number) => `calc(${p.toFixed(4)} * (100% - ${CAP}px) + ${CAP / 2}px)`;

  const track = (
    <div
      ref={trackRef}
      className="ps-track"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Number(shown.toFixed(2))}
      aria-valuetext={format(shown)}
      data-testid={testId}
      onKeyDown={onKeyDown}
      onKeyUp={end}
      onBlur={end}
      {...handlers}
    >
      <div className="ps-groove" />
      <div className="ps-fill" style={{ left: at(fillLeft), width: `calc(${fillWidth.toFixed(4)} * (100% - ${CAP}px))` }} />
      {origin !== undefined && <div className="ps-origin" style={{ left: at(originPos) }} />}
      <div data-cap className="ps-cap" style={{ left: `calc(${pos.toFixed(4)} * (100% - ${CAP}px))` }} />
    </div>
  );

  if (inline) {
    return (
      <div className={`flex min-w-0 items-center gap-2 ${className}`}>
        <div className="min-w-0 flex-1">{track}</div>
        <span className="num w-12 shrink-0 text-right text-xs text-ink">{format(shown)}</span>
      </div>
    );
  }

  return (
    <div className={`min-w-0 ${className}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="label-xs">{label}</span>
        <span className="num text-xs text-ink">{format(shown)}</span>
      </div>
      {track}
    </div>
  );
}
