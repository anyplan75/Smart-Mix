/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 감독·엔지니어가 말한 문장을 콘솔 명령 JSON으로 바꿉니다.
 * 열쇠는 환경 변수 GEMINI_API_KEY에서만 읽고, 코드나 기록에 남기지 않습니다.
 * 시간 초과·열쇠 없음·스키마 오류면 실패만 돌려주고, 콘솔 값은 바꾸지 않습니다.
 */

import type { ConsoleState } from '@console-ai-hub/shared';
import { roleMatchesAny } from '../style/style-engine.js';

/** 인공지능 응답을 기다리는 최대 시간 */
export const LLM_TIMEOUT_MS = 3500;

/** 한 번에 바꿀 수 있는 최대 크기. 이보다 크면 잘라 냅니다 */
export const LLM_MAX_DELTA_DB = 5.5;

export const LLM_ACTIONS = [
  'FADER_DELTA',
  'EQ_ADJUST',
  'FX_SEND_DELTA',
  'MUTE',
  'APPLY_STYLE',
  'UNDO',
  'FEEDBACK_MODE',
] as const;

export type LlmAction = (typeof LLM_ACTIONS)[number];

export interface LlmFaderDelta {
  action: 'FADER_DELTA';
  targetRole?: string;
  targetChannel?: string;
  deltaDb: number;
}

export interface LlmEqAdjust {
  action: 'EQ_ADJUST';
  targetRole?: string;
  targetChannel?: string;
  freqHz: number;
  gainDeltaDb: number;
  q: number;
}

export interface LlmFxSendDelta {
  action: 'FX_SEND_DELTA';
  targetRole?: string;
  targetChannel?: string;
  busIndex: number;
  deltaDb: number;
}

export interface LlmMute {
  action: 'MUTE';
  targetRole?: string;
  targetChannel?: string;
  muted: boolean;
}

export interface LlmApplyStyle {
  action: 'APPLY_STYLE';
  styleId: string;
}

export interface LlmUndo {
  action: 'UNDO';
}

export interface LlmFeedbackMode {
  action: 'FEEDBACK_MODE';
  mode: 0 | 1 | 2;
}

export type LlmCommand =
  | LlmFaderDelta
  | LlmEqAdjust
  | LlmFxSendDelta
  | LlmMute
  | LlmApplyStyle
  | LlmUndo
  | LlmFeedbackMode;

export interface ConsoleContextInput {
  kind: string;
  currentStyleId: string;
  state: ConsoleState;
}

export type LlmAnalyzeResult =
  | { ok: true; commands: LlmCommand[]; clamped: boolean }
  | { ok: false; reason: 'NO_KEY' | 'TIMEOUT' | 'BAD_JSON' | 'HTTP' | 'EMPTY'; message: string };

export interface LlmClientOptions {
  /** 없으면 환경 변수 GEMINI_API_KEY를 읽습니다. 값을 기록하지 마세요 */
  apiKey?: string;
  timeoutMs?: number;
  model?: string;
  fetchImpl?: typeof fetch;
}

const DEFAULT_MODEL = 'gemini-2.0-flash';

/** 현장 표현을 숫자 기준으로 적어 둔 안내문. 화면이 아니라 엔진만 씁니다 */
export const LLM_SYSTEM_PROMPT = `당신은 예배·행사 음향 콘솔의 명령을 JSON으로만 번역합니다.
설명 문장, 마크다운, 코드 울타리를 쓰지 마세요. 응답은 JSON 배열 하나여야 합니다.

허용 action:
- FADER_DELTA: targetRole 또는 targetChannel, deltaDb
- EQ_ADJUST: targetRole 또는 targetChannel, freqHz, gainDeltaDb, q
- FX_SEND_DELTA: targetRole 또는 targetChannel, busIndex(잔향은 보통 0), deltaDb
- MUTE: targetRole 또는 targetChannel, muted(true/false)
- APPLY_STYLE: styleId (worship, sermon, prayer, video)
- UNDO: 추가 값 없음
- FEEDBACK_MODE: mode (0 끄기, 1 사전 점검, 2 행사 중 보호)

역할 표찰:
- worship_leader: 인도자, 인도, host
- vocal: 보컬, 성가대, chorus, choir, lead_vocal
- keys: 건반
- guitar: 기타
- preacher: 설교자, 설교
- playback: 재생, 영상

강도 기준:
- 「살짝」「조금」은 ±1.5dB
- 「적당히」「좀」은 ±2.5dB
- 「많이」「확」은 ±4.5dB
- 한 번에 ±5.5dB를 넘기지 마세요. 올리라는 말은 양수, 내리라는 말은 음수입니다.

음색 기준:
- 「먹먹해」「답답해」: 250~400Hz를 약 2dB 깎고, 3~5kHz를 조금 올립니다.
- 「날카로워」「쏴」: 2.5~4kHz를 깎습니다.
- 「울려」「웅웅거려」: 120~250Hz를 깎고, 잔향 센드를 줄입니다.

예시 입력: 인도자 목소리가 먹먹하니까 맑게 빼주고 조금만 키워줘
예시 출력:
[
  {"action":"EQ_ADJUST","targetRole":"worship_leader","freqHz":300,"gainDeltaDb":-2.0,"q":1.8},
  {"action":"EQ_ADJUST","targetRole":"worship_leader","freqHz":4000,"gainDeltaDb":1.5,"q":1.2},
  {"action":"FADER_DELTA","targetRole":"worship_leader","deltaDb":1.5}
]

함께 보낸 콘솔 요약을 보고 정확한 역할 또는 채널 번호를 고르세요.`;

