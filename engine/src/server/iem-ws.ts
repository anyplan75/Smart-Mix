/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 개인 인이어(P2) 전용 서버입니다.
 * 감독 화면 소켓(ui-ws)과 분리하고, 연주자는 QR 주소 + 버스 비밀번호(4~6자리)로 자기 버스만 만집니다.
 */

import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  buildIemUrl,
  busIndexFromId,
  type ConsoleState,
  type IemBusConfig,
  type IemBusControl,
  type IemControlCapabilities,
  type IemPresetSend,
} from '@console-ai-hub/shared';
import { HiqnetClientPool } from '../adapters/hiqnet/client.js';
import { ConsoleIemRoute, HiqnetIemRoute, normalizeHiqnetRoute, type IemRoute } from './iem-control.js';
import type { Stage1Engine } from '../core/stage1-engine.js';
import { detectLanHost, FIELD_HTTP_PORT } from './lan-host.js';
import {
  createDefaultBus,
  isPinCode,
  loadIemStore,
  newAccessToken,
  saveIemStore,
  type IemDefaultBalance,
  type IemStoredBus,
} from './iem-store.js';

export const IEM_WS_PATH = '/iem-ws';

export interface IemAdminBus extends IemBusConfig {
  ownChannelId: string;
  masterDb: number;
  url: string;
  connectedCount: number;
  capabilities: IemControlCapabilities;
}

interface IemSession {
  sessionId: string;
  busId: string;
  pinCode: string;
  accessToken: string;
}

interface IemClient {
  socket: WebSocket;
  busId: string;
  accessToken: string;
  sessionId: string | null;
}

/** 저장한 인이어 값을 버스에 적용한 결과 */
export interface IemPresetApplyResult {
  appliedSends: number;
  appliedMaster: boolean;
  skippedUnsupported: string[];
  skippedMissing: string[];
  clampedCount: number;
  failed: string[];
}

type IemInbound =
  | { type: 'IEM_HELLO'; busId: string; accessToken: string }
  | { type: 'IEM_LOGIN'; pin: string }
  | { type: 'IEM_RESUME'; sessionId: string }
  | { type: 'IEM_SET_SEND'; channelId: string; levelDb: number }
  | { type: 'IEM_SET_SEND_MUTE'; channelId: string; muted: boolean }
  | { type: 'IEM_SET_MASTER'; levelDb: number }
  | { type: 'IEM_RESET' }
  | { type: 'IEM_APPLY_PRESET'; sends: unknown; masterDb?: unknown }
  | { type: string; [key: string]: unknown };

const ALLOWED = new Set([
  'IEM_HELLO',
  'IEM_LOGIN',
  'IEM_RESUME',
  'IEM_SET_SEND',
  'IEM_SET_SEND_MUTE',
  'IEM_SET_MASTER',
  'IEM_RESET',
  'IEM_APPLY_PRESET',
]);

export class IemHub {
  private engine: Stage1Engine;
  private buses: IemStoredBus[] = [];
  private sessions = new Map<string, IemSession>();
  private clients = new Set<IemClient>();
  private queues = new WeakMap<IemClient, Promise<void>>();
  private loaded = false;
  private readonly pool = new HiqnetClientPool();
  private readonly consoleRoute = new ConsoleIemRoute(() => this.engine);
  private routes = new Map<string, { key: string; route: IemRoute }>();
  private changeListeners: Array<() => void> = [];

  constructor(engine: Stage1Engine) {
    this.engine = engine;
  }

  /** HiQnet 연결을 닫습니다. 엔진을 끌 때 부릅니다 */
  async stop(): Promise<void> {
    this.routes.clear();
    await this.pool.closeAll();
  }

  /** 버스에 HiQnet 주소가 적혀 있으면 그 주소로, 아니면 연결된 콘솔로 조절합니다 */
  private routeFor(bus: IemStoredBus): IemRoute {
    const hiqnet = bus.control?.route === 'hiqnet' ? bus.control.hiqnet : undefined;
    if (!hiqnet) return this.consoleRoute;
    const key = JSON.stringify(hiqnet);
    const cached = this.routes.get(bus.busId);
    if (cached?.key === key) return cached.route;
    const route = new HiqnetIemRoute(hiqnet, this.pool);
    this.routes.set(bus.busId, { key, route });
    return route;
  }

