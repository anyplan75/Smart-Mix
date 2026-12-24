/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 사운드크래프트 Ui24R / Ui12 연결기.
 * 기본은 WebSocket 80 포트이고, 시험할 때는 포트를 바꿀 수 있습니다.
 * 글자 명령(SETD/SETS)으로 값을 번역합니다.
 */

import WebSocket from 'ws';
import type { ChannelState, ConsoleState } from '@console-ai-hub/shared';
import { cloneConsoleState, createDefaultConsoleState } from '../core/default-state.js';
import { dbToUiMix, parseChannelNumber, uiMixToDb } from '../core/units.js';
import {
  type BaseConsoleAdapter,
  type ChannelParam,
  type ChannelParamValue,
  type PhysicalChangeCallback,
  type PhysicalChangeEvent,
  verifyReadBack,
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

  constructor(options: UiSeriesAdapterOptions = {}) {
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? UI_SERIES_DEFAULT_PORT;
    this.kind = options.kind ?? 'UI24R';
    this.timeoutMs = options.timeoutMs ?? READ_TIMEOUT_MS;
    this.state = createDefaultConsoleState(this.kind);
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
      waiter.reject(new Error('연결이 끊어졌습니다'));
    }
    this.waiters = [];
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
    this.connected = false;
    this.state.connection = 'disconnected';
  }

  async getFullState(): Promise<ConsoleState> {
    this.ensureConnected();
    const count = this.state.capabilities.channelCount;
    for (let n = 1; n <= count; n += 1) {
      const channelId = `ch${String(n).padStart(2, '0')}`;
      const channel = this.requireChannel(channelId);
      channel.faderDb = asNumber(await this.readBackParam(channelId, 'faderDb'));
      channel.mute = asBoolean(await this.readBackParam(channelId, 'mute'));
      channel.gainDb = asNumber(await this.readBackParam(channelId, 'gainDb'));
      channel.hpfHz = asNumber(await this.readBackParam(channelId, 'hpfHz'));
      channel.name = String(await this.readBackParam(channelId, 'name'));
    }
    this.state.connection = 'connected';
    return cloneConsoleState(this.state);
  }

  async setChannelParam(ch: string, param: ChannelParam, value: ChannelParamValue): Promise<void> {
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
    await verifyReadBack(this, ch, param, value);
  }

  async readBackParam(ch: string, param: ChannelParam): Promise<ChannelParamValue> {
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
    this.ensureConnected();
    const cached = this.cache.get('afs.enabled');
    if (cached !== undefined) return Number(cached) === 1;
    const raw = await this.waitForPath('afs.enabled');
    return Number(raw) === 1;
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
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error(`콘솔 응답이 없습니다: ${path}`));
      }, this.timeoutMs);
      this.waiters.push({ path, resolve, reject, timer });
    });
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