/** 분석 요청에 넣을 현재 콘솔 요약입니다 */
export function buildConsoleContext(input: ConsoleContextInput): string {
  const lines = [
    `연결된 기종: ${input.kind}`,
    `현재 적용된 스타일: ${input.currentStyleId}`,
    '채널 목록:',
  ];
  for (const channel of Object.values(input.state.channels)) {
    const muteText = channel.mute ? '음소거' : '소리 켜짐';
    lines.push(
      `- ${channel.channelId} 이름=${channel.name} 역할=${channel.role || '없음'} 페이더=${channel.faderDb.toFixed(1)}dB ${muteText}`,
    );
  }
  return lines.join('\n');
}

/** 역할 표찰이나 채널 번호로 대상 채널을 찾습니다 */
export function resolveTargetChannels(
  state: ConsoleState,
  target: { targetRole?: string; targetChannel?: string },
): string[] {
  if (target.targetChannel) {
    const id = target.targetChannel.trim();
    return state.channels[id] ? [id] : [];
  }
  const role = target.targetRole?.trim();
  if (!role) return [];
  return Object.values(state.channels)
    .filter((channel) => roleMatchesAny(channel.role, [role]) || roleMatchesAny(channel.name, [role]))
    .map((channel) => channel.channelId);
}

function clampDelta(value: number): { value: number; clamped: boolean } {
  if (value > LLM_MAX_DELTA_DB) return { value: LLM_MAX_DELTA_DB, clamped: true };
  if (value < -LLM_MAX_DELTA_DB) return { value: -LLM_MAX_DELTA_DB, clamped: true };
  return { value, clamped: false };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readTarget(record: Record<string, unknown>): { targetRole?: string; targetChannel?: string } | null {
  const targetRole = typeof record.targetRole === 'string' ? record.targetRole.trim() : '';
  const targetChannel = typeof record.targetChannel === 'string' ? record.targetChannel.trim() : '';
  if (!targetRole && !targetChannel) return null;
  return {
    ...(targetRole ? { targetRole } : {}),
    ...(targetChannel ? { targetChannel } : {}),
  };
}

function readFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * 모델이 준 글자를 JSON 명령 배열로만 받습니다.
 * 모양이 다르면 거부하고, ±5.5dB를 넘는 값은 잘라 냅니다.
 */
export function parseLlmCommands(raw: string): LlmAnalyzeResult {
  const text = raw.trim();
  if (!text) {
    return { ok: false, reason: 'EMPTY', message: '인공지능이 빈 답을 보냈습니다' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, reason: 'BAD_JSON', message: '인공지능 답이 JSON 명령 배열이 아닙니다' };
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { ok: false, reason: 'BAD_JSON', message: '인공지능 답이 JSON 명령 배열이 아닙니다' };
  }

  const commands: LlmCommand[] = [];
  let clamped = false;
  for (const item of parsed) {
    const record = asRecord(item);
    if (!record || typeof record.action !== 'string') {
      return { ok: false, reason: 'BAD_JSON', message: '명령에 action이 없습니다' };
    }
    const action = record.action;
    if (action === 'UNDO') {
      commands.push({ action: 'UNDO' });
      continue;
    }
    if (action === 'APPLY_STYLE') {
      if (typeof record.styleId !== 'string' || !record.styleId.trim()) {
        return { ok: false, reason: 'BAD_JSON', message: '스타일 번호가 없습니다' };
      }
      commands.push({ action: 'APPLY_STYLE', styleId: record.styleId.trim() });
      continue;
    }
    if (action === 'FEEDBACK_MODE') {
      const mode = record.mode;
      if (mode !== 0 && mode !== 1 && mode !== 2) {
        return { ok: false, reason: 'BAD_JSON', message: '되울림 방지 모드가 올바르지 않습니다' };
      }
      commands.push({ action: 'FEEDBACK_MODE', mode });
      continue;
    }

    const target = readTarget(record);
    if (!target) {
      return { ok: false, reason: 'BAD_JSON', message: '역할 또는 채널 번호가 없습니다' };
    }

    if (action === 'FADER_DELTA') {
      const delta = readFinite(record.deltaDb);
      if (delta === null) return { ok: false, reason: 'BAD_JSON', message: '페이더 변화량이 없습니다' };
      const limited = clampDelta(delta);
      clamped = clamped || limited.clamped;
      commands.push({ action: 'FADER_DELTA', ...target, deltaDb: limited.value });
      continue;
    }
    if (action === 'EQ_ADJUST') {
      const freqHz = readFinite(record.freqHz);
      const gain = readFinite(record.gainDeltaDb);
      const q = record.q === undefined ? 1 : readFinite(record.q);
      if (freqHz === null || freqHz <= 0 || gain === null || q === null || q <= 0) {
        return { ok: false, reason: 'BAD_JSON', message: 'EQ 값이 올바르지 않습니다' };
      }
      const limited = clampDelta(gain);
      clamped = clamped || limited.clamped;
      commands.push({ action: 'EQ_ADJUST', ...target, freqHz, gainDeltaDb: limited.value, q });
      continue;
    }
    if (action === 'FX_SEND_DELTA') {
      const delta = readFinite(record.deltaDb);
      const busIndex = record.busIndex === undefined ? 0 : readFinite(record.busIndex);
      if (delta === null || busIndex === null || busIndex < 0 || !Number.isInteger(busIndex)) {
        return { ok: false, reason: 'BAD_JSON', message: '잔향 센드 값이 올바르지 않습니다' };
      }
      const limited = clampDelta(delta);
      clamped = clamped || limited.clamped;
      commands.push({ action: 'FX_SEND_DELTA', ...target, busIndex, deltaDb: limited.value });
      continue;
    }
    if (action === 'MUTE') {
      if (typeof record.muted !== 'boolean') {
        return { ok: false, reason: 'BAD_JSON', message: '음소거 값이 올바르지 않습니다' };
      }
      commands.push({ action: 'MUTE', ...target, muted: record.muted });
      continue;
    }
    return { ok: false, reason: 'BAD_JSON', message: `허용하지 않는 명령입니다: ${action}` };
  }
  return { ok: true, commands, clamped };
}

function readApiKey(explicit?: string): string {
  const value = explicit ?? process.env.GEMINI_API_KEY ?? '';
  return value.trim();
}

function extractModelText(payload: unknown): string | null {
  const root = asRecord(payload);
  const candidates = root?.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const first = asRecord(candidates[0]);
  const content = asRecord(first?.content);
  const parts = content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) return null;
  const part = asRecord(parts[0]);
  return typeof part?.text === 'string' ? part.text : null;
}