  async start(): Promise<void> {
    if (this.loaded) return;
    const stored = await loadIemStore();
    this.buses = stored.buses;
    this.loaded = true;
    await this.syncFromConsole();
  }

  setEngine(engine: Stage1Engine): void {
    this.engine = engine;
  }

  /** 연주자 접속 수나 폰에서 바꾼 센드 값이 바뀌면 감독 화면을 새로 그리게 알립니다 */
  onChange(listener: () => void): void {
    this.changeListeners.push(listener);
  }

  private notifyChange(): void {
    for (const listener of this.changeListeners) listener();
  }

  attach(socket: WebSocket): void {
    const client: IemClient = { socket, busId: '', accessToken: '', sessionId: null };
    this.clients.add(client);
    socket.on('message', (data) => {
      const previous = this.queues.get(client) ?? Promise.resolve();
      const next = previous.then(() => this.handle(client, String(data))).catch(() => undefined);
      this.queues.set(client, next);
    });
    socket.on('close', () => {
      const wasSession = Boolean(client.sessionId);
      this.clients.delete(client);
      if (wasSession) this.notifyChange();
    });
  }

  async adminBuses(): Promise<IemAdminBus[]> {
    await this.syncFromConsole();
    const lanHost = detectLanHost();
    return this.buses.map((bus) => ({
      busId: bus.busId,
      label: bus.label,
      enabled: bus.enabled,
      pinCode: bus.pinCode,
      accessToken: bus.accessToken,
      visibleChannels: [...bus.visibleChannels],
      maxLevelDb: bus.maxLevelDb,
      ownChannelId: bus.ownChannelId,
      masterDb: bus.masterDb,
      url: buildIemUrl(lanHost, FIELD_HTTP_PORT, bus.busId, bus.accessToken),
      connectedCount: this.countBus(bus.busId),
      ...(bus.control ? { control: structuredClone(bus.control) } : {}),
      capabilities: this.routeFor(bus).capabilities(),
    }));
  }

  connectedCount(): number {
    let count = 0;
    for (const client of this.clients) {
      if (client.sessionId) count += 1;
    }
    return count;
  }

  async saveAdminBus(
    patch: Omit<Partial<IemStoredBus>, 'control'> & { busId: string; control?: Record<string, unknown> | null },
  ): Promise<void> {
    await this.syncFromConsole();
    const bus = this.buses.find((item) => item.busId === patch.busId);
    if (!bus) throw new Error('없는 인이어 버스입니다');
    const pinChanged = typeof patch.pinCode === 'string' && patch.pinCode !== bus.pinCode;
    const tokenChanged = typeof patch.accessToken === 'string' && patch.accessToken !== bus.accessToken;
    const disabled = patch.enabled === false && bus.enabled;
    if (typeof patch.label === 'string' && patch.label.trim()) bus.label = patch.label.trim();
    if (typeof patch.enabled === 'boolean') bus.enabled = patch.enabled;
    if (typeof patch.pinCode === 'string') {
      if (!isPinCode(patch.pinCode)) throw new Error('비밀번호는 4~6자리 숫자여야 합니다');
      bus.pinCode = patch.pinCode;
    }
    if (Array.isArray(patch.visibleChannels)) {
      bus.visibleChannels = patch.visibleChannels.filter((item) => typeof item === 'string');
    }
    if (typeof patch.maxLevelDb === 'number' && Number.isFinite(patch.maxLevelDb)) {
      bus.maxLevelDb = patch.maxLevelDb;
    }
    if (typeof patch.ownChannelId === 'string') bus.ownChannelId = patch.ownChannelId;
    let routeChanged = false;
    if (patch.control !== undefined) {
      const next = normalizeControl(patch.control);
      routeChanged = JSON.stringify(next?.hiqnet ?? null) !== JSON.stringify(bus.control?.hiqnet ?? null) ||
        next?.route !== bus.control?.route;
      if (next) bus.control = next;
      else delete bus.control;
      this.routes.delete(bus.busId);
    }
    if (routeChanged) this.kickBus(bus.busId, '제어 주소가 바뀌어 연결을 끊었습니다');
    if (pinChanged || tokenChanged || disabled) this.kickBus(bus.busId, '설정이 바뀌어 연결을 끊었습니다');
    await this.persist();
    await this.broadcastBus(bus.busId);
  }

