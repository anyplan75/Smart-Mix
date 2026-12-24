/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 마지막으로 연결한 콘솔, 역할 표찰, 스타일을 파일에 적어 둡니다.
 * 엔진이 다시 켜질 때 이 기록을 읽어 현장을 이어 갑니다.
 * 비밀 열쇠는 여기에 넣지 않습니다.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UiConsoleTarget } from './ui-runtime.js';

export interface SavedChannel {
  channelId: string;
  role: string;
  recallSafe: boolean;
}

export interface RuntimeSession {
  target: UiConsoleTarget;
  host: string;
  styleId: string;
  channels: SavedChannel[];
}

/** 저장 파일 위치. 빌드 결과 옆의 data 폴더입니다 */
export function sessionFilePath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, '..', '..', 'data', 'last-session.json');
}

export async function loadSession(): Promise<RuntimeSession | null> {
  try {
    const raw = await readFile(sessionFilePath(), 'utf8');
    const parsed = JSON.parse(raw) as RuntimeSession;
    if (!parsed || typeof parsed.target !== 'string' || typeof parsed.host !== 'string') return null;
    if (!Array.isArray(parsed.channels)) parsed.channels = [];
    if (typeof parsed.styleId !== 'string' || !parsed.styleId) parsed.styleId = 'default';
    return parsed;
  } catch {
    return null;
  }
}

export async function saveSession(session: RuntimeSession): Promise<void> {
  const file = sessionFilePath();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(session, null, 2)}\n`, 'utf8');
}
