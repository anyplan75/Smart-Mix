/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 2단계 자동 되울림 방지 엔진입니다.
 * Ui24R/Ui12는 기기 안 AFS2 필터를 다루고,
 * XR16/X32/M32는 RTA 스펙트럼을 보고 좁은 노치를 겁니다.
 * 바이올린처럼 길게 이어지는 악기 소리는 되울림으로 보지 않습니다.
 */

import type { ConsoleCapabilities, ConsoleState } from '@console-ai-hub/shared';
import type { BaseConsoleAdapter } from '../adapters/base-adapter.js';
import { isManualOverrideActive } from '../core/safety-guard.js';

/** 0=끔, 1=사운드체크, 2=공연 보호 */
export type FeedbackMode = 0 | 1 | 2;

export const FEEDBACK_MODE_OFF: FeedbackMode = 0;
export const FEEDBACK_MODE_SOUNDCHECK: FeedbackMode = 1;
export const FEEDBACK_MODE_LIVE_PROTECT: FeedbackMode = 2;

export const DEFAULT_HOLD_MS = 400;
export const DEFAULT_MAX_LIVE_CUT_DB = -6;

export interface RtaBin {
  freqHz: number;
  levelDb: number;
}

export interface RtaFrame {
  timestamp: number;
  bins: RtaBin[];
}

export interface AppliedFilter {
  kind: 'fixed' | 'live';
  path: 'afs2' | 'eq-notch';
  slot: number;
  freqHz: number;
  gainDb: number;
  q: number;
  channelId?: string;
}

export interface FeedbackDetectResult {
  freqHz: number;
  q: number;
  riseDb: number;
  heldMs: number;
  highQ: boolean;
  rapidRise: boolean;
  heldLongEnough: boolean;
  shouldApply: boolean;
}

export interface FeedbackEngineOptions {
  capabilities: ConsoleCapabilities;
  adapter?: BaseConsoleAdapter;
  holdMs?: number;
  maxLiveCutDb?: number;
  minQ?: number;
  riseDb?: number;
  prominenceDb?: number;
  targetChannelId?: string;
  now?: () => number;
}

interface NotchAdapter extends BaseConsoleAdapter {
  setMasterNotch(
    slot: number,
    notch: { frequencyHz: number; gainDb: number; q: number; enabled: boolean },
  ): Promise<void>;
  readMasterNotch(
    slot: number,
  ): Promise<{ frequencyHz: number; gainDb: number; q: number; enabled: boolean }>;
  setChannelDetail?: (
    ch: string,
    detail: { kind: 'eq'; band: number; field: 'frequencyHz' | 'gainDb' | 'q' | 'enabled' },
    value: number | boolean,
  ) => Promise<void>;
  readBackDetail?: (
    ch: string,
    detail: { kind: 'eq'; band: number; field: 'frequencyHz' | 'gainDb' | 'q' | 'enabled' },
  ) => Promise<number | boolean>;
}

interface AfsAdapter extends BaseConsoleAdapter {
  setAfs2Enabled(enabled: boolean): Promise<void>;
  setAfs2Filter(
    kind: 'fixed' | 'live',
    slot: number,
    filter: { freqHz: number; gainDb: number; q: number; enabled: boolean },
  ): Promise<void>;
  readAfs2Filter(
    kind: 'fixed' | 'live',
    slot: number,
  ): Promise<{ freqHz: number; gainDb: number; q: number; enabled: boolean }>;
  clearAfs2LiveFilters(): Promise<void>;
}

interface PeakTrack {
  freqHz: number;
  firstSeen: number;
  lastLevelDb: number;
  rose: boolean;
}

export class FeedbackEngine {
  private mode: FeedbackMode = FEEDBACK_MODE_OFF;
  private holdMs: number;
  private maxLiveCutDb: number;
  private readonly minQ: number;
  private readonly riseDb: number;
  private readonly prominenceDb: number;
  private readonly capabilities: ConsoleCapabilities;
  private readonly adapter: BaseConsoleAdapter | undefined;
  private readonly targetChannelId: string | undefined;
  private readonly now: () => number;
  private previous: RtaFrame | null = null;
  private peak: PeakTrack | null = null;
  private liveFilters: AppliedFilter[] = [];
  private fixedFilters: AppliedFilter[] = [];
  private history: AppliedFilter[] = [];
  private lastState: ConsoleState | null = null;

