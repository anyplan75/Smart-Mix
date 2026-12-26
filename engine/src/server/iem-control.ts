/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 개인 인이어 버스 하나를 실제로 조절하는 길(경로)입니다.
 * - 콘솔 경로: 지금 연결된 콘솔 연결기(OSC·Ui 웹소켓·HiQnet)를 그대로 씁니다.
 * - HiQnet 경로: 인이어 설정에 버스마다 적어 둔 콘솔 IP·노드·객체·PID로 직접 조절합니다.
 * 다른 제어 방식 콘솔도 이 IemRoute 약속만 지키면 붙일 수 있습니다.
 */

import type { IemControlCapabilities, IemHiqnetRoute } from '@console-ai-hub/shared';
import type { Stage1Engine } from '../core/stage1-engine.js';
import { parseChannelNumber } from '../core/units.js';
import { UnsupportedControlError } from '../adapters/base-adapter.js';
import { HiqnetClientPool } from '../adapters/hiqnet/client.js';
import { HIQNET_TYPE, dbToSiLevel, parseHiqnetObject, siLevelToDb } from '../adapters/hiqnet/protocol.js';

export interface IemSendValue {
  levelDb: number;
  muted: boolean;
}

export interface IemRoute {
  capabilities(): IemControlCapabilities;
  /** 채널마다 내 버스 센드 값. 못 읽은 채널은 빠집니다 */
  readSends(channelIds: string[], busIndex: number): Promise<Record<string, IemSendValue>>;
  setSend(channelId: string, busIndex: number, field: 'levelDb' | 'muted', value: number | boolean): Promise<boolean>;
  readMaster(busIndex: number): Promise<number | null>;
  setMaster(busIndex: number, levelDb: number): Promise<boolean>;
}

/** 지금 연결된 콘솔 연결기로 조절합니다 */
export class ConsoleIemRoute implements IemRoute {
  constructor(private readonly engineRef: () => Stage1Engine) {}

  capabilities(): IemControlCapabilities {
    return this.engineRef().getIemCapabilities();
  }

  async readSends(channelIds: string[], busIndex: number): Promise<Record<string, IemSendValue>> {
    const state = await this.engineRef().getUiState();
    const result: Record<string, IemSendValue> = {};
    for (const channelId of channelIds) {
      const send = state.channels[channelId]?.sends.find((item) => item.busIndex === busIndex);
      result[channelId] = { levelDb: send?.levelDb ?? -90, muted: Boolean(send?.muted) };
    }
    return result;
  }

  setSend(channelId: string, busIndex: number, field: 'levelDb' | 'muted', value: number | boolean): Promise<boolean> {
    return this.engineRef().applyIemSend(channelId, busIndex, field, value);
  }

  readMaster(busIndex: number): Promise<number | null> {
    return this.engineRef().readIemBusMaster(busIndex);
  }

  setMaster(busIndex: number, levelDb: number): Promise<boolean> {
    return this.engineRef().applyIemBusMaster(busIndex, levelDb);
  }
}

/** 인이어 설정에 적은 HiQnet 주소로 직접 조절합니다. Si 시리즈 값 단위(1dB = 64)를 씁니다 */
export class HiqnetIemRoute implements IemRoute {
  private readonly send: { vd: number; object: number };
  private readonly master: { vd: number; object: number } | null;

  constructor(
    private readonly route: IemHiqnetRoute,
    private readonly pool: HiqnetClientPool,
  ) {
    const send = parseHiqnetObject(route.sendObject);
    this.send = { vd: send.vd, object: send.object };
    const master = route.masterObject && route.masterLevelPid > 0 ? parseHiqnetObject(route.masterObject) : null;
    this.master = master ? { vd: master.vd, object: master.object } : null;
  }

  capabilities(): IemControlCapabilities {
    return {
      method: 'HIQNET',
      methodLabel: `HiQnet (${this.route.host}:${this.route.port})`,
      sendLevel: this.route.sendLevelPidBase > 0,
      sendMute: this.route.sendOnPidBase > 0,
      busMaster: this.master !== null,
      meters: false,
    };
  }