  async regenerateToken(busId: string): Promise<void> {
    const bus = this.requireBus(busId);
    bus.accessToken = newAccessToken();
    this.kickBus(busId, '접속 주소가 바뀌어 연결을 끊었습니다');
    await this.persist();
  }

  async saveDefaultBalance(busId: string): Promise<void> {
    const bus = this.requireBus(busId);
    bus.defaultBalance = await this.captureBalance(bus);
    await this.persist();
  }

  kickAll(reason = '관리자가 모든 연주자 연결을 끊었습니다'): void {
    for (const bus of this.buses) this.kickBus(bus.busId, reason);
  }

  private async handle(client: IemClient, raw: string): Promise<void> {
    let message: IemInbound;
    try {
      message = JSON.parse(raw) as IemInbound;
    } catch {
      this.send(client, { type: 'IEM_REJECT', reason: '요청을 읽지 못했습니다' });
      return;
    }
    if (!ALLOWED.has(message.type)) {
      this.send(client, { type: 'IEM_REJECT', reason: '이 조작은 개인 인이어에서 할 수 없습니다' });
      return;
    }
    const requestedBus = 'busId' in message ? message.busId : undefined;
    if (client.sessionId && typeof requestedBus === 'string' && requestedBus && requestedBus !== client.busId) {
      this.send(client, { type: 'IEM_REJECT', reason: '다른 버스는 바꿀 수 없습니다' });
      return;
    }
    try {
      if (message.type === 'IEM_HELLO') {
        await this.hello(client, String(message.busId ?? ''), String(message.accessToken ?? ''));
        return;
      }
      if (message.type === 'IEM_LOGIN') {
        await this.login(client, String(message.pin ?? ''));
        return;
      }
      if (message.type === 'IEM_RESUME') {
        await this.resume(client, String(message.sessionId ?? ''));
        return;
      }
      if (!client.sessionId) {
        this.send(client, { type: 'IEM_REJECT', reason: '먼저 비밀번호를 입력하세요' });
        return;
      }
      if (message.type === 'IEM_SET_SEND') {
        await this.setSend(client, String(message.channelId ?? ''), Number(message.levelDb));
        return;
      }
      if (message.type === 'IEM_SET_SEND_MUTE') {
        await this.setMute(client, String(message.channelId ?? ''), Boolean(message.muted));
        return;
      }
      if (message.type === 'IEM_SET_MASTER') {
        await this.setMaster(client, Number(message.levelDb));
        return;
      }
      if (message.type === 'IEM_RESET') {
        await this.resetBus(client);
        return;
      }
      if (message.type === 'IEM_APPLY_PRESET') {
        const bus = this.requireSessionBus(client);
        const result = await this.applyPresetToBus(bus, {
          sends: parsePresetSends('sends' in message ? message.sends : undefined),
          ...(typeof (message as { masterDb?: unknown }).masterDb === 'number'
            ? { masterDb: (message as { masterDb: number }).masterDb }
            : {}),
        });
        this.send(client, { type: 'IEM_PRESET_RESULT', ...result });
      }
    } catch (error) {
      this.send(client, {
        type: 'IEM_REJECT',
        reason: error instanceof Error ? error.message : '요청을 처리하지 못했습니다',
      });
    }
  }

  private needLogin(client: IemClient, bus: IemStoredBus): void {
    this.send(client, { type: 'IEM_NEED_PIN', busId: bus.busId, label: bus.label });
  }

  private async hello(client: IemClient, busId: string, accessToken: string): Promise<void> {
    await this.syncFromConsole();
    const bus = this.buses.find((item) => item.busId === busId);
    if (!bus || bus.accessToken !== accessToken) {
      this.send(client, { type: 'IEM_REJECT', reason: '접속 주소가 올바르지 않습니다' });
      return;
    }
    if (!bus.enabled) {
      this.send(client, { type: 'IEM_CLOSED', reason: '이 믹스는 지금 접속을 받지 않습니다' });
      client.socket.close();
      return;
    }
    client.busId = busId;
    client.accessToken = accessToken;
    this.needLogin(client, bus);
  }

