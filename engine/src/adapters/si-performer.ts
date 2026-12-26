/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 사운드크래프트 Si Performer(1·2·3) HiQnet 연결기.
 * HiQnet으로 원격 제어가 되는 부분만 합니다: 채널 페이더·켜짐·게인·이름 읽기, 버스 센드, 버스 마스터.
 * EQ·컴프·게이트·HPF·미터·FX·라우팅은 값 단위나 주소를 확인하지 못했거나 펌웨어가 막아 두어 "지원 안 됨"으로 둡니다.
 * 주소표는 shared/hiqnet-map.ts에 있고, Si Performer 3 실기로는 아직 확인하지 않았습니다.
 */

import {
  SI_BUS_MASTER_OBJECT,
  SI_CHANNEL_GAIN_PID,
  SI_CHANNEL_NAMES_OBJECT,
  SI_MASTER_SENDS_OBJECT,
  SI_PERFORMER_PROFILE,
  siBusMasterLevelPid,
  siChannelObject,
  siMixSendsObject,
  type ConsoleState,
  type IemControlCapabilities,
} from '@console-ai-hub/shared';
import { cloneConsoleState, createDefaultConsoleState } from '../core/default-state.js';
import { writeDetail, type ChannelDetail, type DetailValue } from '../core/channel-detail.js';
import { formatChannelId, parseChannelNumber } from '../core/units.js';
import {
  UnsupportedControlError,
  type BaseConsoleAdapter,
  type ChannelParam,
  type ChannelParamValue,
  type PhysicalChangeCallback,
} from './base-adapter.js';
import { HiqnetClient } from './hiqnet/client.js';
import {
  HIQNET_PORT,
  HIQNET_TYPE,
  dbToSiLevel,
  parseHiqnetObject,
  siLevelToDb,
  type HiqnetParam,
} from './hiqnet/protocol.js';

export interface SiPerformerAdapterOptions {
  host?: string;
  port?: number;
  /** 콘솔 HiQnet 노드 주소. 0이면 연결할 때 배웁니다 */
  node?: number;
  timeoutMs?: number;
  /** 센드 객체 안의 입력 수. 음량 PID 시작점을 정합니다 */
  sendInputCount?: number;
}

interface ObjectRef {
  vd: number;
  object: number;
}

function ref(text: string): ObjectRef {
  const parsed = parseHiqnetObject(text);
  return { vd: parsed.vd, object: parsed.object };
}

export class SiPerformerAdapter implements BaseConsoleAdapter {
  private readonly client: HiqnetClient;
  private readonly inputs: number;
  private state: ConsoleState;
  private listeners: PhysicalChangeCallback[] = [];
  private readonly masterSends = ref(SI_MASTER_SENDS_OBJECT);
  private readonly busMaster = ref(SI_BUS_MASTER_OBJECT);
  private readonly names = ref(SI_CHANNEL_NAMES_OBJECT);

  constructor(options: SiPerformerAdapterOptions = {}) {
    this.client = new HiqnetClient({
      host: options.host ?? '127.0.0.1',
      port: options.port ?? HIQNET_PORT,
      consoleNode: options.node ?? 0,
      timeoutMs: options.timeoutMs ?? 1500,
    });
    this.inputs = options.sendInputCount ?? SI_PERFORMER_PROFILE.sendInputCount;
    this.state = createDefaultConsoleState('SI_PERFORMER');
  }

  getConsoleNode(): number {
    return this.client.getConsoleNode();
  }

  iemCapabilities(): IemControlCapabilities {
    return {
      method: 'HIQNET',
      methodLabel: `HiQnet (${this.client.host}:${this.client.port})`,
      sendLevel: true,
      sendMute: true,
      busMaster: true,
      meters: false,
    };
  }

  async connect(): Promise<void> {
    this.state.connection = 'connecting';
    await this.client.connect();
    this.client.onParams((vd, object, params) => this.handleIncoming(vd, object, params));
    this.state.connection = 'connected';
  }

  async disconnect(): Promise<void> {
    await this.client.close();
    this.state.connection = 'disconnected';
  }

