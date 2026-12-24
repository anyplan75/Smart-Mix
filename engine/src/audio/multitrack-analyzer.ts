/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * USB 다중 트랙 소리를 채널별로 분석합니다.
 * 실제 입력 장치는 채널별 샘플을 받고, 가상 장치는 mock-audio로 시험합니다.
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
import { channelNumberFromId } from './channel-id.js';
import {
  USB_CAPTURE_SAMPLE_RATE,
  UsbCaptureSession,
  listNativeInputDevices,
  listWindowsInputDevices,
  type NativeInputDevice,
} from './usb-capture.js';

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
  /** 스펙트럼 무게중심(Hz). 건반·기타 색에 씁니다 */
  centroidHz: number;
  /** 무게중심을 0~1로 옮긴 값 */
  centroidNorm: number;
  /** 이번 칸에서 타격이 시작됐는지 */
  onset: boolean;
}

/** 콘솔 기종에 따라 개별 채널인지, 메인 2채널+미터인지 고릅니다 */
export type LightInputMode = 'multitrack' | 'stereo-meters';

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
  /** mock이면 가상 소리, usb이면 실제 입력, unavailable이면 장치를 열지 못함 */
  source: 'mock' | 'usb' | 'unavailable';
  /** 실제 장치에서 지금까지 받은 샘플 수. 가상 장치는 읽은 만큼입니다 */
  receivedFrames: number;
  waitForFrames(frameCount: number, timeoutMs?: number): Promise<boolean>;
  read(frameCount: number): Float32Array[];
  close(): void;
}

/** 분석 작업을 별도 스레드에 맡깁니다. 실제 USB 수신과는 별개입니다 */
export function createAnalysisWorker(): Worker {
  return new Worker(new URL('./analysis-worker.js', import.meta.url));
}

/**
 * 입력 장치 목록을 읽습니다.
 * 맥과 윈도우 모두 네이티브 목록을 먼저 보고, 실패하면 운영체제 명령으로 다시 찾습니다.
 * 실패해도 빈 목록을 돌려주고 예외를 밖으로 내지 않습니다.
 */
