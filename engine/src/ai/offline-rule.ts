/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 인터넷이 없어도 한국어 지시를 바로 알아듣는 규칙 해석기입니다.
 * 정규표현식과 낱말만 쓰며, 콘솔 값은 여기서 바꾸지 않습니다.
 */

import { LLM_MAX_DELTA_DB, type LlmCommand } from './llm-client.js';

/** 오프라인에서만 쓰는 추가 명령 */
export type OfflineExtraCommand =
  | { action: 'MUTE_ALL' }
  | { action: 'UNDO_FILTER' };

export type OfflineCommand = LlmCommand | OfflineExtraCommand;

export type OfflineParseResult =
  | { ok: true; commands: OfflineCommand[] }
  | { ok: false; message: string };

const STYLE_IDS: Record<string, string> = {
  찬양팀: 'worship',
  worship: 'worship',
  설교: 'sermon',
  sermon: 'sermon',
  기도회: 'prayer',
  prayer: 'prayer',
  영상: 'video',
  영상상영: 'video',
  video: 'video',
};

function clampDelta(value: number): number {
  if (value > LLM_MAX_DELTA_DB) return LLM_MAX_DELTA_DB;
  if (value < -LLM_MAX_DELTA_DB) return -LLM_MAX_DELTA_DB;
  return value;
}

function targetOf(raw: string): { targetRole?: string; targetChannel?: string } {
  const text = raw.trim();
  if (/^ch\d+$/i.test(text)) return { targetChannel: text.toLowerCase() };
  return { targetRole: text };
}

function styleIdOf(name: string): string | null {
  const key = name.replace(/\s+/g, '');
  return STYLE_IDS[key] ?? STYLE_IDS[name.trim()] ?? null;
}

/**
 * 문장 하나를 명령으로 바꿉니다.
 * 알아듣지 못하면 실패만 돌려줍니다.
 */
export function parseOfflineRule(text: string): OfflineParseResult {
  const normalized = text.trim().replace(/\s+/g, ' ').replace(/(해\s*)?(줘|주세요)$/u, '');
  if (!normalized) {
    return { ok: false, message: '알아듣지 못한 문장입니다. 콘솔은 그대로 둡니다' };
  }

  if (/방금\s*잡은\s*필터\s*취소/.test(normalized)) {
    return { ok: true, commands: [{ action: 'UNDO_FILTER' }] };
  }

  const feedback = /되울림\s*보호\s*(켜|꺼)/.exec(normalized);
  if (feedback?.[1]) {
    return { ok: true, commands: [{ action: 'FEEDBACK_MODE', mode: feedback[1] === '켜' ? 2 : 0 }] };
  }

  if (normalized === '전체 음소거' || normalized === '전체음소거') {
    return { ok: true, commands: [{ action: 'MUTE_ALL' }] };
  }

  if (/^(방금\s*거\s*취소|되돌려|원복|취소)$/.test(normalized)) {
    return { ok: true, commands: [{ action: 'UNDO' }] };
  }

  const style = /^(.+?)\s*스타일로\s*(바꿔|전환해|바꾸|전환)/.exec(normalized);
  if (style?.[1]) {
    const styleId = styleIdOf(style[1]);
    if (!styleId) {
      return { ok: false, message: `없는 스타일입니다: ${style[1].trim()}` };
    }
    return { ok: true, commands: [{ action: 'APPLY_STYLE', styleId }] };
  }

  const mute = /^(.+?)\s*(음소거|뮤트|꺼|켜)$/.exec(normalized);
  if (mute?.[1] && mute[2] && !mute[1].includes('되울림')) {
    const muted = mute[2] !== '켜';
    return { ok: true, commands: [{ action: 'MUTE', ...targetOf(mute[1]), muted }] };
  }

  const volume =
    /^(.+?)\s+(?:(\d+(?:\.\d+)?)\s*(?:데시벨|dB|디비)|(조금|많이))\s*(올려|내려|키워|줄여)/.exec(normalized);
  if (volume?.[1] && volume[4]) {
    const direction = volume[4] === '내려' || volume[4] === '줄여' ? -1 : 1;
    let amount = 0;
    if (volume[2]) amount = Number.parseFloat(volume[2]);
    else if (volume[3] === '조금') amount = 1.5;
    else if (volume[3] === '많이') amount = 4.5;
    if (!Number.isFinite(amount) || amount <= 0) {
      return { ok: false, message: '음량 숫자를 알아듣지 못했습니다. 콘솔은 그대로 둡니다' };
    }
    return {
      ok: true,
      commands: [{ action: 'FADER_DELTA', ...targetOf(volume[1]), deltaDb: clampDelta(direction * amount) }],
    };
  }

  return { ok: false, message: `알아듣지 못한 문장입니다: ${normalized}` };
}
