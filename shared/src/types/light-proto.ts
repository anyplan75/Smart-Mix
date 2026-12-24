/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 스마트 라이트와 주고받을 JSON 규격입니다.
 * 이번 단계에서는 신호 모양만 정하고, 실제 조명 프로그램으로는 보내지 않습니다.
 */

/** 특정 주파수나 타격에 반응하는 밝기·강도 */
export interface LightPulseMessage {
  type: 'LIGHT_PULSE';
  ruleId: string;
  /** 0.0 ~ 1.0 */
  intensity: number;
  durationMs: number;
}

/** 음높낮이에 비례해 색을 옮김 */
export interface LightColorShiftMessage {
  type: 'LIGHT_COLOR_SHIFT';
  ruleId: string;
  pitchHz: number;
  /** 0.0 ~ 1.0 */
  normalizedValue: number;
}

/** 여러 조건이 맞으면 프리셋을 바꿈 */
export interface LightPresetTriggerMessage {
  type: 'LIGHT_PRESET_TRIGGER';
  presetName: string;
  fadeMs: number;
}

/** 오디오-조명 연동이 켜져 있는지, 어떤 규칙이 도는지 */
export interface LightSyncStateMessage {
  type: 'LIGHT_SYNC_STATE';
  enabled: boolean;
  activeRuleIds: string[];
}

export type LightMessage =
  | LightPulseMessage
  | LightColorShiftMessage
  | LightPresetTriggerMessage
  | LightSyncStateMessage;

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
  presetName?: string;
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
