/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 역할 표찰을 기준으로 스타일을 적용합니다.
 * 채널 번호가 아니라 "인도자", "보컬" 같은 역할로 규칙을 찾고,
 * 지금 콘솔 값에서 상대값으로 계산합니다.
 * JSON 파일로 저장·불러오기·복제·삭제를 하며,
 * 콘솔 EQ 밴드 수에 맞춰 우선순위가 높은 규칙만 남깁니다.
 */

import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { dataDir } from '../runtime-paths.js';
import type { ChannelState, ConsoleCapabilities, ConsoleState, EqBandState } from '@console-ai-hub/shared';
import type { BaseConsoleAdapter, ChannelParam, ChannelParamValue } from '../adapters/base-adapter.js';
import type { ChannelDetail, DetailValue } from '../core/channel-detail.js';
import { rampChannelFader } from '../core/ramper.js';
import { evaluateChannelCommand, filterAutomatableChannels } from '../core/safety-guard.js';
import { nearlyEqual } from '../core/units.js';

/** 페이더를 어떻게 움직일지 */
export type StyleFaderMode = 'keep' | 'delta' | 'relative' | 'mute' | 'down' | 'unmute';

export interface StyleFaderRule {
  mode: StyleFaderMode;
  /** 지금 값에서 더할 양 (dB) */
  deltaDb?: number;
  /** relative 모드: 기준 역할의 평균 페이더 */
  relativeToRoles?: string[];
  /** relative 모드: 기준 평균에 더할 양 (dB). 예: 인도자 = 성가대 평균 + 2.5 */
  offsetDb?: number;
  /** down 모드: 얼마나 내릴지 (dB). 기본 20 */
  downDb?: number;
}

/** 주파수 기준 EQ 한 줄. 밴드 번호가 아니라 Hz와 우선순위를 적습니다 */
export interface StyleEqRule {
  frequencyHz: number;
  /** 지금 값에서 더할 양 (dB). 음수면 깎습니다 */
  deltaDb: number;
  q?: number;
  /** 숫자가 클수록 중요합니다. 밴드가 모자라면 높은 쪽만 남깁니다 */
  priority: number;
}

export interface StyleSendRule {
  /** FX1은 보통 0번 버스입니다 */
  busIndex: number;
  deltaDb: number;
}

/** 역할 하나에 적용하는 스타일 규칙 */
export interface StyleRoleRule {
  /** 이 규칙이 맞는 역할 이름들. 영어 id와 한국어 표찰을 같이 적습니다 */
  roles: string[];
  fader?: StyleFaderRule;
  mute?: boolean;
  hpfHz?: number;
  eq?: StyleEqRule[];
  sends?: StyleSendRule[];
}

/** JSON 파일 한 개에 담기는 스타일 */
export interface StyleDocument {
  id: string;
  name: string;
  hint: string;
  /** 찬양팀·기도회는 켜고, 설교·영상 상영은 끕니다 */
  enableAudioLightSync: boolean;
  rules: StyleRoleRule[];
}

export interface StyleCard {
  id: string;
  name: string;
  hint: string;
}

export interface PlannedEq {
  band: number;
  frequencyHz: number;
  gainDb: number;
  q: number;
}

export interface PlannedChannel {
  channelId: string;
  role: string;
  faderDb?: number;
  mute?: boolean;
  hpfHz?: number;
  eq: PlannedEq[];
  sends: Array<{ busIndex: number; levelDb: number }>;
}

export interface StylePlan {
  style: StyleDocument;
  channels: PlannedChannel[];
  skippedChannelIds: string[];
}

export interface StyleApplyOptions {
  durationMs?: number;
  now?: number;
}

export interface StyleApplyResult {
  changed: number;
  skippedChannelIds: string[];
}

interface DetailAdapter extends BaseConsoleAdapter {
  setChannelDetail(ch: string, detail: ChannelDetail, value: DetailValue): Promise<void>;
  readBackDetail(ch: string, detail: ChannelDetail): Promise<DetailValue>;
}

/** 현장 카드와 같은 기본 스타일 번호 */
export const DEFAULT_STYLE_IDS = ['worship', 'sermon', 'prayer', 'video'] as const;

