/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 화면 상태 차분 계산입니다.
 * 화면마다 마지막으로 보낸 상태를 칸별 문자열로 기억해 두고,
 * 다음에는 바뀐 채널·값만 CHANNEL_PATCH로 보냅니다(처음 접속 때만 전체 UI_STATE).
 */

import type { ChannelState, ConsoleState } from '@console-ai-hub/shared';

export interface UiStateLike {
  type: 'UI_STATE';
  state: ConsoleState;
}

export interface UiChannelPatch {
  type: 'CHANNEL_PATCH';
  channels?: Record<string, Partial<ChannelState>>;
  removedChannels?: string[];
  console?: Partial<Omit<ConsoleState, 'channels'>>;
  fields?: Record<string, unknown>;
  /** 다시 읽기에 실패해 화면이 원래 값으로 돌아가야 하는 채널(전체 값을 담습니다) */
  forced?: string[];
}

/** 마지막으로 보낸 상태. 칸 이름 → JSON 문자열 */
export interface UiStateBaseline {
  fields: Map<string, string>;
  console: Map<string, string>;
  channels: Map<string, Map<string, string>>;
}

function channelPrints(channel: ChannelState): Map<string, string> {
  const prints = new Map<string, string>();
  for (const [key, value] of Object.entries(channel)) prints.set(key, JSON.stringify(value));
  return prints;
}

export function baselineOf(message: UiStateLike): UiStateBaseline {
  const fields = new Map<string, string>();
  for (const [key, value] of Object.entries(message as object)) {
    if (key === 'type' || key === 'state') continue;
    fields.set(key, JSON.stringify(value));
  }
  const consoleFields = new Map<string, string>();
  for (const [key, value] of Object.entries(message.state)) {
    if (key === 'channels') continue;
    consoleFields.set(key, JSON.stringify(value));
  }
  const channels = new Map<string, Map<string, string>>();
  for (const [id, channel] of Object.entries(message.state.channels)) channels.set(id, channelPrints(channel));
  return { fields, console: consoleFields, channels };
}

/**
 * 마지막으로 보낸 상태와 비교해 바뀐 것만 담은 패치를 만듭니다. 바뀐 게 없으면 patch는 null입니다.
 * forced에 적은 채널은 값이 같아도 전체를 담고 forced 표시를 붙입니다(화면이 끄던 값을 버리고 되돌아감).
 */
export function diffUiState(
  base: UiStateBaseline,
  message: UiStateLike,
  forced: readonly string[] = [],
): { patch: UiChannelPatch | null; baseline: UiStateBaseline } {
  const next = baselineOf(message);
  const patch: UiChannelPatch = { type: 'CHANNEL_PATCH' };
  let changed = false;

  const fields: Record<string, unknown> = {};
  for (const [key, print] of next.fields) {
    if (base.fields.get(key) !== print) {
      fields[key] = (message as unknown as Record<string, unknown>)[key];
      changed = true;
    }
  }
  if (Object.keys(fields).length > 0) patch.fields = fields;

  const consoleFields: Record<string, unknown> = {};
  for (const [key, print] of next.console) {
    if (base.console.get(key) !== print) {
      consoleFields[key] = (message.state as unknown as Record<string, unknown>)[key];
      changed = true;
    }
  }
  if (Object.keys(consoleFields).length > 0) patch.console = consoleFields as Partial<Omit<ConsoleState, 'channels'>>;

  const forcedSet = new Set(forced);
  const channels: Record<string, Partial<ChannelState>> = {};
  for (const [id, prints] of next.channels) {
    const channel = message.state.channels[id];
    if (!channel) continue;
    if (forcedSet.has(id)) {
      channels[id] = channel;
      continue;
    }
    const old = base.channels.get(id);
    const partial: Record<string, unknown> = {};
    for (const [key, print] of prints) {
      if (old?.get(key) !== print) partial[key] = (channel as unknown as Record<string, unknown>)[key];
    }
    if (Object.keys(partial).length > 0) channels[id] = partial as Partial<ChannelState>;
  }
  if (Object.keys(channels).length > 0) {
    patch.channels = channels;
    changed = true;
  }
  const removed = [...base.channels.keys()].filter((id) => !next.channels.has(id));
  if (removed.length > 0) {
    patch.removedChannels = removed;
    changed = true;
  }
  const forcedPresent = forced.filter((id) => next.channels.has(id));
  if (forcedPresent.length > 0) patch.forced = forcedPresent;

  return { patch: changed ? patch : null, baseline: next };
}

/** 미터는 0.5 dB 단위로 줄이고, 지난번과 달라진 채널만 남깁니다 */
export function diffMeters(
  last: Map<string, number>,
  meters: Record<string, number>,
  step = 0.5,
): Record<string, number> {
  const changed: Record<string, number> = {};
  for (const [key, raw] of Object.entries(meters)) {
    const value = Number.isFinite(raw) ? Math.round(raw / step) * step : -90;
    if (last.get(key) === value) continue;
    last.set(key, value);
    changed[key] = value;
  }
  return changed;
}
