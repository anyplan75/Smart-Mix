/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 개인 인이어(P2) 전용 서버입니다.
 * 감독 화면 소켓(ui-ws)과 분리하고, 연주자는 자기 버스만 만집니다.
 */

import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  buildIemUrl,
  busIndexFromId,
  decideIemAccess,
  emptyIemTeamConfig,
  IEM_TEMP_ALLOW_HOURS,
  normalizeIemTeamConfig,
  parseIemPreset,
  type IemAccessDecision,
  type IemTeam,
  type IemTeamConfig,
  type ConsoleState,
  type IemBusConfig,
  type IemBusControl,
  type IemControlCapabilities,
  type IemPersonalPreset,
  type IemPresetSend,
} from '@console-ai-hub/shared';
import {
  IemDeviceStore,
  isDeviceId,
  isRandomizedMac,
  lookupMacByIp,
  normalizeClientIp,
} from './iem-devices.js';
import { loadIemTeams, saveIemTeams } from './iem-teams.js';
import { IemUserStore, type IemPublicUser, type IemUserRecord } from './iem-users.js';
import { IemCueRunner, type IemCueBusPlan, type IemCueBusTarget, type IemCueStatus, type IemFadeResult } from './iem-cue.js';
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
  /** 개인 로그인으로 들어왔으면 그 사용자 */
  userId: string | null;
}

interface IemClient {
  socket: WebSocket;
  busId: string;
  accessToken: string;
  sessionId: string | null;
  ip: string;
  userAgent: string;
  deviceId: string | null;
  /** 아이디·비밀번호가 맞은 사용자. 팀 규칙에 막혀 세션이 없을 수도 있음 */
  userId: string | null;
  adminPinFails: number;
  loginFails: number;
}

export interface IemHubOptions {
  /** 시험용 시계. 기본은 엔진 맥의 현지 시각 */
  clock?: () => Date;
  /** 팀 시간·접속 검사 간격. 0이면 자동으로 돌지 않음(시험에서 tick을 직접 부름) */
  tickMs?: number;
}

export interface IemClientInfo {
  ip?: string;
  userAgent?: string;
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

export interface IemAdminDevice {
  deviceId: string;
  name: string;
  firstSeenAt: string;
  lastSeenAt: string;
  lastIp: string;
  mac: string | null;
  /** 기기가 임의로 만든 MAC(비공개 Wi-Fi 주소)로 보이면 true */
  macRandomized: boolean;
  lastBusId: string;
  userAgent: string;
  connectedBusId: string | null;
  lastUserName: string;
}

export interface IemAdminUser extends IemPublicUser {
  teamNames: string[];
  connectedBusId: string | null;
}

type IemInbound =
  | { type: 'IEM_HELLO'; busId: string; accessToken: string; deviceId?: string }
  | { type: 'IEM_LOGIN'; pin: string }
  | { type: 'IEM_RESUME'; sessionId: string }
  | { type: 'IEM_SET_SEND'; channelId: string; levelDb: number }
  | { type: 'IEM_SET_SEND_MUTE'; channelId: string; muted: boolean }
  | { type: 'IEM_SET_MASTER'; levelDb: number }
  | { type: 'IEM_RESET' }
  | { type: 'IEM_APPLY_PRESET'; sends: unknown; masterDb?: unknown }
  | { type: 'IEM_USER_LOGIN'; loginId: string; password: string; remember?: boolean }
  | { type: 'IEM_TOKEN_LOGIN'; token: string }
  | { type: 'IEM_LOGOUT' }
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
  'IEM_ADMIN_PIN',
  'IEM_SYNC_PRESET',
  'IEM_USER_LOGIN',
  'IEM_TOKEN_LOGIN',
  'IEM_LOGOUT',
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
  private readonly devices = new IemDeviceStore();
  private readonly users = new IemUserStore();
  private changeListeners: Array<() => void> = [];
  private teams: IemTeamConfig = emptyIemTeamConfig();
  private readonly clock: () => Date;
  private readonly tickMs: number;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  readonly cue: IemCueRunner;

  constructor(engine: Stage1Engine, options: IemHubOptions = {}) {
    this.engine = engine;
    this.clock = options.clock ?? (() => new Date());
    this.tickMs = options.tickMs ?? 1000;
    this.cue = new IemCueRunner({
      now: () => this.clock(),
      config: () => this.teams,
      targetsFor: (team) => this.cueTargets(team),
      snapshot: (busIds) => this.cueSnapshot(busIds),
      fadeTo: (plans, fadeMs, isCancelled, onProgress) => this.fadeTo(plans, fadeMs, isCancelled, onProgress),
      changed: () => this.notifyChange(),
    });
  }

