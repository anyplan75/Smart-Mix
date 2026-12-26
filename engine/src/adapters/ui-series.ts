/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 사운드크래프트 Ui24R / Ui12 연결기.
 * 기본은 WebSocket 80 포트이고, 시험할 때는 포트를 바꿀 수 있습니다.
 * 글자 명령(SETD/SETS)으로 값을 번역합니다.
 */

import WebSocket from 'ws';
import type { ChannelState, ConsoleState, IemControlCapabilities } from '@console-ai-hub/shared';
import { cloneConsoleState, createDefaultConsoleState } from '../core/default-state.js';
import {
  detailEquals,
  parseUiDetailPath,
  uiDetailPath,
  writeDetail,
  type ChannelDetail,
  type DetailValue,
} from '../core/channel-detail.js';
import { dbToUiMix, parseChannelNumber, uiMixToDb } from '../core/units.js';
import {
  type BaseConsoleAdapter,
  type ChannelParam,
  type ChannelParamValue,
  type PhysicalChangeCallback,
  type PhysicalChangeEvent,
} from './base-adapter.js';

export const UI_SERIES_DEFAULT_PORT = 80;
const ALIVE_INTERVAL_MS = 1000;
const READ_TIMEOUT_MS = 1500;
const LOCAL_WRITE_GRACE_MS = 250;

export interface UiSeriesAdapterOptions {
  host?: string;
  port?: number;
  kind?: 'UI24R' | 'UI12';
  timeoutMs?: number;
}

interface PathWaiter {
  path: string;
  resolve: (value: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class UiSeriesAdapter implements BaseConsoleAdapter {
  private readonly host: string;
  private readonly port: number;
  private readonly kind: 'UI24R' | 'UI12';
  private readonly timeoutMs: number;
  private socket: WebSocket | null = null;
  private state: ConsoleState;
  private cache = new Map<string, string>();
  private waiters: PathWaiter[] = [];
  private physicalListeners: PhysicalChangeCallback[] = [];
  private lastLocalWrite = new Map<string, number>();
  private aliveTimer: ReturnType<typeof setInterval> | null = null;
  private connected = false;
  private dumpReady: Promise<void> | null = null;
  /** 콘솔 질문을 한 줄로 세워, 동시에 같은 주소를 묻지 않게 합니다 */
  private ioChain: Promise<void> = Promise.resolve();
  /** 콘솔에서 읽은 채널 미터. 페이더 값이 아닙니다 */
  private meterCache: Record<string, number> = {};

  constructor(options: UiSeriesAdapterOptions = {}) {
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? UI_SERIES_DEFAULT_PORT;
    this.kind = options.kind ?? 'UI24R';
    this.timeoutMs = options.timeoutMs ?? READ_TIMEOUT_MS;
    this.state = createDefaultConsoleState(this.kind);
  }

  iemCapabilities(): IemControlCapabilities {
    return {
      method: 'UI_WS',
      methodLabel: `Ui 웹소켓 (${this.host}:${this.port})`,
      sendLevel: true,
      sendMute: true,
      busMaster: true,
      meters: true,
    };
  }

  async connect(): Promise<void> {
    if (this.connected) return;
    this.state.connection = 'connecting';
    const url = `ws://${this.host}:${this.port}`;
    const socket = new WebSocket(url);
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', (error) => reject(error));
    });
    this.dumpReady = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(), 300);
      socket.on('message', (data) => {
        this.handleRaw(String(data));
        if (this.cache.size > 0) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    await this.dumpReady;
    this.aliveTimer = setInterval(() => {
      this.sendRaw('3:::ALIVE');
    }, ALIVE_INTERVAL_MS);
    this.connected = true;
    this.state = await this.getFullState();
    this.state.connection = 'connected';
  }

  async disconnect(): Promise<void> {
    if (this.aliveTimer) {
      clearInterval(this.aliveTimer);
      this.aliveTimer = null;
    }
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      // 기다리는 쪽이 없어도 엔진 전체가 죽지 않게 거절을 삼킵니다
      void Promise.resolve().then(() => waiter.reject(new Error('연결이 끊어졌습니다'))).catch(() => undefined);
    }
    this.waiters = [];
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
    this.connected = false;
    this.state.connection = 'disconnected';
    this.meterCache = {};
  }

