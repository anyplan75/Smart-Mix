/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 채널 스트립 맨 위 얇은 색 띠(스크리블 스트립) 색입니다. 역할마다 한 색으로 고정합니다.
 */

const ROLE_COLORS: Record<string, string> = {
  인도자: '#e5a00d',
  보컬: '#38bdf8',
  건반: '#a78bfa',
  설교자: '#f1f5f9',
  재생: '#10b981',
  성가대: '#22d3ee',
  기타: '#f97316',
};

const FALLBACK = ['#64748b', '#0ea5e9', '#84cc16', '#f43f5e', '#eab308', '#14b8a6'];

export function roleColor(role: string | undefined): string {
  if (!role) return '#334155';
  const fixed = ROLE_COLORS[role];
  if (fixed) return fixed;
  let hash = 0;
  for (const char of role) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return FALLBACK[hash % FALLBACK.length] ?? '#64748b';
}

/** "ch01" → "01" */
export function channelNumber(channelId: string): string {
  const match = /(\d+)$/.exec(channelId);
  return match?.[1] ? match[1].padStart(2, '0') : channelId;
}