  private async login(client: IemClient, pin: string): Promise<void> {
    const bus = this.requireLiveBus(client);
    if (pin !== bus.pinCode) {
      this.send(client, { type: 'IEM_REJECT', reason: '비밀번호가 틀렸습니다' });
      return;
    }
    const sessionId = randomBytes(16).toString('hex');
    this.sessions.set(sessionId, { sessionId, busId: bus.busId, pinCode: bus.pinCode, accessToken: bus.accessToken });
    client.sessionId = sessionId;
    await this.ensureDefault(bus);
    this.send(client, { type: 'IEM_SESSION', sessionId });
    this.notifyChange();
    await this.sendMixer(client);
  }

  private async resume(client: IemClient, sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    const bus = session ? this.buses.find((item) => item.busId === session.busId) : undefined;
    if (!session || !bus) {
      if (bus || client.busId) this.needLogin(client, bus ?? this.requireBus(client.busId));
      return;
    }
    if (!bus.enabled || bus.pinCode !== session.pinCode || bus.accessToken !== session.accessToken) {
      this.sessions.delete(sessionId);
      this.send(client, { type: 'IEM_CLOSED', reason: '세션이 끝났습니다' });
      return;
    }
    client.busId = bus.busId;
    client.accessToken = bus.accessToken;
    client.sessionId = sessionId;
    this.send(client, { type: 'IEM_SESSION', sessionId });
    this.notifyChange();
    await this.sendMixer(client);
  }

  private async setSend(client: IemClient, channelId: string, levelDb: number): Promise<void> {
    const bus = this.requireSessionBus(client);
    this.assertVisible(bus, channelId);
    if (!Number.isFinite(levelDb)) throw new Error('음량 값이 올바르지 않습니다');
    const clamped = Math.max(-90, Math.min(bus.maxLevelDb, levelDb));
    const busIndex = busIndexFromId(bus.busId);
    if (busIndex === null) throw new Error('버스 번호가 올바르지 않습니다');
    const route = this.routeFor(bus);
    if (!route.capabilities().sendLevel) throw new Error('이 콘솔에서는 지원 안 됨: 채널 음량');
    const ok = await route.setSend(channelId, busIndex, 'levelDb', clamped);
    if (!ok) throw new Error('콘솔에서 센드 음량을 확인하지 못했습니다');
    await this.broadcastBus(bus.busId);
  }

  private async setMute(client: IemClient, channelId: string, muted: boolean): Promise<void> {
    const bus = this.requireSessionBus(client);
    this.assertVisible(bus, channelId);
    const busIndex = busIndexFromId(bus.busId);
    if (busIndex === null) throw new Error('버스 번호가 올바르지 않습니다');
    const route = this.routeFor(bus);
    if (!route.capabilities().sendMute) throw new Error('이 콘솔에서는 지원 안 됨: 채널 켜기·끄기');
    const ok = await route.setSend(channelId, busIndex, 'muted', muted);
    if (!ok) throw new Error('콘솔에서 센드 음소거를 확인하지 못했습니다');
    await this.broadcastBus(bus.busId);
  }

  private async setMaster(client: IemClient, levelDb: number): Promise<void> {
    const bus = this.requireSessionBus(client);
    if (!Number.isFinite(levelDb)) throw new Error('마스터 값이 올바르지 않습니다');
    const next = Math.max(-90, Math.min(bus.maxLevelDb, levelDb));
    const busIndex = busIndexFromId(bus.busId);
    if (busIndex === null) throw new Error('버스 번호가 올바르지 않습니다');
    const route = this.routeFor(bus);
    if (!route.capabilities().busMaster) throw new Error('이 콘솔에서는 지원 안 됨: 내 마스터');
    const ok = await route.setMaster(busIndex, next);
    if (!ok) throw new Error('콘솔에서 버스 마스터를 확인하지 못했습니다');
    const actual = await route.readMaster(busIndex);
    bus.masterDb = typeof actual === 'number' ? actual : next;
    await this.persist();
    await this.broadcastBus(bus.busId);
  }

