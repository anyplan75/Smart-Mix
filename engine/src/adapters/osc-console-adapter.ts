/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * X32/M32/XR16이 같이 쓰는 OSC(UDP) 연결기입니다.
 * 포트와 채널 수만 다르고, 값을 보낸 뒤 다시 읽는 규칙은 같습니다.
 */

import { once } from 'node:events';
import { Server } from 'node-osc';
import type { ChannelState, ConsoleKind, ConsoleState, IemControlCapabilities } from '@console-ai-hub/shared';
import { cloneConsoleState, createDefaultConsoleState } from '../core/default-state.js';
import {
  detailEquals,
  oscDetailAddress,
  parseOscDetailAddress,
  writeDetail,
  type ChannelDetail,
  type DetailValue,
} from '../core/channel-detail.js';
import {
  dbToX32Fader,
  formatOscChannel,
  parseChannelNumber,
  sleep,
  x32FaderToDb,
} from '../core/units.js';
import {
  type BaseConsoleAdapter,
  type ChannelParam,
  type ChannelParamValue,
  type PhysicalChangeCallback,
  type PhysicalChangeEvent,
  paramValuesMatch,
} from './base-adapter.js';

/** /xremote는 10초마다 다시 보내야 콘솔이 변경 소식을 계속 줍니다 */
export const XREMOTE_INTERVAL_MS = 10_000;

const READ_TIMEOUT_MS = 1500;
const LOCAL_WRITE_GRACE_MS = 250;

export interface OscAdapterOptions {
  host?: string;
  port: number;
  kind: ConsoleKind;
  timeoutMs?: number;
}

interface Waiter {
  address: string;
  /** 질문을 보낸 뒤에만 true. 그 전에 온 이전 소식은 조회 응답으로 쓰지 않습니다 */
  armed: boolean;
  resolve: (args: unknown[]) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class OscConsoleAdapter implements BaseConsoleAdapter {
  private readonly host: string;
  private readonly port: number;
  private readonly kind: ConsoleKind;
  private readonly timeoutMs: number;
  private socket: Server | null = null;
  private state: ConsoleState;
  private xremoteTimer: ReturnType<typeof setInterval> | null = null;
  private physicalListeners: PhysicalChangeCallback[] = [];
  private waiters: Waiter[] = [];
  private lastLocalWrite = new Map<string, { at: number; value: ChannelParamValue }>();
  private connected = false;
  /** OSC 질문과 쓰기를 한 줄로 세워 응답이 섞이지 않게 합니다 */
  private ioChain: Promise<void> = Promise.resolve();
  /** 콘솔에서 읽은 채널 미터. 페이더 값이 아닙니다 */
  private meterCache: Record<string, number> = {};

  constructor(options: OscAdapterOptions) {
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port;
    this.kind = options.kind;
    this.timeoutMs = options.timeoutMs ?? READ_TIMEOUT_MS;
    this.state = createDefaultConsoleState(options.kind);
  }

  iemCapabilities(): IemControlCapabilities {
    return {
      method: 'OSC',
      methodLabel: `OSC (${this.host}:${this.port})`,
      sendLevel: true,
      sendMute: true,
      busMaster: true,
      meters: true,
    };
  }

  async connect(): Promise<void> {
    if (this.connected) return;
    this.state.connection = 'connecting';
    const socket = new Server(0, '127.0.0.1');
    this.socket = socket;
    socket.on('message', (msg: unknown) => {
      this.handleOscMessage(msg);
    });
    await once(socket, 'listening');
    await this.send('/xremote');
    this.xremoteTimer = setInterval(() => {
      void this.send('/xremote');
    }, XREMOTE_INTERVAL_MS);
    this.connected = true;
    this.state = await this.getFullState();
    this.state.connection = 'connected';
  }

  async disconnect(): Promise<void> {
    if (this.xremoteTimer) {
      clearInterval(this.xremoteTimer);
      this.xremoteTimer = null;
    }
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      void Promise.resolve()
        .then(() => waiter.reject(new Error('연결이 끊어졌습니다')))
        .catch(() => undefined);
    }
    this.waiters = [];
    if (this.socket) {
      await this.socket.close();
      this.socket = null;
    }
    this.connected = false;
    this.state.connection = 'disconnected';
    this.meterCache = {};
  }

