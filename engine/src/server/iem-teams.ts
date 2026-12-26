/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 개인 인이어 팀 설정(팀원 기기, 쓸 수 있는 버스, 시간표, 관리자 비밀번호)을 파일에 둡니다.
 * 관리자 비밀번호가 들어 있으므로 git에 올리지 않습니다.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { emptyIemTeamConfig, normalizeIemTeamConfig, type IemTeamConfig } from '@console-ai-hub/shared';
import { dataDir } from '../runtime-paths.js';

export function iemTeamStorePath(): string {
  if (process.env.SMART_MIX_IEM_TEAMS_STORE) return process.env.SMART_MIX_IEM_TEAMS_STORE;
  return path.join(dataDir(), 'iem-teams.json');
}

export async function loadIemTeams(): Promise<IemTeamConfig> {
  try {
    return normalizeIemTeamConfig(JSON.parse(await readFile(iemTeamStorePath(), 'utf8')));
  } catch {
    return emptyIemTeamConfig();
  }
}

export async function saveIemTeams(config: IemTeamConfig): Promise<void> {
  const file = iemTeamStorePath();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}