const ROLE_GROUPS: Record<string, readonly string[]> = {
  worship_leader: ['worship_leader', '인도자', '인도', 'host'],
  vocal: ['vocal', 'chorus', 'lead_vocal', '보컬', '성가대', 'choir'],
  chorus: ['chorus', 'choir', '성가대', 'vocal', '보컬'],
  keys: ['keys', '건반', 'keyboard', 'piano'],
  guitar: ['guitar', '기타'],
  preacher: ['preacher', 'speech', '설교자', '설교'],
  playback: ['playback', 'video', 'bgm', '재생', '영상'],
};

/**
 * 컴파일된 파일 위치를 기준으로 스타일 폴더를 찾습니다.
 * macOS와 Windows에서 같은 방식입니다.
 */
export function defaultStylesDir(): string {
  return path.join(dataDir(), 'styles');
}

/** 오프라인에서도 쓸 수 있는 기본 스타일 4종 */
export function defaultStyleDocuments(): StyleDocument[] {
  return [
    {
      id: 'worship',
      name: '찬양팀',
      hint: '인도 목소리를 성가대보다 조금 앞에 두고, 노래와 악기를 정리합니다',
      enableAudioLightSync: true,
      rules: [
        {
          roles: ['worship_leader', '인도자', '인도', 'host'],
          fader: {
            mode: 'relative',
            relativeToRoles: ['vocal', 'chorus', '보컬', '성가대', 'choir'],
            offsetDb: 2.5,
          },
        },
        {
          roles: ['vocal', 'chorus', '보컬', '성가대', 'choir'],
          hpfHz: 120,
          eq: [
            { frequencyHz: 250, deltaDb: -2, q: 1.2, priority: 90 },
            { frequencyHz: 80, deltaDb: -1, q: 0.8, priority: 40 },
            { frequencyHz: 1000, deltaDb: -0.5, q: 1, priority: 30 },
            { frequencyHz: 4000, deltaDb: 0, q: 1, priority: 10 },
            { frequencyHz: 8000, deltaDb: 0.5, q: 0.8, priority: 20 },
            { frequencyHz: 12000, deltaDb: 0, q: 0.7, priority: 5 },
          ],
        },
        {
          roles: ['keys', '건반', 'guitar', '기타'],
          eq: [{ frequencyHz: 3000, deltaDb: -1.5, q: 1.4, priority: 95 }],
        },
      ],
    },
    {
      id: 'sermon',
      name: '설교',
      hint: '말씀 마이크는 또렷하게, 찬양 악기와 성가대는 내리거나 끕니다',
      enableAudioLightSync: false,
      rules: [
        {
          roles: ['preacher', 'speech', '설교자', '설교'],
          fader: { mode: 'delta', deltaDb: 1.5 },
          mute: false,
          hpfHz: 100,
          eq: [
            { frequencyHz: 250, deltaDb: -3, q: 1.1, priority: 90 },
            { frequencyHz: 3000, deltaDb: 2, q: 1.2, priority: 85 },
            { frequencyHz: 80, deltaDb: -2, q: 0.8, priority: 50 },
            { frequencyHz: 8000, deltaDb: 1, q: 0.9, priority: 40 },
            { frequencyHz: 1000, deltaDb: 0.5, q: 1, priority: 25 },
            { frequencyHz: 12000, deltaDb: 0.5, q: 0.7, priority: 15 },
          ],
        },
        {
          roles: [
            'worship_leader',
            '인도자',
            'vocal',
            'chorus',
            '보컬',
            '성가대',
            'keys',
            '건반',
            'guitar',
            '기타',
          ],
          fader: { mode: 'down', downDb: 20 },
          mute: true,
        },
      ],
    },
    {
      id: 'prayer',
      name: '기도회',
      hint: '인도와 건반을 중심으로 부드럽게 맞추고, 잔향을 조금 더합니다',
      enableAudioLightSync: true,
      rules: [
        {
          roles: ['worship_leader', '인도자', '인도', 'host'],
          fader: {
            mode: 'relative',
            relativeToRoles: ['keys', '건반'],
            offsetDb: 1,
          },
          mute: false,
          sends: [{ busIndex: 0, deltaDb: 3 }],
        },
        {
          roles: ['keys', '건반'],
          fader: { mode: 'keep' },
          mute: false,
          sends: [{ busIndex: 0, deltaDb: 3 }],
        },
        {
          roles: ['vocal', 'chorus', '보컬', '성가대'],
          fader: { mode: 'delta', deltaDb: -2 },
          sends: [{ busIndex: 0, deltaDb: 3 }],
        },
      ],
    },
    {
      id: 'video',
      name: '영상 상영',
      hint: '영상·배경음은 살리고, 무대 마이크는 끕니다',
      enableAudioLightSync: false,
      rules: [
        {
          roles: ['playback', 'video', 'bgm', '재생', '영상'],
          fader: { mode: 'unmute' },
          mute: false,
        },
        {
          roles: [
            'worship_leader',
            '인도자',
            'vocal',
            'chorus',
            '보컬',
            '성가대',
            'preacher',
            '설교자',
            'keys',
            '건반',
            'guitar',
            '기타',
          ],
          mute: true,
        },
      ],
    },
  ];
}

