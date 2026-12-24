/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * USB 다중 트랙 소리를 채널별로 분석합니다.
 * 실제 장치 스트림은 아직 열지 않고, 목록 조회와 가상 오디오 분석을 제공합니다.
 * 조명 프로그램으로는 신호를 보내지 않습니다. 규칙이 만들 신호만 계산합니다.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import {
  clampUnit,
  type AudioLightRule,
  type LightMessage,
  type LightSyncStateMessage,
} from '@console-ai-hub/shared';
import { MOCK_AUDIO_DEVICE_ID, MockAudioDevice } from '../simulator/mock-audio.js';

const execFileAsync = promisify(execFile);

export const ANALYSIS_SAMPLE_RATE = 48000;
/** 한 번에 보는 샘플 수. 48kHz에서 약 21ms라 30ms 목표 안에 들어갑니다 */
export const ANALYSIS_FRAME_SIZE = 1024;

export interface AudioDeviceInfo {
  id: string;
  name: string;
  inputChannels: number;
  transport: string;
}

export interface ChannelAnalysis {
  channel: number;
  bandDb: number;
  pitchHz: number;
  envelope: number;
}

export interface EnvelopeState {
  value: number;
}

/**
 * 고른 장치의 채널별 소리 줄입니다.
 * read()를 부를 때마다 채널마다 같은 길이의 샘플을 돌려줍니다.
 */
export interface AudioChannelStream {
  deviceId: string;
  channelCount: number;
  sampleRate: number;
  /** mock이면 가상 소리, unavailable이면 실제 수신이 아직 없음 */
  source: 'mock' | 'unavailable';
  read(frameCount: number): Float32Array[];
  close(): void;
}

/** 분석 작업을 별도 스레드에 맡깁니다. 실제 USB 수신과는 별개입니다 */
export function createAnalysisWorker(): Worker {
  return new Worker(new URL('./analysis-worker.js', import.meta.url));
}

/** 맥의 소리 장치 목록을 읽습니다. 실패해도 빈 목록을 돌려주고 예외를 밖으로 내지 않습니다 */
export async function listAudioDevices(): Promise<AudioDeviceInfo[]> {
  if (process.platform !== 'darwin') return [];
  try {
    const { stdout } = await execFileAsync('system_profiler', ['SPAudioDataType'], {
      timeout: 8000,
      maxBuffer: 2_000_000,
    });
    return parseMacAudioDevices(stdout);
  } catch {
    return [];
  }
}

export function parseMacAudioDevices(text: string): AudioDeviceInfo[] {
  const devices: AudioDeviceInfo[] = [];
  let current: AudioDeviceInfo | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.endsWith(':') && !line.includes('Devices')) {
      if (current && current.inputChannels > 0) devices.push(current);
      current = {
        id: line.slice(0, -1),
        name: line.slice(0, -1),
        inputChannels: 0,
        transport: '',
      };
      continue;
    }
    if (!current) continue;
    if (line.startsWith('Input Channels:')) {
      current.inputChannels = Number(line.slice('Input Channels:'.length).trim()) || 0;
    }
    if (line.startsWith('Transport:')) {
      current.transport = line.slice('Transport:'.length).trim();
    }
  }
  if (current && current.inputChannels > 0) devices.push(current);
  return devices;
}

/**
 * 고른 장치의 채널 스트림을 엽니다.
 * 가상 장치(mock-audio)는 바로 열고, 실제 USB 장치는 목록만 확인합니다.
 * 네이티브 오디오 수신은 아직 연결하지 않아, 실제 장치를 열면 빈 스트림을 돌려주고 예외는 내지 않습니다.
 */
export async function openAudioStream(deviceId: string): Promise<AudioChannelStream> {
  if (deviceId === MOCK_AUDIO_DEVICE_ID) {
    const device = new MockAudioDevice();
    return {
      deviceId,
      channelCount: device.channelCount,
      sampleRate: device.sampleRate,
      source: 'mock',
      read: (frameCount) => device.read(frameCount),
      close: () => device.reset(),
    };
  }
  const devices = await listAudioDevices();
  const found = devices.find((item) => item.id === deviceId);
  return {
    deviceId,
    channelCount: found?.inputChannels ?? 0,
    sampleRate: ANALYSIS_SAMPLE_RATE,
    source: 'unavailable',
    read: () => [],
    close: () => undefined,
  };
}