  async readSends(channelIds: string[]): Promise<Record<string, IemSendValue>> {
    const client = await this.client();
    const caps = this.capabilities();
    const pids: number[] = [];
    for (const channelId of channelIds) {
      const n = parseChannelNumber(channelId);
      if (caps.sendLevel) pids.push(this.levelPid(n));
      if (caps.sendMute) pids.push(this.onPid(n));
    }
    if (pids.length === 0) return {};
    const values = await client.get(this.send.vd, this.send.object, pids);
    const result: Record<string, IemSendValue> = {};
    for (const channelId of channelIds) {
      const n = parseChannelNumber(channelId);
      const level = caps.sendLevel ? values.get(this.levelPid(n))?.value : undefined;
      const on = caps.sendMute ? values.get(this.onPid(n))?.value : 1;
      result[channelId] = {
        levelDb: level === undefined ? -90 : siLevelToDb(Number(level)),
        muted: Number(on) === 0,
      };
    }
    return result;
  }

  async setSend(channelId: string, _busIndex: number, field: 'levelDb' | 'muted', value: number | boolean): Promise<boolean> {
    const caps = this.capabilities();
    if (field === 'levelDb' && !caps.sendLevel) throw new UnsupportedControlError('채널 음량');
    if (field === 'muted' && !caps.sendMute) throw new UnsupportedControlError('채널 켜기·끄기');
    const n = parseChannelNumber(channelId);
    const pid = field === 'muted' ? this.onPid(n) : this.levelPid(n);
    const raw = field === 'muted' ? (value ? 0 : 1) : dbToSiLevel(Number(value));
    const client = await this.client();
    const back = await client.setAndRead(this.send.vd, this.send.object, [{ pid, type: HIQNET_TYPE.LONG, value: raw }]);
    const actual = Number(back.get(pid)?.value);
    if (field === 'muted') return (actual === 0) === Boolean(value);
    return Math.abs(siLevelToDb(actual) - Number(value)) <= 0.25;
  }

  async readMaster(): Promise<number | null> {
    if (!this.master) return null;
    try {
      const client = await this.client();
      const values = await client.get(this.master.vd, this.master.object, [this.route.masterLevelPid]);
      return siLevelToDb(Number(values.get(this.route.masterLevelPid)?.value));
    } catch {
      return null;
    }
  }

  async setMaster(_busIndex: number, levelDb: number): Promise<boolean> {
    if (!this.master) throw new UnsupportedControlError('내 마스터');
    const client = await this.client();
    const pid = this.route.masterLevelPid;
    const back = await client.setAndRead(this.master.vd, this.master.object, [
      { pid, type: HIQNET_TYPE.LONG, value: dbToSiLevel(levelDb) },
    ]);
    return Math.abs(siLevelToDb(Number(back.get(pid)?.value)) - levelDb) <= 0.4;
  }

  private levelPid(channelNumber: number): number {
    return this.route.sendLevelPidBase + channelNumber - 1;
  }

  private onPid(channelNumber: number): number {
    return this.route.sendOnPidBase + channelNumber - 1;
  }

  private client() {
    return this.pool.get({ host: this.route.host, port: this.route.port, consoleNode: this.route.node });
  }
}

/** 화면에서 받은 HiQnet 경로를 검사해 저장할 수 있는 모양으로 바꿉니다 */
export function normalizeHiqnetRoute(raw: Record<string, unknown>): IemHiqnetRoute {
  const host = String(raw.host ?? '').trim();
  if (!/^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(host) && !/^[a-zA-Z0-9.-]+$/.test(host)) {
    throw new Error('HiQnet 콘솔 IP를 적어 주세요');
  }
  const int = (value: unknown, name: string, min: number, max: number): number => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} 값이 올바르지 않습니다`);
    return n;
  };
  const sendObject = String(raw.sendObject ?? '').trim();
  parseHiqnetObject(sendObject);
  const masterObject = String(raw.masterObject ?? '').trim();
  if (masterObject) parseHiqnetObject(masterObject);
  return {
    host,
    port: int(raw.port ?? 3804, '포트', 1, 65535),
    node: int(raw.node ?? 0, '노드 주소', 0, 65534),
    sendObject,
    sendOnPidBase: int(raw.sendOnPidBase ?? 0, '센드 켜짐 PID', 0, 65535),
    sendLevelPidBase: int(raw.sendLevelPidBase ?? 0, '센드 음량 PID', 0, 65535),
    masterObject,
    masterLevelPid: masterObject ? int(raw.masterLevelPid ?? 0, '마스터 음량 PID', 0, 65535) : 0,
  };
}