  getCachedMeters(): Record<string, number> {
    return { ...this.meterCache };
  }

  /** 콘솔 `GET^meters`로 채널 미터를 읽습니다. 페이더 값을 쓰지 않습니다 */
  async refreshMeters(): Promise<Record<string, number>> {
    return this.enqueueIo(() => this.readMetersNow());
  }

  private async readMetersNow(): Promise<Record<string, number>> {
    this.ensureConnected();
    const count = this.state.capabilities.channelCount;
    try {
      this.cache.delete('meters');
      const pending = this.waitForPath('meters');
      this.sendRaw('GET^meters');
      const raw = await pending;
      const values = raw.split(',').map((item) => Number(item.trim()));
      if (values.length >= count && values.every((item) => Number.isFinite(item))) {
        const next: Record<string, number> = {};
        for (let n = 1; n <= count; n += 1) {
          next[`ch${String(n).padStart(2, '0')}`] = values[n - 1] ?? -90;
        }
        this.meterCache = next;
        return this.getCachedMeters();
      }
    } catch {
      // 한 번에 못 읽으면 채널마다 다시 묻습니다
    }
    const next: Record<string, number> = {};
    for (let n = 1; n <= count; n += 1) {
      const path = `i.${n - 1}.meter`;
      this.cache.delete(path);
      const pending = this.waitForPath(path);
      this.sendRaw(`GET^${path}`);
      next[`ch${String(n).padStart(2, '0')}`] = Number(await pending);
    }
    this.meterCache = next;
    return this.getCachedMeters();
  }

  async getFullState(): Promise<ConsoleState> {
    return this.enqueueIo(() => this.readFullState());
  }

  private async readFullState(): Promise<ConsoleState> {
    this.ensureConnected();
    const count = this.state.capabilities.channelCount;
    for (let n = 1; n <= count; n += 1) {
      const channelId = `ch${String(n).padStart(2, '0')}`;
      const channel = this.requireChannel(channelId);
      channel.faderDb = asNumber(await this.readParamNow(channelId, 'faderDb'));
      channel.mute = asBoolean(await this.readParamNow(channelId, 'mute'));
      channel.gainDb = asNumber(await this.readParamNow(channelId, 'gainDb'));
      channel.hpfHz = asNumber(await this.readParamNow(channelId, 'hpfHz'));
      channel.name = String(await this.readParamNow(channelId, 'name'));
    }
    const busCount = this.state.capabilities.busCount;
    for (let busIndex = 0; busIndex < busCount; busIndex += 1) {
      this.applyBusMaster(busIndex, await this.readBusMasterNow(busIndex));
    }
    this.state.connection = 'connected';
    return cloneConsoleState(this.state);
  }

  async setBusMaster(busIndex: number, faderDb: number): Promise<void> {
    return this.enqueueIo(() => this.writeBusMasterNow(busIndex, faderDb));
  }

  async readBusMaster(busIndex: number): Promise<number> {
    return this.enqueueIo(() => this.readBusMasterNow(busIndex));
  }

  private async writeBusMasterNow(busIndex: number, faderDb: number): Promise<void> {
    this.ensureConnected();
    this.requireBus(busIndex);
    const path = `a.${busIndex}.mix`;
    this.cache.delete(path);
    const echoed = this.waitForPath(path);
    this.sendRaw(`SETD^${path}^${dbToUiMix(faderDb)}`);
    await echoed;
    this.applyBusMaster(busIndex, faderDb);
    const actual = await this.readBusMasterNow(busIndex);
    if (Math.abs(actual - faderDb) > 0.4) {
      throw new Error(`버스 마스터 재확인 실패: ${busIndex}`);
    }
  }

  private async readBusMasterNow(busIndex: number): Promise<number> {
    this.ensureConnected();
    this.requireBus(busIndex);
    const path = `a.${busIndex}.mix`;
    this.cache.delete(path);
    const pending = this.waitForPath(path);
    this.sendRaw(`GET^${path}`);
    const actual = uiMixToDb(Number(await pending));
    this.applyBusMaster(busIndex, actual);
    return actual;
  }

