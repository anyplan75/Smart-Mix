/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * LED 칸으로 나뉜 레벨 미터입니다. 초록(-18 dB 아래) → 노랑 → 빨강(-6 dB 위).
 * 꺼진 칸도 흐리게 보여서 실제 콘솔 미터처럼 보입니다.
 */

const FLOOR_DB = -60;

interface LedMeterProps {
  db: number;
  vertical?: boolean;
  testId?: string;
  className?: string;
}

export function LedMeter({ db, vertical = true, testId, className = '' }: LedMeterProps) {
  const ratio = Math.min(1, Math.max(0, (db - FLOOR_DB) / -FLOOR_DB));
  const hidden = `${((1 - ratio) * 100).toFixed(1)}%`;
  const clip = vertical ? `inset(${hidden} 0 0 0)` : `inset(0 ${hidden} 0 0)`;
  return (
    <div
      className={`led-meter ${vertical ? 'is-vertical' : 'is-horizontal'} ${className}`}
      data-testid={testId}
      data-level={ratio.toFixed(2)}
      role="meter"
      aria-valuemin={FLOOR_DB}
      aria-valuemax={0}
      aria-valuenow={Math.round(Math.max(FLOOR_DB, db))}
    >
      <div className="led-dim" />
      <div className="led-lit" style={{ clipPath: clip }} />
      <div className="led-gaps" />
    </div>
  );
}