export class StyleEngine {
  private readonly stylesDir: string;

  constructor(stylesDir = defaultStylesDir()) {
    this.stylesDir = stylesDir;
  }

  getStylesDir(): string {
    return this.stylesDir;
  }

  /** 폴더가 없으면 만들고, 기본 스타일 파일이 없으면 적어 둡니다 */
  async ensureReady(): Promise<void> {
    await mkdir(this.stylesDir, { recursive: true });
    for (const style of defaultStyleDocuments()) {
      const file = this.filePath(style.id);
      try {
        await readFile(file, 'utf8');
      } catch {
        await this.writeDocument(style);
      }
    }
  }

  async list(): Promise<StyleCard[]> {
    await this.ensureReady();
    const names = await readdir(this.stylesDir);
    const cards: StyleCard[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const doc = await this.readDocument(path.join(this.stylesDir, name));
      cards.push({ id: doc.id, name: doc.name, hint: doc.hint });
    }
    const order = new Map<string, number>(DEFAULT_STYLE_IDS.map((id, index) => [id, index]));
    cards.sort((a, b) => (order.get(a.id) ?? 100) - (order.get(b.id) ?? 100) || a.name.localeCompare(b.name, 'ko'));
    return cards;
  }

  async load(styleId: string): Promise<StyleDocument> {
    await this.ensureReady();
    return this.readDocument(this.filePath(styleId));
  }

  async save(style: StyleDocument): Promise<StyleDocument> {
    await this.ensureReady();
    const next = normalizeDocument(style);
    await this.writeDocument(next);
    return next;
  }

  async clone(styleId: string, newId: string, newName?: string): Promise<StyleDocument> {
    const source = await this.load(styleId);
    const copy: StyleDocument = {
      ...structuredClone(source),
      id: sanitizeId(newId),
      name: newName?.trim() || `${source.name} 복사`,
      enableAudioLightSync: source.enableAudioLightSync,
    };
    return this.save(copy);
  }

  async delete(styleId: string): Promise<void> {
    await this.ensureReady();
    await unlink(this.filePath(styleId));
  }

  /**
   * 지금 콘솔 상태를 보고, 역할별로 목표값을 계산합니다.
   * 채널 번호는 쓰지 않고 역할 표찰만 봅니다.
   */
  plan(state: ConsoleState, style: StyleDocument, now = Date.now()): StylePlan {
    const automatable = new Set(filterAutomatableChannels(state, now).map((item) => item.channelId));
    const channels: PlannedChannel[] = [];
    const skippedChannelIds: string[] = [];

    for (const channel of Object.values(state.channels)) {
      const rule = findRuleForChannel(style, channel);
      if (!rule) continue;
      if (!automatable.has(channel.channelId)) {
        skippedChannelIds.push(channel.channelId);
        continue;
      }
      channels.push(planChannel(state, channel, rule));
    }

    return { style, channels, skippedChannelIds };
  }

