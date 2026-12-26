/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 값 ↔ 손잡이 위치(0~1) 변환입니다.
 * fader: 콘솔 페이더 곡선(X32 방식: 0 dB가 75% 위치, -∞는 맨 아래)
 * log: 주파수처럼 로그 눈금
 */

export type ScaleKind = 'linear' | 'log' | 'fader';

/** 이 값 이하면 -∞로 봅니다 */
export const DB_FLOOR = -90;

function dbToUnit(db: number): number {
  if (db <= DB_FLOOR) return 0;
  if (db < -60) return (db + 90) / 480;
  if (db < -30) return (db + 70) / 160;
  if (db < -10) return (db + 50) / 80;
  if (db <= 10) return (db + 30) / 40;
  return 1;
}

function unitToDb(unit: number): number {
  const f = Math.min(1, Math.max(0, unit));
  if (f >= 0.5) return f * 40 - 30;
  if (f >= 0.25) return f * 80 - 50;
  if (f >= 0.0625) return f * 160 - 70;
  return f * 480 - 90;
}

function forward(value: number, kind: ScaleKind): number {
  if (kind === 'fader') return dbToUnit(value);
  if (kind === 'log') return Math.log(Math.max(1e-6, value));
  return value;
}

function backward(value: number, kind: ScaleKind): number {
  if (kind === 'fader') return unitToDb(value);
  if (kind === 'log') return Math.exp(value);
  return value;
}

export function toPos(value: number, min: number, max: number, kind: ScaleKind): number {
  const lo = forward(min, kind);
  const hi = forward(max, kind);
  if (hi === lo) return 0;
  return Math.min(1, Math.max(0, (forward(Math.min(max, Math.max(min, value)), kind) - lo) / (hi - lo)));
}

export function fromPos(pos: number, min: number, max: number, kind: ScaleKind): number {
  const lo = forward(min, kind);
  const hi = forward(max, kind);
  const p = Math.min(1, Math.max(0, pos));
  return Math.min(max, Math.max(min, backward(lo + p * (hi - lo), kind)));
}

export function snap(value: number, step: number): number {
  const snapped = Math.round(value / step) * step;
  return Number(snapped.toFixed(step < 1 ? 2 : 0));
}

/** dB 표시. 바닥 값은 -∞, 양수는 + 기호 */
export function formatDb(value: number, digits = 1): string {
  if (value <= DB_FLOOR + 0.5) return '-∞';
  const text = value.toFixed(digits);
  return value > 0 ? `+${text}` : text;
}

export function formatHz(hz: number): string {
  if (hz >= 1000) {
    const khz = hz / 1000;
    return `${khz >= 10 ? khz.toFixed(1).replace(/\.0$/, '') : khz.toFixed(2).replace(/0$/, '')}k`;
  }
  return `${Math.round(hz)}`;
}
