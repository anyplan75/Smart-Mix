/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 분석한 소리를 조명 규칙으로 판정합니다.
 * 찬양 중 멘트면 TALK_CALM, 설교·영상이면 OFF를 알립니다.
 * 실제 조명 프로그램으로 보내는 일은 light-bridge가 합니다.
 */

import {
  clampUnit,
  type LightBpmSyncMessage,
  type LightColorShiftMessage,
  type LightMessage,
  type LightPresetTriggerMessage,
  type LightPulseMessage,
  type MusicPlayState,
  type MusicStateMessage,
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
const KEYS_ROLES = ['keys', '건반', 'keyboard', 'piano', 'guitar', '기타'] as const;
const LEADER_ROLES = ['worship_leader', '인도자', '인도', 'host', '보컬', 'vocal'] as const;
const DRUM_ROLES = ['drums', '드럼', 'kick', '킥'] as const;
const BASS_ROLES = ['bass', '베이스'] as const;
const INSTRUMENT_ROLES = ['drums', '드럼', 'kick', '킥', 'keys', '건반', 'guitar', '기타', 'bass', '베이스'] as const;

const KICK_FALLBACK_CHANNEL = 1;
const KEYS_FALLBACK_CHANNEL = 5;
const LEADER_FALLBACK_CHANNEL = 2;
const DRUM_FALLBACK_CHANNELS = [1, 3];
const BASS_FALLBACK_CHANNEL = 4;

const DRUM_ENERGY_MIN = 0.28;
const VOCAL_HOLD_MIN = 0.35;
const TALK_INSTRUMENT_MAX = 0.16;
const TALK_HOLD_MS = 2000;
const CHORUS_HOLD_MS = 1000;
const CHORUS_COOLDOWN_MS = 4000;
const HISTORY_MS = 15000;
const BPM_MIN = 60;
const BPM_MAX = 180;

interface HistoryPoint {
  at: number;
  value: number;
}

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
  private talkStartedAt: number | null = null;
  private musicState: MusicPlayState = 'OFF';
  private musicReason = '연동이 꺼져 있습니다';
  private bpm = 0;
  private beatPhase = 0;
  private isDownbeat = false;
  private lastOnsetAt = 0;
  private beatCount = 0;
  private readonly onsetGaps: number[] = [];
  private lastBeatAt = 0;
  private readonly kickHistory: HistoryPoint[] = [];
  private centroidSmooth = 0;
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
    if (!enabled) {
      this.chorusHoldStartedAt = null;
      this.talkStartedAt = null;
      this.setMusicState('OFF', '설교·영상 또는 연동 꺼짐');
      return;
    }
    this.setMusicState('PLAYING', '연동이 켜짐');
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** 켜면 즉시 모든 조명 자동 신호를 멈춥니다 */
  setKillSwitch(on: boolean): void {
    this.killSwitch = on;
    if (on) {
      this.chorusHoldStartedAt = null;
      this.talkStartedAt = null;
      this.setMusicState('OFF', '비상 정지');
    }
  }

  isKillSwitchOn(): boolean {
    return this.killSwitch;
  }

  getMusicState(): MusicPlayState {
    return this.musicState;
  }

  getMusicReason(): string {
    return this.musicReason;
  }

  getBpm(): number {
    return this.bpm;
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
    this.updateLevels(channels);
    this.updateBpm(channels, nowMs);
    if (!this.enabled || this.killSwitch) {
      this.levels.set('kick-pulse', 0);
      this.levels.set('keys-color', 0);
      this.levels.set('chorus-bright', 0);
      const off = this.takeMusicStateMessage();
      return off ? [off] : [];
    }

    this.updateTalkState(channels, nowMs);
    const messages: LightMessage[] = [];
    const stateMessage = this.takeMusicStateMessage();
    if (stateMessage) messages.push(stateMessage);

    const kick = this.isRuleOn('kick-pulse') ? this.evaluateKick(channels, nowMs) : null;
    if (kick) messages.push(kick);
    const chorus = this.isRuleOn('chorus-bright') ? this.evaluateChorus(channels, nowMs) : null;
    if (chorus) messages.push(chorus);
    const color = this.isRuleOn('keys-color') ? this.evaluateKeys(channels) : null;
    if (color) messages.push(color);
    const bass = this.evaluateBass(channels);
    if (bass) messages.push(bass);
    const bpm = this.evaluateBpm(nowMs);
    if (bpm) messages.push(bpm);
    return messages;
  }

  private evaluateKick(channels: ChannelAnalysis[], nowMs: number): LightPulseMessage | null {
    const channel = this.pickChannel(channels, KICK_ROLES, KICK_FALLBACK_CHANNEL);
    if (!channel) return null;
    this.pushHistory(this.kickHistory, nowMs, channel.bandDb);
    if (!this.isRelativePeak(channel, nowMs)) return null;
    if (!this.canFire('kick-pulse', nowMs, 120)) return null;
    this.lastFire.set('kick-pulse', nowMs);
    return {
      type: 'LIGHT_PULSE',
      targetGroup: 'LOW_HIT',
      intensity: clampUnit(channel.envelope),
      durationMs: 120,
    };
  }

  private evaluateKeys(channels: ChannelAnalysis[]): LightColorShiftMessage | null {
    const channel = this.pickChannel(channels, KEYS_ROLES, KEYS_FALLBACK_CHANNEL);
    if (!channel) return null;
    if (channel.envelope < this.keysEnvelopeMin()) return null;
    if (channel.centroidHz <= 0) return null;
    const sensitivity = this.sensitivity.get('keys-color') ?? DEFAULT_SENSITIVITY;
    const follow = 0.25 + sensitivity * 0.5;
    this.centroidSmooth = this.centroidSmooth + (channel.centroidNorm - this.centroidSmooth) * follow;
    return {
      type: 'LIGHT_COLOR_SHIFT',
      source: 'KEYS_CENTROID',
      normalizedValue: clampUnit(this.centroidSmooth),
    };
  }

  private evaluateBass(channels: ChannelAnalysis[]): LightColorShiftMessage | null {
    const bassChannels = this.getPitchChannels();
    const channel = channels.find((item) => item.channel === (bassChannels[0] ?? BASS_FALLBACK_CHANNEL));
    if (!channel || channel.pitchHz < 40 || channel.pitchHz > 400) return null;
    return {
      type: 'LIGHT_COLOR_SHIFT',
      source: 'BASS_PITCH',
      normalizedValue: clampUnit((channel.pitchHz - 40) / 360),
    };
  }

  private evaluateChorus(channels: ChannelAnalysis[], nowMs: number): LightPresetTriggerMessage | null {
    const leader = this.pickChannel(channels, LEADER_ROLES, LEADER_FALLBACK_CHANNEL);
    const drums = this.pickChannels(channels, DRUM_ROLES, DRUM_FALLBACK_CHANNELS);
    if (!leader || drums.length === 0) {
      this.chorusHoldStartedAt = null;
      return null;
    }
    const drumEnergy = Math.max(...drums.map((item) => item.envelope));
    const vocalHigh = leader.envelope >= this.vocalHoldMin();
    const drumsHigh = drumEnergy >= this.drumEnergyMin();
    if (!(vocalHigh && drumsHigh)) {
      this.chorusHoldStartedAt = null;
      return null;
    }
    if (this.chorusHoldStartedAt === null) {
      this.chorusHoldStartedAt = nowMs;
      return null;
    }
    if (nowMs - this.chorusHoldStartedAt < CHORUS_HOLD_MS) return null;
    if (!this.canFire('chorus-bright', nowMs, CHORUS_COOLDOWN_MS)) return null;
    this.lastFire.set('chorus-bright', nowMs);
    this.chorusHoldStartedAt = nowMs;
    return {
      type: 'LIGHT_PRESET_TRIGGER',
      mood: 'CHORUS_BRIGHT',
      fadeMs: 300,
    };
  }

  private evaluateBpm(nowMs: number): LightBpmSyncMessage | null {
    if (this.bpm <= 0) return null;
    if (!this.canFire('bpm-sync', nowMs, 80)) return null;
    this.lastFire.set('bpm-sync', nowMs);
    return {
      type: 'LIGHT_BPM_SYNC',
      bpm: this.bpm,
      beatPhase: this.beatPhase,
      isDownbeat: this.isDownbeat,
    };
  }

  /** 최근 15초 평균보다 갑자기 커지면 상대 피크로 봅니다 */
  private isRelativePeak(channel: ChannelAnalysis, nowMs: number): boolean {
    const average = this.historyAverage(this.kickHistory, nowMs);
    const sensitivity = this.sensitivity.get('kick-pulse') ?? DEFAULT_SENSITIVITY;
    const riseDb = 8 - sensitivity * 6;
    const floorDb = this.kickThresholdDb();
    if (channel.bandDb < floorDb) return false;
    if (this.kickHistory.length < 4) return channel.bandDb >= floorDb;
    return channel.bandDb >= average + riseDb || channel.onset;
  }

  private updateTalkState(channels: ChannelAnalysis[], nowMs: number): void {
    const leader = this.pickChannel(channels, LEADER_ROLES, LEADER_FALLBACK_CHANNEL);
    const instruments = this.pickChannels(channels, INSTRUMENT_ROLES, [1, 3, 5]);
    const instrumentEnergy =
      instruments.length === 0 ? 0 : Math.max(...instruments.map((item) => item.envelope));
    const vocalAlive = (leader?.envelope ?? 0) >= 0.18;
    const instrumentsQuiet = instrumentEnergy < TALK_INSTRUMENT_MAX;
    if (vocalAlive && instrumentsQuiet) {
      if (this.talkStartedAt === null) this.talkStartedAt = nowMs;
      if (nowMs - this.talkStartedAt >= TALK_HOLD_MS) {
        this.setMusicState('TALK_CALM', '악기 없이 목소리만 이어짐');
      }
      return;
    }
    this.talkStartedAt = null;
    if (instrumentEnergy >= TALK_INSTRUMENT_MAX) {
      this.setMusicState('PLAYING', '악기 에너지가 다시 올라옴');
    } else if (this.musicState === 'OFF') {
      this.setMusicState('PLAYING', '연동이 켜짐');
    }
  }

  private updateBpm(channels: ChannelAnalysis[], nowMs: number): void {
    const kick = this.pickChannel(channels, KICK_ROLES, KICK_FALLBACK_CHANNEL);
    if (kick && (kick.onset || kick.bandDb >= this.kickThresholdDb())) {
      if (this.lastOnsetAt > 0) {
        const gap = nowMs - this.lastOnsetAt;
        if (gap >= 60000 / BPM_MAX && gap <= 60000 / BPM_MIN) {
          this.onsetGaps.push(gap);
          if (this.onsetGaps.length > 8) this.onsetGaps.shift();
          const sorted = [...this.onsetGaps].sort((a, b) => a - b);
          const median = sorted[Math.floor(sorted.length / 2)] ?? gap;
          this.bpm = Math.round(60000 / median);
        }
      }
      if (nowMs - this.lastOnsetAt >= 120) {
        this.lastOnsetAt = nowMs;
        this.lastBeatAt = nowMs;
        this.beatCount += 1;
        this.isDownbeat = this.beatCount % 4 === 1;
      }
    }
    if (this.bpm > 0 && this.lastBeatAt > 0) {
      const period = 60000 / this.bpm;
      this.beatPhase = clampUnit(((nowMs - this.lastBeatAt) % period) / period);
    }
  }

  private setMusicState(state: MusicPlayState, reason: string): void {
    if (this.musicState === state && this.musicReason === reason) return;
    this.musicState = state;
    this.musicReason = reason;
    this.pendingMusicState = true;
  }

  private pendingMusicState = true;

  private takeMusicStateMessage(): MusicStateMessage | null {
    if (!this.pendingMusicState) return null;
    this.pendingMusicState = false;
    return {
      type: 'MUSIC_STATE',
      state: this.musicState,
      reason: this.musicReason,
    };
  }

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

  /** 음높낮이를 볼 단선율 채널. 역할이 없으면 4번을 베이스로 봅니다 */
  getPitchChannels(): number[] {
    const matched = this.channelsForRoles(BASS_ROLES);
    return matched.length > 0 ? matched : [BASS_FALLBACK_CHANNEL];
  }

  private isRuleOn(ruleId: string): boolean {
    return this.ruleEnabled.get(ruleId) !== false;
  }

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

  private updateLevels(channels: ChannelAnalysis[]): void {
    const kick = this.pickChannel(channels, KICK_ROLES, KICK_FALLBACK_CHANNEL);
    const keys = this.pickChannel(channels, KEYS_ROLES, KEYS_FALLBACK_CHANNEL);
    const leader = this.pickChannel(channels, LEADER_ROLES, LEADER_FALLBACK_CHANNEL);
    const drums = this.pickChannels(channels, DRUM_ROLES, DRUM_FALLBACK_CHANNELS);
    const kickLevel = kick && this.isRuleOn('kick-pulse')
      ? clampUnit((kick.bandDb - this.kickThresholdDb() + 20) / 40)
      : 0;
    const keysLevel = keys && this.isRuleOn('keys-color') ? clampUnit(keys.centroidNorm) : 0;
    const drumEnergy = drums.length === 0 ? 0 : Math.max(...drums.map((item) => item.envelope));
    const chorusLevel = leader && this.isRuleOn('chorus-bright')
      ? clampUnit(Math.min(leader.envelope / Math.max(this.vocalHoldMin(), 0.01), drumEnergy / Math.max(this.drumEnergyMin(), 0.01)))
      : 0;
    this.levels.set('kick-pulse', kick && kick.bandDb >= this.kickThresholdDb() ? kickLevel : kickLevel * 0.35);
    this.levels.set('keys-color', keysLevel);
    this.levels.set('chorus-bright', chorusLevel);
  }

  private pushHistory(list: HistoryPoint[], nowMs: number, value: number): void {
    list.push({ at: nowMs, value });
    while (list.length > 0 && nowMs - (list[0]?.at ?? nowMs) > HISTORY_MS) list.shift();
  }

  private historyAverage(list: HistoryPoint[], nowMs: number): number {
    const recent = list.filter((item) => nowMs - item.at <= HISTORY_MS);
    if (recent.length === 0) return -80;
    return recent.reduce((sum, item) => sum + item.value, 0) / recent.length;
  }
}

/** 기본 규칙 이름. 시험과 안내서에서 같이 씁니다 */
export const DEFAULT_LIGHT_RULE_IDS = ['kick-pulse', 'keys-color', 'chorus-bright'] as const;
export const CHORUS_PRESET_COOLDOWN_MS = CHORUS_COOLDOWN_MS;
export const CHORUS_PRESET_HOLD_MS = CHORUS_HOLD_MS;
export const TALK_CALM_HOLD_MS = TALK_HOLD_MS;
