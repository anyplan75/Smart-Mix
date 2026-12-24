/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 역할 표찰과 스타일 규칙의 기본 타입.
 * "설교 마이크는 이렇게"처럼, 절대값 대신
 * 지금 값에서 얼마나 바꿀지(deltaDb)와 목표 EQ·컴프를 적습니다.
 */

import type { CompressorState, EqBandState } from './console-model.js';

/** 채널에 붙이는 역할 표찰 */
export interface RoleLabel {
  /** 내부 이름. ChannelState.role 과 맞춥니다 */
  id: string;
  /** 화면에 보여 줄 이름 */
  name: string;
  /** 초보자가 이해하기 쉬운 설명 */
  description: string;
}

/**
 * 기본 역할 표찰 목록.
 * 예배·행사에서 자주 쓰는 이름입니다. 나중에 현장에서 늘릴 수 있습니다.
 */
export const DEFAULT_ROLE_LABELS: readonly RoleLabel[] = [
  { id: 'speech', name: '설교', description: '말소리 마이크. 또렷함이 중요합니다.' },
  { id: 'host', name: '인도', description: '진행·사회 마이크입니다.' },
  { id: 'lead_vocal', name: '리드 보컬', description: '노래 중심 마이크입니다.' },
  { id: 'choir', name: '성가대', description: '여러 사람이 함께 부르는 소리입니다.' },
  { id: 'instrument', name: '악기', description: '건반·기타 같은 악기 입력입니다.' },
  { id: 'playback', name: '재생', description: '음원·영상 재생 입력입니다.' },
  { id: 'ambient', name: '현장음', description: '객석·공간 마이크입니다.' },
  { id: 'other', name: '기타', description: '아직 역할을 정하지 않은 채널입니다.' },
];

/** EQ 한 밴드에 대한 목표 규칙 */
export interface EqBandRule {
  /** 몇 번째 밴드인지. 0부터 시작 */
  bandIndex: number;
  /** 목표 주파수 (Hz). 없으면 현재 주파수를 유지 */
  frequencyHz?: number;
  /** 목표 게인 (dB). 없으면 현재 값을 유지 */
  targetGainDb?: number;
  /** 지금 값에서 더하거나 뺄 양 (dB) */
  deltaDb?: number;
  q?: number;
  enabled?: boolean;
}

/** 컴프레서에 대한 목표 규칙. 적힌 항목만 바꿉니다 */
export interface CompressorRule {
  enabled?: boolean;
  thresholdDb?: number;
  ratio?: number;
  attackMs?: number;
  releaseMs?: number;
  makeupGainDb?: number;
}

/**
 * 역할 하나에 적용하는 스타일 규칙.
 * deltaDb는 "지금보다 몇 dB"라는 상대값입니다.
 */
export interface StyleRule {
  /** RoleLabel.id 와 같아야 합니다 */
  roleId: string;
  /** 페이더를 지금 값에서 바꿀 양 (dB) */
  deltaDb: number;
  /** 목표 EQ. 비어 있으면 EQ는 건드리지 않습니다 */
  eq: EqBandRule[];
  /** 목표 컴프. 없으면 컴프는 건드리지 않습니다 */
  compressor?: CompressorRule;
}

/** 여러 역할 규칙을 묶은 스타일 한 벌 */
export interface StyleProfile {
  id: string;
  name: string;
  roles: RoleLabel[];
  rules: StyleRule[];
}

/** 규칙 적용 후 채널에 남을 목표값의 일부 (참고용) */
export interface StyleApplyPreview {
  roleId: string;
  faderDb: number;
  eq: EqBandState[];
  compressor: CompressorState;
}

/** 현장 간편 화면에 보여 줄 스타일 카드 */
export interface LiveStyleCard {
  id: string;
  name: string;
  hint: string;
  rules: StyleRule[];
}

/**
 * 예배·공연에서 자주 쓰는 스타일.
 * 숫자는 "지금 값에서 몇 dB"라는 상대값입니다.
 */
export const LIVE_STYLE_CARDS: readonly LiveStyleCard[] = [
  {
    id: 'worship',
    name: '찬양팀',
    hint: '노래와 연주를 앞으로 올립니다',
    rules: [
      { roleId: '인도자', deltaDb: 0, eq: [] },
      { roleId: '보컬', deltaDb: 1.5, eq: [] },
      { roleId: '건반', deltaDb: 1, eq: [] },
      { roleId: '설교자', deltaDb: -2, eq: [] },
    ],
  },
  {
    id: 'sermon',
    name: '설교',
    hint: '말씀 마이크를 또렷하게 올립니다',
    rules: [
      { roleId: '설교자', deltaDb: 2, eq: [] },
      { roleId: '인도자', deltaDb: 1, eq: [] },
      { roleId: '보컬', deltaDb: -3, eq: [] },
      { roleId: '건반', deltaDb: -2, eq: [] },
    ],
  },
  {
    id: 'prayer',
    name: '기도회',
    hint: '기도와 인도 목소리를 남기고 반주를 줄입니다',
    rules: [
      { roleId: '설교자', deltaDb: 1, eq: [] },
      { roleId: '인도자', deltaDb: 1, eq: [] },
      { roleId: '보컬', deltaDb: -2, eq: [] },
      { roleId: '건반', deltaDb: -3, eq: [] },
    ],
  },
  {
    id: 'video',
    name: '영상 상영',
    hint: '영상 소리를 살리고 마이크는 줄입니다',
    rules: [
      { roleId: '재생', deltaDb: 2, eq: [] },
      { roleId: '보컬', deltaDb: -4, eq: [] },
      { roleId: '건반', deltaDb: -3, eq: [] },
      { roleId: '설교자', deltaDb: -2, eq: [] },
    ],
  },
];

/** 설정 화면 역할 드롭다운에 쓰는 이름 */
export const LIVE_ROLE_OPTIONS: readonly string[] = [
  '',
  '인도자',
  '보컬',
  '건반',
  '설교자',
  '재생',
  '성가대',
  '기타',
];
