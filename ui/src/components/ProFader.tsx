/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 하드웨어 콘솔처럼 생긴 세로 페이더입니다.
 * 왼쪽 dB 눈금(+10 ~ -∞), 0 dB 기준선, 흰 줄이 있는 3D 손잡이.
 * 값 보내기는 부모가 useSliderValue로 하고, 이 부품은 끌기·키보드·더블탭 0 dB만 맡습니다.
 */

import { useCallback } from 'react';
import { DB_FLOOR, formatDb, fromPos, snap, toPos } from './scale';
import { usePointerDrag } from './usePointerDrag';

const CAP = 30;
const LABELED: Array<[number, string]> = [
  [10, '+10'],
  [0, '0'],
  [-5, '-5'],
  [-10, '-10'],
  [-20, '-20'],
  [-40, '-40'],
  [DB_FLOOR, '-∞'],
];
const MINOR = [5, -30, -60];

interface ProFaderProps {
  value: number;
  onChange: (value: number) => void;
  onEnd: () => void;
  min?: number;
  max?: number;
  resetValue?: number;
  label: string;
  testId?: string;
  showScale?: boolean;
  className?: string;
}

/** 손잡이 길이를 뺀 이동 범위 안에서 위치(0~1)를 top 값으로 바꿉니다 */
function lineTop(pos: number): string {
  return `calc(${(1 - pos).toFixed(4)} * (100% - ${CAP}px) + ${CAP / 2}px)`;
}

export function ProFader({
  value,
  onChange,
  onEnd,
  min = DB_FLOOR,
  max = 10,
  resetValue = 0,
  label,
  testId,
  showScale = true,
  className = '',
}: ProFaderProps) {
  const pos = toPos(value, min, max, 'fader');
  const setPos = useCallback(
    (next: number) => {
      const db = fromPos(next, min, max, 'fader');
      onChange(db <= DB_FLOOR + 0.5 ? DB_FLOOR : snap(db, 0.1));
    },
    [max, min, onChange],
  );
  const reset = useCallback(() => {
    onChange(resetValue);
    onEnd();
  }, [onChange, onEnd, resetValue]);
  const { trackRef, handlers } = usePointerDrag({ vertical: true, pos, capSize: CAP, onPos: setPos, onEnd, onReset: reset });

  const onKeyDown = (event: React.KeyboardEvent) => {
    const steps: Record<string, number> = { ArrowUp: 0.5, ArrowRight: 0.5, ArrowDown: -0.5, ArrowLeft: -0.5, PageUp: 5, PageDown: -5 };
    let next: number | null = null;
    const delta = steps[event.key];
    if (delta !== undefined) next = Math.min(max, Math.max(min, snap(value + delta, 0.1)));
    if (event.key === 'Home') next = max;
    if (event.key === 'End') next = min;
    if (event.key === 'Enter' || event.key === '0') next = resetValue;
    if (next === null) return;
    event.preventDefault();
    onChange(next);
  };

  const ticks = LABELED.filter(([db]) => db >= min && db <= max);

  return (
    <div className={`pro-fader ${className}`}>
      {showScale && (
        <div className="pf-scale" aria-hidden>
          {ticks.map(([db, text]) => (
            <span key={db} style={{ top: lineTop(toPos(db, min, max, 'fader')) }} className={db === 0 ? 'is-zero' : ''}>
              {text}
            </span>
          ))}
        </div>
      )}
      <div
        ref={trackRef}
        className="pf-track"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-orientation="vertical"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Number(value.toFixed(1))}
        aria-valuetext={`${formatDb(value)} dB`}
        data-testid={testId}
        onKeyDown={onKeyDown}
        onKeyUp={onEnd}
        onBlur={onEnd}
        {...handlers}
      >
        <div className="pf-groove" />
        {ticks.map(([db]) => (
          <div key={db} className="pf-tick" style={{ top: lineTop(toPos(db, min, max, 'fader')) }} />
        ))}
        {MINOR.filter((db) => db >= min && db <= max).map((db) => (
          <div key={db} className="pf-tick is-minor" style={{ top: lineTop(toPos(db, min, max, 'fader')) }} />
        ))}
        {min <= 0 && max >= 0 && <div className="pf-zero" style={{ top: lineTop(toPos(0, min, max, 'fader')) }} />}
        <div data-cap className="pf-cap" style={{ top: `calc(${(1 - pos).toFixed(4)} * (100% - ${CAP}px))` }} />
      </div>
    </div>
  );
}