  constructor(options: FeedbackEngineOptions) {
    this.capabilities = options.capabilities;
    this.adapter = options.adapter;
    this.holdMs = options.holdMs ?? DEFAULT_HOLD_MS;
    this.maxLiveCutDb = options.maxLiveCutDb ?? DEFAULT_MAX_LIVE_CUT_DB;
    this.minQ = options.minQ ?? 8;
    this.riseDb = options.riseDb ?? 6;
    this.prominenceDb = options.prominenceDb ?? 8;
    this.targetChannelId = options.targetChannelId;
    this.now = options.now ?? Date.now;
  }

  getMode(): FeedbackMode {
    return this.mode;
  }

  setMode(mode: FeedbackMode): void {
    this.mode = mode;
    this.peak = null;
  }

  setHoldMs(holdMs: number): void {
    this.holdMs = Math.max(0, holdMs);
  }

  setMaxLiveCutDb(maxLiveCutDb: number): void {
    this.maxLiveCutDb = maxLiveCutDb > 0 ? -maxLiveCutDb : maxLiveCutDb;
  }

  getMaxLiveCutDb(): number {
    return this.maxLiveCutDb;
  }

  /** 내장 AFS2가 있으면 afs2, 없으면 EQ 노치 경로 */
  getApplyPath(): 'afs2' | 'eq-notch' {
    return this.capabilities.hasBuiltInAfs || this.capabilities.hasFeedbackSuppressor ? 'afs2' : 'eq-notch';
  }

  getLiveFilters(): AppliedFilter[] {
    return this.liveFilters.map((item) => ({ ...item }));
  }

  getFixedFilters(): AppliedFilter[] {
    return this.fixedFilters.map((item) => ({ ...item }));
  }

  rememberState(state: ConsoleState): void {
    this.lastState = state;
  }

  /**
   * RTA 한 장을 보고, 모드에 따라 필터를 걸지 결정합니다.
   * 모드 0이면 아무 것도 하지 않습니다.
   */
  async ingest(frame: RtaFrame): Promise<AppliedFilter | null> {
    if (this.mode === FEEDBACK_MODE_OFF) {
      this.previous = frame;
      return null;
    }
    const detected = this.analyze(frame);
    this.previous = frame;
    if (!detected?.shouldApply) return null;
    if (this.alreadyCovered(detected.freqHz)) return null;
    if (this.targetChannelId && this.lastState && this.isChannelBlocked(this.targetChannelId)) {
      return null;
    }
    const kind: 'fixed' | 'live' = this.mode === FEEDBACK_MODE_SOUNDCHECK ? 'fixed' : 'live';
    const requested = kind === 'live' ? -12 : -9;
    const cut = kind === 'live' ? this.clampCut(requested) : requested;
    return this.applyFilter(kind, detected.freqHz, cut, Math.max(detected.q, this.minQ));
  }

  /** 스펙트럼만 보고 3중 조건을 계산합니다. 시험과 화면 표시에 씁니다 */
  analyze(frame: RtaFrame): FeedbackDetectResult | null {
    const peak = findPeak(frame.bins);
    if (!peak) return null;
    const q = estimateQ(frame.bins, peak.index);
    const highQ = q >= this.minQ && peak.prominenceDb >= this.prominenceDb;
    const previousLevel = previousLevelAt(this.previous, peak.freqHz);
    const riseDb = previousLevel === null ? 0 : peak.levelDb - previousLevel;
    const now = Number.isFinite(frame.timestamp) ? frame.timestamp : this.now();
    if (!this.peak || Math.abs(this.peak.freqHz - peak.freqHz) > peak.freqHz * 0.03) {
      this.peak = { freqHz: peak.freqHz, firstSeen: now, lastLevelDb: peak.levelDb, rose: riseDb >= this.riseDb };
    } else {
      this.peak.lastLevelDb = peak.levelDb;
      if (riseDb >= this.riseDb) this.peak.rose = true;
    }
    const rapidRise = this.peak.rose;
    const heldMs = now - this.peak.firstSeen;
    const neededHold = this.mode === FEEDBACK_MODE_SOUNDCHECK ? Math.min(this.holdMs, 80) : this.holdMs;
    const heldLongEnough = heldMs >= neededHold;
    const liveReady = highQ && rapidRise && heldLongEnough;
    const soundcheckReady = highQ && (rapidRise || heldLongEnough);
    return {
      freqHz: peak.freqHz,
      q,
      riseDb,
      heldMs,
      highQ,
      rapidRise,
      heldLongEnough,
      shouldApply: this.mode === FEEDBACK_MODE_LIVE_PROTECT ? liveReady : this.mode === FEEDBACK_MODE_SOUNDCHECK && soundcheckReady,
    };
  }