  private async resetBus(client: IemClient): Promise<void> {
    const bus = this.requireSessionBus(client);
    await this.ensureDefault(bus);
    const balance = bus.defaultBalance;
    if (!balance) throw new Error('저장된 기본 밸런스가 없습니다');
    const busIndex = busIndexFromId(bus.busId);
    if (busIndex === null) throw new Error('버스 번호가 올바르지 않습니다');
    const route = this.routeFor(bus);
    const caps = route.capabilities();
    for (const [channelId, send] of Object.entries(balance.sends)) {
      const level = Math.max(-90, Math.min(bus.maxLevelDb, send.levelDb));
      if (caps.sendLevel) await route.setSend(channelId, busIndex, 'levelDb', level);
      if (caps.sendMute) await route.setSend(channelId, busIndex, 'muted', send.muted);
    }
    if (caps.busMaster) {
      const master = Math.max(-90, Math.min(bus.maxLevelDb, balance.masterDb));
      const masterOk = await route.setMaster(busIndex, master);
      if (!masterOk) throw new Error('콘솔에서 버스 마스터를 확인하지 못했습니다');
      const actual = await route.readMaster(busIndex);
      bus.masterDb = typeof actual === 'number' ? actual : master;
    }
    await this.persist();
    await this.broadcastBus(bus.busId);
  }

