/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * EQ·컴프·게이트·센드처럼 채널 세부 값을 가리키는 약속입니다.
 */

import type { ChannelState } from '@console-ai-hub/shared';

export type DetailValue = number | boolean;

export type ChannelDetail =
  | { kind: 'eq'; band: number; field: 'frequencyHz' | 'gainDb' | 'q' | 'enabled' }
  | { kind: 'comp'; field: 'enabled' | 'thresholdDb' | 'ratio' }
  | { kind: 'gate'; field: 'enabled' | 'thresholdDb' | 'rangeDb' }
  | { kind: 'send'; busIndex: number; field: 'levelDb' | 'muted' };

export function readDetail(channel: ChannelState, detail: ChannelDetail): DetailValue {
  if (detail.kind === 'eq') {
    const band = channel.eq[detail.band];
    if (!band) throw new Error(`없는 EQ 밴드입니다: ${detail.band}`);
    return band[detail.field];
  }
  if (detail.kind === 'comp') {
    return channel.compressor[detail.field];
  }
  if (detail.kind === 'gate') {
    return channel.gate[detail.field];
  }
  const send = channel.sends.find((item) => item.busIndex === detail.busIndex);
  if (!send) throw new Error(`없는 센드입니다: ${detail.busIndex}`);
  return send[detail.field];
}

export function writeDetail(channel: ChannelState, detail: ChannelDetail, value: DetailValue): void {
  if (detail.kind === 'eq') {
    const band = channel.eq[detail.band];
    if (!band) throw new Error(`없는 EQ 밴드입니다: ${detail.band}`);
    if (detail.field === 'enabled') band.enabled = Boolean(value);
    else band[detail.field] = Number(value);
    return;
  }
  if (detail.kind === 'comp') {
    if (detail.field === 'enabled') channel.compressor.enabled = Boolean(value);
    else channel.compressor[detail.field] = Number(value);
    return;
  }
  if (detail.kind === 'gate') {
    if (detail.field === 'enabled') channel.gate.enabled = Boolean(value);
    else channel.gate[detail.field] = Number(value);
    return;
  }
  const send = channel.sends.find((item) => item.busIndex === detail.busIndex);
  if (!send) throw new Error(`없는 센드입니다: ${detail.busIndex}`);
  if (detail.field === 'muted') send.muted = Boolean(value);
  else send.levelDb = Number(value);
}

/** 가상 XR16/X32가 알아듣는 OSC 주소 */
export function oscDetailAddress(channelNumber: number, detail: ChannelDetail): string {
  const n = String(channelNumber).padStart(2, '0');
  if (detail.kind === 'eq') {
    const band = detail.band + 1;
    if (detail.field === 'frequencyHz') return `/ch/${n}/eq/${band}/f`;
    if (detail.field === 'gainDb') return `/ch/${n}/eq/${band}/g`;
    if (detail.field === 'q') return `/ch/${n}/eq/${band}/q`;
    return `/ch/${n}/eq/on`;
  }
  if (detail.kind === 'comp') {
    if (detail.field === 'enabled') return `/ch/${n}/dyn/on`;
    if (detail.field === 'thresholdDb') return `/ch/${n}/dyn/thr`;
    return `/ch/${n}/dyn/ratio`;
  }
  if (detail.kind === 'gate') {
    if (detail.field === 'enabled') return `/ch/${n}/gate/on`;
    if (detail.field === 'thresholdDb') return `/ch/${n}/gate/thr`;
    return `/ch/${n}/gate/range`;
  }
  const bus = String(detail.busIndex + 1).padStart(2, '0');
  return detail.field === 'muted' ? `/ch/${n}/mix/${bus}/on` : `/ch/${n}/mix/${bus}/level`;
}

/** 가상 Ui 시리즈가 알아듣는 글자 주소 */
export function uiDetailPath(channelIndex: number, detail: ChannelDetail): string {
  if (detail.kind === 'eq') {
    return `i.${channelIndex}.eq.${detail.band}.${detail.field}`;
  }
  if (detail.kind === 'comp') {
    return `i.${channelIndex}.dyn.${detail.field}`;
  }
  if (detail.kind === 'gate') {
    return `i.${channelIndex}.gate.${detail.field}`;
  }
  return `i.${channelIndex}.aux.${detail.busIndex}.${detail.field}`;
}

