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

const KICK_ROLES = ['kick', '킥', 'drums', '드럼'] as const;
const KEYS_ROLES = ['keys', '건반', 'keyboard', 'piano'] as const;
const LEADER_ROLES = ['worship_leader', '인도자', '인도', 'host'] as const;
const DRUM_ROLES = ['drums', '드럼', 'kick', '킥'] as const;

const KICK_FALLBACK_CHANNEL = 1;
const KEYS_FALLBACK_CHANNEL = 5;
const LEADER_FALLBACK_CHANNEL = 2;
const DRUM_FALLBACK_CHANNELS = [1, 3];

const KICK_THRESHOLD_DB = -40;
const DRUM_ENERGY_MIN = 0.28;
const VOCAL_RISE_MIN = 0.08;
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
    if (!this.enabled || this.killSwitch) {
      return [sync];
    }

    const messages: LightMessage[] = [];
    const kick = this.evaluateKick(channels, nowMs);
    if (kick) {
      messages.push(kick);
      sync.activeRuleIds.push('kick-pulse');
    }
    const color = this.evaluateKeys(channels);
    if (color) {
      messages.push(color);
      sync.activeRuleIds.push('keys-color');
    }
    const chorus = this.evaluateChorus(channels, nowMs);
    if (chorus) {
      messages.push(chorus);
      sync.activeRuleIds.push('chorus-bright');
    }
    messages.push(sync);
    return messages;
  }

  private evaluateKick(channels: ChannelAnalysis[], nowMs: number): LightPulseMessage | null {
    const channel = this.pickChannel(channels, KICK_ROLES, KICK_FALLBACK_CHANNEL);
    if (!channel) return null;
    if (channel.bandDb < KICK_THRESHOLD_DB) return null;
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
    const drumEnergy = drums.reduce((sum, item) => sum + item.envelope, 0) / drums.length;
    const vocalRise = leader.envelope >= this.lastLeaderLevel + VOCAL_RISE_MIN;
    const vocalHigh = leader.envelope >= VOCAL_HOLD_MIN;
    const drumsHigh = drumEnergy >= DRUM_ENERGY_MIN;
    this.lastLeaderLevel = leader.envelope;

    if (!(vocalHigh && drumsHigh)) {
      this.chorusHoldStartedAt = null;
      return null;
    }
    if (this.chorusHoldStartedAt === null) {
      // 처음에는 인도자 음량이 올라갈 때만 후렴 대기를 시작합니다
      if (!vocalRise) return null;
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
}

/** 기본 규칙 이름. 시험과 안내서에서 같이 씁니다 */
export const DEFAULT_LIGHT_RULE_IDS = ['kick-pulse', 'keys-color', 'chorus-bright'] as const;
export const CHORUS_PRESET_COOLDOWN_MS = CHORUS_COOLDOWN_MS;
export const CHORUS_PRESET_HOLD_MS = CHORUS_HOLD_MS;