  private async sendMixer(client: IemClient): Promise<void> {
    const bus = this.requireSessionBus(client);
    const state = await this.engine.getUiState();
    const route = this.routeFor(bus);
    const caps = route.capabilities();
    if (caps.meters) await this.engine.refreshConsoleMeters();
    const busIndex = busIndexFromId(bus.busId) ?? 0;
    const consoleMaster = caps.busMaster ? await route.readMaster(busIndex) : null;
    if (typeof consoleMaster === 'number') bus.masterDb = consoleMaster;
    const meters = caps.meters ? this.engine.readMeters() : {};
    const visible = this.visibleChannelStates(bus, state);
    let sends: Record<string, { levelDb: number; muted: boolean }> = {};
    let controlError = '';
    try {
      sends = await route.readSends(
        visible.map((channel) => channel.channelId),
        busIndex,
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : '';
      controlError = /ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|연결하지 못했|끊어졌/.test(detail)
        ? '콘솔에 연결하지 못했습니다. 인이어 설정의 콘솔 IP·포트를 확인해 주세요'
        : detail || '콘솔 값을 읽지 못했습니다';
    }
    const channels = visible.map((channel) => {
      const send = sends[channel.channelId];
      return {
        channelId: channel.channelId,
        name: channel.name,
        role: channel.role,
        levelDb: send?.levelDb ?? -90,
        muted: Boolean(send?.muted),
        meterDb: meters[channel.channelId] ?? -90,
        mine: channel.channelId === bus.ownChannelId,
      };
    });
    channels.sort((a, b) => Number(b.mine) - Number(a.mine) || a.channelId.localeCompare(b.channelId));
    this.send(client, {
      type: 'IEM_STATE',
      busId: bus.busId,
      label: bus.label,
      masterDb: bus.masterDb,
      maxLevelDb: bus.maxLevelDb,
      ownChannelId: bus.ownChannelId,
      mixName: bus.control?.mixName ?? '',
      consoleKey: consoleKeyFor(bus, state),
      capabilities: caps,
      controlError,
      channels,
    });
  }

  /** 센드·마스터가 바뀌면 그 버스 폰들과 감독 화면(CHANNEL_PATCH)을 함께 새로 그립니다 */
  private async broadcastBus(busId: string): Promise<void> {
    this.notifyChange();
    for (const client of this.clients) {
      if (client.sessionId && client.busId === busId) await this.sendMixer(client);
    }
  }

  private kickBus(busId: string, reason: string): void {
    for (const [sessionId, session] of this.sessions) {
      if (session.busId === busId) this.sessions.delete(sessionId);
    }
    for (const client of this.clients) {
      if (client.busId !== busId) continue;
      client.sessionId = null;
      this.send(client, { type: 'IEM_CLOSED', reason });
      client.socket.close();
    }
  }

  private countBus(busId: string): number {
    let count = 0;
    for (const client of this.clients) {
      if (client.sessionId && client.busId === busId) count += 1;
    }
    return count;
  }

  private requireBus(busId: string): IemStoredBus {
    const bus = this.buses.find((item) => item.busId === busId);
    if (!bus) throw new Error('없는 인이어 버스입니다');
    return bus;
  }

  private requireLiveBus(client: IemClient): IemStoredBus {
    const bus = this.requireBus(client.busId);
    if (!bus.enabled || bus.accessToken !== client.accessToken) {
      throw new Error('이 믹스는 지금 접속을 받지 않습니다');
    }
    return bus;
  }

  private requireSessionBus(client: IemClient): IemStoredBus {
    const session = client.sessionId ? this.sessions.get(client.sessionId) : undefined;
    if (!session) throw new Error('세션이 끝났습니다');
    return this.requireLiveBus(client);
  }

  private assertVisible(bus: IemStoredBus, channelId: string): void {
    if (bus.visibleChannels.length === 0) return;
    if (!bus.visibleChannels.includes(channelId)) {
      throw new Error('이 채널은 이 믹스에 나와 있지 않습니다');
    }
  }

  private visibleChannelStates(bus: IemStoredBus, state: ConsoleState) {
    const all = Object.values(state.channels).sort((a, b) => a.channelId.localeCompare(b.channelId));
    if (bus.visibleChannels.length === 0) return all;
    return all.filter((channel) => bus.visibleChannels.includes(channel.channelId));
  }

  private async captureBalance(bus: IemStoredBus): Promise<IemDefaultBalance> {
    const state = await this.engine.getUiState();
    const busIndex = busIndexFromId(bus.busId) ?? 0;
    const route = this.routeFor(bus);
    const sends: IemDefaultBalance['sends'] = {};
    let read: Record<string, { levelDb: number; muted: boolean }> = {};
    try {
      read = await route.readSends(
        this.visibleChannelStates(bus, state).map((channel) => channel.channelId),
        busIndex,
      );
    } catch {
      read = {};
    }
    for (const channel of this.visibleChannelStates(bus, state)) {
      const send = read[channel.channelId];
      sends[channel.channelId] = { levelDb: send?.levelDb ?? -90, muted: Boolean(send?.muted) };
    }
    const master = route.capabilities().busMaster ? await route.readMaster(busIndex) : null;
    return { masterDb: typeof master === 'number' ? master : bus.masterDb, sends };
  }

  private async ensureDefault(bus: IemStoredBus): Promise<void> {
    if (bus.defaultBalance) return;
    bus.defaultBalance = await this.captureBalance(bus);
    await this.persist();
  }

  /**
   * 연주자 폰에 저장한 「내 설정」을 그 버스에 적용합니다.
   * 최대 음량, 노출 채널, 콘솔이 못 하는 조작 건너뛰기는 직접 조절할 때와 같습니다.
   */
  private async applyPresetToBus(
    bus: IemStoredBus,
    preset: { sends: IemPresetSend[]; masterDb?: number },
  ): Promise<IemPresetApplyResult> {
    const busIndex = busIndexFromId(bus.busId);
    if (busIndex === null) throw new Error('버스 번호가 올바르지 않습니다');
    const state = await this.engine.getUiState();
    const route = this.routeFor(bus);
    const caps = route.capabilities();
    const available = new Set(this.visibleChannelStates(bus, state).map((channel) => channel.channelId));
    const result: IemPresetApplyResult = {
      appliedSends: 0,
      appliedMaster: false,
      skippedUnsupported: [],
      skippedMissing: [],
      clampedCount: 0,
      failed: [],
    };
    const unsupported = new Set<string>();
    const clamp = (value: number) => {
      const next = Math.max(-90, Math.min(bus.maxLevelDb, value));
      if (next !== value) result.clampedCount += 1;
      return next;
    };
    for (const send of preset.sends) {
      if (!available.has(send.channelId)) {
        result.skippedMissing.push(send.channelId);
        continue;
      }
      let touched = false;
      try {
        if (send.levelDb !== undefined) {
          if (!caps.sendLevel) unsupported.add('채널 음량');
          else {
            if (!(await route.setSend(send.channelId, busIndex, 'levelDb', clamp(send.levelDb)))) throw new Error();
            touched = true;
          }
        }
        if (send.muted !== undefined) {
          if (!caps.sendMute) unsupported.add('채널 켜기·끄기');
          else {
            if (!(await route.setSend(send.channelId, busIndex, 'muted', send.muted))) throw new Error();
            touched = true;
          }
        }
        if (touched) result.appliedSends += 1;
      } catch {
        result.failed.push(send.channelId);
      }
    }
    if (preset.masterDb !== undefined) {
      if (!caps.busMaster) unsupported.add('내 마스터');
      else {
        const next = clamp(preset.masterDb);
        try {
          if (await route.setMaster(busIndex, next)) {
            const actual = await route.readMaster(busIndex);
            bus.masterDb = typeof actual === 'number' ? actual : next;
            result.appliedMaster = true;
            await this.persist();
          } else {
            result.failed.push('마스터');
          }
        } catch {
          result.failed.push('마스터');
        }
      }
    }
    result.skippedUnsupported = [...unsupported];
    await this.broadcastBus(bus.busId);
    return result;
  }

  async syncFromConsole(): Promise<void> {
    const state = await this.engine.getUiState();
    const count = state.capabilities.busCount;
    let changed = false;
    for (let i = 0; i < count; i += 1) {
      const busId = `aux${i + 1}`;
      if (!this.buses.some((bus) => bus.busId === busId)) {
        this.buses.push(createDefaultBus(i));
        changed = true;
      }
    }
    if (this.buses.length > count) {
      const keep = new Set(Array.from({ length: count }, (_, i) => `aux${i + 1}`));
      for (const bus of this.buses) {
        if (!keep.has(bus.busId)) this.kickBus(bus.busId, '콘솔 버스가 줄어 연결을 끊었습니다');
      }
      this.buses = this.buses.filter((bus) => keep.has(bus.busId));
      changed = true;
    }
    this.buses.sort((a, b) => a.busId.localeCompare(b.busId, undefined, { numeric: true }));
    for (const bus of this.buses) {
      const busIndex = busIndexFromId(bus.busId);
      // HiQnet 직접 주소 버스는 연주자가 들어올 때만 읽습니다. 꺼진 콘솔 때문에 감독 화면이 느려지지 않게 합니다
      if (busIndex === null || this.routeFor(bus) !== this.consoleRoute) continue;
      const master = await this.engine.readIemBusMaster(busIndex);
      if (typeof master === 'number') bus.masterDb = master;
    }
    if (changed) await this.persist();
  }

  private async persist(): Promise<void> {
    await saveIemStore({ buses: this.buses });
  }

  private send(client: IemClient, payload: unknown): void {
    if (client.socket.readyState === client.socket.OPEN) {
      client.socket.send(JSON.stringify(payload));
    }
  }
}

/** 저장 칸을 나누는 콘솔 이름. HiQnet 직접 주소 버스는 그 주소를 씁니다 */
function consoleKeyFor(bus: IemStoredBus, state: ConsoleState): string {
  const hiqnet = bus.control?.route === 'hiqnet' ? bus.control.hiqnet : undefined;
  if (hiqnet) return `HIQNET:${hiqnet.host}:${hiqnet.port}`;
  return state.kind;
}

function parsePresetSends(raw: unknown): IemPresetSend[] {
  if (!Array.isArray(raw)) return [];
  const sends: IemPresetSend[] = [];
  for (const entry of raw.slice(0, 128)) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.channelId !== 'string' || !/^[a-z0-9_-]{1,16}$/i.test(item.channelId)) continue;
    const send: IemPresetSend = { channelId: item.channelId };
    if (typeof item.levelDb === 'number' && Number.isFinite(item.levelDb)) send.levelDb = item.levelDb;
    if (typeof item.muted === 'boolean') send.muted = item.muted;
    if (send.levelDb !== undefined || send.muted !== undefined) sends.push(send);
  }
  return sends;
}

