/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 분석한 소리를 조명 규칙으로 판정합니다.
 * 기본 규칙 세 가지를 자동으로 넣고, 역할 표찰이 있으면 그 채널을 먼저 찾습니다.
 * 실제 조명 프로그램으로 보내는 일은 light-bridge가 합니다.
 */

import {
  clampUnit,
  type LightColorShiftMessage,
  type LightMessage,
  type LightPresetTriggerMessage,
  type LightPulseMessage,
  type LightSyncStateMessage,
} from '@console-ai-hub/shared';
import { roleMatchesAny } from '../style/style-engine.js';
import type { ChannelAnalysis } from './multitrack-analyzer.js';

/** 채널 번호와 역할 표찰 */
export interface LightChannelRole {
  /** 1부터 시작하는 채널 번호 */
  channel: number;
  role: string;
}

export interface LightRuleEngineOptions {
  channelRoles?: LightChannelRole[];
}

/** 화면에 보여 줄 규칙 한 줄 */
export interface LightRuleUiState {
  id: string;
  name: string;
  enabled: boolean;
  /** 0~1. 클수록 더 쉽게 반응합니다 */
  sensitivity: number;
  /** 0~1. 지금 소리에 반응한 정도 */
  level: number;
}

const RULE_NAMES: Record<string, string> = {
  'kick-pulse': '킥 펄스',
  'keys-color': '건반 색상',
  'chorus-bright': '후렴 프리셋',
};

const DEFAULT_SENSITIVITY = 0.5;

const KICK_ROLES = ['kick', '킥', 'drums', '드럼'] as const;
const KEYS_ROLES = ['keys', '건반', 'keyboard', 'piano'] as const;
const LEADER_ROLES = ['worship_leader', '인도자', '인도', 'host'] as const;
const DRUM_ROLES = ['drums', '드럼', 'kick', '킥'] as const;

const KICK_FALLBACK_CHANNEL = 1;
const KEYS_FALLBACK_CHANNEL = 5;
const LEADER_FALLBACK_CHANNEL = 2;
const DRUM_FALLBACK_CHANNELS = [1, 3];

const DRUM_ENERGY_MIN = 0.28;
const VOCAL_HOLD_MIN = 0.35;
const CHORUS_HOLD_MS = 1000;
const CHORUS_COOLDOWN_MS = 4000;
const PITCH_MIN_HZ = 130;
const PITCH_MAX_HZ = 1046;

/**
 * 소리 분석 결과를 보고 조명 신호를 만듭니다.
 * killSwitch가 켜지면 자동 신호를 바로 만들지 않습니다.
 */
export class LightRuleEngine {
  private channelRoles: LightChannelRole[];
  private enabled = false;
  private killSwitch = false;
  private readonly lastFire = new Map<string, number>();
  private chorusHoldStartedAt: number | null = null;
  private lastLeaderLevel = 0;
  private readonly ruleEnabled = new Map<string, boolean>([
    ['kick-pulse', true],
    ['keys-color', true],
    ['chorus-bright', true],
  ]);
  private readonly sensitivity = new Map<string, number>([
    ['kick-pulse', DEFAULT_SENSITIVITY],
    ['keys-color', DEFAULT_SENSITIVITY],
    ['chorus-bright', DEFAULT_SENSITIVITY],
  ]);
  private readonly levels = new Map<string, number>([
    ['kick-pulse', 0],
    ['keys-color', 0],
    ['chorus-bright', 0],
  ]);

  constructor(options: LightRuleEngineOptions = {}) {
    this.channelRoles = options.channelRoles ? [...options.channelRoles] : [];
  }

