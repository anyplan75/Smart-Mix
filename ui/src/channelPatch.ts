/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 엔진 상태를 화면 상태에 합치는 규칙입니다.
 * - 바뀐 채널만 새 객체로 바꾸고, 안 바뀐 채널은 그대로 둡니다. 그래야 React.memo가 안 바뀐 줄을 건너뜁니다.
 * - 끄는 중인 값(dragGuard)은 엔진의 옛 값으로 덮지 않습니다.
 * - 화면에서 누르자마자 보여 줄 값(낙관적 갱신)도 여기서 만듭니다.
 */

import type { ChannelState, ConsoleState } from '@console-ai-hub/shared';
import { acceptIncoming, detailKey, hasGuards, isGuarded, paramKey, rollbackChannel } from './dragGuard.js';
import type { UiChannelPatchMessage } from './protocol.js';

const GUARDED_PARAMS = ['faderDb', 'gainDb', 'hpfHz'] as const;
const EQ_FIELDS = ['frequencyHz', 'gainDb', 'q'] as const;

/** 끄는 중인 값은 이전 값을 지킵니다. 바꾼 게 없으면 들어온 객체를 그대로 돌려줍니다 */
function guardChannel(prev: ChannelState | undefined, next: ChannelState): ChannelState {
  if (!prev || !hasGuards()) return next;
  const id = next.channelId;
  let out = next;
  const edit = () => {
    if (out === next) out = { ...next };
    return out;
  };
  for (const param of GUARDED_PARAMS) {
    const key = paramKey(id, param);
    if (isGuarded(key) && !acceptIncoming(key, next[param])) edit()[param] = prev[param];
  }
  next.eq.forEach((band, index) => {
    for (const field of EQ_FIELDS) {
      const key = detailKey(id, { kind: 'eq', band: index, field });
      const kept = prev.eq[index];
      if (kept && isGuarded(key) && !acceptIncoming(key, band[field])) {
        const target = edit();
        if (target.eq === next.eq) target.eq = next.eq.map((item) => ({ ...item }));
        const slot = target.eq[index];
        if (slot) slot[field] = kept[field];
      }
    }
  });
  for (const field of ['thresholdDb', 'ratio'] as const) {
    const key = detailKey(id, { kind: 'comp', field });
    if (isGuarded(key) && !acceptIncoming(key, next.compressor[field])) {
      const target = edit();
      target.compressor = { ...target.compressor, [field]: prev.compressor[field] };
    }
  }
  for (const field of ['thresholdDb', 'rangeDb'] as const) {
    const key = detailKey(id, { kind: 'gate', field });
    if (next.gate && prev.gate && isGuarded(key) && !acceptIncoming(key, next.gate[field])) {
      const target = edit();
      target.gate = { ...next.gate, [field]: prev.gate[field] };
    }
  }
  next.sends.forEach((send, index) => {
    const key = detailKey(id, { kind: 'send', busIndex: send.busIndex, field: 'levelDb' });
    const kept = prev.sends.find((item) => item.busIndex === send.busIndex);
    if (kept && isGuarded(key) && !acceptIncoming(key, send.levelDb)) {
      const target = edit();
      if (target.sends === next.sends) target.sends = next.sends.map((item) => ({ ...item }));
      const slot = target.sends[index];
      if (slot) slot.levelDb = kept.levelDb;
    }
  });
  return out;
}

/** 전체 상태를 받았을 때. 값이 같은 채널은 이전 객체를 그대로 써서 다시 그리지 않게 합니다 */
export function mergeFullState(prev: ConsoleState | null, next: ConsoleState): ConsoleState {
  if (!prev) return next;
  const channels: Record<string, ChannelState> = {};
  for (const [id, channel] of Object.entries(next.channels)) {
    const old = prev.channels[id];
    const guarded = guardChannel(old, channel);
    channels[id] = old && sameJson(old, guarded) ? old : guarded;
  }
  return { ...next, channels };
}

/** 차분 패치를 합칩니다 */
export function applyChannelPatch(prev: ConsoleState | null, patch: UiChannelPatchMessage): ConsoleState | null {
  if (!prev) return prev;
  const forced = new Set(patch.forced ?? []);
  for (const id of forced) rollbackChannel(id);
  let channels = prev.channels;
  if (patch.channels || patch.removedChannels) {
    channels = { ...prev.channels };
    for (const [id, fields] of Object.entries(patch.channels ?? {})) {
      const old = prev.channels[id];
      const merged = { ...(old ?? {}), ...fields } as ChannelState;
      const next = forced.has(id) ? merged : guardChannel(old, merged);
      channels[id] = old && sameFields(old, next, Object.keys(fields)) ? old : next;
    }
    for (const id of patch.removedChannels ?? []) delete channels[id];
  }
  return { ...prev, ...(patch.console ?? {}), channels };
}

/** 누르는 순간 보여 줄 채널 값(UI_SET_PARAM·UI_SET_DETAIL) */
export function optimisticChannel(
  state: ConsoleState | null,
  message: { type?: string; [key: string]: unknown },
): ConsoleState | null {
  if (!state) return null;
  const channelId = String(message.channelId);
  const channel = state.channels[channelId];
  if (!channel) return null;
  let next: ChannelState | null = null;
  if (message.type === 'UI_SET_PARAM') {
    const param = String(message.param);
    if (!['faderDb', 'mute', 'gainDb', 'hpfHz'].includes(param)) return null;
    if ((channel as unknown as Record<string, unknown>)[param] === message.value) return null;
    next = { ...channel, [param]: message.value };
  }
  if (message.type === 'UI_SET_RECALL_SAFE') {
    next = { ...channel, recallSafe: Boolean(message.recallSafe) };
  }
  if (message.type === 'UI_SET_DETAIL') {
    const detail = message.detail as { kind?: string; band?: number; busIndex?: number; field?: string } | undefined;
    const value = message.value;
    const field = String(detail?.field ?? '');
    if (detail?.kind === 'eq' && typeof detail.band === 'number' && channel.eq[detail.band]) {
      next = {
        ...channel,
        eq: channel.eq.map((band, index) => (index === detail.band ? { ...band, [field]: value } : band)),
      };
    } else if (detail?.kind === 'comp') {
      next = { ...channel, compressor: { ...channel.compressor, [field]: value } };
    } else if (detail?.kind === 'gate' && channel.gate) {
      next = { ...channel, gate: { ...channel.gate, [field]: value } };
    } else if (detail?.kind === 'send') {
      next = {
        ...channel,
        sends: channel.sends.map((send) => (send.busIndex === detail.busIndex ? { ...send, [field]: value } : send)),
      };
    }
  }
  if (!next) return null;
  return { ...state, channels: { ...state.channels, [channelId]: next } };
}

/** 채널 띠처럼 몇 칸만 보여 주는 화면이, 그 칸이 같으면 다시 그리지 않게 비교합니다 */
export function sameChannelFields(a: ChannelState, b: ChannelState, keys: Array<keyof ChannelState>): boolean {
  return a === b || keys.every((key) => a[key] === b[key]);
}

/** 패치가 건드린 칸만 비교합니다. 같으면 옛 채널 객체를 그대로 써서 그 채널 화면을 다시 그리지 않습니다 */
function sameFields(a: ChannelState, b: ChannelState, keys: string[]): boolean {
  const left = a as unknown as Record<string, unknown>;
  const right = b as unknown as Record<string, unknown>;
  return keys.every((key) => sameJson(left[key], right[key]));
}

function sameJson(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}