export function parseOscDetailAddress(
  address: string,
): { channelId: string; detail: ChannelDetail } | null {
  const eq = /^\/ch\/(\d+)\/eq\/(?:(\d+)\/(f|g|q)|on)$/.exec(address);
  if (eq && eq[1]) {
    const channelId = `ch${eq[1]}`;
    if (!eq[2]) return { channelId, detail: { kind: 'eq', band: 0, field: 'enabled' } };
    const field = eq[3] === 'f' ? 'frequencyHz' : eq[3] === 'g' ? 'gainDb' : 'q';
    return { channelId, detail: { kind: 'eq', band: Number(eq[2]) - 1, field } };
  }
  const dyn = /^\/ch\/(\d+)\/dyn\/(on|thr|ratio)$/.exec(address);
  if (dyn && dyn[1] && dyn[2]) {
    const field = dyn[2] === 'on' ? 'enabled' : dyn[2] === 'thr' ? 'thresholdDb' : 'ratio';
    return { channelId: `ch${dyn[1]}`, detail: { kind: 'comp', field } };
  }
  const gate = /^\/ch\/(\d+)\/gate\/(on|thr|range)$/.exec(address);
  if (gate && gate[1] && gate[2]) {
    const field = gate[2] === 'on' ? 'enabled' : gate[2] === 'thr' ? 'thresholdDb' : 'rangeDb';
    return { channelId: `ch${gate[1]}`, detail: { kind: 'gate', field } };
  }
  const send = /^\/ch\/(\d+)\/mix\/(\d+)\/(level|on)$/.exec(address);
  if (send && send[1] && send[2] && send[3]) {
    return {
      channelId: `ch${send[1]}`,
      detail: {
        kind: 'send',
        busIndex: Number(send[2]) - 1,
        field: send[3] === 'on' ? 'muted' : 'levelDb',
      },
    };
  }
  return null;
}

export function parseUiDetailPath(
  path: string,
): { channelId: string; detail: ChannelDetail } | null {
  const eq = /^i\.(\d+)\.eq\.(\d+)\.(frequencyHz|gainDb|q|enabled)$/.exec(path);
  if (eq && eq[1] && eq[2] && eq[3]) {
    return {
      channelId: `ch${String(Number(eq[1]) + 1).padStart(2, '0')}`,
      detail: { kind: 'eq', band: Number(eq[2]), field: eq[3] as 'frequencyHz' | 'gainDb' | 'q' | 'enabled' },
    };
  }
  const dyn = /^i\.(\d+)\.dyn\.(enabled|thresholdDb|ratio)$/.exec(path);
  if (dyn && dyn[1] && dyn[2]) {
    return {
      channelId: `ch${String(Number(dyn[1]) + 1).padStart(2, '0')}`,
      detail: { kind: 'comp', field: dyn[2] as 'enabled' | 'thresholdDb' | 'ratio' },
    };
  }
  const gate = /^i\.(\d+)\.gate\.(enabled|thresholdDb|rangeDb)$/.exec(path);
  if (gate && gate[1] && gate[2]) {
    return {
      channelId: `ch${String(Number(gate[1]) + 1).padStart(2, '0')}`,
      detail: { kind: 'gate', field: gate[2] as 'enabled' | 'thresholdDb' | 'rangeDb' },
    };
  }
  const send = /^i\.(\d+)\.aux\.(\d+)\.(levelDb|muted)$/.exec(path);
  if (send && send[1] && send[2] && send[3]) {
    return {
      channelId: `ch${String(Number(send[1]) + 1).padStart(2, '0')}`,
      detail: {
        kind: 'send',
        busIndex: Number(send[2]),
        field: send[3] as 'levelDb' | 'muted',
      },
    };
  }
  return null;
}

export function detailEquals(expected: DetailValue, actual: DetailValue): boolean {
  if (typeof expected === 'number' && typeof actual === 'number') {
    return Math.abs(expected - actual) <= 0.3;
  }
  return Boolean(expected) === Boolean(actual);
}
