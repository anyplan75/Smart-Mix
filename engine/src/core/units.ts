/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 페이더 숫자와 데시벨(dB, 소리 크기 단위)을 서로 바꾸는 계산입니다.
 * 믹서마다 0~1 숫자와 dB를 다르게 쓰므로, 여기서 한곳으로 모읍니다.
 */

/** X32/M32/XR16 페이더: 0.75가 0 dB(원래 크기)입니다 */
export function x32FaderToDb(fader: number): number {
  const f = clamp(fader, 0, 1);
  if (f >= 0.5) return f * 40 - 30;
  if (f >= 0.25) return f * 80 - 50;
  if (f >= 0.0625) return f * 160 - 70;
  return f * 480 - 90;
}

export function dbToX32Fader(db: number): number {
  if (db < -90) return 0;
  if (db < -60) return (db + 90) / 480;
  if (db < -30) return (db + 70) / 160;
  if (db < -10) return (db + 50) / 80;
  if (db <= 10) return (db + 30) / 40;
  return 1;
}

/**
 * Ui 시리즈 mix 값(0~1)을 dB로 바꿉니다.
 * 모의장치와 어댑터가 같은 식을 쓰도록 여기 둡니다.
 */
export function uiMixToDb(mix: number): number {
  const v = clamp(mix, 0, 1);
  if (v <= 0) return -90;
  return v * 80 - 70;
}

export function dbToUiMix(db: number): number {
  if (db <= -90) return 0;
  return clamp((db + 70) / 80, 0, 1);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** "ch01" → 1. 잘못된 번호면 오류를 냅니다 */
export function parseChannelNumber(channelId: string): number {
  const match = /^ch(\d+)$/i.exec(channelId.trim());
  if (!match || match[1] === undefined) {
    throw new Error(`채널 번호 형식이 아닙니다: ${channelId}`);
  }
  const n = Number.parseInt(match[1], 10);
  if (!Number.isFinite(n) || n < 1) {
    throw new Error(`채널 번호가 올바르지 않습니다: ${channelId}`);
  }
  return n;
}

/** 1 → "ch01" */
export function formatChannelId(channelNumber: number): string {
  return `ch${String(channelNumber).padStart(2, '0')}`;
}

/** OSC 경로용 두 자리 번호. 1 → "01" */
export function formatOscChannel(channelNumber: number): string {
  return String(channelNumber).padStart(2, '0');
}

export function nearlyEqual(a: number, b: number, epsilon = 0.2): boolean {
  return Math.abs(a - b) <= epsilon;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
