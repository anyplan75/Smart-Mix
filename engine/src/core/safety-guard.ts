/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 자동 제어가 현장을 망치지 않게 막는 안전장치입니다.
 * 잠긴 채널, 사람이 방금 만진 채널, 위험한 명령을 걸러 냅니다.
 */

import type { ChannelState, ConsoleState } from '@console-ai-hub/shared';
import type { ChannelParam, ChannelParamValue } from '../adapters/base-adapter.js';

/** 물리 페이더를 만진 뒤 자동 제어를 쉬는 시간 */
export const MANUAL_OVERRIDE_MS = 5000;

/** 한 번에 이만큼 이상 키우면 자동 실행하지 않습니다 */
export const DANGEROUS_BOOST_DB = 6;

export type AutoCommandSource = 'style' | 'auto' | 'manual';

export type SafetyDecision =
  | { action: 'ALLOW' }
  | { action: 'SKIP'; reason: 'RECALL_SAFE' | 'MANUAL_OVERRIDE'; channelId: string }
  | { action: 'NEED_CONFIRM'; reason: 'MUTE_ALL' | 'LARGE_BOOST'; summary: string };

export interface ChannelAutoCommand {
  source: AutoCommandSource;
  channelId: string;
  param: ChannelParam;
  value: ChannelParamValue;
}

export interface MuteAllCommand {
  source: AutoCommandSource;
  type: 'MUTE_ALL';
}

/** 사람이 페이더를 만진 채널에 5초 우선권을 줍니다 */
export function markManualOverride(channel: ChannelState, now = Date.now()): void {
  channel.manualOverrideUntil = now + MANUAL_OVERRIDE_MS;
}

export function isManualOverrideActive(channel: ChannelState, now = Date.now()): boolean {
  return channel.manualOverrideUntil !== null && channel.manualOverrideUntil > now;
}

/**
 * 채널 자동 명령을 검사합니다.
 * 잠금·물리 우선권이면 건너뛰고, +6 dB 이상이면 확인을 요청합니다.
 */
export function evaluateChannelCommand(
  state: ConsoleState,
  command: ChannelAutoCommand,
  now = Date.now(),
): SafetyDecision {
  const channel = state.channels[command.channelId];
  if (!channel) {
    return { action: 'SKIP', reason: 'RECALL_SAFE', channelId: command.channelId };
  }
  // 화면에서 사람이 직접 민 페이더는 보호 잠금·물리 우선권보다 앞에 둡니다
  if (command.source === 'manual') {
    return { action: 'ALLOW' };
  }
  if (channel.recallSafe) {
    return { action: 'SKIP', reason: 'RECALL_SAFE', channelId: command.channelId };
  }
  if (isManualOverrideActive(channel, now)) {
    return { action: 'SKIP', reason: 'MANUAL_OVERRIDE', channelId: command.channelId };
  }
  if (command.param === 'faderDb' && typeof command.value === 'number') {
    const boost = command.value - channel.faderDb;
    if (boost >= DANGEROUS_BOOST_DB) {
      return {
        action: 'NEED_CONFIRM',
        reason: 'LARGE_BOOST',
        summary: `${command.channelId} 페이더를 ${boost.toFixed(1)} dB 올리려면 확인이 필요합니다`,
      };
    }
  }
  if (command.param === 'gainDb' && typeof command.value === 'number') {
    const boost = command.value - channel.gainDb;
    if (boost >= DANGEROUS_BOOST_DB) {
      return {
        action: 'NEED_CONFIRM',
        reason: 'LARGE_BOOST',
        summary: `${command.channelId} 게인을 ${boost.toFixed(1)} dB 올리려면 확인이 필요합니다`,
      };
    }
  }
  return { action: 'ALLOW' };
}

/** 전체 음소거는 자동으로 실행하지 않습니다 */
export function evaluateMuteAll(_command: MuteAllCommand): SafetyDecision {
  return {
    action: 'NEED_CONFIRM',
    reason: 'MUTE_ALL',
    summary: '전체 음소거는 사람이 확인한 뒤에만 실행합니다',
  };
}

/**
 * 스타일 규칙을 적용할 채널 목록에서
 * 잠긴 채널과 물리 우선권 채널을 뺍니다.
 */
export function filterAutomatableChannels(
  state: ConsoleState,
  now = Date.now(),
): ChannelState[] {
  return Object.values(state.channels).filter(
    (channel) => !channel.recallSafe && !isManualOverrideActive(channel, now),
  );
}