  /**
   * 계산한 목표를 콘솔에 넣습니다.
   * 잠긴 채널·물리 우선 채널은 건너뛰고, 페이더는 기본 1500ms 동안 움직입니다.
   */
  async apply(
    adapter: BaseConsoleAdapter,
    state: ConsoleState,
    style: StyleDocument,
    options: StyleApplyOptions = {},
  ): Promise<StyleApplyResult> {
    const plan = this.plan(state, style, options.now);
    const durationMs = options.durationMs;
    // 채널을 하나씩 차례로 페이드하면 16채널에 20초 넘게 걸려 화면 단추가 그동안 멈춥니다.
    // 모든 채널을 동시에 페이드해서 전체가 한 번의 페이드 시간 안에 끝나게 합니다.
    const results = await Promise.all(
      plan.channels.map((target) => {
        const channel = state.channels[target.channelId];
        if (!channel) return Promise.resolve(false);
        return applyPlannedChannel(adapter, state, channel, target, durationMs);
      }),
    );
    const changed = results.filter(Boolean).length;

    return { changed, skippedChannelIds: plan.skippedChannelIds };
  }

  private filePath(styleId: string): string {
    return path.join(this.stylesDir, `${sanitizeId(styleId)}.json`);
  }

  private async writeDocument(style: StyleDocument): Promise<void> {
    const file = this.filePath(style.id);
    await writeFile(file, `${JSON.stringify(style, null, 2)}\n`, 'utf8');
  }

  private async readDocument(file: string): Promise<StyleDocument> {
    const raw = await readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as StyleDocument;
    return normalizeDocument(parsed);
  }
}

/** 역할 표찰이 규칙의 이름 중 하나와 맞는지 봅니다 */
export function roleMatchesAny(role: string, aliases: readonly string[]): boolean {
  const compact = compactRole(role);
  if (!compact) return false;
  for (const alias of aliases) {
    const key = compactRole(alias);
    if (!key) continue;
    if (compact === key) return true;
    const group = ROLE_GROUPS[key] ?? ROLE_GROUPS[alias];
    if (group?.some((item) => compactRole(item) === compact)) return true;
  }
  for (const [canonical, group] of Object.entries(ROLE_GROUPS)) {
    const inAliases = aliases.some((alias) => compactRole(alias) === compactRole(canonical) || group.includes(alias));
    if (!inAliases) continue;
    if (group.some((item) => compactRole(item) === compact)) return true;
  }
  return aliases.some((alias) => compact.includes(compactRole(alias)) && compactRole(alias).length >= 2);
}

/**
 * 스타일 EQ를 콘솔이 가진 밴드 수에 맞춥니다.
 * 6개 규칙이 있고 콘솔이 4밴드이면, 우선순위가 높은 4개만 남깁니다.
 */
export function approximateEqRules(
  rules: readonly StyleEqRule[],
  capabilities: ConsoleCapabilities,
  currentEq: readonly EqBandState[],
): PlannedEq[] {
  const keep = Math.max(0, capabilities.eqBandCount);
  if (keep === 0 || rules.length === 0 || currentEq.length === 0) return [];

  const ranked = [...rules].sort((a, b) => b.priority - a.priority || a.frequencyHz - b.frequencyHz);
  const picked = ranked.slice(0, keep);
  const used = new Set<number>();
  const planned: PlannedEq[] = [];

  for (const rule of picked) {
    let bestIndex = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let i = 0; i < currentEq.length; i += 1) {
      if (used.has(i)) continue;
      const band = currentEq[i];
      if (!band) continue;
      const distance = Math.abs(band.frequencyHz - rule.frequencyHz);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = i;
      }
    }
    if (bestIndex < 0) continue;
    used.add(bestIndex);
    const band = currentEq[bestIndex];
    if (!band) continue;
    planned.push({
      band: bestIndex,
      frequencyHz: band.frequencyHz,
      gainDb: clampDb(band.gainDb + rule.deltaDb),
      q: rule.q ?? band.q,
    });
  }

  planned.sort((a, b) => a.band - b.band);
  return planned;
}

function findRuleForChannel(style: StyleDocument, channel: ChannelState): StyleRoleRule | undefined {
  return style.rules.find((rule) => roleMatchesAny(channel.role, rule.roles));
}