export class LlmClient {
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: LlmClientOptions = {}) {
    this.apiKey = readApiKey(options.apiKey);
    this.timeoutMs = options.timeoutMs ?? LLM_TIMEOUT_MS;
    this.model = options.model ?? process.env.GEMINI_MODEL ?? DEFAULT_MODEL;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  hasKey(): boolean {
    return this.apiKey.length > 0;
  }

  /** 문장과 콘솔 요약을 보내고, 검증된 명령 배열만 돌려줍니다 */
  async analyze(utterance: string, context: ConsoleContextInput): Promise<LlmAnalyzeResult> {
    if (!this.apiKey) {
      return {
        ok: false,
        reason: 'NO_KEY',
        message: '인공지능 열쇠가 없어 문장을 해석하지 못했습니다. 콘솔은 그대로 둡니다',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: LLM_SYSTEM_PROMPT }] },
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `${buildConsoleContext(context)}\n\n지시: ${utterance.trim()}`,
                },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.1,
          },
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        return {
          ok: false,
          reason: 'HTTP',
          message: '인공지능 서버가 요청을 받지 못했습니다. 콘솔은 그대로 둡니다',
        };
      }
      const payload = (await response.json()) as unknown;
      const text = extractModelText(payload);
      if (!text) {
        return { ok: false, reason: 'EMPTY', message: '인공지능이 빈 답을 보냈습니다. 콘솔은 그대로 둡니다' };
      }
      return parseLlmCommands(text);
    } catch (error) {
      const aborted = error instanceof Error && error.name === 'AbortError';
      if (aborted) {
        return {
          ok: false,
          reason: 'TIMEOUT',
          message: '인공지능 응답이 3.5초 안에 오지 않았습니다. 콘솔은 그대로 둡니다',
        };
      }
      return {
        ok: false,
        reason: 'HTTP',
        message: '인공지능에 연결하지 못했습니다. 콘솔은 그대로 둡니다',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