  getCachedMeters(): Record<string, number> {
    return { ...this.meterCache };
  }

  /** 콘솔 OSC `/meters`로 채널 미터를 읽습니다. 페이더 값을 쓰지 않습니다 */
  async refreshMeters(): Promise<Record<string, number>> {
    return this.enqueueIo(() => this.readMetersNow());
  }

  private async readMetersNow(): Promise<Record<string, number>> {
    this.ensureConnected();
    const count = this.state.capabilities.channelCount;
    try {
      const args = await this.query('/meters');
      if (args.length >= count) {
        this.meterCache = metersFromList(args.slice(0, count));
        return this.getCachedMeters();
      }
    } catch {
      // 한 번에 못 읽으면 채널마다 다시 묻습니다
    }
    const next: Record<string, number> = {};
    for (let n = 1; n <= count; n += 1) {
      const channelId = `ch${String(n).padStart(2, '0')}`;
      const oscChannel = formatOscChannel(n);
      const args = await this.query(`/ch/${oscChannel}/meter`);
      next[channelId] = Number(args[0] ?? -90);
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
    this.state.connection = this.connected ? 'connected' : 'disconnected';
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
    const address = this.busFaderAddress(busIndex);
    const echo = this.waitForArmedMessage(address);
    echo.arm();
    await this.send(address, { type: 'float', value: dbToX32Fader(faderDb) });
    await echo.promise;
    this.applyBusMaster(busIndex, faderDb);
    const actual = await this.readBusMasterNow(busIndex);
    if (Math.abs(actual - faderDb) > 0.3) {
      throw new Error(`버스 마스터 재확인 실패: ${busIndex}`);
    }
  }

  private async readBusMasterNow(busIndex: number): Promise<number> {
    this.ensureConnected();
    this.requireBus(busIndex);
    const args = await this.query(this.busFaderAddress(busIndex));
    const actual = x32FaderToDb(Number(args[0]));
    this.applyBusMaster(busIndex, actual);
    return actual;
  }

  /** XR16은 /bus/1, X32·M32는 /bus/01 주소를 씁니다 */
  private busFaderAddress(busIndex: number): string {
    const n = busIndex + 1;
    const id = this.kind === 'XR16' ? String(n) : String(n).padStart(2, '0');
    return `/bus/${id}/mix/fader`;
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
    const address = this.addressFor(ch, param);
    const oscValue = this.toOscValue(param, value);
    this.markLocalWrite(ch, param, value);
    const echo = this.waitForArmedMessage(address);
    echo.arm();
    await this.send(address, oscValue);
    await echo.promise;
    this.applyLocal(ch, param, value);
    const actual = await this.readParamNow(ch, param);
    if (!paramValuesMatch(value, actual)) {
      throw new Error(`재확인 실패: ${ch} ${param}`);
    }
  }

  async readBackParam(ch: string, param: ChannelParam): Promise<ChannelParamValue> {
    return this.enqueueIo(() => this.readParamNow(ch, param));
  }

  private async readParamNow(ch: string, param: ChannelParam): Promise<ChannelParamValue> {
    this.ensureConnected();
    const address = this.addressFor(ch, param);
    const args = await this.query(address);
    return this.fromOscValue(param, args[0]);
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
    const address = oscDetailAddress(parseChannelNumber(ch), detail);
    const oscValue = this.toDetailOsc(detail, value);
    const echo = this.waitForArmedMessage(address);
    echo.arm();
    await this.send(address, oscValue);
    await echo.promise;
    writeDetail(this.requireChannel(ch), detail, value);
    const actual = await this.readDetailNow(ch, detail);
    if (!detailEquals(value, actual)) {
      throw new Error(`재확인 실패: ${ch} 세부 값`);
    }
  }

  private async readDetailNow(ch: string, detail: ChannelDetail): Promise<DetailValue> {
    this.ensureConnected();
    const address = oscDetailAddress(parseChannelNumber(ch), detail);
    const args = await this.query(address);
    const actual = this.fromDetailOsc(detail, args[0]);
    writeDetail(this.requireChannel(ch), detail, actual);
    return actual;
  }

  private toDetailOsc(detail: ChannelDetail, value: DetailValue): unknown {
    if (detail.field === 'enabled' || detail.field === 'muted') {
      const on = detail.field === 'muted' ? !Boolean(value) : Boolean(value);
      return on ? 1 : 0;
    }
    return { type: 'float', value: Number(value) };
  }

  private fromDetailOsc(detail: ChannelDetail, raw: unknown): DetailValue {
    if (detail.field === 'enabled') return Number(raw) === 1;
    if (detail.field === 'muted') return Number(raw) === 0;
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

  /** 물리 조작 우선권 만료 시각을 엔진이 적어 둡니다 */
  setManualOverrideUntil(channelId: string, until: number | null): void {
    this.requireChannel(channelId).manualOverrideUntil = until;
  }

  /** 콘솔이 보내 주는 실시간 주파수 분석(RTA) 스펙트럼을 읽습니다 */
  async readRtaSpectrum(): Promise<Array<{ freqHz: number; levelDb: number }>> {
    return this.enqueueIo(() => this.readRtaNow());
  }

  private async readRtaNow(): Promise<Array<{ freqHz: number; levelDb: number }>> {
    this.ensureConnected();
    const countArgs = await this.query('/rta/count');
    const count = Math.max(0, Number(countArgs[0] ?? 0));
    const bins: Array<{ freqHz: number; levelDb: number }> = [];
    for (let i = 0; i < count; i += 1) {
      const freq = await this.query(`/rta/${i}/f`);
      const level = await this.query(`/rta/${i}/l`);
      bins.push({ freqHz: Number(freq[0]), levelDb: Number(level[0]) });
    }
    return bins;
  }

  /** 마스터 EQ에 좁은 노치를 넣고 다시 읽어 확인합니다 */
  async setMasterNotch(
    slot: number,
    notch: { frequencyHz: number; gainDb: number; q: number; enabled: boolean },
  ): Promise<void> {
    return this.enqueueIo(() => this.writeMasterNotchNow(slot, notch));
  }

  async readMasterNotch(
    slot: number,
  ): Promise<{ frequencyHz: number; gainDb: number; q: number; enabled: boolean }> {
    return this.enqueueIo(() => this.readMasterNotchNow(slot));
  }

  private async writeMasterNotchNow(
    slot: number,
    notch: { frequencyHz: number; gainDb: number; q: number; enabled: boolean },
  ): Promise<void> {
    this.ensureConnected();
    const n = slot + 1;
    await this.writeAndWaitEcho(`/main/st/eq/${n}/f`, { type: 'float', value: notch.frequencyHz });
    await this.writeAndWaitEcho(`/main/st/eq/${n}/g`, { type: 'float', value: notch.gainDb });
    await this.writeAndWaitEcho(`/main/st/eq/${n}/q`, { type: 'float', value: notch.q });
    await this.writeAndWaitEcho(`/main/st/eq/${n}/on`, notch.enabled ? 1 : 0);
    const actual = await this.readMasterNotchNow(slot);
    if (
      Math.abs(actual.frequencyHz - notch.frequencyHz) > 2 ||
      Math.abs(actual.gainDb - notch.gainDb) > 0.4 ||
      actual.enabled !== notch.enabled
    ) {
      throw new Error(`마스터 노치 재확인에 실패했습니다: ${slot}`);
    }
  }

  private async readMasterNotchNow(
    slot: number,
  ): Promise<{ frequencyHz: number; gainDb: number; q: number; enabled: boolean }> {
    this.ensureConnected();
    const n = slot + 1;
    const freq = await this.query(`/main/st/eq/${n}/f`);
    const gain = await this.query(`/main/st/eq/${n}/g`);
    const q = await this.query(`/main/st/eq/${n}/q`);
    const on = await this.query(`/main/st/eq/${n}/on`);
    return {
      frequencyHz: Number(freq[0]),
      gainDb: Number(gain[0]),
      q: Number(q[0]),
      enabled: Number(on[0]) === 1,
    };
  }

  /** 마스터 음소거. 안전장치가 NEED_CONFIRM을 줄 때 씁니다 */
  async setMasterMute(mute: boolean): Promise<void> {
    this.ensureConnected();
    await this.send('/main/st/mix/on', mute ? 0 : 1);
    const args = await this.query('/main/st/mix/on');
    const actualOn = Number(args[0]) === 1;
    if (actualOn === mute) {
      throw new Error('마스터 음소거 재확인에 실패했습니다');
    }
    this.state.master.mute = mute;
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
    if (!channel) {
      throw new Error(`없는 채널입니다: ${channelId}`);
    }
    return channel;
  }

  private addressFor(ch: string, param: ChannelParam): string {
    const n = formatOscChannel(parseChannelNumber(ch));
    switch (param) {
      case 'faderDb':
        return `/ch/${n}/mix/fader`;
      case 'mute':
        return `/ch/${n}/mix/on`;
      case 'gainDb':
        return this.kind === 'XR16' ? `/headamp/${String(parseChannelNumber(ch) - 1).padStart(2, '0')}/gain` : `/ch/${n}/preamp/trim`;
      case 'hpfHz':
        return `/ch/${n}/preamp/hpf`;
      case 'name':
        return `/ch/${n}/config/name`;
    }
  }

  private toOscValue(param: ChannelParam, value: ChannelParamValue): unknown {
    switch (param) {
      case 'faderDb':
        return { type: 'float', value: dbToX32Fader(asNumber(value)) };
      case 'mute':
        return asBoolean(value) ? 0 : 1;
      case 'gainDb':
      case 'hpfHz':
        return { type: 'float', value: asNumber(value) };
      case 'name':
        return String(value);
    }
  }

  private fromOscValue(param: ChannelParam, raw: unknown): ChannelParamValue {
    switch (param) {
      case 'faderDb':
        return x32FaderToDb(Number(raw));
      case 'mute':
        return Number(raw) === 0;
      case 'gainDb':
      case 'hpfHz':
        return Number(raw);
      case 'name':
        return String(raw ?? '');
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

  private markLocalWrite(ch: string, param: ChannelParam, value: ChannelParamValue): void {
    this.lastLocalWrite.set(`${ch}:${param}`, { at: Date.now(), value });
  }

  private wasRecentLocalWrite(ch: string, param: ChannelParam, value: ChannelParamValue): boolean {
    const last = this.lastLocalWrite.get(`${ch}:${param}`);
    if (!last || Date.now() - last.at >= LOCAL_WRITE_GRACE_MS) return false;
    return paramValuesMatch(last.value, value);
  }

  private async send(address: string, ...args: unknown[]): Promise<void> {
    if (!this.socket) throw new Error('소켓이 없습니다');
    if (args.length === 0) {
      await this.socket.send(address, this.port, this.host);
      return;
    }
    await this.socket.send([address, ...args], this.port, this.host);
  }

  /** 값을 보낸 뒤 같은 주소의 메아리가 올 때까지 기다립니다 */
  private async writeAndWaitEcho(address: string, value: unknown): Promise<void> {
    const echo = this.waitForArmedMessage(address);
    echo.arm();
    await this.send(address, value);
    await echo.promise;
  }

  private query(address: string): Promise<unknown[]> {
    const pending = this.waitForArmedMessage(address);
    pending.arm();
    return this.send(address).then(() => pending.promise);
  }

  /**
   * 조회·설정 메아리를 기다립니다.
   * arm() 하기 전에 도착한 패킷은 이전 명령의 늦은 소식으로 보고 응답으로 쓰지 않습니다.
   */
  private waitForArmedMessage(address: string): {
    promise: Promise<unknown[]>;
    arm: () => void;
  } {
    let waiter: Waiter | undefined;
    const promise = new Promise<unknown[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error(`콘솔 응답이 없습니다: ${address}`));
      }, this.timeoutMs);
      waiter = { address, armed: false, resolve, reject, timer };
      this.waiters.push(waiter);
    });
    void promise.catch(() => undefined);
    return {
      promise,
      arm: () => {
        if (waiter) waiter.armed = true;
      },
    };
  }

