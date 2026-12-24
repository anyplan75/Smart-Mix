/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 입력 소리를 계속 읽고, 조명 규칙을 판정해 전송기로 넘깁니다.
 * 주파수·음높낮이 계산은 작업 스레드에서 해서, 콘솔 제어가 멈추지 않게 합니다.
 * 연동이 꺼지거나 설교로 바뀌면 자동 신호는 멈추고, 꺼짐 상태만 알립니다.
 */

import type { Worker } from 'node:worker_threads';
import {
  ANALYSIS_FRAME_SIZE,
  analyzeChannel,
  combineStereoWithMeters,
  createAnalysisWorker,
  openAudioStream,
  resolveLightInputMode,
  type AudioChannelStream,
  type ChannelAnalysis,
  type EnvelopeState,
  type LightInputMode,
} from './multitrack-analyzer.js';
import type { LightChannelRole, LightRuleEngine } from './light-rule-engine.js';
import type { LightBridge } from '../server/light-bridge.js';
import { MOCK_AUDIO_DEVICE_ID } from '../simulator/mock-audio.js';
import { channelNumberFromId } from './channel-id.js';
import type { LightMessage } from '@console-ai-hub/shared';

/** 분석 한 칸의 길이와 같게 맞춰, 초당 약 47칸을 봅니다 */
export const LIGHT_LOOP_INTERVAL_MS = 21;

export interface LightSyncLoopOptions {
  rules: LightRuleEngine;
  bridge: LightBridge;
  /** 없으면 가상 오디오 mock-audio를 씁니다. LIGHT_AUDIO_DEVICE로 실제 장치를 고를 수 있습니다 */
  deviceId?: string;
  readRoles?: () => Promise<LightChannelRole[]> | LightChannelRole[];
  readConsoleKind?: () => Promise<string> | string;
  readMeters?: () => Record<string, number>;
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
  private readonly readConsoleKind: (() => Promise<string> | string) | null;
  private readonly readMeters: (() => Record<string, number>) | null;
  private stream: AudioChannelStream | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private readonly envelopes = new Map<number, EnvelopeState>();
  private deviceId = MOCK_AUDIO_DEVICE_ID;
  private worker: Worker | null = null;
  private inputMode: LightInputMode = 'multitrack';

  constructor(options: LightSyncLoopOptions) {
    this.rules = options.rules;
    this.bridge = options.bridge;
    this.preferredDeviceId = options.deviceId?.trim() || readDeviceFromEnv();
    this.readRoles = options.readRoles ?? null;
    this.readConsoleKind = options.readConsoleKind ?? null;
    this.readMeters = options.readMeters ?? null;
  }

  getDeviceId(): string {
    return this.deviceId;
  }

  getInputMode(): LightInputMode {
    return this.inputMode;
  }

  isRunning(): boolean {
    return this.timer !== null;
  }

  async start(): Promise<void> {
    if (this.timer) return;
    this.stream = await openPreferredStream(this.preferredDeviceId);
    this.deviceId = this.stream.deviceId;
    this.ensureWorker();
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
    await this.restartWorker();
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
    await this.stopWorker();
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
      const kind = this.readConsoleKind ? await this.readConsoleKind() : '';
      this.inputMode = resolveLightInputMode(kind, frames.length);
      const analyses = await this.analyzeFrames(frames);
      const messages = this.rules.evaluate(analyses, Date.now());
      const outgoing = pickOutgoing(messages, this.rules.isEnabled(), this.rules.isKillSwitchOn());
      if (outgoing.length === 0) return 0;
      return this.bridge.send(outgoing);
    } finally {
      this.busy = false;
    }
  }

  private async analyzeFrames(frames: Float32Array[]): Promise<ChannelAnalysis[]> {
    const sampleRate = this.stream?.sampleRate ?? 48000;
    const meters = this.readMeters?.() ?? {};
    const pitchChannels = this.rules.getPitchChannels();
    try {
      const worker = this.ensureWorker();
      const result = await postWorker(worker, {
        kind: 'frame',
        channels: frames.map((item) => Array.from(item)),
        sampleRate,
        pitchChannels,
        mode: this.inputMode,
        meters,
      });
      if (result.analyses && result.analyses.length > 0) return result.analyses;
    } catch {
      // 작업 스레드가 실패하면 같은 계산을 여기서 이어서 합니다
    }
    return this.analyzeOnThisThread(frames, sampleRate, meters, pitchChannels);
  }

  private analyzeOnThisThread(
    frames: Float32Array[],
    sampleRate: number,
    meters: Record<string, number>,
    pitchChannels: number[],
  ): ChannelAnalysis[] {
    if (this.inputMode === 'stereo-meters') {
      return combineStereoWithMeters(frames, meters, sampleRate, this.envelopes);
    }
    return frames.map((samples, index) => {
      const channel = index + 1;
      const envelope = this.envelopes.get(channel) ?? { value: 0 };
      this.envelopes.set(channel, envelope);
      const previous = envelope.value;
      const band = channel === 1 ? { lowHz: 60, highHz: 90 } : { lowHz: 80, highHz: 1200 };
      return analyzeChannel(channel, samples, sampleRate, band, envelope, 20, 80, {
        detectPitch: pitchChannels.includes(channel),
        previousEnvelope: previous,
      });
    });
  }

  private ensureWorker(): Worker {
    if (!this.worker) this.worker = createAnalysisWorker();
    return this.worker;
  }

  private async restartWorker(): Promise<void> {
    await this.stopWorker();
    this.ensureWorker();
  }

  private async stopWorker(): Promise<void> {
    const worker = this.worker;
    this.worker = null;
    if (worker) await worker.terminate();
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
  if (type === 'MUSIC_STATE') return 0;
  if (type === 'LIGHT_PRESET_TRIGGER') return 1;
  if (type === 'LIGHT_PULSE') return 2;
  if (type === 'LIGHT_BPM_SYNC') return 3;
  if (type === 'LIGHT_COLOR_SHIFT') return 4;
  return 5;
}

/** 연동이 꺼지면 음악 상태만 보내고, 나머지 자동 신호는 보내지 않습니다 */
function pickOutgoing(messages: LightMessage[], enabled: boolean, killSwitch: boolean): LightMessage[] {
  const filtered = messages.filter((item) => item.type !== 'LIGHT_SYNC_STATE');
  if (!enabled || killSwitch) {
    return filtered.filter((item) => item.type === 'MUSIC_STATE');
  }
  return [...filtered].sort((left, right) => lightSendOrder(left.type) - lightSendOrder(right.type));
}

function postWorker(
  worker: Worker,
  payload: Record<string, unknown>,
): Promise<{ analyses?: ChannelAnalysis[] }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      worker.off('message', onMessage);
      worker.off('error', onError);
      reject(new Error('작업 스레드 응답이 없습니다'));
    }, 250);
    const onMessage = (message: { analyses?: ChannelAnalysis[] }) => {
      clearTimeout(timer);
      worker.off('error', onError);
      resolve(message);
    };
    const onError = (error: Error) => {
      clearTimeout(timer);
      worker.off('message', onMessage);
      reject(error);
    };
    worker.once('message', onMessage);
    worker.once('error', onError);
    worker.postMessage(payload);
  });
}

/** 콘솔 채널 이름 ch01을 조명 규칙이 쓰는 1번으로 바꿉니다 */
export { channelNumberFromId };
