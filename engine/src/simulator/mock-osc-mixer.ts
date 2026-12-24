/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * XR16/X32가 주고받는 OSC 응답을 메모리에서 흉내 내는 공통 뼈대입니다.
 */

import { once } from 'node:events';
import { Server } from 'node-osc';
import type { ConsoleKind, ConsoleState } from '@console-ai-hub/shared';
import { cloneConsoleState, createDefaultConsoleState } from '../core/default-state.js';
import {
  parseOscDetailAddress,
  readDetail,
  writeDetail,
  type ChannelDetail,
  type DetailValue,
} from '../core/channel-detail.js';
import {
  dbToX32Fader,
  formatOscChannel,
  sleep,
  x32FaderToDb,
} from '../core/units.js';

interface RemoteClient {
  address: string;
  port: number;
  until: number;
}

export interface MockOscOptions {
  host?: string;
  port: number;
  kind: ConsoleKind;
}

export interface MockRtaBin {
  freqHz: number;
  levelDb: number;
}

export interface MockNotchBand {
  frequencyHz: number;
  gainDb: number;
  q: number;
  enabled: boolean;
}

const RTA_BIN_COUNT = 31;
const MASTER_NOTCH_COUNT = 8;

export class MockOscMixer {
  readonly kind: ConsoleKind;
  readonly port: number;
  private readonly host: string;
  private server: Server | null = null;
  private state: ConsoleState;
  private clients: RemoteClient[] = [];
  private delayMs = 0;
  private failMode = false;
  private queue: Promise<void> = Promise.resolve();
  private rtaBins: MockRtaBin[] = makeFlatRta();
  private masterNotches: MockNotchBand[] = makeEmptyNotches();
  /** 채널 입력 미터(dB). 페이더와 따로 둡니다 */
  private meters = new Map<string, number>();
  xremoteCount = 0;

  constructor(options: MockOscOptions) {
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port;
    this.kind = options.kind;
    this.state = createDefaultConsoleState(options.kind);
    this.state.connection = 'connected';
    for (const channelId of Object.keys(this.state.channels)) {
      this.meters.set(channelId, -90);
    }
  }

  /** 시험용으로 채널 미터를 바꿉니다. 페이더는 그대로 둡니다 */
  setMeter(channelId: string, meterDb: number): void {
    this.requireChannel(channelId);
    this.meters.set(channelId, meterDb);
  }

  getMeters(): Record<string, number> {
    const meters: Record<string, number> = {};
    for (const channelId of Object.keys(this.state.channels)) {
      meters[channelId] = this.meters.get(channelId) ?? -90;
    }
    return meters;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const server = new Server(this.port, this.host);
    this.server = server;
    server.on('message', (msg: unknown, rinfo: { address: string; port: number }) => {
      this.queue = this.queue.then(() => this.handleMessage(msg, rinfo)).catch(() => undefined);
    });
    await once(server, 'listening');
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await this.server.close();
    this.server = null;
    this.clients = [];
  }

  getState(): ConsoleState {
    return cloneConsoleState(this.state);
  }

  /** 사람이 페이더를 직접 민 것처럼 만듭니다 */
  async forcePhysicalFader(channelId: string, faderDb: number): Promise<void> {
    const channel = this.requireChannel(channelId);
    channel.faderDb = faderDb;
    const n = formatOscChannel(Number.parseInt(channelId.slice(2), 10));
    await this.broadcast(`/ch/${n}/mix/fader`, dbToX32Fader(faderDb));
  }

  /** 응답을 일부러 늦춥니다 */
  setDelay(ms: number): void {
    this.delayMs = Math.max(0, ms);
  }

  /** 통신 오류처럼 응답을 끊습니다 */
  setError(enabled: boolean): void {
    this.failMode = enabled;
  }

  /** 시험용 가상 RTA 스펙트럼을 돌려줍니다 */
  getRtaSpectrum(): MockRtaBin[] {
    return this.rtaBins.map((bin) => ({ ...bin }));
  }