  async getFullState(): Promise<ConsoleState> {
    const count = this.state.capabilities.channelCount;
    const numbers = Array.from({ length: count }, (_, i) => i + 1);
    const main = await this.client.get(this.masterSends.vd, this.masterSends.object, [
      ...numbers,
      ...numbers.map((n) => this.inputs + n),
    ]);
    for (const n of numbers) {
      const channel = this.requireChannel(formatChannelId(n));
      channel.mute = Number(main.get(n)?.value ?? 1) === 0;
      channel.faderDb = siLevelToDb(Number(main.get(this.inputs + n)?.value ?? 0));
    }
    try {
      const names = await this.client.get(this.names.vd, this.names.object, numbers);
      for (const n of numbers) {
        const name = names.get(n)?.value;
        if (typeof name === 'string' && name.trim()) this.requireChannel(formatChannelId(n)).name = name.trim();
      }
    } catch {
      // 이름을 못 읽어도 기본 이름(Ch N)으로 씁니다
    }
    const busCount = this.state.capabilities.busCount;
    const busPids = Array.from({ length: busCount }, (_, i) => siBusMasterLevelPid(i + 1));
    const buses = await this.client.get(this.busMaster.vd, this.busMaster.object, busPids);
    for (let i = 0; i < busCount; i += 1) {
      const bus = this.state.buses[i];
      if (bus) bus.faderDb = siLevelToDb(Number(buses.get(busPids[i] ?? 0)?.value ?? 0));
    }
    for (let i = 0; i < busCount; i += 1) {
      const sends = ref(siMixSendsObject(i + 1));
      try {
        const values = await this.client.get(sends.vd, sends.object, [...numbers, ...numbers.map((n) => this.inputs + n)]);
        for (const n of numbers) {
          const channel = this.requireChannel(formatChannelId(n));
          const send = channel.sends.find((item) => item.busIndex === i);
          if (!send) continue;
          send.muted = Number(values.get(n)?.value ?? 1) === 0;
          send.levelDb = siLevelToDb(Number(values.get(this.inputs + n)?.value ?? dbToSiLevel(-90)));
        }
      } catch {
        // 센드 하나를 못 읽어도 나머지 상태는 씁니다
      }
    }
    this.state.connection = 'connected';
    return cloneConsoleState(this.state);
  }

  async setChannelParam(ch: string, param: ChannelParam, value: ChannelParamValue): Promise<void> {
    const actual = await this.writeParam(ch, param, value);
    const ok =
      typeof value === 'number' && typeof actual === 'number' ? Math.abs(actual - value) <= 0.25 : actual === value;
    if (!ok) throw new Error(`재확인 실패: ${ch} ${param}`);
  }

  async readBackParam(ch: string, param: ChannelParam): Promise<ChannelParamValue> {
    const n = parseChannelNumber(ch);
    const channel = this.requireChannel(ch);
    if (param === 'faderDb') {
      const values = await this.client.get(this.masterSends.vd, this.masterSends.object, [this.inputs + n]);
      channel.faderDb = siLevelToDb(Number(values.get(this.inputs + n)?.value));
      return channel.faderDb;
    }
    if (param === 'mute') {
      const values = await this.client.get(this.masterSends.vd, this.masterSends.object, [n]);
      channel.mute = Number(values.get(n)?.value) === 0;
      return channel.mute;
    }
    if (param === 'gainDb') {
      const target = ref(siChannelObject(n));
      const values = await this.client.get(target.vd, target.object, [SI_CHANNEL_GAIN_PID]);
      channel.gainDb = Number(values.get(SI_CHANNEL_GAIN_PID)?.value) / 64;
      return channel.gainDb;
    }
    if (param === 'name') {
      const values = await this.client.get(this.names.vd, this.names.object, [n]);
      const name = values.get(n)?.value;
      if (typeof name === 'string' && name.trim()) channel.name = name.trim();
      return channel.name;
    }
    return channel.hpfHz;
  }

  private async writeParam(ch: string, param: ChannelParam, value: ChannelParamValue): Promise<ChannelParamValue> {
    const n = parseChannelNumber(ch);
    this.requireChannel(ch);
    if (param === 'faderDb') {
      await this.client.setAndRead(this.masterSends.vd, this.masterSends.object, [
        { pid: this.inputs + n, type: HIQNET_TYPE.LONG, value: dbToSiLevel(Number(value)) },
      ]);
      return this.readBackParam(ch, param);
    }
    if (param === 'mute') {
      await this.client.setAndRead(this.masterSends.vd, this.masterSends.object, [
        { pid: n, type: HIQNET_TYPE.LONG, value: value ? 0 : 1 },
      ]);
      return this.readBackParam(ch, param);
    }
    if (param === 'gainDb') {
      const target = ref(siChannelObject(n));
      await this.client.setAndRead(target.vd, target.object, [
        { pid: SI_CHANNEL_GAIN_PID, type: HIQNET_TYPE.LONG, value: Math.round(Number(value) * 64) },
      ]);
      return this.readBackParam(ch, param);
    }
    throw new UnsupportedControlError(param === 'name' ? '채널 이름 바꾸기' : '저역 차단(HPF)');
  }