/** 지정 구간 에너지(dB). 창을 씌운 뒤 FFT로 해당 칸만 더합니다 */
export function bandEnergyDb(
  samples: Float32Array,
  sampleRate: number,
  lowHz: number,
  highHz: number,
): number {
  const spectrum = magnitudeSpectrum(samples);
  const binHz = sampleRate / samples.length;
  let energy = 0;
  for (let bin = 1; bin < spectrum.length; bin += 1) {
    const hz = bin * binHz;
    // 칸이 넓어도 요청한 구간과 겹치면 그 칸의 에너지를 넣습니다
    const binLow = hz - binHz / 2;
    const binHigh = hz + binHz / 2;
    if (binHigh < lowHz || binLow > highHz) continue;
    const mag = spectrum[bin] ?? 0;
    energy += mag * mag;
  }
  return 10 * Math.log10(energy + 1e-12);
}

/** YIN 방식으로 기본 주파수(Hz)를 찾습니다. 못 찾으면 0 */
export function detectPitchHz(samples: Float32Array, sampleRate: number): number {
  const size = samples.length;
  const maxLag = Math.min(Math.floor(sampleRate / 70), Math.floor(size / 2));
  const minLag = Math.max(2, Math.floor(sampleRate / 1000));
  const diff = new Float64Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag += 1) {
    let sum = 0;
    for (let i = 0; i < size - lag; i += 1) {
      const delta = (samples[i] ?? 0) - (samples[i + lag] ?? 0);
      sum += delta * delta;
    }
    diff[lag] = sum;
  }
  const cmnd = new Float64Array(maxLag + 1);
  cmnd[0] = 1;
  let running = 0;
  for (let lag = 1; lag <= maxLag; lag += 1) {
    running += diff[lag] ?? 0;
    cmnd[lag] = running === 0 ? 1 : ((diff[lag] ?? 0) * lag) / running;
  }
  const threshold = 0.15;
  let chosen = 0;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    if ((cmnd[lag] ?? 1) >= threshold) continue;
    while (lag + 1 <= maxLag && (cmnd[lag + 1] ?? 1) < (cmnd[lag] ?? 1)) lag += 1;
    chosen = lag;
    break;
  }
  if (chosen === 0) return 0;
  return sampleRate / chosen;
}

/**
 * 목표 신호를 attackMs/releaseMs로 천천히 따라갑니다.
 * 결과는 0.0~1.0입니다.
 */
export function followEnvelope(
  state: EnvelopeState,
  target: number,
  dtMs: number,
  attackMs: number,
  releaseMs: number,
): number {
  const goal = clampUnit(target);
  const tau = goal > state.value ? Math.max(1, attackMs) : Math.max(1, releaseMs);
  const alpha = 1 - Math.exp(-Math.max(0, dtMs) / tau);
  state.value = clampUnit(state.value + (goal - state.value) * alpha);
  return state.value;
}

export function analyzeChannel(
  channel: number,
  samples: Float32Array,
  sampleRate: number,
  band: { lowHz: number; highHz: number },
  envelope: EnvelopeState,
  attackMs: number,
  releaseMs: number,
): ChannelAnalysis {
  const bandDb = bandEnergyDb(samples, sampleRate, band.lowHz, band.highHz);
  const pitchHz = detectPitchHz(samples, sampleRate);
  const peak = peakLevel(samples);
  const dtMs = (samples.length / sampleRate) * 1000;
  const level = followEnvelope(envelope, peak, dtMs, attackMs, releaseMs);
  return { channel, bandDb, pitchHz, envelope: level };
}

/**
 * 분석 결과로 조명 신호를 계산합니다.
 * 계산만 하고, 조명 프로그램으로는 보내지 않습니다.
 */
export class LightRuleEvaluator {
  private readonly lastFire = new Map<string, number>();

