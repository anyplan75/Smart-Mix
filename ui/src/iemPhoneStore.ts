/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 연주자 폰·패드 브라우저 저장소(localStorage) 읽고 쓰기.
 * 저장소를 못 쓰는 브라우저(개인정보 보호 모드 등)에서도 화면이 멈추지 않게 실패는 조용히 넘깁니다.
 */

import {
  IEM_DEVICE_ID_KEY,
  IEM_LOGIN_TOKEN_KEY,
  iemPendingSyncKey,
  iemPresetStorageKey,
  makeIemDeviceId,
  parseIemPresetList,
  type IemPersonalPreset,
} from '@console-ai-hub/shared';

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // 저장소가 꽉 찼거나 막힌 브라우저
  }
}

export function iemDeviceId(): string {
  const saved = read(IEM_DEVICE_ID_KEY);
  if (saved && /^[0-9a-f]{32}$/.test(saved)) return saved;
  const next = makeIemDeviceId((bytes) => window.crypto.getRandomValues(bytes));
  write(IEM_DEVICE_ID_KEY, next);
  return next;
}

export function readLoginToken(): string {
  return read(IEM_LOGIN_TOKEN_KEY) ?? '';
}

export function writeLoginToken(token: string | null): void {
  write(IEM_LOGIN_TOKEN_KEY, token);
}

export function readPresets(consoleKey: string, busId: string, loginId: string): IemPersonalPreset[] {
  return parseIemPresetList(read(iemPresetStorageKey(consoleKey, busId, loginId)));
}

export function writePresets(consoleKey: string, busId: string, loginId: string, list: IemPersonalPreset[]): void {
  write(iemPresetStorageKey(consoleKey, busId, loginId), JSON.stringify(list));
}

export function readPending(loginId: string): IemPersonalPreset[] {
  return parseIemPresetList(read(iemPendingSyncKey(loginId)));
}

export function writePending(loginId: string, list: IemPersonalPreset[]): void {
  write(iemPendingSyncKey(loginId), list.length ? JSON.stringify(list) : null);
}

export function readText(key: string): string {
  return read(key) ?? '';
}

export function writeText(key: string, value: string | null): void {
  write(key, value);
}