  private requireBus(busIndex: number) {
    const bus = this.state.buses[busIndex];
    if (!bus) throw new Error(`없는 버스입니다: ${busIndex}`);
    return bus;
  }

  private applyBusMaster(busIndex: number, faderDb: number): void {
    this.requireBus(busIndex).faderDb = faderDb;
  }

  async setChannelParam(ch: string, param: ChannelParam, value: ChannelParamValue): Promise<void> {
    return this.enqueueIo(() => this.writeParamNow(ch, param, value));
  }

  private async writeParamNow(ch: string, param: ChannelParam, value: ChannelParamValue): Promise<void> {
    this.ensureConnected();
    const path = this.pathFor(ch, param);
    const encoded = this.toWireValue(param, value);
    this.markLocalWrite(ch, param);
    this.cache.delete(path);
    const echoed = this.waitForPath(path);
    if (param === 'name') {
      this.sendRaw(`SETS^${path}^${encoded}`);
    } else {
      this.sendRaw(`SETD^${path}^${encoded}`);
    }
    await echoed;
    this.applyLocal(ch, param, value);
    const actual = await this.readParamNow(ch, param);
    if (
      typeof value === 'number' && typeof actual === 'number'
        ? Math.abs(actual - value) > 0.25
        : actual !== value && !(param === 'mute' && Boolean(actual) === Boolean(value))
    ) {
      throw new Error(`재확인 실패: ${ch} ${param}`);
    }
  }

  async readBackParam(ch: string, param: ChannelParam): Promise<ChannelParamValue> {
    return this.enqueueIo(() => this.readParamNow(ch, param));
  }

  private async readParamNow(ch: string, param: ChannelParam): Promise<ChannelParamValue> {
    this.ensureConnected();
    const path = this.pathFor(ch, param);
    this.cache.delete(path);
    const pending = this.waitForPath(path);
    this.sendRaw(`GET^${path}`);
    const raw = await pending;
    return this.fromWireValue(param, raw);
  }

  onPhysicalChange(callback: PhysicalChangeCallback): void {
    this.physicalListeners.push(callback);
  }

  /** EQ·컴프·게이트·센드 값을 보내고 다시 읽어 확인합니다 */
  async setChannelDetail(ch: string, detail: ChannelDetail, value: DetailValue): Promise<void> {
    return this.enqueueIo(() => this.writeDetailNow(ch, detail, value));
  }

  async readBackDetail(ch: string, detail: ChannelDetail): Promise<DetailValue> {
    return this.enqueueIo(() => this.readDetailNow(ch, detail));
  }

  private async writeDetailNow(ch: string, detail: ChannelDetail, value: DetailValue): Promise<void> {
    this.ensureConnected();
    const path = uiDetailPath(parseChannelNumber(ch) - 1, detail);
    this.cache.delete(path);
    const echoed = this.waitForPath(path);
    this.sendRaw(`SETD^${path}^${this.toDetailWire(detail, value)}`);
    await echoed;
    writeDetail(this.requireChannel(ch), detail, value);
    const actual = await this.readDetailNow(ch, detail);
    if (!detailEquals(value, actual)) {
      throw new Error(`재확인 실패: ${ch} 세부 값`);
    }
  }

  private async readDetailNow(ch: string, detail: ChannelDetail): Promise<DetailValue> {
    this.ensureConnected();
    const path = uiDetailPath(parseChannelNumber(ch) - 1, detail);
    this.cache.delete(path);
    const pending = this.waitForPath(path);
    this.sendRaw(`GET^${path}`);
    const raw = await pending;
    const actual = this.fromDetailWire(detail, raw);
    writeDetail(this.requireChannel(ch), detail, actual);
    return actual;
  }

  private toDetailWire(detail: ChannelDetail, value: DetailValue): string {
    if (detail.field === 'enabled' || detail.field === 'muted') {
      return Boolean(value) ? '1' : '0';
    }
    return String(Number(value));
  }