export async function listAudioDevices(): Promise<AudioDeviceInfo[]> {
  // 맥 앱 샌드박스에서는 네이티브 장치 조회가 멈출 수 있어, 앱 안 엔진은 시스템 목록을 먼저 봅니다.
  const native = process.env.SMART_MIX_DATA ? null : listNativeInputDevices();
  if (native && native.length > 0) {
    const transports = process.platform === 'darwin' ? await readMacTransports() : new Map<string, string>();
    return native.map((item) => ({
      id: item.id,
      name: item.name,
      inputChannels: item.inputChannels,
      transport: transports.get(item.name) ?? nativeTransportName(),
    }));
  }
  if (process.platform === 'darwin') {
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
  if (process.platform === 'win32') {
    const windows = await listWindowsInputDevices();
    return windows.map((item) => ({
      id: item.id,
      name: item.name,
      inputChannels: item.inputChannels,
      transport: 'Windows',
    }));
  }
  return [];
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
 * 가상 장치(mock-audio)는 바로 열고, 실제 입력 장치는 채널별 샘플을 받습니다.
 * 없는 장치는 예외 없이 unavailable을 돌려줍니다.
 * 목록에 있는 실제 장치를 열었는데 샘플이 오지 않으면 예외를 냅니다. 빈 스트림으로 성공 처리하지 않습니다.
 */
export async function openAudioStream(deviceId: string): Promise<AudioChannelStream> {
  if (deviceId === MOCK_AUDIO_DEVICE_ID) {
    const device = new MockAudioDevice();
    return {
      deviceId,
      channelCount: device.channelCount,
      sampleRate: device.sampleRate,
      source: 'mock',
      get receivedFrames() {
        return device.position;
      },
      waitForFrames: async () => true,
      read: (frameCount) => device.read(frameCount),
      close: () => device.reset(),
    };
  }
  const native = listNativeInputDevices() ?? [];
  const foundNative = findNativeDevice(native, deviceId);
  if (!foundNative) {
    const devices = await listAudioDevices();
    const found = devices.find((item) => item.id === deviceId || item.name === deviceId);
    if (!found) return unavailableStream(deviceId, 0);
    // 목록에는 있으나 네이티브 수신을 열 수 없으면, 빈 스트림으로 성공 처리하지 않습니다
    throw new Error(`실제 입력 장치 '${found.name}'의 소리 수신을 열 수 없습니다`);
  }
  const session = new UsbCaptureSession(foundNative.id, foundNative.inputChannels, USB_CAPTURE_SAMPLE_RATE);
  await session.start(foundNative);
  return {
    deviceId: foundNative.id,
    channelCount: session.channelCount,
    sampleRate: session.sampleRate,
    source: 'usb',
    get receivedFrames() {
      return session.receivedFrames;
    },
    waitForFrames: (frameCount, timeoutMs) => session.waitForFrames(frameCount, timeoutMs),
    read: (frameCount) => session.read(frameCount),
    close: () => session.close(),
  };
}

function unavailableStream(deviceId: string, channelCount: number): AudioChannelStream {
  return {
    deviceId,
    channelCount,
    sampleRate: ANALYSIS_SAMPLE_RATE,
    source: 'unavailable',
    receivedFrames: 0,
    waitForFrames: async () => false,
    read: () => [],
    close: () => undefined,
  };
}

function findNativeDevice(devices: NativeInputDevice[], deviceId: string): NativeInputDevice | undefined {
  return devices.find((item) => item.id === deviceId || item.nativeId === deviceId || item.name === deviceId);
}

function nativeTransportName(): string {
  if (process.platform === 'darwin') return 'CoreAudio';
  if (process.platform === 'win32') return 'WASAPI';
  return 'native';
}

async function readMacTransports(): Promise<Map<string, string>> {
  const transports = new Map<string, string>();
  try {
    const { stdout } = await execFileAsync('system_profiler', ['SPAudioDataType'], {
      timeout: 8000,
      maxBuffer: 2_000_000,
    });
    for (const device of parseMacAudioDevices(stdout)) {
      transports.set(device.name, device.transport);
    }
  } catch {
    // 전송 방식을 못 읽어도 장치 목록은 그대로 씁니다
  }
  return transports;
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

/** 스펙트럼의 무게중심(Hz). 에너지가 없으면 0 */
export function spectralCentroidHz(samples: Float32Array, sampleRate: number): number {
  const spectrum = magnitudeSpectrum(samples);
  const binHz = sampleRate / samples.length;
  let weighted = 0;
  let total = 0;
  for (let bin = 1; bin < spectrum.length; bin += 1) {
    const mag = spectrum[bin] ?? 0;
    const energy = mag * mag;
    weighted += bin * binHz * energy;
    total += energy;
  }
  if (total <= 1e-12) return 0;
  return weighted / total;
}

/** 무게중심을 130~1046Hz 사이에서 0~1로 바꿉니다 */
export function normalizeCentroid(centroidHz: number): number {
  if (centroidHz <= 0) return 0;
  return clampUnit((centroidHz - 130) / (1046 - 130));
}

/** 기종 이름으로 입력 분석 방식을 고릅니다.
 * 채널이 3개 이상이면 개별 채널로 봅니다. 가상 8채널도 여기 들어갑니다.
 * XR16·Ui12처럼 USB가 메인 2채널만 줄 때만 미터와 합칩니다.
 */
export function resolveLightInputMode(consoleKind: string, channelCount: number): LightInputMode {
  if (channelCount > 2) return 'multitrack';
  const kind = consoleKind.toUpperCase();
  if (kind.includes('XR16') || kind.includes('UI12') || kind.includes('UI_12')) {
    return 'stereo-meters';
  }
  if (channelCount > 0 && channelCount <= 2) return 'stereo-meters';
  return 'multitrack';
}

/** YIN 방식으로 기본 주파수(Hz)를 찾습니다. 못 찾으면 0 */
export function detectPitchHz(samples: Float32Array, sampleRate: number): number {
  const size = samples.length;
  const maxLag = Math.min(Math.floor(sampleRate / 70), Math.floor(size / 2));
  // 1046Hz까지 읽으려면 1000Hz 제한보다 조금 더 높은 음도 봐야 합니다
  const minLag = Math.max(2, Math.floor(sampleRate / 1200));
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
  options: { detectPitch?: boolean; previousEnvelope?: number } = {},
): ChannelAnalysis {
  const bandDb = bandEnergyDb(samples, sampleRate, band.lowHz, band.highHz);
  const pitchHz = options.detectPitch === false ? 0 : detectPitchHz(samples, sampleRate);
  const centroidHz = spectralCentroidHz(samples, sampleRate);
  const peak = peakLevel(samples);
  const dtMs = (samples.length / sampleRate) * 1000;
  const previous = options.previousEnvelope ?? envelope.value;
  const level = followEnvelope(envelope, peak, dtMs, attackMs, releaseMs);
  return {
    channel,
    bandDb,
    pitchHz,
    envelope: level,
    centroidHz,
    centroidNorm: normalizeCentroid(centroidHz),
    onset: level > previous + 0.12 && peak > 0.18,
  };
}

/**
 * XR16/Ui12처럼 USB가 메인 2채널만 줄 때,
 * 메인 소리와 콘솔 미터를 합쳐 채널별 분석처럼 만듭니다.
 */
export function combineStereoWithMeters(
  stereo: Float32Array[],
  meters: Record<string, number>,
  sampleRate: number,
  envelopes: Map<number, EnvelopeState>,
): ChannelAnalysis[] {
  const left = stereo[0] ?? new Float32Array(0);
  const right = stereo[1] ?? left;
  const mix = new Float32Array(left.length);
  for (let i = 0; i < mix.length; i += 1) {
    mix[i] = ((left[i] ?? 0) + (right[i] ?? 0)) * 0.5;
  }
  const mixEnv = envelopes.get(0) ?? { value: 0 };
  envelopes.set(0, mixEnv);
  const mixAnalysis = analyzeChannel(0, mix, sampleRate, { lowHz: 60, highHz: 90 }, mixEnv, 20, 80);
  const channels: ChannelAnalysis[] = [];
  for (const [channelId, meterDb] of Object.entries(meters)) {
    const channel = channelNumberFromId(channelId);
    if (channel <= 0) continue;
    const envelope = envelopes.get(channel) ?? { value: 0 };
    envelopes.set(channel, envelope);
    const previous = envelope.value;
    const target = clampUnit((meterDb + 60) / 60);
    const dtMs = (mix.length / sampleRate) * 1000;
    const level = followEnvelope(envelope, target, dtMs, 20, 80);
    channels.push({
      channel,
      bandDb: mixAnalysis.bandDb,
      pitchHz: channel === 4 ? mixAnalysis.pitchHz : 0,
      envelope: level,
      centroidHz: mixAnalysis.centroidHz,
      centroidNorm: mixAnalysis.centroidNorm,
      onset: mixAnalysis.onset || level > previous + 0.12,
    });
  }
  if (channels.length === 0) {
    channels.push({ ...mixAnalysis, channel: 1 });
  }
  return channels;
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
    return {
      type: 'LIGHT_COLOR_SHIFT',
      source: 'KEYS_CENTROID',
      normalizedValue: channel.centroidNorm,
    };
  }
  if (rule.output === 'LIGHT_PRESET_TRIGGER') {
    return {
      type: 'LIGHT_PRESET_TRIGGER',
      mood: rule.mood ?? 'CHORUS_BRIGHT',
      fadeMs: rule.fadeMs ?? 300,
    };
  }
  return {
    type: 'LIGHT_PULSE',
    targetGroup: 'LOW_HIT',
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
