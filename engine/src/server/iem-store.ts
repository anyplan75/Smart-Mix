/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 개인 인이어 버스 설정과 관리자가 저장한 기본 밸런스를 파일에 둡니다.
 * 비밀번호와 접속 열쇠가 들어 있으므로 git에 올리지 않습니다.
 */

import { randomBytes, randomInt } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { busIdFromIndex, type IemBusConfig } from '@console-ai-hub/shared';

export interface IemDefaultBalance {
  masterDb: number;
  sends: Record<string, { levelDb: number; muted: boolean }>;
}

export interface IemStoredBus extends IemBusConfig {
  /** 이 믹스를 쓰는 연주자 채널. 화면에서 위에 고정합니다 */
  ownChannelId: string;
  masterDb: number;
  defaultBalance: IemDefaultBalance | null;
}

export interface IemStoreFile {
  buses: IemStoredBus[];
}

export function iemStorePath(): string {
  if (process.env.SMART_MIX_IEM_STORE) return process.env.SMART_MIX_IEM_STORE;
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, '..', '..', 'data', 'iem-config.json');
}

export function newAccessToken(): string {
  return randomBytes(12).toString('hex');
}

export function newPinCode(): string {
  return String(randomInt(1000, 10000));
}

export function isPinCode(value: string): boolean {
  return /^\d{4,6}$/.test(value);
}

export function createDefaultBus(busIndex: number): IemStoredBus {
  const busId = busIdFromIndex(busIndex);
  return {
    busId,
    label: `인이어 ${busIndex + 1}`,
    enabled: false,
    pinCode: newPinCode(),
    accessToken: newAccessToken(),
    visibleChannels: [],
    maxLevelDb: 0,
    ownChannelId: `ch${String(busIndex + 1).padStart(2, '0')}`,
    masterDb: 0,
    defaultBalance: null,
  };
}

export async function loadIemStore(): Promise<IemStoreFile> {
  try {
    const raw = await readFile(iemStorePath(), 'utf8');
    const parsed = JSON.parse(raw) as IemStoreFile;
    if (!parsed || !Array.isArray(parsed.buses)) return { buses: [] };
    return parsed;
  } catch {
    return { buses: [] };
  }
}

export async function saveIemStore(store: IemStoreFile): Promise<void> {
  const file = iemStorePath();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
}