  /**
   * 특정 주파수에 되울림처럼 뾰족한 봉우리를 만듭니다.
   * 예: injectFeedback(2500, -12)
   */
  injectFeedback(freqHz: number, levelDb: number): void {
    this.clearFeedback();
    let nearest = 0;
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.rtaBins.length; i += 1) {
      const bin = this.rtaBins[i];
      if (!bin) continue;
      const distance = Math.abs(bin.freqHz - freqHz);
      if (distance < best) {
        best = distance;
        nearest = i;
      }
    }
    const peak = this.rtaBins[nearest];
    if (peak) {
      peak.freqHz = freqHz;
      peak.levelDb = levelDb;
    }
  }

  /** 시험용 되울림 봉우리를 지우고 평평한 스펙트럼으로 되돌립니다 */
  clearFeedback(): void {
    this.rtaBins = makeFlatRta();
  }

  /** 마스터 노치 한 칸의 현재 값 */
  getMasterNotch(slot: number): MockNotchBand {
    const band = this.masterNotches[slot];
    if (!band) throw new Error(`없는 마스터 노치입니다: ${slot}`);
    return { ...band };
  }

  private requireChannel(channelId: string) {
    const channel = this.state.channels[channelId];
    if (!channel) throw new Error(`없는 채널입니다: ${channelId}`);
    return channel;
  }

  private async handleMessage(
    msg: unknown,
    rinfo: { address: string; port: number },
  ): Promise<void> {
    if (this.failMode) return;
    if (this.delayMs > 0) await sleep(this.delayMs);
    if (!Array.isArray(msg) || typeof msg[0] !== 'string') return;
    const address = msg[0];
    const args = msg.slice(1);
    if (address === '/xremote') {
      this.xremoteCount += 1;
      this.rememberClient(rinfo);
      return;
    }
    if (address === '/meters' && args.length === 0) {
      await this.replyMany(rinfo, '/meters', this.meterList());
      return;
    }
    if (args.length === 0) {
      const value = this.readAddress(address);
      if (value === undefined) return;
      await this.reply(rinfo, address, value);
      return;
    }
    this.writeAddress(address, args[0]);
    await this.broadcast(address, args[0]);
    await this.reply(rinfo, address, args[0]);
  }

  private rememberClient(rinfo: { address: string; port: number }): void {
    const until = Date.now() + 10_000;
    const existing = this.clients.find((c) => c.address === rinfo.address && c.port === rinfo.port);
    if (existing) {
      existing.until = until;
      return;
    }
    this.clients.push({ address: rinfo.address, port: rinfo.port, until });
  }

  private readAddress(address: string): unknown {
    if (address === '/main/st/mix/on') {
      return this.state.master.mute ? 0 : 1;
    }
    const busFader = this.parseBusFader(address);
    if (busFader !== null) {
      const bus = this.state.buses[busFader];
      if (!bus) return undefined;
      return dbToX32Fader(bus.faderDb);
    }
    const meter = /^\/ch\/(\d+)\/meter$/.exec(address);
    if (meter && meter[1]) {
      return this.meters.get(`ch${meter[1]}`) ?? -90;
    }
    const rta = this.readRtaAddress(address);
    if (rta !== undefined) return rta;
    const notch = this.readMasterNotchAddress(address);
    if (notch !== undefined) return notch;
    const detail = parseOscDetailAddress(address);
    if (detail) {
      const channel = this.state.channels[detail.channelId];
      if (!channel) return undefined;
      try {
        return this.toOscDetail(detail.detail, readDetail(channel, detail.detail));
      } catch {
        return undefined;
      }
    }
    const parsed = this.parseAddress(address);
    if (!parsed) return undefined;
    const channel = this.requireChannel(parsed.channelId);
    switch (parsed.param) {
      case 'fader':
        return dbToX32Fader(channel.faderDb);
      case 'on':
        return channel.mute ? 0 : 1;
      case 'gain':
        return channel.gainDb;
      case 'hpf':
        return channel.hpfHz;
      case 'name':
        return channel.name;
    }
  }

  private writeAddress(address: string, raw: unknown): void {
    if (address === '/main/st/mix/on') {
      this.state.master.mute = Number(raw) === 0;
      return;
    }
    const busFader = this.parseBusFader(address);
    if (busFader !== null) {
      const bus = this.state.buses[busFader];
      if (bus) bus.faderDb = x32FaderToDb(Number(unwrapOsc(raw)));
      return;
    }
    if (this.writeMasterNotchAddress(address, unwrapOsc(raw))) return;
    const detail = parseOscDetailAddress(address);
    if (detail) {
      const channel = this.state.channels[detail.channelId];
      if (!channel) return;
      try {
        writeDetail(channel, detail.detail, this.fromOscDetail(detail.detail, unwrapOsc(raw)));
      } catch {
        // 없는 밴드·센드는 무시합니다
      }
      return;
    }
    const parsed = this.parseAddress(address);
    if (!parsed) return;
    const channel = this.requireChannel(parsed.channelId);
    const value = unwrapOsc(raw);
    switch (parsed.param) {
      case 'fader':
        channel.faderDb = x32FaderToDb(Number(value));
        break;
      case 'on':
        channel.mute = Number(value) === 0;
        break;
      case 'gain':
        channel.gainDb = Number(value);
        break;
      case 'hpf':
        channel.hpfHz = Number(value);
        break;
      case 'name':
        channel.name = String(value);
        break;
    }
  }

  private readRtaAddress(address: string): unknown {
    if (address === '/rta/count') return this.rtaBins.length;
    const match = /^\/rta\/(\d+)\/(f|l)$/.exec(address);
    if (!match || match[1] === undefined || match[2] === undefined) return undefined;
    const bin = this.rtaBins[Number(match[1])];
    if (!bin) return undefined;
    return match[2] === 'f' ? bin.freqHz : bin.levelDb;
  }

  private readMasterNotchAddress(address: string): unknown {
    const match = /^\/main\/st\/eq\/(\d+)\/(f|g|q|on)$/.exec(address);
    if (!match || match[1] === undefined || match[2] === undefined) return undefined;
    const band = this.masterNotches[Number(match[1]) - 1];
    if (!band) return undefined;
    if (match[2] === 'f') return band.frequencyHz;
    if (match[2] === 'g') return band.gainDb;
    if (match[2] === 'q') return band.q;
    return band.enabled ? 1 : 0;
  }

  private writeMasterNotchAddress(address: string, raw: unknown): boolean {
    const match = /^\/main\/st\/eq\/(\d+)\/(f|g|q|on)$/.exec(address);
    if (!match || match[1] === undefined || match[2] === undefined) return false;
    const band = this.masterNotches[Number(match[1]) - 1];
    if (!band) return true;
    if (match[2] === 'f') band.frequencyHz = Number(raw);
    else if (match[2] === 'g') band.gainDb = Number(raw);
    else if (match[2] === 'q') band.q = Number(raw);
    else band.enabled = Number(raw) === 1;
    return true;
  }

  /** /bus/1 과 /bus/01 을 모두 받습니다. 0부터 시작하는 버스 번호를 돌려줍니다 */
  private parseBusFader(address: string): number | null {
    const match = /^\/bus\/(\d+)\/mix\/fader$/.exec(address);
    if (!match || match[1] === undefined) return null;
    const n = Number.parseInt(match[1], 10);
    if (!Number.isFinite(n) || n < 1) return null;
    return n - 1;
  }

  private parseAddress(
    address: string,
  ): { channelId: string; param: 'fader' | 'on' | 'gain' | 'hpf' | 'name' } | null {
    const ch = /^\/ch\/(\d+)\/(mix\/fader|mix\/on|preamp\/trim|preamp\/hpf|config\/name)$/.exec(address);
    if (ch && ch[1] && ch[2]) {
      const paramMap = {
        'mix/fader': 'fader',
        'mix/on': 'on',
        'preamp/trim': 'gain',
        'preamp/hpf': 'hpf',
        'config/name': 'name',
      } as const;
      return { channelId: `ch${ch[1]}`, param: paramMap[ch[2] as keyof typeof paramMap] };
    }
    const head = /^\/headamp\/(\d+)\/gain$/.exec(address);
    if (head && head[1] !== undefined) {
      const n = Number.parseInt(head[1], 10) + 1;
      return { channelId: `ch${String(n).padStart(2, '0')}`, param: 'gain' };
    }
    return null;
  }

  private toOscDetail(detail: ChannelDetail, value: DetailValue): unknown {
    if (detail.field === 'enabled') return Boolean(value) ? 1 : 0;
    if (detail.field === 'muted') return Boolean(value) ? 0 : 1;
    return Number(value);
  }

  private fromOscDetail(detail: ChannelDetail, raw: unknown): DetailValue {
    if (detail.field === 'enabled') return Number(raw) === 1;
    if (detail.field === 'muted') return Number(raw) === 0;
    return Number(raw);
  }

  private meterList(): number[] {
    return Object.keys(this.state.channels)
      .sort()
      .map((channelId) => this.meters.get(channelId) ?? -90);
  }

  private async reply(
    rinfo: { address: string; port: number },
    address: string,
    value: unknown,
  ): Promise<void> {
    if (!this.server) return;
    await this.server.send([address, value], rinfo.port, rinfo.address);
  }

  private async replyMany(
    rinfo: { address: string; port: number },
    address: string,
    values: number[],
  ): Promise<void> {
    if (!this.server) return;
    await this.server.send([address, ...values], rinfo.port, rinfo.address);
  }

  private async broadcast(address: string, value: unknown): Promise<void> {
    if (!this.server) return;
    const now = Date.now();
    this.clients = this.clients.filter((c) => c.until > now);
    for (const client of this.clients) {
      await this.server.send([address, value], client.port, client.address);
    }
  }
}

function unwrapOsc(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && 'value' in raw) {
    return (raw as { value: unknown }).value;
  }
  return raw;
}

function makeFlatRta(): MockRtaBin[] {
  const bins: MockRtaBin[] = [];
  const minHz = 40;
  const maxHz = 16000;
  for (let i = 0; i < RTA_BIN_COUNT; i += 1) {
    const t = i / (RTA_BIN_COUNT - 1);
    bins.push({
      freqHz: minHz * (maxHz / minHz) ** t,
      levelDb: -60,
    });
  }
  return bins;
}

function makeEmptyNotches(): MockNotchBand[] {
  const bands: MockNotchBand[] = [];
  for (let i = 0; i < MASTER_NOTCH_COUNT; i += 1) {
    bands.push({ frequencyHz: 1000, gainDb: 0, q: 1, enabled: false });
  }
  return bands;
}
