/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 입력 소리를 계속 읽고, 조명 규칙을 판정해 전송기로 넘깁니다.
 * 연동이 꺼지거나 killSwitch가 켜지면 그 즉시 보내지 않습니다.
 */

import {
  ANALYSIS_FRAME_SIZE,
  analyzeChannel,
  openAudioStream,
  type AudioChannelStream,
  type ChannelAnalysis,
  type EnvelopeState,
} from './multitrack-analyzer.js';
import type { LightChannelRole, LightRuleEngine } from './light-rule-engine.js';
import type { LightBridge } from '../server/light-bridge.js';
import { MOCK_AUDIO_DEVICE_ID } from '../simulator/mock-audio.js';

/** 분석 한 칸의 길이와 같게 맞춰, 초당 약 47칸을 봅니다 */
export const LIGHT_LOOP_INTERVAL_MS = 21;

export interface LightSyncLoopOptions {
  rules: LightRuleEngine;
  bridge: LightBridge;
  /** 없으면 가상 오디오 mock-audio를 씁니다. LIGHT_AUDIO_DEVICE로 실제 장치를 고를 수 있습니다 */
  deviceId?: string;
  readRoles?: () => Promise<LightChannelRole[]> | LightChannelRole[];
}

/**
 * 현장 엔진이 켜져 있는 동안 소리를 계속 분석합니다.
 * 실제 장치를 열지 못하면 가상 오디오로 바꿉니다.
 */
export class LightSyncLoop {
  private readonly rules: LightRuleEngine;
  private readonly bridge: LightBridge;
  private preferredDeviceId: string;
  private readonly readRoles: (() => Promise<LightChannelRole[]> | LightChannelRole[]) | null;
  private stream: AudioChannelStream | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private readonly envelopes = new Map<number, EnvelopeState>();
  private deviceId = MOCK_AUDIO_DEVICE_ID;

  constructor(options: LightSyncLoopOptions) {
    this.rules = options.rules;
    this.bridge = options.bridge;
    this.preferredDeviceId = options.deviceId?.trim() || readDeviceFromEnv();
    this.readRoles = options.readRoles ?? null;
  }

  getDeviceId(): string {
    return this.deviceId;
  }

  isRunning(): boolean {
    return this.timer !== null;
  }

  async start(): Promise<void> {
    if (this.timer) return;
    this.stream = await openPreferredStream(this.preferredDeviceId);
    this.deviceId = this.stream.deviceId;
    // 첫 칸은 바로 읽어, 킥이 들어오자마자 판정할 수 있게 합니다
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, LIGHT_LOOP_INTERVAL_MS);
  }

  /** 입력 장치를 바꿉니다. 루프가 켜져 있으면 새 장치를 바로 엽니다 */
  async setDevice(deviceId: string): Promise<string> {
    const next = deviceId.trim() || MOCK_AUDIO_DEVICE_ID;
    this.preferredDeviceId = next;
    if (!this.timer) return this.deviceId;
    this.stream?.close();
    this.stream = await openPreferredStream(next);
    this.deviceId = this.stream.deviceId;
    this.envelopes.clear();
    return this.deviceId;
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.stream?.close();
    this.stream = null;
    this.busy = false;
  }

  /** 한 칸을 읽고 규칙을 적용합니다. 시험에서도 직접 부를 수 있습니다 */
  async tick(): Promise<number> {
    if (this.busy || !this.stream) return 0;
    this.busy = true;
    try {
      if (this.readRoles) {
        this.rules.setChannelRoles(await this.readRoles());
      }
      if (this.stream.source === 'usb') {
        await this.stream.waitForFrames(ANALYSIS_FRAME_SIZE, 40);
      }
      const frames = this.stream.read(ANALYSIS_FRAME_SIZE);
      if (frames.length === 0) return 0;
      const analyses = frames.map((samples, index) => this.analyze(index + 1, samples));
      const messages = this.rules.evaluate(analyses, Date.now());
      // 상태 알림은 빼고, 프리셋·펄스를 색상보다 먼저 보내 초당 30회 제한에 덜 밀리게 합니다
      const outgoing = messages
        .filter((item) => item.type !== 'LIGHT_SYNC_STATE')
        .sort((left, right) => lightSendOrder(left.type) - lightSendOrder(right.type));
      if (!this.rules.isEnabled() || this.rules.isKillSwitchOn()) return 0;
      if (!this.bridge.isEnabled() || this.bridge.isKillSwitchOn()) return 0;
      return this.bridge.send(outgoing);
    } finally {
      this.busy = false;
    }
  }

  private analyze(channel: number, samples: Float32Array): ChannelAnalysis {
    const envelope = this.envelopes.get(channel) ?? { value: 0 };
    this.envelopes.set(channel, envelope);
    const band = channel === 1 ? { lowHz: 60, highHz: 90 } : { lowHz: 80, highHz: 1200 };
    return analyzeChannel(channel, samples, this.stream?.sampleRate ?? 48000, band, envelope, 20, 80);
  }
}

export function readDeviceFromEnv(): string {
  const raw = process.env.LIGHT_AUDIO_DEVICE?.trim();
  return raw || MOCK_AUDIO_DEVICE_ID;
}

async function openPreferredStream(deviceId: string): Promise<AudioChannelStream> {
  try {
    const stream = await openAudioStream(deviceId);
    if (stream.source !== 'unavailable') return stream;
  } catch {
    // 실제 장치를 못 열면 아래에서 가상 오디오로 바꿉니다
  }
  if (deviceId !== MOCK_AUDIO_DEVICE_ID) {
    return openAudioStream(MOCK_AUDIO_DEVICE_ID);
  }
  return openAudioStream(MOCK_AUDIO_DEVICE_ID);
}

function lightSendOrder(type: string): number {
  if (type === 'LIGHT_PRESET_TRIGGER') return 0;
  if (type === 'LIGHT_PULSE') return 1;
  if (type === 'LIGHT_COLOR_SHIFT') return 2;
  return 3;
}

/** 콘솔 채널 이름 ch01을 조명 규칙이 쓰는 1번으로 바꿉니다 */
export function channelNumberFromId(channelId: string): number {
  const digits = channelId.replace(/\D+/g, '');
  const value = Number(digits);
  return Number.isInteger(value) && value > 0 ? value : 0;
}
