/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 기기별 기본 채널 상태를 만듭니다.
 * 모의 서버와 어댑터가 "처음 연결됐을 때" 같은 출발점을 쓰게 합니다.
 */

import type {
  BusOutputState,
  ChannelSendState,
  ChannelState,
  CompressorState,
  ConsoleCapabilities,
  ConsoleKind,
  ConsoleState,
  EqBandState,
  GateState,
} from '@console-ai-hub/shared';
import { formatChannelId } from './units.js';

export function capabilitiesFor(kind: ConsoleKind): ConsoleCapabilities {
  switch (kind) {
    case 'X32':
    case 'M32':
      return { channelCount: 32, busCount: 16, eqBandCount: 4, hasFeedbackSuppressor: false, hasBuiltInAfs: false };
    case 'XR16':
      return { channelCount: 16, busCount: 6, eqBandCount: 4, hasFeedbackSuppressor: false, hasBuiltInAfs: false };
    case 'UI24R':
      return { channelCount: 24, busCount: 10, eqBandCount: 4, hasFeedbackSuppressor: true, hasBuiltInAfs: true };
    case 'UI12':
      return { channelCount: 12, busCount: 4, eqBandCount: 4, hasFeedbackSuppressor: true, hasBuiltInAfs: true };
    case 'SI_PERFORMER':
      return { channelCount: 32, busCount: 14, eqBandCount: 4, hasFeedbackSuppressor: false, hasBuiltInAfs: false };
  }
}

function defaultEq(bandCount: number): EqBandState[] {
  const centers = [80, 250, 1000, 4000, 8000, 12000];
  const bands: EqBandState[] = [];
  for (let i = 0; i < bandCount; i += 1) {
    bands.push({
      frequencyHz: centers[i] ?? 100 * (i + 1),
      gainDb: 0,
      q: 1,
      enabled: true,
    });
  }
  return bands;
}

function defaultCompressor(): CompressorState {
  return {
    enabled: false,
    thresholdDb: -20,
    ratio: 2,
    attackMs: 10,
    releaseMs: 100,
    makeupGainDb: 0,
  };
}

function defaultGate(): GateState {
  return {
    enabled: false,
    thresholdDb: -40,
    rangeDb: 20,
  };
}

function defaultSends(busCount: number): ChannelSendState[] {
  const sends: ChannelSendState[] = [];
  for (let i = 0; i < busCount; i += 1) {
    sends.push({ busIndex: i, levelDb: -90, muted: false });
  }
  return sends;
}

export function createDefaultChannel(
  channelNumber: number,
  eqBandCount: number,
  busCount = 0,
): ChannelState {
  return {
    channelId: formatChannelId(channelNumber),
    name: `Ch ${channelNumber}`,
    role: 'other',
    recallSafe: false,
    manualOverrideUntil: null,
    faderDb: 0,
    mute: false,
    gainDb: 0,
    hpfHz: 80,
    eq: defaultEq(eqBandCount),
    compressor: defaultCompressor(),
    gate: defaultGate(),
    sends: defaultSends(busCount),
  };
}

export function createDefaultConsoleState(kind: ConsoleKind): ConsoleState {
  const capabilities = capabilitiesFor(kind);
  const channels: Record<string, ChannelState> = {};
  for (let i = 1; i <= capabilities.channelCount; i += 1) {
    const channel = createDefaultChannel(i, capabilities.eqBandCount, capabilities.busCount);
    channels[channel.channelId] = channel;
  }
  return {
    kind,
    connection: 'disconnected',
    capabilities,
    channels,
    master: { faderDb: 0, mute: false },
    buses: defaultBuses(capabilities.busCount),
  };
}

function defaultBuses(busCount: number): BusOutputState[] {
  const buses: BusOutputState[] = [];
  for (let i = 0; i < busCount; i += 1) {
    buses.push({ busIndex: i, faderDb: 0, mute: false });
  }
  return buses;
}

/** 상태를 깊은 복사합니다. 스냅샷이 원본을 같이 바꾸지 않게 합니다 */
export function cloneConsoleState(state: ConsoleState): ConsoleState {
  return structuredClone(state);
}