  /** 실시간 필터만 지웁니다. 사운드체크 때 잠근 고정 필터는 남깁니다 */
  async resetLiveFilters(): Promise<void> {
    const adapter = this.adapter;
    if (this.getApplyPath() === 'afs2') {
      const afs = asAfsAdapter(adapter);
      if (afs) await afs.clearAfs2LiveFilters();
    } else {
      const notch = asNotchAdapter(adapter);
      if (notch) {
        for (const filter of this.liveFilters) {
          await notch.setMasterNotch(filter.slot, {
            frequencyHz: filter.freqHz,
            gainDb: 0,
            q: 1,
            enabled: false,
          });
        }
      }
    }
    this.liveFilters = [];
    this.history = this.history.filter((item) => item.kind !== 'live');
  }

  /** 직전에 건 필터 하나만 취소합니다 */
  async undoLastFilter(): Promise<AppliedFilter | null> {
    const last = this.history.pop();
    if (!last) return null;
    await this.clearOne(last);
    if (last.kind === 'live') {
      this.liveFilters = this.liveFilters.filter((item) => item.slot !== last.slot || item.path !== last.path);
    } else {
      this.fixedFilters = this.fixedFilters.filter((item) => item.slot !== last.slot || item.path !== last.path);
    }
    return last;
  }

  /** 같은 주파수에 이미 필터가 있으면 다시 걸지 않습니다 */
  private alreadyCovered(freqHz: number): boolean {
    const all = [...this.liveFilters, ...this.fixedFilters];
    return all.some((item) => Math.abs(item.freqHz - freqHz) <= Math.max(20, freqHz * 0.03));
  }

  private clampCut(gainDb: number): number {
    if (gainDb < this.maxLiveCutDb) return this.maxLiveCutDb;
    return gainDb;
  }

  private isChannelBlocked(channelId: string): boolean {
    const channel = this.lastState?.channels[channelId];
    if (!channel) return true;
    if (channel.recallSafe) return true;
    return isManualOverrideActive(channel, this.now());
  }

  private async applyFilter(
    kind: 'fixed' | 'live',
    freqHz: number,
    gainDb: number,
    q: number,
  ): Promise<AppliedFilter> {
    const path = this.getApplyPath();
    const list = kind === 'live' ? this.liveFilters : this.fixedFilters;
    const slot = list.length;
    const applied: AppliedFilter = {
      kind,
      path,
      slot,
      freqHz,
      gainDb,
      q,
      ...(this.targetChannelId ? { channelId: this.targetChannelId } : {}),
    };

    if (path === 'afs2') {
      const afs = asAfsAdapter(this.adapter);
      if (afs) {
        await afs.setAfs2Enabled(true);
        await afs.setAfs2Filter(kind, slot, { freqHz, gainDb, q, enabled: true });
        const verified = await afs.readAfs2Filter(kind, slot);
        if (!verified.enabled || Math.abs(verified.freqHz - freqHz) > 2) {
          throw new Error('AFS2 필터를 콘솔에서 확인하지 못했습니다');
        }
      }
    } else if (this.targetChannelId) {
      await this.writeChannelNotch(this.targetChannelId, slot, freqHz, gainDb, q, true);
    } else {
      const notch = asNotchAdapter(this.adapter);
      if (notch) {
        await notch.setMasterNotch(slot, { frequencyHz: freqHz, gainDb, q, enabled: true });
        const verified = await notch.readMasterNotch(slot);
        if (!verified.enabled || Math.abs(verified.frequencyHz - freqHz) > 2) {
          throw new Error('마스터 노치를 콘솔에서 확인하지 못했습니다');
        }
      }
    }

    list.push(applied);
    this.history.push(applied);
    this.peak = null;
    return applied;
  }