  private fromDetailWire(detail: ChannelDetail, raw: string): DetailValue {
    if (detail.field === 'enabled' || detail.field === 'muted') {
      return Number(raw) === 1;
    }
    return Number(raw);
  }

  /** 역할 표찰은 콘솔이 아니라 엔진이 기억합니다 */
  setChannelRole(channelId: string, role: string): void {
    this.requireChannel(channelId).role = role;
  }

  /** 리콜 세이프(채널 보호 잠금)도 엔진이 기억합니다 */
  setChannelRecallSafe(channelId: string, recallSafe: boolean): void {
    this.requireChannel(channelId).recallSafe = recallSafe;
  }

  /** 내장 AFS2(자동 되울림 억제기)를 켜거나 끕니다 */
  async setAfs2Enabled(enabled: boolean): Promise<void> {
    return this.enqueueIo(() => this.writeAfs2Now(enabled));
  }

  private async writeAfs2Now(enabled: boolean): Promise<void> {
    this.ensureConnected();
    this.cache.delete('afs.enabled');
    const pending = this.waitForPath('afs.enabled');
    this.sendRaw(`SETD^afs.enabled^${enabled ? 1 : 0}`);
    const raw = await pending;
    if ((Number(raw) === 1) !== enabled) {
      throw new Error('AFS2 켜기/끄기 재확인에 실패했습니다');
    }
  }

  /** AFS2가 잡아 둔 필터를 모두 지웁니다 */
  async clearAfs2Filters(): Promise<void> {
    this.ensureConnected();
    this.sendRaw('SETD^m.afs.clearall^1');
    await this.waitForPath('m.afs.clearall');
  }

  /** 마스터 AFS2를 켜거나 끕니다 */
  async setMasterAfs2Enabled(enabled: boolean): Promise<void> {
    this.ensureConnected();
    this.sendRaw(`SETD^m.afs.enabled^${enabled ? 1 : 0}`);
    const raw = await this.waitForPath('m.afs.enabled');
    if ((Number(raw) === 1) !== enabled) {
      throw new Error('마스터 AFS2 재확인에 실패했습니다');
    }
  }

  async getAfs2Enabled(): Promise<boolean> {
    return this.enqueueIo(() => this.readAfs2Now());
  }

  /** AFS2 고정(Fixed) 또는 실시간(Live) 필터 한 칸을 넣고 다시 읽습니다 */
  async setAfs2Filter(
    kind: 'fixed' | 'live',
    slot: number,
    filter: { freqHz: number; gainDb: number; q: number; enabled: boolean },
  ): Promise<void> {
    return this.enqueueIo(() => this.writeAfs2FilterNow(kind, slot, filter));
  }

  async readAfs2Filter(
    kind: 'fixed' | 'live',
    slot: number,
  ): Promise<{ freqHz: number; gainDb: number; q: number; enabled: boolean }> {
    return this.enqueueIo(() => this.readAfs2FilterNow(kind, slot));
  }

  /** 실시간 필터만 지웁니다. 고정 필터는 그대로 둡니다 */
  async clearAfs2LiveFilters(): Promise<void> {
    return this.enqueueIo(() => this.clearAfs2LiveNow());
  }

  private async writeAfs2FilterNow(
    kind: 'fixed' | 'live',
    slot: number,
    filter: { freqHz: number; gainDb: number; q: number; enabled: boolean },
  ): Promise<void> {
    this.ensureConnected();
    const base = `afs.${kind}.${slot}`;
    await this.writeAfsValue(`${base}.freq`, String(filter.freqHz));
    await this.writeAfsValue(`${base}.gain`, String(filter.gainDb));
    await this.writeAfsValue(`${base}.q`, String(filter.q));
    await this.writeAfsValue(`${base}.on`, filter.enabled ? '1' : '0');
    const actual = await this.readAfs2FilterNow(kind, slot);
    if (
      Math.abs(actual.freqHz - filter.freqHz) > 2 ||
      Math.abs(actual.gainDb - filter.gainDb) > 0.4 ||
      actual.enabled !== filter.enabled
    ) {
      throw new Error(`AFS2 ${kind} 필터 재확인에 실패했습니다: ${slot}`);
    }
  }