/** 화면에서 받은 제어 경로를 검사합니다. null이면 지웁니다 */
function normalizeControl(raw: Record<string, unknown> | null): IemBusControl | null {
  if (raw === null) return null;
  const mixName = String(raw.mixName ?? '').trim().slice(0, 40);
  const route = raw.route === 'hiqnet' ? 'hiqnet' : 'console';
  if (route === 'console') return { mixName, route };
  const hiqnet = raw.hiqnet;
  if (!hiqnet || typeof hiqnet !== 'object') throw new Error('HiQnet 주소를 적어 주세요');
  return { mixName, route, hiqnet: normalizeHiqnetRoute(hiqnet as Record<string, unknown>) };
}

export class IemWsServer {
  private readonly hub: IemHub;
  private server: WebSocketServer | null = null;

  constructor(hub: IemHub) {
    this.hub = hub;
  }

  attachHttp(server: { on(event: 'upgrade', listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): void }): void {
    if (this.server) return;
    const wss = new WebSocketServer({ noServer: true });
    this.server = wss;
    server.on('upgrade', (req, socket, head) => {
      const url = req.url ?? '';
      if (!url.startsWith(IEM_WS_PATH)) {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        this.hub.attach(ws);
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    for (const client of this.server.clients) client.terminate();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
    this.server = null;
  }
}