/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 개인 인이어(P2) 웹 믹서가 쓰는 버스 설정입니다.
 */

/** 연주자 한 명이 쓰는 인이어 버스 설정 */
export interface IemBusConfig {
  /** 버스 번호. 예: "aux1" */
  busId: string;
  /** 화면에 보이는 믹스 이름 */
  label: string;
  /** 이 버스로 접속을 받을지 */
  enabled: boolean;
  /** 4~6자리 숫자 비밀번호 */
  pinCode: string;
  /** QR 주소에 넣는 접속 열쇠. 다시 만들 수 있습니다 */
  accessToken: string;
  /** 보여 줄 채널. 비어 있으면 전체 채널 */
  visibleChannels: string[];
  /** 연주자가 올릴 수 있는 최대 음량 (dB). 기본 0.0 */
  maxLevelDb: number;
}

/** aux1 은 버스 0번입니다 */
export function busIndexFromId(busId: string): number | null {
  const match = /^aux(\d+)$/.exec(busId);
  if (!match) return null;
  const number = Number(match[1]);
  if (!Number.isInteger(number) || number < 1) return null;
  return number - 1;
}

export function busIdFromIndex(busIndex: number): string {
  return `aux${busIndex + 1}`;
}
