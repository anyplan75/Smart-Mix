/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 연주자 개인 인이어 「내 설정」. 폰·패드 브라우저에 저장하고, 개인 로그인을 했으면 메인(엔진)의 그 사람 값에도 올립니다.
 * 같은 콘솔·같은 버스를 다른 사람이 쓰다가 내가 쓸 때, 내가 직접 눌러서 불러옵니다.
 * 개인 로그인이 없을 때(버스 공용 비밀번호)는 그 기기에만 저장하고, 이름을 붙여 여러 명이 나눠 씁니다.
 */

import type { IemControlCapabilities } from './iem-model.js';

export const IEM_PRESET_STORAGE_PREFIX = 'smartmix.iemPreset.v1';
export const IEM_PRESET_LAST_NAME_KEY = 'smartmix.iemPreset.lastName';
/** 한 기기·한 버스에 저장해 두는 사람 수 상한 */
export const IEM_PRESET_MAX_PER_BUS = 20;
export const IEM_PRESET_DEFAULT_NAME = '내 설정';
/** 브라우저가 스스로 만든 기기 번호. MAC 주소 대신 씁니다 */
export const IEM_DEVICE_ID_KEY = 'smartmix.iemDevice.v1';
/** 「이 기기 로그인 유지」 열쇠 */
export const IEM_LOGIN_TOKEN_KEY = 'smartmix.iemLogin.v1';
/** 메인 연결이 끊겨 아직 못 올린 저장값 */
export const IEM_PENDING_SYNC_PREFIX = 'smartmix.iemPending.v1';

export interface IemPresetSend {
  channelId: string;
  levelDb?: number;
  muted?: boolean;
}

export interface IemPersonalPreset {
  name: string;
  consoleKey: string;
  busId: string;
  /** ISO 시각 */
  savedAt: string;
  masterDb?: number;
  sends: IemPresetSend[];
  /** 마지막으로 어디서 저장했는지. phone = 연주자 폰·패드, main = 메인(감독) 화면 */
  source?: 'phone' | 'main';
}

/** 폰과 메인이 서로 다른 값을 가지면 최근에 저장한 쪽을 씁니다 */
export function newerIemPreset(a: IemPersonalPreset | undefined, b: IemPersonalPreset | undefined): IemPersonalPreset | undefined {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b.savedAt) > Date.parse(a.savedAt) ? b : a;
}

/** 저장 칸 이름. 콘솔 종류(또는 HiQnet 주소)와 버스마다, 개인 로그인을 했으면 사람마다 따로 둡니다 */
export function iemPresetStorageKey(consoleKey: string, busId: string, loginId = ''): string {
  const base = `${IEM_PRESET_STORAGE_PREFIX}:${consoleKey}:${busId}`;
  return loginId ? `${base}:u:${loginId}` : base;
}

export function iemPendingSyncKey(loginId: string): string {
  return `${IEM_PENDING_SYNC_PREFIX}:${loginId}`;
}

/** 올릴 대기 목록에 넣습니다. 같은 콘솔·버스면 최근 값 하나만 남깁니다 */
export function queueIemPendingSync(list: IemPersonalPreset[], preset: IemPersonalPreset): IemPersonalPreset[] {
  const rest = list.filter((item) => !(item.consoleKey === preset.consoleKey && item.busId === preset.busId));
  const current = list.find((item) => item.consoleKey === preset.consoleKey && item.busId === preset.busId);
  return [newerIemPreset(current, preset) ?? preset, ...rest].slice(0, 20);
}