  private async readAfs2FilterNow(
    kind: 'fixed' | 'live',
    slot: number,
  ): Promise<{ freqHz: number; gainDb: number; q: number; enabled: boolean }> {
    this.ensureConnected();
    const base = `afs.${kind}.${slot}`;
    const freq = await this.readAfsValue(`${base}.freq`, '1000');
    const gain = await this.readAfsValue(`${base}.gain`, '0');
    const q = await this.readAfsValue(`${base}.q`, '1');
    const on = await this.readAfsValue(`${base}.on`, '0');
    return {
      freqHz: Number(freq),
      gainDb: Number(gain),
      q: Number(q),
      enabled: Number(on) === 1,
    };
  }

  private async clearAfs2LiveNow(): Promise<void> {
    this.ensureConnected();
    for (let slot = 0; slot < 8; slot += 1) {
      await this.writeAfsValue(`afs.live.${slot}.on`, '0');
      await this.writeAfsValue(`afs.live.${slot}.gain`, '0');
    }
  }

  private async writeAfsValue(path: string, value: string): Promise<void> {
    this.cache.delete(path);
    const pending = this.waitForPath(path);
    this.sendRaw(`SETD^${path}^${value}`);
    await pending;
  }

  private async readAfsValue(path: string, fallback: string): Promise<string> {
    this.cache.delete(path);
    const pending = this.waitForPath(path);
    this.sendRaw(`GET^${path}`);
    try {
      return await pending;
    } catch {
      return fallback;
    }
  }

  private async readAfs2Now(): Promise<boolean> {
    this.ensureConnected();
    const cached = this.cache.get('afs.enabled');
    if (cached !== undefined) return Number(cached) === 1;
    this.cache.delete('afs.enabled');
    const pending = this.waitForPath('afs.enabled');
    this.sendRaw('GET^afs.enabled');
    const raw = await pending;
    return Number(raw) === 1;
  }

