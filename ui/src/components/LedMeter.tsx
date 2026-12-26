/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * LED 칸으로 나뉜 레벨 미터입니다. 초록(-18 dB 아래) → 노랑 → 빨강(-6 dB 위).
 * 꺼진 칸도 흐리게 보여서 실제 콘솔 미터처럼 보입니다.
 * meterKey를 주면 미터 저장소(meterStore)를 직접 듣고, React를 거치지 않고
 * 덮개의 transform(scaleY/scaleX)만 바꿉니다. 이 부품은 처음 한 번만 그려집니다.
 */

import { memo, useEffect, useRef } from 'react';
import { getMeter, subscribeMeter } from '../meterStore.js';
import { Probe } from './Probe.js';

const FLOOR_DB = -60;

interface LedMeterProps {
  /** 미터 저장소 키(채널 번호 또는 "light:<규칙>"). 주면 실시간으로 스스로 움직입니다 */
  meterKey?: string;
  /** meterKey가 없을 때 보여 줄 값 */
  db?: number;
  /** 'db'는 -60~0 dB, 'ratio'는 0~1 값 */
  unit?: 'db' | 'ratio';
  vertical?: boolean;
  testId?: string;
  className?: string;
}

function toRatio(value: number, unit: 'db' | 'ratio'): number {
  if (!Number.isFinite(value)) return 0;
  const ratio = unit === 'ratio' ? value : (value - FLOOR_DB) / -FLOOR_DB;
  return Math.min(1, Math.max(0, ratio));
}

function paint(cover: HTMLDivElement, root: HTMLDivElement, ratio: number, vertical: boolean): void {
  const rest = (1 - ratio).toFixed(3);
  cover.style.transform = vertical ? `scaleY(${rest})` : `scaleX(${rest})`;
  root.dataset.level = ratio.toFixed(2);
}

export const LedMeter = memo(function LedMeter({
  meterKey,
  db = -90,
  unit = 'db',
  vertical = true,
  testId,
  className = '',
}: LedMeterProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const coverRef = useRef<HTMLDivElement | null>(null);
  const initial = toRatio(meterKey ? getMeter(meterKey, unit === 'db' ? -90 : 0) : db, unit);

  useEffect(() => {
    const root = rootRef.current;
    const cover = coverRef.current;
    if (!root || !cover) return;
    if (!meterKey) {
      paint(cover, root, toRatio(db, unit), vertical);
      return;
    }
    paint(cover, root, toRatio(getMeter(meterKey, unit === 'db' ? -90 : 0), unit), vertical);
    return subscribeMeter(meterKey, (value) => paint(cover, root, toRatio(value, unit), vertical));
  }, [db, meterKey, unit, vertical]);

  const rest = (1 - initial).toFixed(3);
  return (
    <Probe id="meter">
      <div
        ref={rootRef}
        className={`led-meter ${vertical ? 'is-vertical' : 'is-horizontal'} ${className}`}
        data-testid={testId}
        data-level={initial.toFixed(2)}
        role="meter"
        aria-valuemin={unit === 'db' ? FLOOR_DB : 0}
        aria-valuemax={unit === 'db' ? 0 : 1}
      >
        <div className="led-lit" />
        <div ref={coverRef} className="led-off" style={{ transform: vertical ? `scaleY(${rest})` : `scaleX(${rest})` }} />
        <div className="led-gaps" />
      </div>
    </Probe>
  );
});
