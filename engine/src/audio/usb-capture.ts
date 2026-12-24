/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * USB·웹캠 같은 실제 입력 장치에서 채널별 소리를 받습니다.
 * 한 번에 받는 칸은 512샘플(48kHz에서 약 11ms)이라 30ms 목표 안에 들어갑니다.
 * 조명 프로그램으로는 소리를 보내지 않습니다.
 */

import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import type { Microphone, MicrophoneInfo } from 'decibri';

const execFileAsync = promisify(execFile);
const requireDecibri = createRequire(import.meta.url);

type DecibriModule = {
  Microphone: typeof Microphone;
  inputDevices?: () => MicrophoneInfo[];
};

let decibriModule: DecibriModule | null | undefined;

/** 이 맥에 맞는 소리 입력 부품이 없으면 엔진 전체를 끄지 않습니다 */
function loadDecibri(): DecibriModule | null {
  if (decibriModule !== undefined) return decibriModule;
  try {
    decibriModule = requireDecibri('decibri') as DecibriModule;
  } catch {
    decibriModule = null;
  }
  return decibriModule;
}

/** 실제 장치 수신 샘플링 주파수 */
export const USB_CAPTURE_SAMPLE_RATE = 48000;
/** 한 번에 장치에서 받는 샘플 수. 48kHz에서 약 10.7ms */
export const USB_CAPTURE_FRAMES_PER_BUFFER = 512;
/** 장치에서 첫 샘플이 올 때까지 기다리는 최대 시간 */
export const USB_CAPTURE_READY_TIMEOUT_MS = 2000;

export interface NativeInputDevice {
  id: string;
  name: string;
  inputChannels: number;
  nativeId: string;
  sampleRate: number;
}

/**
 * 고른 장치의 채널별 소리를 받아 쌓아 둡니다.
 * read()는 쌓인 샘플을 앞에서부터 꺼내 줍니다.
 */
export class UsbCaptureSession {
  readonly deviceId: string;
  readonly channelCount: number;
  readonly sampleRate: number;
  private readonly rings: Float32Array[];
  private readonly capacity: number;
  private writeCount = 0;
  private readCount = 0;
  private mic: Microphone | null = null;
  private lastError: Error | null = null;
  private closed = false;

  constructor(deviceId: string, channelCount: number, sampleRate: number) {
    this.deviceId = deviceId;
    this.channelCount = Math.max(1, channelCount);
    this.sampleRate = sampleRate;
    // 약 0.5초 분량을 들고 있어, 분석이 잠깐 늦어도 소리가 바로 버려지지 않게 합니다
    this.capacity = sampleRate / 2;
    this.rings = Array.from({ length: this.channelCount }, () => new Float32Array(this.capacity));
  }

  /** 지금까지 장치에서 받은 샘플 수(채널마다 같은 길이) */
  get receivedFrames(): number {
    return this.writeCount;
  }

  get error(): Error | null {
    return this.lastError;
  }

  /** 장치를 열고 첫 샘플이 들어올 때까지 기다립니다 */
  async start(device: NativeInputDevice): Promise<void> {
    const channelMap = Array.from({ length: this.channelCount }, (_, index) => index);
    const loaded = loadDecibri();
    if (!loaded) {
      throw new Error('이 맥에서는 실제 소리 입력을 열 수 없습니다. 가상 오디오는 그대로 쓸 수 있습니다.');
    }
    const mic = await loaded.Microphone.open({
      sampleRate: this.sampleRate,
      channels: this.channelCount,
      channelMap,
      framesPerBuffer: USB_CAPTURE_FRAMES_PER_BUFFER,
      dtype: 'float32',
      device: device.nativeId ? { id: device.nativeId } : device.name,
    });
    this.mic = mic;
    mic.on('data', (chunk: Buffer) => {
      this.pushInterleaved(chunk);
    });
    mic.on('error', (err: Error) => {
      this.lastError = err;
    });
    const ready = await this.waitForFrames(USB_CAPTURE_FRAMES_PER_BUFFER, USB_CAPTURE_READY_TIMEOUT_MS);
    if (!ready) {
      const reason = this.lastError?.message ?? '제한 시간 안에 샘플이 오지 않았습니다';
      this.close();
      throw new Error(`실제 입력 장치에서 소리를 받지 못했습니다: ${reason}`);
    }
  }