function planChannel(state: ConsoleState, channel: ChannelState, rule: StyleRoleRule): PlannedChannel {
  const planned: PlannedChannel = {
    channelId: channel.channelId,
    role: channel.role,
    eq: [],
    sends: [],
  };

  const fader = computeFaderTarget(state, channel, rule.fader);
  if (fader !== undefined) planned.faderDb = fader;

  if (typeof rule.mute === 'boolean') planned.mute = rule.mute;
  else if (rule.fader?.mode === 'mute') planned.mute = true;
  else if (rule.fader?.mode === 'unmute') planned.mute = false;

  if (typeof rule.hpfHz === 'number') planned.hpfHz = rule.hpfHz;

  if (rule.eq && rule.eq.length > 0) {
    planned.eq = approximateEqRules(rule.eq, state.capabilities, channel.eq);
  }

  if (rule.sends) {
    for (const send of rule.sends) {
      const current = channel.sends.find((item) => item.busIndex === send.busIndex);
      if (!current) continue;
      planned.sends.push({
        busIndex: send.busIndex,
        levelDb: clampDb(current.levelDb + send.deltaDb),
      });
    }
  }

  return planned;
}

function computeFaderTarget(
  state: ConsoleState,
  channel: ChannelState,
  rule: StyleFaderRule | undefined,
): number | undefined {
  if (!rule || rule.mode === 'keep') return undefined;
  if (rule.mode === 'delta') {
    return clampDb(channel.faderDb + (rule.deltaDb ?? 0));
  }
  if (rule.mode === 'down') {
    return clampDb(channel.faderDb - (rule.downDb ?? 20));
  }
  if (rule.mode === 'mute') {
    return undefined;
  }
  if (rule.mode === 'unmute') {
    return channel.faderDb <= -60 ? 0 : undefined;
  }
  if (rule.mode === 'relative') {
    const refs = collectRoleFaders(state, rule.relativeToRoles ?? []);
    const offset = rule.offsetDb ?? 0;
    if (refs.length === 0) {
      return clampDb(channel.faderDb + offset);
    }
    const average = refs.reduce((sum, value) => sum + value, 0) / refs.length;
    return clampDb(average + offset);
  }
  return undefined;
}

function collectRoleFaders(state: ConsoleState, roles: readonly string[]): number[] {
  const values: number[] = [];
  for (const channel of Object.values(state.channels)) {
    if (roleMatchesAny(channel.role, roles)) values.push(channel.faderDb);
  }
  return values;
}

async function applyPlannedChannel(
  adapter: BaseConsoleAdapter,
  state: ConsoleState,
  channel: ChannelState,
  target: PlannedChannel,
  durationMs: number | undefined,
): Promise<boolean> {
  let changed = false;

  if (typeof target.faderDb === 'number' && !nearlyEqual(target.faderDb, channel.faderDb, 0.05)) {
    const decision = evaluateChannelCommand(state, {
      source: 'style',
      channelId: channel.channelId,
      param: 'faderDb',
      value: target.faderDb,
    });
    if (decision.action === 'ALLOW') {
      await rampChannelFader(adapter, channel.channelId, channel.faderDb, target.faderDb, {
        ...(durationMs !== undefined ? { durationMs, steps: 4 } : {}),
      });
      const verified = Number(await adapter.readBackParam(channel.channelId, 'faderDb'));
      if (!nearlyEqual(verified, target.faderDb, 0.4)) {
        throw new Error(`${channel.channelId} 스타일 페이더를 콘솔에서 확인하지 못했습니다`);
      }
      changed = true;
    }
  }

  if (typeof target.mute === 'boolean' && target.mute !== channel.mute) {
    if (await writeParamIfAllowed(adapter, state, channel.channelId, 'mute', target.mute)) {
      changed = true;
    }
  }

  if (typeof target.hpfHz === 'number' && !nearlyEqual(target.hpfHz, channel.hpfHz, 0.5)) {
    if (await writeParamIfAllowed(adapter, state, channel.channelId, 'hpfHz', target.hpfHz)) {
      changed = true;
    }
  }

  const detail = asDetailAdapter(adapter);
  if (detail) {
    for (const eq of target.eq) {
      const current = channel.eq[eq.band];
      if (!current) continue;
      if (!nearlyEqual(eq.gainDb, current.gainDb, 0.05)) {
        await detail.setChannelDetail(channel.channelId, { kind: 'eq', band: eq.band, field: 'gainDb' }, eq.gainDb);
        const verified = Number(
          await detail.readBackDetail(channel.channelId, { kind: 'eq', band: eq.band, field: 'gainDb' }),
        );
        if (!nearlyEqual(verified, eq.gainDb, 0.4)) {
          throw new Error(`${channel.channelId} 스타일 EQ를 콘솔에서 확인하지 못했습니다`);
        }
        changed = true;
      }
      if (eq.q !== undefined && !nearlyEqual(eq.q, current.q, 0.05)) {
        await detail.setChannelDetail(channel.channelId, { kind: 'eq', band: eq.band, field: 'q' }, eq.q);
        changed = true;
      }
    }
    for (const send of target.sends) {
      const current = channel.sends.find((item) => item.busIndex === send.busIndex);
      if (!current) continue;
      if (!nearlyEqual(send.levelDb, current.levelDb, 0.05)) {
        await detail.setChannelDetail(
          channel.channelId,
          { kind: 'send', busIndex: send.busIndex, field: 'levelDb' },
          send.levelDb,
        );
        const verified = Number(
          await detail.readBackDetail(channel.channelId, {
            kind: 'send',
            busIndex: send.busIndex,
            field: 'levelDb',
          }),
        );
        if (!nearlyEqual(verified, send.levelDb, 0.4)) {
          throw new Error(`${channel.channelId} 스타일 센드를 콘솔에서 확인하지 못했습니다`);
        }
        changed = true;
      }
    }
  }

  return changed;
}