/** 16진수 32자 기기 번호를 만듭니다 */
export function makeIemDeviceId(random: (bytes: Uint8Array) => Uint8Array): string {
  return Array.from(random(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function normalizeIemPresetName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').slice(0, 30) || IEM_PRESET_DEFAULT_NAME;
}

export interface IemPresetCaptureInput {
  name: string;
  consoleKey: string;
  busId: string;
  masterDb: number;
  capabilities: IemControlCapabilities;
  channels: Array<{ channelId: string; levelDb: number; muted: boolean }>;
}

/** 지금 화면 값 중 이 콘솔에서 조절할 수 있는 것만 담습니다 */
export function captureIemPreset(input: IemPresetCaptureInput, now: Date = new Date()): IemPersonalPreset {
  const caps = input.capabilities;
  const sends: IemPresetSend[] = [];
  for (const channel of input.channels) {
    const send: IemPresetSend = { channelId: channel.channelId };
    if (caps.sendLevel) send.levelDb = round1(channel.levelDb);
    if (caps.sendMute) send.muted = channel.muted;
    if (send.levelDb !== undefined || send.muted !== undefined) sends.push(send);
  }
  return {
    name: normalizeIemPresetName(input.name),
    consoleKey: input.consoleKey,
    busId: input.busId,
    savedAt: now.toISOString(),
    ...(caps.busMaster ? { masterDb: round1(input.masterDb) } : {}),
    sends,
  };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parsePreset(raw: unknown): IemPersonalPreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.name !== 'string' || typeof item.consoleKey !== 'string' || typeof item.busId !== 'string') return null;
  if (typeof item.savedAt !== 'string' || Number.isNaN(Date.parse(item.savedAt))) return null;
  if (!Array.isArray(item.sends)) return null;
  const sends: IemPresetSend[] = [];
  for (const entry of item.sends) {
    if (!entry || typeof entry !== 'object') continue;
    const send = entry as Record<string, unknown>;
    if (typeof send.channelId !== 'string' || !send.channelId) continue;
    const next: IemPresetSend = { channelId: send.channelId };
    if (isFiniteNumber(send.levelDb)) next.levelDb = send.levelDb;
    if (typeof send.muted === 'boolean') next.muted = send.muted;
    sends.push(next);
  }
  return {
    name: normalizeIemPresetName(item.name),
    consoleKey: item.consoleKey,
    busId: item.busId,
    savedAt: item.savedAt,
    ...(isFiniteNumber(item.masterDb) ? { masterDb: item.masterDb } : {}),
    sends,
    ...(item.source === 'phone' || item.source === 'main' ? { source: item.source } : {}),
  };
}

/** 한 개짜리 저장값을 검사합니다. 폰에서 올린 값을 엔진이 받을 때 씁니다 */
export function parseIemPreset(raw: unknown): IemPersonalPreset | null {
  return parsePreset(raw);
}

/** 브라우저 저장소 글을 읽습니다. 깨진 글이면 빈 목록 */
export function parseIemPresetList(raw: string | null | undefined): IemPersonalPreset[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as unknown;
    if (!Array.isArray(data)) return [];
    return data.map(parsePreset).filter((item): item is IemPersonalPreset => item !== null);
  } catch {
    return [];
  }
}

/** 같은 이름이면 덮어쓰고, 최근 저장이 앞에 오게 합니다 */
export function upsertIemPreset(list: IemPersonalPreset[], preset: IemPersonalPreset): IemPersonalPreset[] {
  const key = preset.name.toLowerCase();
  const rest = list.filter((item) => item.name.toLowerCase() !== key);
  return [preset, ...rest]
    .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt))
    .slice(0, IEM_PRESET_MAX_PER_BUS);
}

export function removeIemPreset(list: IemPersonalPreset[], name: string): IemPersonalPreset[] {
  const key = normalizeIemPresetName(name).toLowerCase();
  return list.filter((item) => item.name.toLowerCase() !== key);
}

export interface IemPresetApplyTarget {
  capabilities: IemControlCapabilities;
  /** 지금 이 믹스 화면에 나와 있는 채널 */
  channelIds: string[];
  maxLevelDb: number;
}

export interface IemPresetPlan {
  sends: IemPresetSend[];
  masterDb?: number;
  /** 이 콘솔에서 못 해서 건너뛰는 조작 이름 */
  skippedUnsupported: string[];
  /** 지금 콘솔(믹스)에 없는 채널 */
  skippedMissing: string[];
  /** 최대 음량 때문에 낮춰서 적용하는 값 수 */
  clampedCount: number;
}

/** 저장한 값을 지금 콘솔에 맞춰 고릅니다. 실제 적용은 엔진이 같은 안전장치를 한 번 더 지나서 합니다 */
export function planIemPresetApply(preset: IemPersonalPreset, target: IemPresetApplyTarget): IemPresetPlan {
  const caps = target.capabilities;
  const available = new Set(target.channelIds);
  const unsupported = new Set<string>();
  const missing: string[] = [];
  const sends: IemPresetSend[] = [];
  let clampedCount = 0;
  const clamp = (value: number) => {
    const next = Math.max(-90, Math.min(target.maxLevelDb, value));
    if (next !== value) clampedCount += 1;
    return next;
  };
  for (const send of preset.sends) {
    if (!available.has(send.channelId)) {
      missing.push(send.channelId);
      continue;
    }
    const next: IemPresetSend = { channelId: send.channelId };
    if (send.levelDb !== undefined) {
      if (caps.sendLevel) next.levelDb = clamp(send.levelDb);
      else unsupported.add('채널 음량');
    }
    if (send.muted !== undefined) {
      if (caps.sendMute) next.muted = send.muted;
      else unsupported.add('채널 켜기·끄기');
    }
    if (next.levelDb !== undefined || next.muted !== undefined) sends.push(next);
  }
  let masterDb: number | undefined;
  if (preset.masterDb !== undefined) {
    if (caps.busMaster) masterDb = clamp(preset.masterDb);
    else unsupported.add('내 마스터');
  }
  return {
    sends,
    ...(masterDb !== undefined ? { masterDb } : {}),
    skippedUnsupported: [...unsupported],
    skippedMissing: missing,
    clampedCount,
  };
}