  /** 역할 표찰을 바꿉니다. 비어 있으면 기본 채널 번호를 씁니다 */
  setChannelRoles(roles: LightChannelRole[]): void {
    this.channelRoles = [...roles];
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.chorusHoldStartedAt = null;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** 켜면 즉시 모든 조명 자동 신호를 멈춥니다 */
  setKillSwitch(on: boolean): void {
    this.killSwitch = on;
    if (on) this.chorusHoldStartedAt = null;
  }

  isKillSwitchOn(): boolean {
    return this.killSwitch;
  }

  /** 규칙 하나를 켜거나 끕니다. 끄면 그 규칙의 신호만 만들지 않습니다 */
  setRuleEnabled(ruleId: string, enabled: boolean): void {
    if (!this.ruleEnabled.has(ruleId)) return;
    this.ruleEnabled.set(ruleId, enabled);
    if (!enabled) this.levels.set(ruleId, 0);
    if (ruleId === 'chorus-bright' && !enabled) this.chorusHoldStartedAt = null;
  }

  /** 규칙 감도를 0~1로 바꿉니다. 클수록 작은 소리에도 반응합니다 */
  setSensitivity(ruleId: string, value: number): void {
    if (!this.sensitivity.has(ruleId)) return;
    this.sensitivity.set(ruleId, clampUnit(value));
  }

  /** 화면 패널이 읽는 규칙 목록 */
  getRuleUiState(): LightRuleUiState[] {
    return [...this.ruleEnabled.keys()].map((id) => ({
      id,
      name: RULE_NAMES[id] ?? id,
      enabled: this.ruleEnabled.get(id) ?? true,
      sensitivity: this.sensitivity.get(id) ?? DEFAULT_SENSITIVITY,
      level: this.levels.get(id) ?? 0,
    }));
  }

  /**
   * 지금 분석 결과로 조명 신호를 계산합니다.
   * 연동이 꺼져 있거나 killSwitch가 켜져 있으면 자동 신호는 없고, 꺼짐 상태만 돌려줍니다.
   */
  evaluate(channels: ChannelAnalysis[], nowMs: number): LightMessage[] {
    const sync: LightSyncStateMessage = {
      type: 'LIGHT_SYNC_STATE',
      enabled: this.enabled && !this.killSwitch,
      activeRuleIds: [],
    };
    this.updateLevels(channels);
    if (!this.enabled || this.killSwitch) {
      this.levels.set('kick-pulse', 0);
      this.levels.set('keys-color', 0);
      this.levels.set('chorus-bright', 0);
      return [sync];
    }

    const messages: LightMessage[] = [];
    const kick = this.isRuleOn('kick-pulse') ? this.evaluateKick(channels, nowMs) : null;
    if (kick) {
      messages.push(kick);
      sync.activeRuleIds.push('kick-pulse');
    }
    const chorus = this.isRuleOn('chorus-bright') ? this.evaluateChorus(channels, nowMs) : null;
    if (chorus) {
      messages.push(chorus);
      sync.activeRuleIds.push('chorus-bright');
    }
    const color = this.isRuleOn('keys-color') ? this.evaluateKeys(channels) : null;
    if (color) {
      messages.push(color);
      sync.activeRuleIds.push('keys-color');
    }
    messages.push(sync);
    return messages;
  }

  private evaluateKick(channels: ChannelAnalysis[], nowMs: number): LightPulseMessage | null {
    const channel = this.pickChannel(channels, KICK_ROLES, KICK_FALLBACK_CHANNEL);
    if (!channel) return null;
    if (channel.bandDb < this.kickThresholdDb()) return null;
    if (!this.canFire('kick-pulse', nowMs, 120)) return null;
    this.lastFire.set('kick-pulse', nowMs);
    return {
      type: 'LIGHT_PULSE',
      ruleId: 'kick-pulse',
      intensity: clampUnit(channel.envelope),
      durationMs: 120,
    };
  }

  private evaluateKeys(channels: ChannelAnalysis[]): LightColorShiftMessage | null {
    const channel = this.pickChannel(channels, KEYS_ROLES, KEYS_FALLBACK_CHANNEL);
    if (!channel) return null;
    if (channel.pitchHz < PITCH_MIN_HZ || channel.pitchHz > PITCH_MAX_HZ) return null;
    if (channel.envelope < this.keysEnvelopeMin()) return null;
    const span = PITCH_MAX_HZ - PITCH_MIN_HZ;
    return {
      type: 'LIGHT_COLOR_SHIFT',
      ruleId: 'keys-color',
      pitchHz: channel.pitchHz,
      normalizedValue: clampUnit((channel.pitchHz - PITCH_MIN_HZ) / span),
    };
  }

  private evaluateChorus(channels: ChannelAnalysis[], nowMs: number): LightPresetTriggerMessage | null {
    const leader = this.pickChannel(channels, LEADER_ROLES, LEADER_FALLBACK_CHANNEL);
    const drums = this.pickChannels(channels, DRUM_ROLES, DRUM_FALLBACK_CHANNELS);
    if (!leader || drums.length === 0) {
      this.chorusHoldStartedAt = null;
      return null;
    }
    // 킥이 쉬는 동안 1번 채널이 조용해져도, 드럼 채널 중 큰 값을 봅니다
    const drumEnergy = Math.max(...drums.map((item) => item.envelope));
    const vocalHigh = leader.envelope >= this.vocalHoldMin();
    const drumsHigh = drumEnergy >= this.drumEnergyMin();
    this.lastLeaderLevel = leader.envelope;

    if (!(vocalHigh && drumsHigh)) {
      this.chorusHoldStartedAt = null;
      return null;
    }
    if (this.chorusHoldStartedAt === null) {
      // 인도자 음량과 드럼이 같이 커진 순간부터 1초를 셉니다
      this.chorusHoldStartedAt = nowMs;
      return null;
    }
    if (nowMs - this.chorusHoldStartedAt < CHORUS_HOLD_MS) return null;
    if (!this.canFire('chorus-bright', nowMs, CHORUS_COOLDOWN_MS)) return null;
    this.lastFire.set('chorus-bright', nowMs);
    this.chorusHoldStartedAt = nowMs;
    return {
      type: 'LIGHT_PRESET_TRIGGER',
      presetName: 'CHORUS_BRIGHT',
      fadeMs: 300,
    };
  }

  /** 프리셋 전환을 포함해, 같은 규칙은 cooldownMs 동안 다시 실행하지 않습니다 */
  private canFire(ruleId: string, nowMs: number, cooldownMs: number): boolean {
    const last = this.lastFire.get(ruleId) ?? Number.NEGATIVE_INFINITY;
    return nowMs - last >= cooldownMs;
  }

  private pickChannel(
    channels: ChannelAnalysis[],
    roles: readonly string[],
    fallbackChannel: number,
  ): ChannelAnalysis | undefined {
    const matched = this.channelsForRoles(roles);
    const channelNumber = matched[0] ?? fallbackChannel;
    return channels.find((item) => item.channel === channelNumber);
  }

  private pickChannels(
    channels: ChannelAnalysis[],
    roles: readonly string[],
    fallbackChannels: number[],
  ): ChannelAnalysis[] {
    const matched = this.channelsForRoles(roles);
    const numbers = matched.length > 0 ? matched : fallbackChannels;
    return channels.filter((item) => numbers.includes(item.channel));
  }

  private channelsForRoles(roles: readonly string[]): number[] {
    return this.channelRoles
      .filter((item) => item.role && roleMatchesAny(item.role, roles))
      .map((item) => item.channel);
  }

  private isRuleOn(ruleId: string): boolean {
    return this.ruleEnabled.get(ruleId) !== false;
  }

  /** 감도 0.5가 기존 기본 기준치와 같게 맞춥니다 */
  private kickThresholdDb(): number {
    const sensitivity = this.sensitivity.get('kick-pulse') ?? DEFAULT_SENSITIVITY;
    return -10 - sensitivity * 60;
  }

  private keysEnvelopeMin(): number {
    const sensitivity = this.sensitivity.get('keys-color') ?? DEFAULT_SENSITIVITY;
    return Math.max(0, (0.5 - sensitivity) * 0.4);
  }

  private vocalHoldMin(): number {
    const sensitivity = this.sensitivity.get('chorus-bright') ?? DEFAULT_SENSITIVITY;
    return VOCAL_HOLD_MIN + (0.5 - sensitivity) * 0.2;
  }

  private drumEnergyMin(): number {
    const sensitivity = this.sensitivity.get('chorus-bright') ?? DEFAULT_SENSITIVITY;
    return DRUM_ENERGY_MIN + (0.5 - sensitivity) * 0.2;
  }

  /** 분석 결과로 화면 LED 값을 채웁니다 */
  private updateLevels(channels: ChannelAnalysis[]): void {
    const kick = this.pickChannel(channels, KICK_ROLES, KICK_FALLBACK_CHANNEL);
    const keys = this.pickChannel(channels, KEYS_ROLES, KEYS_FALLBACK_CHANNEL);
    const leader = this.pickChannel(channels, LEADER_ROLES, LEADER_FALLBACK_CHANNEL);
    const drums = this.pickChannels(channels, DRUM_ROLES, DRUM_FALLBACK_CHANNELS);
    const kickLevel = kick && this.isRuleOn('kick-pulse')
      ? clampUnit((kick.bandDb - this.kickThresholdDb() + 20) / 40)
      : 0;
    const keysLevel = keys && this.isRuleOn('keys-color') && keys.pitchHz >= PITCH_MIN_HZ
      ? clampUnit((keys.pitchHz - PITCH_MIN_HZ) / (PITCH_MAX_HZ - PITCH_MIN_HZ))
      : 0;
    const drumEnergy = drums.length === 0 ? 0 : Math.max(...drums.map((item) => item.envelope));
    const chorusLevel = leader && this.isRuleOn('chorus-bright')
      ? clampUnit(Math.min(leader.envelope / Math.max(this.vocalHoldMin(), 0.01), drumEnergy / Math.max(this.drumEnergyMin(), 0.01)))
      : 0;
    this.levels.set('kick-pulse', kick && kick.bandDb >= this.kickThresholdDb() ? kickLevel : kickLevel * 0.35);
    this.levels.set('keys-color', keysLevel);
    this.levels.set('chorus-bright', chorusLevel);
  }
}

/** 기본 규칙 이름. 시험과 안내서에서 같이 씁니다 */
export const DEFAULT_LIGHT_RULE_IDS = ['kick-pulse', 'keys-color', 'chorus-bright'] as const;
export const CHORUS_PRESET_COOLDOWN_MS = CHORUS_COOLDOWN_MS;
export const CHORUS_PRESET_HOLD_MS = CHORUS_HOLD_MS;