  /** HiQnet 연결을 닫습니다. 엔진을 끌 때 부릅니다 */
  async stop(): Promise<void> {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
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
    await this.devices.load();
    await this.users.load();
    this.teams = await loadIemTeams();
    this.loaded = true;
    if (this.tickMs > 0) {
      this.tickTimer = setInterval(() => {
        void this.tick();
      }, this.tickMs);
      this.tickTimer.unref?.();
    }
    await this.syncFromConsole();
  }

  setEngine(engine: Stage1Engine): void {
    this.engine = engine;
  }

  /** 연주자 접속·기기 목록이 바뀌면 감독 화면을 새로 그리게 알립니다 */
  onChange(listener: () => void): void {
    this.changeListeners.push(listener);
  }

  private notifyChange(): void {
    for (const listener of this.changeListeners) listener();
  }

  attach(socket: WebSocket, info: IemClientInfo = {}): void {
    const client: IemClient = {
      socket,
      busId: '',
      accessToken: '',
      sessionId: null,
      ip: normalizeClientIp(info.ip),
      userAgent: info.userAgent ?? '',
      deviceId: null,
      userId: null,
      adminPinFails: 0,
      loginFails: 0,
    };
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
        const deviceId = 'deviceId' in message ? message.deviceId : undefined;
        client.deviceId = isDeviceId(deviceId) ? deviceId : null;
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
      if (message.type === 'IEM_USER_LOGIN') {
        const m = message as { loginId?: unknown; password?: unknown; remember?: unknown };
        await this.userLogin(client, String(m.loginId ?? ''), String(m.password ?? ''), m.remember === true);
        return;
      }
      if (message.type === 'IEM_TOKEN_LOGIN') {
        await this.tokenLogin(client, String((message as { token?: unknown }).token ?? ''));
        return;
      }
      if (message.type === 'IEM_LOGOUT') {
        await this.logout(client);
        return;
      }
      if (message.type === 'IEM_ADMIN_PIN') {
        await this.adminPinAllow(client, String((message as { pin?: unknown }).pin ?? ''));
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
        return;
      }
      if (message.type === 'IEM_SYNC_PRESET') {
        await this.syncFromPhone(client, (message as { preset?: unknown }).preset);
      }
    } catch (error) {
      this.send(client, {
        type: 'IEM_REJECT',
        reason: error instanceof Error ? error.message : '요청을 처리하지 못했습니다',
      });
    }
  }

  /** 개인 인이어 사용자가 한 명이라도 있으면 버스 공용 비밀번호 대신 개인 로그인을 씁니다 */
  private loginMode(): 'user' | 'pin' {
    return this.users.count() > 0 ? 'user' : 'pin';
  }

  private needLogin(client: IemClient, bus: IemStoredBus, extra: Record<string, unknown> = {}): void {
    this.send(client, { type: 'IEM_NEED_PIN', busId: bus.busId, label: bus.label, loginMode: this.loginMode(), ...extra });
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
    if (client.deviceId) {
      await this.devices.touch({ deviceId: client.deviceId, ip: client.ip, busId, userAgent: client.userAgent });
      this.notifyChange();
    }
    if (this.loginMode() === 'pin' && this.sendIfDenied(client)) return;
    this.needLogin(client, bus);
  }

  /** 팀 규칙으로 이 사람이 지금 이 버스에 들어올 수 있는지 봅니다 */
  private accessFor(userId: string | null, busId: string): IemAccessDecision {
    const user = userId ? this.users.get(userId) : undefined;
    return decideIemAccess(
      this.teams,
      { userId: user ? user.userId : null, busId, tempAllowUntil: user?.tempAllowUntil ?? null },
      this.clock(),
    );
  }

  private sendIfDenied(client: IemClient): boolean {
    const decision = this.accessFor(client.userId, client.busId);
    if (decision.allowed) return false;
    this.send(client, {
      type: 'IEM_DENIED',
      reason: decision.reason,
      activeTeamNames: decision.activeTeamNames,
      adminPinEnabled: Boolean(this.teams.adminPin) && Boolean(client.userId),
      registered: decision.registered,
    });
    return true;
  }

  /** 개인 로그인은 맞았지만 팀 시간이 아닐 때, 연주자 화면에서 관리자 비밀번호를 넣으면 그 사람을 잠시 허용합니다 */
  private async adminPinAllow(client: IemClient, pin: string): Promise<void> {
    if (!client.busId || !client.userId) throw new Error('먼저 개인 로그인을 해 주세요');
    if (!this.teams.adminPin) throw new Error('관리자 비밀번호가 정해져 있지 않습니다');
    if (pin !== this.teams.adminPin) {
      client.adminPinFails += 1;
      if (client.adminPinFails >= 5) {
        this.send(client, { type: 'IEM_CLOSED', reason: '관리자 비밀번호가 여러 번 틀려 연결을 끊었습니다' });
        client.socket.close();
        return;
      }
      throw new Error('관리자 비밀번호가 틀렸습니다');
    }
    const until = new Date(this.clock().getTime() + IEM_TEMP_ALLOW_HOURS * 3600_000).toISOString();
    await this.users.setTempAllow(client.userId, until);
    const bus = this.requireLiveBus(client);
    await this.openSession(client, bus);
  }

  /** 버스 공용 비밀번호 로그인. 개인 사용자가 없을 때만 씁니다 */
  private async login(client: IemClient, pin: string): Promise<void> {
    const bus = this.requireLiveBus(client);
    if (this.loginMode() === 'user') throw new Error('개인 아이디로 로그인해 주세요');
    if (this.sendIfDenied(client)) return;
    if (pin !== bus.pinCode) {
      this.send(client, { type: 'IEM_REJECT', reason: '비밀번호가 틀렸습니다' });
      return;
    }
    await this.openSession(client, bus);
  }

  private async userLogin(client: IemClient, loginId: string, password: string, remember: boolean): Promise<void> {
    const bus = this.requireLiveBus(client);
    let user: IemUserRecord;
    try {
      user = await this.users.login(loginId, password, this.clock());
    } catch (error) {
      client.loginFails += 1;
      if (client.loginFails >= 8) {
        this.send(client, { type: 'IEM_CLOSED', reason: '로그인이 여러 번 틀려 연결을 끊었습니다' });
        client.socket.close();
        return;
      }
      throw error;
    }
    client.userId = user.userId;
    if (this.sendIfDenied(client)) return;
    const token = remember && client.deviceId ? await this.users.issueRememberToken(user.userId, client.deviceId, this.clock()) : '';
    await this.openSession(client, bus, token);
  }

  /** 「이 기기 로그인 유지」 열쇠로 다시 들어옵니다. 기기 번호가 같아야 합니다 */
  private async tokenLogin(client: IemClient, token: string): Promise<void> {
    const bus = this.requireLiveBus(client);
    const user = client.deviceId ? await this.users.loginWithToken(token, client.deviceId, this.clock()) : null;
    if (!user) {
      this.needLogin(client, bus, { tokenInvalid: true });
      return;
    }
    client.userId = user.userId;
    if (this.sendIfDenied(client)) return;
    await this.openSession(client, bus);
  }

  private async logout(client: IemClient): Promise<void> {
    if (client.userId && client.deviceId) await this.users.forgetToken(client.userId, client.deviceId);
    if (client.sessionId) this.sessions.delete(client.sessionId);
    client.sessionId = null;
    client.userId = null;
    this.send(client, { type: 'IEM_LOGGED_OUT' });
    const bus = this.buses.find((item) => item.busId === client.busId);
    if (bus) this.needLogin(client, bus);
    this.notifyChange();
  }

  private async openSession(client: IemClient, bus: IemStoredBus, rememberToken = ''): Promise<void> {
    const sessionId = randomBytes(16).toString('hex');
    this.sessions.set(sessionId, {
      sessionId,
      busId: bus.busId,
      pinCode: bus.pinCode,
      accessToken: bus.accessToken,
      userId: client.userId,
    });
    client.sessionId = sessionId;
    await this.ensureDefault(bus);
    this.send(client, { type: 'IEM_SESSION', sessionId, user: this.sessionUser(client), ...(rememberToken ? { rememberToken } : {}) });
    await this.rememberDevice(client);
    await this.sendMixer(client);
  }

  private sessionUser(client: IemClient): { displayName: string; loginId: string; part: string } | null {
    const user = client.userId ? this.users.get(client.userId) : undefined;
    return user ? { displayName: user.displayName, loginId: user.loginId, part: user.part } : null;
  }

  private async resume(client: IemClient, sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    const bus = session ? this.buses.find((item) => item.busId === session.busId) : undefined;
    const userGone = Boolean(session?.userId) && !this.users.get(session?.userId ?? '');
    if (!session || !bus) {
      if (bus || client.busId) this.needLogin(client, bus ?? this.requireBus(client.busId));
      return;
    }
    if (!bus.enabled || bus.pinCode !== session.pinCode || bus.accessToken !== session.accessToken || userGone) {
      this.sessions.delete(sessionId);
      this.send(client, { type: 'IEM_CLOSED', reason: '세션이 끝났습니다' });
      return;
    }
    client.busId = bus.busId;
    client.accessToken = bus.accessToken;
    client.userId = session.userId;
    if (this.sendIfDenied(client)) return;
    client.sessionId = sessionId;
    this.send(client, { type: 'IEM_SESSION', sessionId, user: this.sessionUser(client) });
    await this.rememberDevice(client);
    await this.sendMixer(client);
  }

  /** 접속한 기기를 기억합니다. MAC은 같은 내부망일 때만 나중에 채웁니다 */
  private async rememberDevice(client: IemClient): Promise<void> {
    const deviceId = client.deviceId;
    if (deviceId) {
      await this.devices.touch({
        deviceId,
        ip: client.ip,
        busId: client.busId,
        userAgent: client.userAgent,
        ...(client.userId ? { userId: client.userId } : {}),
      });
      void lookupMacByIp(client.ip).then(async (mac) => {
        if (await this.devices.setMac(deviceId, mac)) this.notifyChange();
      });
    }
    await this.sendMainPreset(client);
    this.notifyChange();
  }

  /** 메인에 있는 이 사람 저장값을 폰에 내려 줍니다. 폰은 더 최근 것만 받아 씁니다 */
  private async sendMainPreset(client: IemClient): Promise<void> {
    if (!client.userId || !client.sessionId) return;
    const bus = this.buses.find((item) => item.busId === client.busId);
    if (!bus) return;
    const consoleKey = consoleKeyFor(bus, await this.engine.getUiState());
    const preset = this.users.findPreset(client.userId, consoleKey, bus.busId) ?? null;
    this.send(client, { type: 'IEM_MAIN_PRESET', consoleKey, busId: bus.busId, preset });
  }

  /** 폰에서 「내 설정 저장」한 값을 메인의 그 사람 값에도 올립니다. 최근에 저장한 쪽을 남깁니다 */
  private async syncFromPhone(client: IemClient, raw: unknown): Promise<void> {
    const bus = this.requireSessionBus(client);
    if (!client.userId) throw new Error('개인 로그인을 해야 메인에 올릴 수 있습니다');
    const preset = parseIemPreset(raw);
    if (!preset) throw new Error('저장값을 읽지 못했습니다');
    const consoleKey = consoleKeyFor(bus, await this.engine.getUiState());
    if (preset.busId !== bus.busId || preset.consoleKey !== consoleKey) {
      this.send(client, { type: 'IEM_SYNC_RESULT', accepted: false, reason: '지금 콘솔·믹스와 다른 저장값이라 올리지 않았습니다' });
      return;
    }
    const user = this.users.require(client.userId);
    const limit = this.clock().getTime() + 60_000;
    const savedAt = Date.parse(preset.savedAt) > limit ? new Date(limit).toISOString() : preset.savedAt;
    const incoming: IemPersonalPreset = { ...preset, name: user.displayName, savedAt, source: 'phone' };
    const current = this.users.findPreset(client.userId, consoleKey, bus.busId);
    if (current && Date.parse(current.savedAt) > Date.parse(incoming.savedAt)) {
      this.send(client, { type: 'IEM_SYNC_RESULT', accepted: false, reason: '메인 값이 더 최근이라 메인 값을 받았습니다', preset: current });
      return;
    }
    await this.users.putPreset(client.userId, incoming);
    this.send(client, { type: 'IEM_SYNC_RESULT', accepted: true, savedAt: incoming.savedAt });
    this.notifyChange();
  }

  /** 팀 시간 검사. 막힌 기기는 끊고, 팀 시작이면 저장값을 적용합니다 */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      this.enforceAccess();
      await this.cue.tick();
    } finally {
      this.ticking = false;
    }
  }

  private enforceAccess(): void {
    let changed = false;
    for (const client of this.clients) {
      if (!client.sessionId) continue;
      const decision = this.accessFor(client.userId, client.busId);
      if (decision.allowed) continue;
      this.sessions.delete(client.sessionId);
      client.sessionId = null;
      this.send(client, { type: 'IEM_CLOSED', reason: decision.reason });
      client.socket.close();
      changed = true;
    }
    if (changed) this.notifyChange();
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
      user: this.sessionUser(client),
      loginMode: this.loginMode(),
      capabilities: caps,
      controlError,
      channels,
    });
  }

  private async broadcastBus(busId: string): Promise<void> {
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
    const decision = this.accessFor(client.userId, client.busId);
    if (!decision.allowed) throw new Error(decision.reason);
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
   * 저장한 인이어 값을 버스에 적용합니다. 연주자 「내 설정으로」와 관리자 「이 기기 버스에 적용」이 같이 씁니다.
   * 최대 음량, 노출 채널, 콘솔이 못 하는 조작 건너뛰기는 직접 조절할 때와 같습니다.
   */
  async applyPresetToBus(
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

  /** 감독 화면용 연결 기기 목록. 비밀번호·접속 열쇠는 넣지 않습니다 */
  adminDevices(): IemAdminDevice[] {
    return this.devices.list().map((device) => ({
      deviceId: device.deviceId,
      name: device.name,
      firstSeenAt: device.firstSeenAt,
      lastSeenAt: device.lastSeenAt,
      lastIp: device.lastIp,
      mac: device.mac,
      macRandomized: device.mac ? isRandomizedMac(device.mac) : false,
      lastBusId: device.lastBusId,
      userAgent: device.userAgent,
      connectedBusId: this.connectedBusOf((client) => client.deviceId === device.deviceId),
      lastUserName: this.users.get(device.lastUserId)?.displayName ?? '',
    }));
  }

  private connectedBusOf(match: (client: IemClient) => boolean): string | null {
    for (const client of this.clients) {
      if (client.sessionId && match(client)) return client.busId;
    }
    return null;
  }

  async renameDevice(deviceId: string, name: string): Promise<void> {
    await this.devices.rename(deviceId, name);
  }

  async forgetDevice(deviceId: string): Promise<void> {
    await this.devices.forget(deviceId);
  }

  /** 감독 화면용 인이어 사용자 목록. 비밀번호 해시와 로그인 유지 열쇠는 넣지 않습니다 */
  adminUsers(): IemAdminUser[] {
    return this.users.list().map((user) => ({
      ...user,
      teamNames: this.teams.teams.filter((team) => team.memberUserIds.includes(user.userId)).map((team) => team.name),
      connectedBusId: this.connectedBusOf((client) => client.userId === user.userId),
    }));
  }

  async saveUser(input: { userId?: string; loginId: string; displayName: string; part: string; password?: string }): Promise<IemPublicUser> {
    const first = this.users.count() === 0;
    const user = await this.users.save(input, this.clock());
    if (input.userId && input.password) this.kickUser(user.userId, '비밀번호가 바뀌어 다시 로그인해야 합니다');
    if (first) this.kickPinSessions('개인 로그인으로 바뀌어 다시 로그인해야 합니다');
    this.notifyChange();
    return user;
  }

  async resetUserPassword(userId: string, password: string): Promise<void> {
    await this.users.resetPassword(userId, password);
    this.kickUser(userId, '관리자가 비밀번호를 바꿨습니다. 새 비밀번호로 로그인하세요');
    this.notifyChange();
  }

  async removeUser(userId: string): Promise<void> {
    this.users.require(userId);
    this.kickUser(userId, '사용자 등록이 지워졌습니다');
    await this.users.remove(userId);
    const teams = this.teams.teams.map((team) => ({ ...team, memberUserIds: team.memberUserIds.filter((id) => id !== userId) }));
    await this.saveTeams({ ...this.teams, teams });
  }

  /** 관리자가 사람을 잠시 허용합니다. hours가 0이면 허용을 거둡니다 */
  async tempAllowUser(userId: string, hours: number): Promise<void> {
    const until = hours > 0 ? new Date(this.clock().getTime() + Math.min(hours, 24) * 3600_000).toISOString() : null;
    await this.users.setTempAllow(userId, until);
    this.enforceAccess();
    this.notifyChange();
  }

  private kickUser(userId: string, reason: string): void {
    for (const client of this.clients) {
      if (client.userId !== userId) continue;
      if (client.sessionId) this.sessions.delete(client.sessionId);
      client.sessionId = null;
      client.userId = null;
      this.send(client, { type: 'IEM_CLOSED', reason });
      client.socket.close();
    }
  }

  private kickPinSessions(reason: string): void {
    for (const client of this.clients) {
      if (!client.sessionId || client.userId) continue;
      this.sessions.delete(client.sessionId);
      client.sessionId = null;
      this.send(client, { type: 'IEM_CLOSED', reason });
      client.socket.close();
    }
  }

  /** 그 버스의 지금 콘솔 값을 이 사람 값으로 저장합니다 */
  async saveUserPreset(userId: string, busId: string): Promise<IemPersonalPreset> {
    const user = this.users.require(userId);
    await this.syncFromConsole();
    const bus = this.requireBus(busId);
    const state = await this.engine.getUiState();
    const caps = this.routeFor(bus).capabilities();
    const balance = await this.captureBalance(bus);
    const preset: IemPersonalPreset = {
      source: 'main',
      name: user.displayName,
      consoleKey: consoleKeyFor(bus, state),
      busId,
      savedAt: this.clock().toISOString(),
      ...(caps.busMaster ? { masterDb: Math.round(balance.masterDb * 10) / 10 } : {}),
      sends: Object.entries(balance.sends)
        .map(([channelId, send]) => ({
          channelId,
          ...(caps.sendLevel ? { levelDb: Math.round(send.levelDb * 10) / 10 } : {}),
          ...(caps.sendMute ? { muted: send.muted } : {}),
        }))
        .filter((send) => send.levelDb !== undefined || send.muted !== undefined),
    };
    await this.users.putPreset(userId, preset);
    await this.pushMainPreset(userId);
    this.notifyChange();
    return preset;
  }

  /** 감독이 메인에서 고친 값을 저장하고, 그 사람이 접속 중이면 폰에도 내려 줍니다 */
  async updateUserPreset(userId: string, patch: { consoleKey: string; busId: string; masterDb?: unknown; sends?: unknown }): Promise<void> {
    const user = this.users.require(userId);
    const current = this.users.findPreset(userId, patch.consoleKey, patch.busId);
    if (!current) throw new Error('이 사람에게 저장된 값이 없습니다');
    const next: IemPersonalPreset = {
      ...current,
      source: 'main',
      name: user.displayName,
      savedAt: this.clock().toISOString(),
      sends: patch.sends === undefined ? current.sends : parsePresetSends(patch.sends),
    };
    if (typeof patch.masterDb === 'number' && Number.isFinite(patch.masterDb)) next.masterDb = patch.masterDb;
    await this.users.putPreset(userId, next);
    await this.pushMainPreset(userId);
    this.notifyChange();
  }

  async removeUserPreset(userId: string, consoleKey: string, busId: string): Promise<void> {
    await this.users.removePreset(userId, consoleKey, busId);
    this.notifyChange();
  }

  /** 감독이 누를 때만 이 사람 값을 그 버스에 적용합니다 */
  async applyUserPreset(userId: string, consoleKey: string, busId: string): Promise<IemPresetApplyResult> {
    const preset = this.users.findPreset(userId, consoleKey, busId);
    if (!preset) throw new Error('이 사람에게 저장된 값이 없습니다');
    await this.syncFromConsole();
    const bus = this.requireBus(busId);
    if (consoleKeyFor(bus, await this.engine.getUiState()) !== consoleKey) {
      throw new Error('이 값은 다른 콘솔에서 저장했습니다. 지금 콘솔에서 다시 저장해 주세요');
    }
    return this.applyPresetToBus(bus, preset);
  }

  private async pushMainPreset(userId: string): Promise<void> {
    for (const client of this.clients) {
      if (client.sessionId && client.userId === userId) await this.sendMainPreset(client);
    }
  }

  teamConfig(): IemTeamConfig {
    return structuredClone(this.teams);
  }

  /** 감독 화면에서 받은 팀 설정을 저장하고 바로 접속 규칙에 씁니다 */
  async saveTeams(raw: unknown): Promise<void> {
    await this.storeTeams(normalizeIemTeamConfig(raw));
    this.cue.resync();
  }

  private async storeTeams(config: IemTeamConfig): Promise<void> {
    this.teams = config;
    await saveIemTeams(this.teams);
    this.enforceAccess();
    this.notifyChange();
  }

  /** 지금 팀을 직접 고릅니다. null이면 시간표대로 돌아갑니다. 새로 고른 팀은 시작한 것으로 보고 저장값을 적용합니다 */
  async setManualTeams(teamIds: string[] | null): Promise<void> {
    await this.storeTeams(normalizeIemTeamConfig({ ...this.teams, manualTeamIds: teamIds }));
    await this.cue.tick();
  }

  cueStatus(): IemCueStatus {
    return this.cue.status();
  }

  /** 관리자 GO. 페이드는 뒤에서 진행하고 기록·진행률은 메인 화면에 바로 보입니다 */
  async cueGo(teamId: string): Promise<void> {
    if (!this.teams.teams.some((team) => team.teamId === teamId)) throw new Error('없는 팀입니다');
    void this.cue.go(teamId, 'GO');
  }

  cueSkip(teamId: string): void {
    this.cue.skipNext(teamId);
  }

  cueCancel(): void {
    if (!this.cue.cancel()) throw new Error('지금 진행 중인 적용이 없습니다');
  }

  async cueUndo(): Promise<void> {
    await this.cue.undo();
  }

  /** 팀 구성원 저장값 가운데 지금 콘솔·이 팀이 쓸 수 있는 버스 것만 고릅니다. 같은 버스면 최근 저장값 */
  private async cueTargets(team: IemTeam) {
    await this.syncFromConsole();
    const state = await this.engine.getUiState();
    const notes: string[] = [];
    const byBus = new Map<string, IemCueBusTarget>();
    for (const userId of team.memberUserIds) {
      const user = this.users.get(userId);
      if (!user) continue;
      for (const preset of user.presets) {
        const bus = this.buses.find((item) => item.busId === preset.busId);
        if (!bus) continue;
        if (team.allowedBusIds.length > 0 && !team.allowedBusIds.includes(bus.busId)) continue;
        if (preset.consoleKey !== consoleKeyFor(bus, state)) continue;
        const name = user.displayName;
        const current = byBus.get(bus.busId);
        if (current && Date.parse(current.preset.savedAt) >= Date.parse(preset.savedAt)) {
          notes.push(`${bus.busId}: ${name} 값은 ${current.userName} 값이 더 최근이라 뺐습니다`);
          continue;
        }
        if (current) notes.push(`${bus.busId}: ${current.userName} 값은 ${name} 값이 더 최근이라 뺐습니다`);
        byBus.set(bus.busId, { busId: bus.busId, userId, userName: name, preset });
      }
    }
    return { targets: [...byBus.values()], notes };
  }

  private async cueSnapshot(busIds: string[]): Promise<IemCueBusPlan[]> {
    const plans: IemCueBusPlan[] = [];
    for (const busId of busIds) {
      const bus = this.requireBus(busId);
      const caps = this.routeFor(bus).capabilities();
      const balance = await this.captureBalance(bus);
      plans.push({
        busId,
        sends: Object.entries(balance.sends).map(([channelId, send]) => ({
          channelId,
          ...(caps.sendLevel ? { levelDb: send.levelDb } : {}),
          ...(caps.sendMute ? { muted: send.muted } : {}),
        })),
        ...(caps.busMaster ? { masterDb: balance.masterDb } : {}),
      });
    }
    return plans;
  }

  /**
   * 여러 버스를 지금 값에서 목표 값까지 나눠서 옮깁니다(페이드).
   * 최대 음량·노출 채널·콘솔이 못 하는 조작 건너뛰기는 직접 조절과 같습니다.
   * 소리가 켜지는 채널은 처음에 켜고, 꺼지는 채널은 마지막에 끕니다.
   */
  private async fadeTo(
    plans: IemCueBusPlan[],
    fadeMs: number,
    isCancelled: () => boolean,
    onProgress: (ratio: number) => void,
  ): Promise<IemFadeResult> {
    const state = await this.engine.getUiState();
    const notes = new Set<string>();
    const failed: string[] = [];
    interface Lane {
      bus: IemStoredBus;
      route: IemRoute;
      busIndex: number;
      levels: Array<{ channelId: string; from: number; to: number }>;
      unmute: string[];
      mute: string[];
      master: { from: number; to: number } | null;
    }
    const lanes: Lane[] = [];
    for (const plan of plans) {
      const bus = this.buses.find((item) => item.busId === plan.busId);
      const busIndex = bus ? busIndexFromId(bus.busId) : null;
      if (!bus || busIndex === null) {
        failed.push(plan.busId);
        continue;
      }
      const route = this.routeFor(bus);
      const caps = route.capabilities();
      const visible = new Set(this.visibleChannelStates(bus, state).map((channel) => channel.channelId));
      const clamp = (value: number) => {
        const next = Math.max(-90, Math.min(bus.maxLevelDb, value));
        if (next !== value) notes.add(`${bus.busId} 최대 ${bus.maxLevelDb}dB로 낮춤`);
        return next;
      };
      const wanted = plan.sends.filter((send) => {
        if (visible.has(send.channelId)) return true;
        notes.add(`${bus.busId}: 콘솔에 없는 ${send.channelId} 건너뜀`);
        return false;
      });
      let current: Record<string, { levelDb: number; muted: boolean }> = {};
      try {
        current = await route.readSends(wanted.map((send) => send.channelId), busIndex);
      } catch {
        failed.push(bus.busId);
        continue;
      }
      const lane: Lane = { bus, route, busIndex, levels: [], unmute: [], mute: [], master: null };
      for (const send of wanted) {
        const now = current[send.channelId] ?? { levelDb: -90, muted: false };
        if (send.levelDb !== undefined) {
          if (!caps.sendLevel) notes.add('채널 음량은 이 콘솔에서 지원 안 됨');
          else {
            const to = clamp(send.levelDb);
            if (Math.abs(to - now.levelDb) > 0.05) lane.levels.push({ channelId: send.channelId, from: now.levelDb, to });
          }
        }
        if (send.muted !== undefined) {
          if (!caps.sendMute) notes.add('채널 켜기·끄기는 이 콘솔에서 지원 안 됨');
          else if (send.muted !== now.muted) (send.muted ? lane.mute : lane.unmute).push(send.channelId);
        }
      }
      if (plan.masterDb !== undefined) {
        if (!caps.busMaster) notes.add('내 마스터는 이 콘솔에서 지원 안 됨');
        else {
          const from = (await route.readMaster(busIndex)) ?? bus.masterDb;
          const to = clamp(plan.masterDb);
          if (Math.abs(to - from) > 0.05) lane.master = { from, to };
        }
      }
      lanes.push(lane);
    }
    const steps = fadeMs > 0 ? Math.max(2, Math.min(12, Math.round(fadeMs / 250))) : 1;
    const wait = fadeMs > 0 ? fadeMs / steps : 0;
    const safely = async (bus: IemStoredBus, work: () => Promise<boolean>) => {
      try {
        if (!(await work())) failed.push(bus.busId);
      } catch {
        failed.push(bus.busId);
      }
    };
    for (const lane of lanes) {
      for (const channelId of lane.unmute) {
        await safely(lane.bus, () => lane.route.setSend(channelId, lane.busIndex, 'muted', false));
      }
    }
    let cancelled = false;
    for (let step = 1; step <= steps; step += 1) {
      if (isCancelled()) {
        cancelled = true;
        break;
      }
      const ratio = step / steps;
      for (const lane of lanes) {
        for (const level of lane.levels) {
          const value = Math.round((level.from + (level.to - level.from) * ratio) * 10) / 10;
          await safely(lane.bus, () => lane.route.setSend(level.channelId, lane.busIndex, 'levelDb', step === steps ? level.to : value));
        }
        if (lane.master) {
          const master = lane.master;
          const value = step === steps ? master.to : master.from + (master.to - master.from) * ratio;
          await safely(lane.bus, () => lane.route.setMaster(lane.busIndex, value));
        }
      }
      onProgress(ratio);
      if (step < steps && wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    if (!cancelled) {
      for (const lane of lanes) {
        for (const channelId of lane.mute) {
          await safely(lane.bus, () => lane.route.setSend(channelId, lane.busIndex, 'muted', true));
        }
      }
    }
    for (const lane of lanes) {
      if (lane.master) {
        const actual = await lane.route.readMaster(lane.busIndex);
        if (typeof actual === 'number') lane.bus.masterDb = actual;
      }
      await this.broadcastBus(lane.bus.busId);
    }
    await this.persist();
    return {
      appliedBuses: lanes.map((lane) => lane.bus.busId).filter((busId) => !failed.includes(busId)),
      failed: [...new Set(failed)],
      notes: [...notes],
      cancelled,
    };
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
        this.hub.attach(ws, {
          ip: req.socket.remoteAddress ?? '',
          userAgent: String(req.headers['user-agent'] ?? ''),
        });
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
    this.server = null;
  }
}
