/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 콘솔 채널 이름 ch01을 조명 분석이 쓰는 1번으로 바꿉니다.
 */

/** 콘솔 채널 이름 ch01을 1번으로 바꿉니다 */
export function channelNumberFromId(channelId: string): number {
  const digits = channelId.replace(/\D+/g, '');
  const value = Number(digits);
  return Number.isInteger(value) && value > 0 ? value : 0;
}