  onPhysicalChange(callback: PhysicalChangeCallback): void {
    this.listeners.push(callback);
  }

  async setBusMaster(busIndex: number, faderDb: number): Promise<void> {
    const pid = siBusMasterLevelPid(busIndex + 1);
    await this.client.setAndRead(this.busMaster.vd, this.busMaster.object, [
      { pid, type: HIQNET_TYPE.LONG, value: dbToSiLevel(faderDb) },
    ]);
    const actual = await this.readBusMaster(busIndex);
    if (Math.abs(actual - faderDb) > 0.4) throw new Error(`버스 마스터 재확인 실패: ${busIndex}`);
  }

  async readBusMaster(busIndex: number): Promise<number> {
    const bus = this.state.buses[busIndex];
    if (!bus) throw new Error(`없는 버스입니다: ${busIndex}`);
    const pid = siBusMasterLevelPid(busIndex + 1);
    const values = await this.client.get(this.busMaster.vd, this.busMaster.object, [pid]);
    bus.faderDb = siLevelToDb(Number(values.get(pid)?.value));
    return bus.faderDb;
  }

  async setChannelDetail(ch: string, detail: ChannelDetail, value: DetailValue): Promise<void> {
    if (detail.kind !== 'send') throw new UnsupportedControlError('EQ·컴프·게이트(HiQnet 값 단위 미확인)');
    const n = parseChannelNumber(ch);
    const sends = ref(siMixSendsObject(detail.busIndex + 1));
    const param: HiqnetParam =
      detail.field === 'muted'
        ? { pid: n, type: HIQNET_TYPE.LONG, value: value ? 0 : 1 }
        : { pid: this.inputs + n, type: HIQNET_TYPE.LONG, value: dbToSiLevel(Number(value)) };
    await this.client.setAndRead(sends.vd, sends.object, [param]);
    writeDetail(this.requireChannel(ch), detail, await this.readBackDetail(ch, detail));
  }

  async readBackDetail(ch: string, detail: ChannelDetail): Promise<DetailValue> {
    if (detail.kind !== 'send') throw new UnsupportedControlError('EQ·컴프·게이트(HiQnet 값 단위 미확인)');
    const n = parseChannelNumber(ch);
    const sends = ref(siMixSendsObject(detail.busIndex + 1));
    const pid = detail.field === 'muted' ? n : this.inputs + n;
    const values = await this.client.get(sends.vd, sends.object, [pid]);
    const raw = Number(values.get(pid)?.value);
    const actual = detail.field === 'muted' ? raw === 0 : siLevelToDb(raw);
    writeDetail(this.requireChannel(ch), detail, actual);
    return actual;
  }

  /** 역할 표찰과 보호 잠금은 콘솔이 아니라 엔진이 기억합니다 */
  setChannelRole(channelId: string, role: string): void {
    this.requireChannel(channelId).role = role;
  }

  setChannelRecallSafe(channelId: string, recallSafe: boolean): void {
    this.requireChannel(channelId).recallSafe = recallSafe;
  }

  /** 콘솔이 먼저 보낸 값(사람이 페이더를 움직임)을 받아 상태에 반영합니다 */
  private handleIncoming(vd: number, object: number, params: HiqnetParam[]): void {
    if (vd !== this.masterSends.vd || object !== this.masterSends.object) return;
    for (const param of params) {
      const n = param.pid - this.inputs;
      if (n < 1 || n > this.state.capabilities.channelCount) continue;
      const channelId = formatChannelId(n);
      const faderDb = siLevelToDb(Number(param.value));
      const channel = this.state.channels[channelId];
      if (!channel || Math.abs(channel.faderDb - faderDb) < 0.1) continue;
      channel.faderDb = faderDb;
      for (const listener of this.listeners) {
        listener({ channelId, param: 'faderDb', value: faderDb, timestamp: Date.now() });
      }
    }
  }

  private requireChannel(channelId: string) {
    const channel = this.state.channels[channelId];
    if (!channel) throw new Error(`없는 채널입니다: ${channelId}`);
    return channel;
  }
}
