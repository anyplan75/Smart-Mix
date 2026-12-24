/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 실제 XR16처럼 UDP 10024에서 OSC로 대답하는 가상 서버입니다.
 * 시험할 때 물리 페이더와 통신 지연·오류를 강제로 일으킬 수 있습니다.
 */

import type { ConsoleKind } from '@console-ai-hub/shared';
import { XR16_OSC_PORT } from '../adapters/xr16.js';
import { MockOscMixer } from './mock-osc-mixer.js';

export interface MockXr16Options {
  host?: string;
  port?: number;
  kind?: ConsoleKind;
}

export class MockXr16 {
  private readonly mixer: MockOscMixer;

  constructor(options: MockXr16Options = {}) {
    this.mixer = new MockOscMixer({
      ...(options.host !== undefined ? { host: options.host } : {}),
      port: options.port ?? XR16_OSC_PORT,
      kind: options.kind ?? 'XR16',
    });
  }

  get port(): number {
    return this.mixer.port;
  }

  get xremoteCount(): number {
    return this.mixer.xremoteCount;
  }

  start(): Promise<void> {
    return this.mixer.start();
  }

  stop(): Promise<void> {
    return this.mixer.stop();
  }

  getState() {
    return this.mixer.getState();
  }

  forcePhysicalFader(channelId: string, faderDb: number): Promise<void> {
    return this.mixer.forcePhysicalFader(channelId, faderDb);
  }

  setDelay(ms: number): void {
    this.mixer.setDelay(ms);
  }

  setError(enabled: boolean): void {
    this.mixer.setError(enabled);
  }

  /** 시험용 가상 RTA 스펙트럼 */
  getRtaSpectrum() {
    return this.mixer.getRtaSpectrum();
  }

  /** 특정 주파수에 인위적인 되울림 봉우리를 만듭니다 */
  injectFeedback(freqHz: number, levelDb: number): void {
    this.mixer.injectFeedback(freqHz, levelDb);
  }

  /** 시험용 되울림 봉우리를 지웁니다 */
  clearFeedback(): void {
    this.mixer.clearFeedback();
  }

  getMasterNotch(slot: number) {
    return this.mixer.getMasterNotch(slot);
  }

  /** 시험용 채널 미터. 페이더와 따로 움직입니다 */
  setMeter(channelId: string, meterDb: number): void {
    this.mixer.setMeter(channelId, meterDb);
  }

  getMeters(): Record<string, number> {
    return this.mixer.getMeters();
  }
}