  private enqueueIo<T>(task: () => Promise<T>): Promise<T> {
    const run = this.ioChain.then(task, task);
    this.ioChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private ensureConnected(): void {
    if (!this.connected || !this.socket) {
      throw new Error('콘솔에 연결되어 있지 않습니다');
    }
  }

  private requireChannel(channelId: string): ChannelState {
    const channel = this.state.channels[channelId];
    if (!channel) throw new Error(`없는 채널입니다: ${channelId}`);
    return channel;
  }

  private pathFor(ch: string, param: ChannelParam): string {
    const index = parseChannelNumber(ch) - 1;
    switch (param) {
      case 'faderDb':
        return `i.${index}.mix`;
      case 'mute':
        return `i.${index}.mute`;
      case 'gainDb':
        return `i.${index}.gain`;
      case 'hpfHz':
        return `i.${index}.hpf`;
      case 'name':
        return `i.${index}.name`;
    }
  }

  private toWireValue(param: ChannelParam, value: ChannelParamValue): string {
    switch (param) {
      case 'faderDb':
        return String(dbToUiMix(asNumber(value)));
      case 'mute':
        return asBoolean(value) ? '1' : '0';
      case 'gainDb':
      case 'hpfHz':
        return String(asNumber(value));
      case 'name':
        return String(value);
    }
  }

  private fromWireValue(param: ChannelParam, raw: string): ChannelParamValue {
    switch (param) {
      case 'faderDb':
        return uiMixToDb(Number(raw));
      case 'mute':
        return Number(raw) === 1;
      case 'gainDb':
      case 'hpfHz':
        return Number(raw);
      case 'name':
        return raw;
    }
  }

  private applyLocal(ch: string, param: ChannelParam, value: ChannelParamValue): void {
    const channel = this.requireChannel(ch);
    switch (param) {
      case 'faderDb':
        channel.faderDb = asNumber(value);
        break;
      case 'mute':
        channel.mute = asBoolean(value);
        break;
      case 'gainDb':
        channel.gainDb = asNumber(value);
        break;
      case 'hpfHz':
        channel.hpfHz = asNumber(value);
        break;
      case 'name':
        channel.name = String(value);
        break;
    }
  }

  private sendRaw(message: string): void {
    if (!this.socket) throw new Error('소켓이 없습니다');
    this.socket.send(message);
  }

  private handleRaw(raw: string): void {
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      const text = line.replace(/^3:::/, '').trim();
      if (!text || text === 'ALIVE' || text === '2::') {
        if (text === '2::') this.sendRaw('2::');
        continue;
      }
      const parsed = parseUiMessage(text);
      if (!parsed) continue;
      this.cache.set(parsed.path, parsed.value);
      const waiter = this.waiters.find((w) => w.path === parsed.path);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.waiters = this.waiters.filter((w) => w !== waiter);
        waiter.resolve(parsed.value);
      }
      this.applyIncoming(parsed.path, parsed.value);
    }
  }

  private applyIncoming(path: string, value: string): void {
    const detailParsed = parseUiDetailPath(path);
    if (detailParsed) {
      const channel = this.state.channels[detailParsed.channelId];
      if (!channel) return;
      try {
        writeDetail(channel, detailParsed.detail, this.fromDetailWire(detailParsed.detail, value));
      } catch {
        // 없는 밴드·센드 주소는 무시합니다
      }
      return;
    }
    const busMaster = /^a\.(\d+)\.mix$/.exec(path);
    if (busMaster && busMaster[1] !== undefined) {
      const busIndex = Number.parseInt(busMaster[1], 10);
      if (this.state.buses[busIndex]) this.applyBusMaster(busIndex, uiMixToDb(Number(value)));
      return;
    }
    const parsed = parseUiChannelPath(path);
    if (!parsed) return;
    const channelValue = this.fromWireValue(parsed.param, value);
    this.applyLocal(parsed.channelId, parsed.param, channelValue);
    if (this.wasRecentLocalWrite(parsed.channelId, parsed.param)) return;
    if (!this.connected) return;
    const event: PhysicalChangeEvent = {
      channelId: parsed.channelId,
      param: parsed.param,
      value: channelValue,
      timestamp: Date.now(),
    };
    for (const listener of this.physicalListeners) {
      listener(event);
    }
  }

  private waitForPath(path: string): Promise<string> {
    const cached = this.cache.get(path);
    if (cached !== undefined) return Promise.resolve(cached);
    const promise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error(`콘솔 응답이 없습니다: ${path}`));
      }, this.timeoutMs);
      this.waiters.push({ path, resolve, reject, timer });
    });
    void promise.catch(() => undefined);
    return promise;
  }

  private markLocalWrite(ch: string, param: ChannelParam): void {
    this.lastLocalWrite.set(`${ch}:${param}`, Date.now());
  }

  private wasRecentLocalWrite(ch: string, param: ChannelParam): boolean {
    const at = this.lastLocalWrite.get(`${ch}:${param}`);
    return at !== undefined && Date.now() - at < LOCAL_WRITE_GRACE_MS;
  }
}

function parseUiMessage(text: string): { path: string; value: string } | null {
  const match = /^(SETD|SETS)\^([^^]+)\^(.*)$/.exec(text);
  if (!match || match[2] === undefined || match[3] === undefined) return null;
  return { path: match[2], value: match[3] };
}

function parseUiChannelPath(path: string): { channelId: string; param: ChannelParam } | null {
  const match = /^i\.(\d+)\.(mix|mute|gain|hpf|name)$/.exec(path);
  if (!match || match[1] === undefined || match[2] === undefined) return null;
  const channelId = `ch${String(Number.parseInt(match[1], 10) + 1).padStart(2, '0')}`;
  const paramMap: Record<string, ChannelParam> = {
    mix: 'faderDb',
    mute: 'mute',
    gain: 'gainDb',
    hpf: 'hpfHz',
    name: 'name',
  };
  const param = paramMap[match[2]];
  if (!param) return null;
  return { channelId, param };
}

function asNumber(value: ChannelParamValue | unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`숫자가 아닙니다: ${String(value)}`);
  return n;
}

function asBoolean(value: ChannelParamValue | unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  return Boolean(value);
}
