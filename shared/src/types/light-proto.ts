/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 음향 엔진과 스마트 라이트가 주고받는 JSON 규격입니다.
 * DMX 조명 기기를 직접 다루지 않고, 소리 분석 결과와 음악 상황만 보냅니다.
 */

/** 킥처럼 낮은 타격, 스네어처럼 높은 타격 */
export type LightHitGroup = 'LOW_HIT' | 'HIGH_HIT';

/** 건반·기타의 스펙트럼 무게중심, 또는 베이스 음높낮이 */
export type LightColorSource = 'KEYS_CENTROID' | 'BASS_PITCH';

/** 조명 프리셋 분위기 */
export type LightMood = 'CHORUS_BRIGHT' | 'VERSE_CALM' | 'CLIMAX';

/** 지금 음악이 연주 중인지, 멘트인지, 꺼졌는지 */
export type MusicPlayState = 'PLAYING' | 'TALK_CALM' | 'OFF';

/** 타격에 맞춰 밝기를 올림 */
export interface LightPulseMessage {
  type: 'LIGHT_PULSE';
  targetGroup: LightHitGroup;
  /** 0.0 ~ 1.0 */
  intensity: number;
  durationMs: number;
}

/** 스펙트럼이나 음높낮이에 맞춰 색을 옮김 */
export interface LightColorShiftMessage {
  type: 'LIGHT_COLOR_SHIFT';
  source: LightColorSource;
  /** 0.0 ~ 1.0 */
  normalizedValue: number;
}

/** 박자에 맞춰 조명이 따라가게 함 */
export interface LightBpmSyncMessage {
  type: 'LIGHT_BPM_SYNC';
  bpm: number;
  /** 한 박 안에서 지금 위치. 0.0 ~ 1.0 */
  beatPhase: number;
  isDownbeat: boolean;
}

/** 분위기에 맞는 프리셋을 바꿈 */
export interface LightPresetTriggerMessage {
  type: 'LIGHT_PRESET_TRIGGER';
  mood: LightMood;
  fadeMs: number;
}

/** 연주·멘트·꺼짐 상태를 알림 */
export interface MusicStateMessage {
  type: 'MUSIC_STATE';
  state: MusicPlayState;
  reason: string;
}

/** 스마트 라이트가 수동 조작 중이면 해당 구역 자동 신호를 잠시 멈춤 */
export interface ManualOverrideMessage {
  type: 'MANUAL_OVERRIDE';
  active: boolean;
  targetZones: string[];
  durationSec: number;
}

/** 예전 화면이 쓰던 연동 켜짐 표시. 새 규격의 중심은 MUSIC_STATE입니다 */
export interface LightSyncStateMessage {
  type: 'LIGHT_SYNC_STATE';
  enabled: boolean;
  activeRuleIds: string[];
}

export type LightMessage =
  | LightPulseMessage
  | LightColorShiftMessage
  | LightBpmSyncMessage
  | LightPresetTriggerMessage
  | MusicStateMessage
  | LightSyncStateMessage;

export type LightInboundMessage = ManualOverrideMessage;

/** 특정 채널의 특정 주파수 대역 에너지 */
export interface FreqBandCondition {
  kind: 'FREQ_BAND';
  /** 1부터 시작하는 채널 번호 */
  channel: number;
  lowHz: number;
  highHz: number;
  /** 이 값보다 에너지(dB)가 크면 조건이 맞음 */
  thresholdDb: number;
}

/** 특정 채널의 음높낮이 */
export interface PitchCondition {
  kind: 'PITCH';
  channel: number;
  minHz: number;
  maxHz: number;
}

/** 여러 채널·조건을 모두 만족해야 함 */
export interface CompositeCondition {
  kind: 'COMPOSITE';
  op: 'AND';
  conditions: Array<FreqBandCondition | PitchCondition>;
}

export type AudioLightCondition = FreqBandCondition | PitchCondition | CompositeCondition;

/** 조명 규칙. attack/release는 신호를 부드럽게, cooldown은 너무 잦은 반응을 막습니다 */
export interface AudioLightRule {
  id: string;
  condition: AudioLightCondition;
  attackMs: number;
  releaseMs: number;
  cooldownMs: number;
  /** 조건이 맞을 때 만들 신호 종류 */
  output: 'LIGHT_PULSE' | 'LIGHT_COLOR_SHIFT' | 'LIGHT_PRESET_TRIGGER';
  mood?: LightMood;
  fadeMs?: number;
  durationMs?: number;
}

/** 0~1 범위를 벗어나지 않게 자릅니다 */
export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}