  private async writeChannelNotch(
    channelId: string,
    slot: number,
    freqHz: number,
    gainDb: number,
    q: number,
    enabled: boolean,
  ): Promise<void> {
    const adapter = this.adapter as NotchAdapter | undefined;
    if (!adapter?.setChannelDetail || !adapter.readBackDetail) return;
    const band = Math.min(slot, Math.max(0, this.capabilities.eqBandCount - 1));
    await adapter.setChannelDetail(channelId, { kind: 'eq', band, field: 'frequencyHz' }, freqHz);
    await adapter.setChannelDetail(channelId, { kind: 'eq', band, field: 'gainDb' }, gainDb);
    await adapter.setChannelDetail(channelId, { kind: 'eq', band, field: 'q' }, q);
    await adapter.setChannelDetail(channelId, { kind: 'eq', band, field: 'enabled' }, enabled);
    const verifiedGain = Number(await adapter.readBackDetail(channelId, { kind: 'eq', band, field: 'gainDb' }));
    if (Math.abs(verifiedGain - gainDb) > 0.4) {
      throw new Error(`${channelId} 노치를 콘솔에서 확인하지 못했습니다`);
    }
  }

  private async clearOne(filter: AppliedFilter): Promise<void> {
    if (filter.path === 'afs2') {
      const afs = asAfsAdapter(this.adapter);
      if (afs) {
        await afs.setAfs2Filter(filter.kind, filter.slot, {
          freqHz: filter.freqHz,
          gainDb: 0,
          q: filter.q,
          enabled: false,
        });
      }
      return;
    }
    if (filter.channelId) {
      await this.writeChannelNotch(filter.channelId, filter.slot, filter.freqHz, 0, 1, false);
      return;
    }
    const notch = asNotchAdapter(this.adapter);
    if (notch) {
      await notch.setMasterNotch(filter.slot, {
        frequencyHz: filter.freqHz,
        gainDb: 0,
        q: 1,
        enabled: false,
      });
    }
  }
}

function findPeak(bins: readonly RtaBin[]): { index: number; freqHz: number; levelDb: number; prominenceDb: number } | null {
  if (bins.length === 0) return null;
  let index = 0;
  for (let i = 1; i < bins.length; i += 1) {
    if ((bins[i]?.levelDb ?? -999) > (bins[index]?.levelDb ?? -999)) index = i;
  }
  const peak = bins[index];
  if (!peak) return null;
  const left = bins[index - 1]?.levelDb ?? peak.levelDb - 20;
  const right = bins[index + 1]?.levelDb ?? peak.levelDb - 20;
  const neighbor = Math.max(left, right);
  return {
    index,
    freqHz: peak.freqHz,
    levelDb: peak.levelDb,
    prominenceDb: peak.levelDb - neighbor,
  };
}

function estimateQ(bins: readonly RtaBin[], index: number): number {
  const peak = bins[index];
  if (!peak) return 0;
  const half = peak.levelDb - 3;
  let left = index;
  let right = index;
  while (left > 0 && (bins[left - 1]?.levelDb ?? -999) >= half) left -= 1;
  while (right < bins.length - 1 && (bins[right + 1]?.levelDb ?? -999) >= half) right += 1;
  const leftHz = bins[left]?.freqHz ?? peak.freqHz;
  const rightHz = bins[right]?.freqHz ?? peak.freqHz;
  const bandwidth = Math.max(1, rightHz - leftHz);
  return peak.freqHz / bandwidth;
}

function previousLevelAt(previous: RtaFrame | null, freqHz: number): number | null {
  if (!previous || previous.bins.length === 0) return null;
  let best = previous.bins[0];
  let distance = Number.POSITIVE_INFINITY;
  for (const bin of previous.bins) {
    const next = Math.abs(bin.freqHz - freqHz);
    if (next < distance) {
      distance = next;
      best = bin;
    }
  }
  return best?.levelDb ?? null;
}

function asAfsAdapter(adapter: BaseConsoleAdapter | undefined): AfsAdapter | null {
  if (!adapter) return null;
  const maybe = adapter as AfsAdapter;
  if (typeof maybe.setAfs2Filter === 'function' && typeof maybe.clearAfs2LiveFilters === 'function') {
    return maybe;
  }
  return null;
}

function asNotchAdapter(adapter: BaseConsoleAdapter | undefined): NotchAdapter | null {
  if (!adapter) return null;
  const maybe = adapter as NotchAdapter;
  if (typeof maybe.setMasterNotch === 'function' && typeof maybe.readMasterNotch === 'function') {
    return maybe;
  }
  return null;
}