  private handleOscMessage(msg: unknown): void {
    if (!Array.isArray(msg) || typeof msg[0] !== 'string') return;
    const address = msg[0];
    const args = msg.slice(1);
    const waiter = this.waiters.find((w) => w.address === address && w.armed);
    if (waiter) {
      clearTimeout(waiter.timer);
      this.waiters = this.waiters.filter((w) => w !== waiter);
      waiter.resolve(args.map(unwrapOscArg));
      this.applyIncoming(address, args, false);
      return;
    }
    this.applyIncoming(address, args, true);
  }

  private applyIncoming(address: string, args: unknown[], notifyPhysical: boolean): void {
    const detailParsed = parseOscDetailAddress(address);
    if (detailParsed) {
      const channel = this.state.channels[detailParsed.channelId];
      if (!channel) return;
      try {
        writeDetail(channel, detailParsed.detail, this.fromDetailOsc(detailParsed.detail, unwrapOscArg(args[0])));
      } catch {
        // 없는 밴드·센드 주소는 무시합니다
      }
      return;
    }
    const busMatch = /^\/bus\/(\d+)\/mix\/fader$/.exec(address);
    if (busMatch && busMatch[1]) {
      const busIndex = Number.parseInt(busMatch[1], 10) - 1;
      if (this.state.buses[busIndex]) {
        this.applyBusMaster(busIndex, x32FaderToDb(Number(unwrapOscArg(args[0]))));
      }
      return;
    }
    const parsed = parseOscChannelAddress(address, this.kind);
    if (!parsed) return;
    const { channelId, param } = parsed;
    const value = this.fromOscValue(param, unwrapOscArg(args[0]));
    this.applyLocal(channelId, param, value);
    if (!notifyPhysical) return;
    if (this.wasRecentLocalWrite(channelId, param, value)) return;
    const event: PhysicalChangeEvent = {
      channelId,
      param,
      value,
      timestamp: Date.now(),
    };
    for (const listener of this.physicalListeners) {
      listener(event);
    }
  }
}