async function writeParamIfAllowed(
  adapter: BaseConsoleAdapter,
  state: ConsoleState,
  channelId: string,
  param: ChannelParam,
  value: ChannelParamValue,
): Promise<boolean> {
  const decision = evaluateChannelCommand(state, {
    source: 'style',
    channelId,
    param,
    value,
  });
  if (decision.action !== 'ALLOW') return false;
  await adapter.setChannelParam(channelId, param, value);
  const verified = await adapter.readBackParam(channelId, param);
  if (typeof value === 'number' && typeof verified === 'number') {
    if (!nearlyEqual(verified, value, param === 'hpfHz' ? 2 : 0.4)) {
      throw new Error(`${channelId} 스타일 값을 콘솔에서 확인하지 못했습니다`);
    }
  } else if (verified !== value) {
    throw new Error(`${channelId} 스타일 값을 콘솔에서 확인하지 못했습니다`);
  }
  return true;
}

function asDetailAdapter(adapter: BaseConsoleAdapter): DetailAdapter | null {
  const maybe = adapter as DetailAdapter;
  if (typeof maybe.setChannelDetail === 'function' && typeof maybe.readBackDetail === 'function') {
    return maybe;
  }
  return null;
}

function normalizeDocument(style: StyleDocument): StyleDocument {
  if (!style || typeof style.id !== 'string' || typeof style.name !== 'string') {
    throw new Error('스타일 JSON 모양이 올바르지 않습니다');
  }
  const id = sanitizeId(style.id);
  return {
    id,
    name: style.name.trim() || style.id,
    hint: typeof style.hint === 'string' ? style.hint : '',
    enableAudioLightSync:
      typeof style.enableAudioLightSync === 'boolean'
        ? style.enableAudioLightSync
        : defaultAudioLightSync(id),
    rules: Array.isArray(style.rules) ? style.rules : [],
  };
}

/** 찬양팀·기도회만 소리-조명 연동을 켭니다. 설교자 목소리에는 조명이 반응하면 안 됩니다 */
export function defaultAudioLightSync(styleId: string): boolean {
  return styleId === 'worship' || styleId === 'prayer';
}

function sanitizeId(styleId: string): string {
  const id = styleId.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!id) throw new Error('스타일 번호가 비어 있습니다');
  return id;
}

function compactRole(role: string): string {
  return role.replace(/\s+/g, '').toLowerCase();
}

function clampDb(value: number): number {
  return Math.max(-90, Math.min(10, value));
}
