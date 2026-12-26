/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 사운드크래프트 Si 시리즈 HiQnet 주소표(기본값)입니다.
 * 근거: HiQontrol 문서의 Si Compact 16 해독 자료(VD.객체.객체.객체 표기).
 * Si Performer 3 실기로는 아직 확인하지 않았습니다. 그래서 인이어 설정 화면에서 버스마다 고칠 수 있습니다.
 */

export const SI_PERFORMER_PROFILE = {
  /** 앱이 다루는 채널 수 (로컬 마이크 입력 32) */
  channelCount: 32,
  /** Mix 버스 수 */
  mixCount: 14,
  /** Matrix 버스 수. 마스터 객체 안에서 Mix 뒤에 있습니다 */
  matrixCount: 4,
  /** 센드 객체 안의 입력 수. 음량 PID는 이 수 다음부터 시작합니다 (Si Performer 80 입력 기준, 실기 확인 필요) */
  sendInputCount: 80,
} as const;

/** 버스 마스터(Mix·Matrix)가 들어 있는 객체 */
export const SI_BUS_MASTER_OBJECT = '1.0.0.1';
/** 채널 → 메인 센드(채널 페이더·켜짐)가 들어 있는 객체 */
export const SI_MASTER_SENDS_OBJECT = '1.0.0.22';
/** 채널 이름 객체 */
export const SI_CHANNEL_NAMES_OBJECT = '1.0.0.44';
/** 채널 게인 PID. 채널 객체는 1.0.0.(47+채널번호) */
export const SI_CHANNEL_GAIN_PID = 39;

/** Mix N(1부터)의 센드 객체 주소. Mix 1 = 1.0.0.4 */
export function siMixSendsObject(mixNumber: number): string {
  return `1.0.0.${3 + mixNumber}`;
}

export function siChannelObject(channelNumber: number): string {
  return `1.0.0.${47 + channelNumber}`;
}

export function siBusMasterOnPid(mixNumber: number): number {
  return mixNumber;
}

export function siBusMasterLevelPid(mixNumber: number): number {
  return SI_PERFORMER_PROFILE.mixCount + SI_PERFORMER_PROFILE.matrixCount + mixNumber;
}