function parseOscChannelAddress(
  address: string,
  kind: ConsoleKind,
): { channelId: string; param: ChannelParam } | null {
  const ch = /^\/ch\/(\d+)\/(mix\/fader|mix\/on|preamp\/trim|preamp\/hpf|config\/name)$/.exec(address);
  if (ch && ch[1] && ch[2]) {
    const channelId = `ch${ch[1]}`;
    const paramMap: Record<string, ChannelParam> = {
      'mix/fader': 'faderDb',
      'mix/on': 'mute',
      'preamp/trim': 'gainDb',
      'preamp/hpf': 'hpfHz',
      'config/name': 'name',
    };
    const param = paramMap[ch[2]];
    if (!param) return null;
    return { channelId, param };
  }
  if (kind === 'XR16') {
    const head = /^\/headamp\/(\d+)\/gain$/.exec(address);
    if (head && head[1] !== undefined) {
      const n = Number.parseInt(head[1], 10) + 1;
      return { channelId: `ch${String(n).padStart(2, '0')}`, param: 'gainDb' };
    }
  }
  return null;
}

function metersFromList(values: unknown[]): Record<string, number> {
  const meters: Record<string, number> = {};
  values.forEach((value, index) => {
    meters[`ch${String(index + 1).padStart(2, '0')}`] = Number(value);
  });
  return meters;
}

function unwrapOscArg(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && 'value' in raw) {
    return (raw as { value: unknown }).value;
  }
  return raw;
}

function asNumber(value: ChannelParamValue | unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new Error(`숫자가 아닙니다: ${String(value)}`);
  }
  return n;
}

function asBoolean(value: ChannelParamValue | unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  return Boolean(value);
}

/** 테스트에서 유지 신호 간격을 확인할 때 잠깐 기다립니다 */
export async function waitMs(ms: number): Promise<void> {
  await sleep(ms);
}
