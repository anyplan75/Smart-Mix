/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 1단계용 간단한 명령 해석기입니다.
 * 사람이 적은 짧은 문장을 콘솔 동작으로 바꿉니다.
 */

export type ParsedCommand =
  | { kind: 'BOOST_ROLE'; roleQuery: string; deltaDb: number }
  | { kind: 'MUTE_ALL' }
  | { kind: 'UNDO' }
  | { kind: 'UNKNOWN'; text: string };

/** "인도자 2데시벨 올려", "전체 음소거", "되돌려"를 알아듣습니다 */
export function parseStage1Command(text: string): ParsedCommand {
  const normalized = text.trim().replace(/\s+/g, ' ');
  if (normalized === '전체 음소거' || normalized === '전체음소거') {
    return { kind: 'MUTE_ALL' };
  }
  if (normalized === '되돌려' || normalized === '되돌려줘' || normalized === '취소') {
    return { kind: 'UNDO' };
  }
  const boost = /^(.+?)\s*(\d+(?:\.\d+)?)\s*(?:데시벨|dB|디비)\s*올려$/.exec(normalized);
  if (boost && boost[1] && boost[2]) {
    return {
      kind: 'BOOST_ROLE',
      roleQuery: boost[1].trim(),
      deltaDb: Number.parseFloat(boost[2]),
    };
  }
  return { kind: 'UNKNOWN', text: normalized };
}

/** 역할 표찰이나 채널 이름이 명령 속 이름과 맞는지 봅니다 */
export function roleMatches(query: string, role: string, name: string): boolean {
  const q = query.replace(/\s+/g, '');
  const aliases = roleAliases(q);
  const roleText = role.replace(/\s+/g, '');
  const nameText = name.replace(/\s+/g, '');
  return aliases.some((alias) => roleText.includes(alias) || nameText.includes(alias));
}

function roleAliases(query: string): string[] {
  if (query === '인도자' || query === '인도') {
    return ['인도자', '인도', 'host'];
  }
  return [query];
}
