/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 소리 분석을 별도 작업 줄에서 합니다.
 * 콘솔 제어가 주파수·음높낮이 계산 때문에 멈추지 않게 합니다.
 */

import { parentPort } from 'node:worker_threads';
import {
  analyzeChannel,
  bandEnergyDb,
  combineStereoWithMeters,
  detectPitchHz,
  type ChannelAnalysis,
  type EnvelopeState,
} from './multitrack-analyzer.js';

interface AnalyzeRequest {
  kind?: 'frame' | 'legacy';
  samples?: number[];
  channels?: number[][];
  sampleRate: number;
  lowHz?: number;
  highHz?: number;
  pitchChannels?: number[];
  mode?: 'multitrack' | 'stereo-meters';
  meters?: Record<string, number>;
}

const envelopes = new Map<number, EnvelopeState>();

parentPort?.on('message', (request: AnalyzeRequest) => {
  if (request.kind === 'frame' && request.channels) {
    const channels = request.channels.map((item) => Float32Array.from(item));
    const analyses =
      request.mode === 'stereo-meters'
        ? combineStereoWithMeters(channels, request.meters ?? {}, request.sampleRate, envelopes)
        : analyzeMultitrack(channels, request.sampleRate, request.pitchChannels ?? []);
    parentPort?.postMessage({ analyses });
    return;
  }
  const samples = Float32Array.from(request.samples ?? []);
  parentPort?.postMessage({
    bandDb: bandEnergyDb(samples, request.sampleRate, request.lowHz ?? 60, request.highHz ?? 90),
    pitchHz: detectPitchHz(samples, request.sampleRate),
  });
});

function analyzeMultitrack(
  channels: Float32Array[],
  sampleRate: number,
  pitchChannels: number[],
): ChannelAnalysis[] {
  return channels.map((samples, index) => {
    const channel = index + 1;
    const envelope = envelopes.get(channel) ?? { value: 0 };
    envelopes.set(channel, envelope);
    const previous = envelope.value;
    const band = channel === 1 ? { lowHz: 60, highHz: 90 } : { lowHz: 80, highHz: 1200 };
    return analyzeChannel(channel, samples, sampleRate, band, envelope, 20, 80, {
      detectPitch: pitchChannels.includes(channel),
      previousEnvelope: previous,
    });
  });
}