  /** 지정한 샘플 수가 쌓일 때까지 기다립니다. 시간이 지나면 false */
  async waitForFrames(frameCount: number, timeoutMs = USB_CAPTURE_READY_TIMEOUT_MS): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.lastError) return false;
      if (this.availableFrames() >= frameCount) return true;
      await sleep(5);
    }
    return this.availableFrames() >= frameCount;
  }

  /**
   * 채널마다 frameCount개의 샘플을 앞에서부터 꺼냅니다.
   * 아직 모자라면 나머지는 0으로 채웁니다. 채널 배열 자체는 비우지 않습니다.
   */
  read(frameCount: number): Float32Array[] {
    const channels = Array.from({ length: this.channelCount }, () => new Float32Array(frameCount));
    const take = Math.min(frameCount, this.availableFrames());
    for (let i = 0; i < take; i += 1) {
      const index = (this.readCount + i) % this.capacity;
      for (let channel = 0; channel < this.channelCount; channel += 1) {
        channels[channel]![i] = this.rings[channel]![index] ?? 0;
      }
    }
    this.readCount += take;
    return channels;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.mic?.stop();
    } catch {
      // 이미 닫힌 장치는 더 할 일이 없습니다
    }
    this.mic = null;
  }

  private availableFrames(): number {
    return Math.max(0, this.writeCount - this.readCount);
  }

  private pushInterleaved(chunk: Buffer): void {
    if (this.closed) return;
    // Buffer의 시작 위치가 4의 배수가 아닐 수 있어, 먼저 복사한 뒤 실수로 읽습니다
    const aligned = new Uint8Array(chunk.byteLength);
    aligned.set(chunk);
    const samples = new Float32Array(aligned.buffer, 0, Math.floor(aligned.byteLength / 4));
    const frames = Math.floor(samples.length / this.channelCount);
    for (let frame = 0; frame < frames; frame += 1) {
      // 버퍼가 가득 차면 가장 오래된 샘플을 덮어씁니다
      if (this.writeCount - this.readCount >= this.capacity) {
        this.readCount += 1;
      }
      const index = this.writeCount % this.capacity;
      for (let channel = 0; channel < this.channelCount; channel += 1) {
        this.rings[channel]![index] = samples[frame * this.channelCount + channel] ?? 0;
      }
      this.writeCount += 1;
    }
  }
}

/** 맥·윈도우에서 실제 입력 장치 목록을 읽습니다. 실패하면 null */
export function listNativeInputDevices(): NativeInputDevice[] | null {
  try {
    const loaded = loadDecibri();
    if (!loaded) return null;
    const devices = typeof loaded.inputDevices === 'function' ? loaded.inputDevices() : loaded.Microphone.devices();
    return devices
      .filter((item) => item.maxInputChannels > 0)
      .map((item) => toNativeDevice(item));
  } catch {
    return null;
  }
}

function toNativeDevice(item: MicrophoneInfo): NativeInputDevice {
  return {
    id: item.id || item.name,
    name: item.name,
    inputChannels: item.maxInputChannels,
    nativeId: item.id,
    sampleRate: item.defaultSampleRate || USB_CAPTURE_SAMPLE_RATE,
  };
}

/**
 * 윈도우에서 기본 소리 장치 이름을 읽습니다.
 * 네이티브 목록이 실패했을 때만 씁니다. 채널 수는 알 수 없어 1로 둡니다.
 */
export async function listWindowsInputDevices(): Promise<NativeInputDevice[]> {
  if (process.platform !== 'win32') return [];
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-PnpDevice -Class AudioEndpoint -Status OK | Select-Object -ExpandProperty FriendlyName',
      ],
      { timeout: 8000, maxBuffer: 1_000_000, windowsHide: true },
    );
    const names = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && looksLikeWindowsInput(line));
    return names.map((name) => ({
      id: name,
      name,
      inputChannels: 1,
      nativeId: '',
      sampleRate: USB_CAPTURE_SAMPLE_RATE,
    }));
  } catch {
    return [];
  }
}

function looksLikeWindowsInput(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.includes('mic') ||
    lower.includes('input') ||
    lower.includes('microphone') ||
    name.includes('마이크') ||
    name.includes('입력') ||
    lower.includes('line')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