  evaluate(
    rules: AudioLightRule[],
    channels: ChannelAnalysis[],
    nowMs: number,
    enabled: boolean,
  ): LightMessage[] {
    const messages: LightMessage[] = [];
    const active: string[] = [];
    if (enabled) {
      for (const rule of rules) {
        const matched = matchRule(rule, channels);
        if (!matched) continue;
        const last = this.lastFire.get(rule.id) ?? Number.NEGATIVE_INFINITY;
        if (nowMs - last < rule.cooldownMs) continue;
        this.lastFire.set(rule.id, nowMs);
        active.push(rule.id);
        messages.push(messageFor(rule, matched));
      }
    }
    const sync: LightSyncStateMessage = {
      type: 'LIGHT_SYNC_STATE',
      enabled,
      activeRuleIds: active,
    };
    messages.push(sync);
    return messages;
  }
}

function matchRule(rule: AudioLightRule, channels: ChannelAnalysis[]): ChannelAnalysis | null {
  const condition = rule.condition;
  if (condition.kind === 'COMPOSITE') {
    const parts = condition.conditions.map((item) => matchOne(item, channels));
    if (parts.some((item) => item === null)) return null;
    return parts[0] ?? null;
  }
  return matchOne(condition, channels);
}

function matchOne(
  condition: AudioLightRule['condition'],
  channels: ChannelAnalysis[],
): ChannelAnalysis | null {
  if (condition.kind === 'COMPOSITE') return null;
  const channel = channels.find((item) => item.channel === condition.channel);
  if (!channel) return null;
  if (condition.kind === 'FREQ_BAND') {
    return channel.bandDb >= condition.thresholdDb ? channel : null;
  }
  if (channel.pitchHz < condition.minHz || channel.pitchHz > condition.maxHz) return null;
  return channel;
}

function messageFor(rule: AudioLightRule, channel: ChannelAnalysis): LightMessage {
  if (rule.output === 'LIGHT_COLOR_SHIFT') {
    const span = 400;
    return {
      type: 'LIGHT_COLOR_SHIFT',
      ruleId: rule.id,
      pitchHz: channel.pitchHz,
      normalizedValue: clampUnit((channel.pitchHz - 200) / span),
    };
  }
  if (rule.output === 'LIGHT_PRESET_TRIGGER') {
    return {
      type: 'LIGHT_PRESET_TRIGGER',
      presetName: rule.presetName ?? 'default',
      fadeMs: rule.fadeMs ?? 300,
    };
  }
  return {
    type: 'LIGHT_PULSE',
    ruleId: rule.id,
    intensity: clampUnit(channel.envelope),
    durationMs: rule.durationMs ?? 120,
  };
}

function peakLevel(samples: Float32Array): number {
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  return clampUnit(peak);
}

function magnitudeSpectrum(samples: Float32Array): Float32Array {
  const n = samples.length;
  const real = new Float64Array(n);
  const imag = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const window = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    real[i] = (samples[i] ?? 0) * window;
  }
  fft(real, imag);
  const half = Math.floor(n / 2);
  const mag = new Float32Array(half);
  for (let i = 0; i < half; i += 1) {
    mag[i] = Math.hypot(real[i] ?? 0, imag[i] ?? 0) / n;
  }
  return mag;
}

/** 길이가 2의 거듭제곱인 실수 FFT */
function fft(real: Float64Array, imag: Float64Array): void {
  const n = real.length;
  let j = 0;
  for (let i = 1; i < n; i += 1) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = real[i] ?? 0;
      const ti = imag[i] ?? 0;
      real[i] = real[j] ?? 0;
      imag[i] = imag[j] ?? 0;
      real[j] = tr;
      imag[j] = ti;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = (-2 * Math.PI) / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k += 1) {
        const angle = step * k;
        const wr = Math.cos(angle);
        const wi = Math.sin(angle);
        const even = start + k;
        const odd = even + half;
        const tr = wr * (real[odd] ?? 0) - wi * (imag[odd] ?? 0);
        const ti = wr * (imag[odd] ?? 0) + wi * (real[odd] ?? 0);
        real[odd] = (real[even] ?? 0) - tr;
        imag[odd] = (imag[even] ?? 0) - ti;
        real[even] = (real[even] ?? 0) + tr;
        imag[even] = (imag[even] ?? 0) + ti;
      }
    }
  }
}
