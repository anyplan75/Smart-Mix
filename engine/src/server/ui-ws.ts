/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 원격 화면 전용 WebSocket 서버입니다.
 * 기본 포트는 43221이고, 미터는 초당 25회로 묶어 보냅니다.
 * 화면이 처음 붙을 때만 전체 상태(UI_STATE)를 보내고, 그다음은 바뀐 채널·값만 CHANNEL_PATCH로 보냅니다.
 * 미터(UI_METERS)는 달라진 채널만 0.5 dB 단위로, 조명 상태(UI_LIGHT_STATE)는 바뀔 때만 보냅니다.
 */

import { WebSocketServer, type WebSocket } from 'ws';
import type { CommandAckMessage, CommandUndoMessage, ConsoleState } from '@console-ai-hub/shared';
import type { ChannelParam, ChannelParamValue } from '../adapters/base-adapter.js';
import type { ChannelDetail, DetailValue } from '../core/channel-detail.js';
import type { Stage1Engine, UiLogEntry } from '../core/stage1-engine.js';
import type { StyleDocument } from '../style/style-engine.js';
import type { AppliedFilter, FeedbackMode } from '../style/feedback.js';
import type { UiConsoleTarget, UiRuntime } from './ui-runtime.js';
import { detectLanHost, FIELD_HTTP_PORT } from './lan-host.js';
import { INTERCOM_WS_PORT } from './intercom-ws.js';
import type { LightSyncRuntime } from '../audio/light-sync-runtime.js';
import type { IemHub } from './iem-ws.js';
import { baselineOf, diffMeters, diffUiState, type UiStateBaseline } from './ui-state-diff.js';

export const UI_WS_PORT = 43221;
/** 초당 25회. 20~30회 범위 안입니다 */
export const METER_INTERVAL_MS = 40;

export interface UiWsServerOptions {
  engine?: Stage1Engine;
  runtime?: UiRuntime;
  light?: LightSyncRuntime;
  iem?: IemHub;
  host?: string;
  port?: number;
}

type UiInbound =
  | { type: 'UI_SET_PARAM'; channelId: string; param: ChannelParam; value: ChannelParamValue; confirmed?: boolean }
  | { type: 'UI_SET_DETAIL'; channelId: string; detail: ChannelDetail; value: DetailValue }
  | { type: 'UI_SET_AFS2'; enabled: boolean }
  | { type: 'UI_SET_RECALL_SAFE'; channelId: string; recallSafe: boolean }
  | { type: 'UI_SET_STYLE'; styleId: string; confirmed?: boolean }
  | { type: 'UI_SET_LIVE_LOCK'; enabled: boolean }
  | { type: 'UI_SET_ROLE'; channelId: string; role: string }
  | { type: 'UI_INTERCOM'; cmdId: string; text: string }
  | { type: 'UI_CONFIRM'; cmdId: string }
  | { type: 'UI_CANCEL'; cmdId: string }
  | { type: 'UI_CONNECT'; target: UiConsoleTarget; host: string }
  | { type: 'UI_OFFLINE_PREP' }
  | {
      type: 'UI_SAVE_SETUP';
      rows: Array<{ channelId: string; name: string; role: string; recallSafe: boolean }>;
    }
  | CommandUndoMessage
  | { type: 'UI_REQUEST_STATE' }
  | { type: 'UI_SET_FEEDBACK_MODE'; mode: FeedbackMode }
  | { type: 'UI_UNDO_FILTER' }
  | { type: 'UI_RESET_LIVE_FILTERS' }
  | { type: 'UI_INJECT_FEEDBACK'; freqHz: number; levelDb?: number }
  | { type: 'UI_LOAD_STYLE'; styleId: string }
  | { type: 'UI_SAVE_STYLE'; style: StyleDocument }
  | { type: 'UI_CLONE_STYLE'; styleId: string; newId: string; newName?: string }
  | { type: 'UI_CREATE_STYLE'; style: StyleDocument }
  | { type: 'UI_SET_LIGHT_SYNC'; enabled: boolean }
  | { type: 'UI_SET_LIGHT_DEVICE'; deviceId: string }
  | { type: 'UI_SET_LIGHT_RULE'; ruleId: string; enabled?: boolean; sensitivity?: number }
  | { type: 'UI_REQUEST_LIGHT_DEVICES' }
  | { type: 'UI_IEM_SAVE'; bus: Record<string, unknown> }
  | { type: 'UI_IEM_REGEN_TOKEN'; busId: string }
  | { type: 'UI_IEM_SAVE_DEFAULT'; busId: string }
  | { type: 'UI_IEM_KICK_ALL' };

export interface UiStateMessage {
  type: 'UI_STATE';
  state: ConsoleState;
  liveLock: boolean;
  lastSnapshotId: string | null;
  currentStyleId: string;
  offlinePrep: boolean;
  connectionTarget: string;
  connectionHost: string;
  /** 아이패드가 같은 와이파이로 들어올 내부망 주소 */
  lanHost: string;
  ipadHttpUrl: string;
  intercomWsUrl: string;
  styles: Array<{ id: string; name: string; hint: string }>;
  logs: UiLogEntry[];
  /** 가상·실제 Ui 시리즈에서 읽은 AFS2 켜짐 여부 */
  afs2Enabled: boolean;
  feedbackMode: FeedbackMode;
  feedbackPath: 'afs2' | 'eq-notch';
  feedbackFilters: AppliedFilter[];
  lightSync: {
    enabled: boolean;
    deviceId: string;
    devices: Array<{ id: string; name: string; inputChannels: number }>;
    rules: Array<{ id: string; name: string; enabled: boolean; sensitivity: number; level: number }>;
    lightConnected: boolean;
    lightClientCount: number;
    lightWsUrl: string;
    bpm: number;
    musicState: 'PLAYING' | 'TALK_CALM' | 'OFF';
    musicReason: string;
    inputMode: 'multitrack' | 'stereo-meters';
  };
  iemBuses: Array<{
    busId: string;
    label: string;
    enabled: boolean;
    pinCode: string;
    accessToken: string;
    visibleChannels: string[];
    maxLevelDb: number;
    ownChannelId: string;
    url: string;
    connectedCount: number;
  }>;
  iemConnectedCount: number;
}

export interface UiStyleDocMessage {
  type: 'UI_STYLE_DOC';
  style: StyleDocument;
}

export interface UiMeterMessage {
  type: 'UI_METERS';
  /** 달라진 채널 미터(dB, 0.5 단위) */
  meters: Record<string, number>;
  /** 달라진 조명 감도 막대(0~1) */
  light?: Record<string, number>;
  /** 처음 보내는 전체 값 */
  full?: boolean;
}

/** 화면 하나에 마지막으로 보낸 값 */
interface ClientBook {
  baseline: UiStateBaseline | null;
  meters: Map<string, number>;
  lightLevels: Map<string, number>;
  lightPrint: string;
}

export class UiWsServer {
  private engine: Stage1Engine;
  private readonly runtime: UiRuntime | null;
  private readonly light: LightSyncRuntime | null;
  private iem: IemHub | null;
  private readonly host: string;
  private readonly port: number;
  private server: WebSocketServer | null = null;
  private clients = new Set<WebSocket>();
  private books = new Map<WebSocket, ClientBook>();
  private meterTimer: ReturnType<typeof setInterval> | null = null;
  private feedbackTimer: ReturnType<typeof setInterval> | null = null;
  /** 화면 요청과 상태 읽기를 한 줄로 세워 콘솔 조회가 겹치지 않게 합니다 */
  private workChain: Promise<void> = Promise.resolve();
  /** 스타일 페이드·인터컴 해석처럼 오래 걸리는 일은 이 줄에서 따로 처리합니다 */
  private slowChain: Promise<void> = Promise.resolve();
  private feedbackPollQueued = false;
  private physicalBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
  private iemBroadcastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: UiWsServerOptions) {
    if (options.runtime) {
      this.runtime = options.runtime;
      this.engine = options.runtime.engine;
    } else if (options.engine) {
      this.runtime = null;
      this.engine = options.engine;
    } else {
      throw new Error('화면 서버에는 엔진이 필요합니다');
    }
    this.host = options.host ?? '0.0.0.0';
    this.port = options.port ?? UI_WS_PORT;
    this.light = options.light ?? null;
    this.iem = options.iem ?? null;
    if (this.iem) this.bindIem(this.iem);
  }

  setIem(iem: IemHub): void {
    this.iem = iem;
    this.bindIem(iem);
  }

  /** 연주자 접속·폰 센드가 바뀌면 메인 화면을 0.15초 모아서 한 번 새로 그립니다 */
  private bindIem(iem: IemHub): void {
    iem.onChange(() => {
      if (this.iemBroadcastTimer || this.clients.size === 0) return;
      this.iemBroadcastTimer = setTimeout(() => {
        this.iemBroadcastTimer = null;
        void this.enqueueWork(() => this.broadcastState());
      }, 150);
    });
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.bindPhysical();
    const server = new WebSocketServer({ host: this.host, port: this.port });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('listening', () => resolve());
      server.once('error', (error) => reject(error));
    });
    server.on('connection', (socket) => {
      this.clients.add(socket);
      this.books.set(socket, { baseline: null, meters: new Map(), lightLevels: new Map(), lightPrint: '' });
      void this.enqueueWork(() => this.sendState(socket));
      socket.on('message', (data) => {
        const raw = String(data);
        if (isSlowMessage(raw)) this.enqueueSlow(() => this.handleMessage(socket, raw));
        else void this.enqueueWork(() => this.handleMessage(socket, raw));
      });
      socket.on('close', () => {
        this.clients.delete(socket);
        this.books.delete(socket);
      });
    });
    this.meterTimer = setInterval(() => {
      this.broadcastMeters();
    }, METER_INTERVAL_MS);
    this.feedbackTimer = setInterval(() => {
      // 앞의 점검이 아직 줄에 있으면 또 넣지 않습니다. 쌓이면 화면 단추가 줄 뒤에서 기다립니다
      if (this.feedbackPollQueued) return;
      this.feedbackPollQueued = true;
      void this.enqueueWork(async () => {
        try {
          await this.pollFeedback();
        } finally {
          this.feedbackPollQueued = false;
        }
      });
    }, 80);
  }

  async stop(): Promise<void> {
    if (this.meterTimer) {
      clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
    if (this.feedbackTimer) {
      clearInterval(this.feedbackTimer);
      this.feedbackTimer = null;
    }
    for (const client of this.clients) client.terminate();
    this.clients.clear();
    this.books.clear();
    if (!this.server) return;
    await new Promise<void>((resolve, reject) => {
      this.server?.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    this.server = null;
  }

  private enqueueWork(task: () => Promise<void>): Promise<void> {
    // 화면 상태 읽기가 한 번 실패해도 현장 서버(43200)는 끄지 않습니다.
    const run = this.workChain.then(task, task).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : '화면 상태를 읽지 못했습니다';
      console.error(`화면 상태 갱신 실패: ${message}`);
    });
    this.workChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** 오래 걸리는 일은 따로 줄 세우고, 끝나면 화면 상태만 빠른 줄로 다시 보냅니다 */
  private enqueueSlow(task: () => Promise<void>): void {
    const run = this.slowChain.then(task, task).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : '화면 요청을 처리하지 못했습니다';
      console.error(`화면 요청 처리 실패: ${message}`);
    });
    this.slowChain = run.then(
      () => undefined,
      () => undefined,
    );
  }

  private bindPhysical(): void {
    this.engine.onPhysicalNotice(() => {
      if (this.physicalBroadcastTimer) return;
      this.physicalBroadcastTimer = setTimeout(() => {
        this.physicalBroadcastTimer = null;
        void this.enqueueWork(() => this.broadcastState());
      }, 120);
    });
  }

  private async handleMessage(socket: WebSocket, raw: string): Promise<void> {
    let message: UiInbound;
    try {
      message = JSON.parse(raw) as UiInbound;
    } catch {
      return;
    }
    try {
      await this.dispatch(socket, message);
    } catch (error) {
      this.send(socket, {
        type: 'COMMAND_RESULT',
        cmdId: 'ui-error',
        status: 'FAILED',
        summary: error instanceof Error ? error.message : '화면 요청을 처리하지 못했습니다',
        verifiedByConsole: false,
      });
      const channelId = (message as { channelId?: unknown }).channelId;
      if (typeof channelId === 'string' && CHANNEL_MESSAGE_TYPES.has(message.type)) this.rollbackChannel(channelId);
    }
  }

  /**
   * 콘솔에 쓰기·다시 읽기가 실패하면, 화면이 먼저 바꿔 둔 값을 마지막으로 확인된 값으로 되돌립니다.
   * 콘솔이 끊겨 새로 읽을 수 없어도 되게, 화면마다 마지막으로 보낸 값으로 되돌립니다.
   */
  private rollbackChannel(channelId: string): void {
    for (const client of this.clients) {
      const prints = this.books.get(client)?.baseline?.channels.get(channelId);
      if (!prints) continue;
      const channel: Record<string, unknown> = {};
      for (const [key, print] of prints) channel[key] = JSON.parse(print) as unknown;
      this.send(client, { type: 'CHANNEL_PATCH', channels: { [channelId]: channel }, forced: [channelId] });
    }
  }

  private async dispatch(socket: WebSocket, message: UiInbound): Promise<void> {
    if (message.type === 'UI_REQUEST_STATE') {
      await this.sendState(socket);
      return;
    }
    if (message.type === 'UI_SET_PARAM') {
      const result = await this.engine.applyUiParam(message.channelId, message.param, message.value, {
        manual: true,
        ...(message.confirmed === true ? { confirmed: true } : {}),
      });
      this.send(socket, result);
      await this.broadcastState(result.status === 'APPLIED' ? [] : [message.channelId]);
      return;
    }
    if (message.type === 'UI_SET_DETAIL') {
      const result = await this.engine.applyUiDetail(message.channelId, message.detail, message.value);
      this.send(socket, result);
      await this.broadcastState(result.status === 'APPLIED' ? [] : [message.channelId]);
      return;
    }
    if (message.type === 'UI_SET_AFS2') {
      const result = await this.engine.setAfs2Enabled(Boolean(message.enabled));
      this.send(socket, result);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_SET_RECALL_SAFE') {
      const result = this.engine.setRecallSafe(message.channelId, message.recallSafe);
      this.send(socket, result);
      await this.broadcastState(result.status === 'APPLIED' ? [] : [message.channelId]);
      return;
    }
    if (message.type === 'UI_SET_STYLE') {
      const result = await this.engine.applyStyle(message.styleId, Boolean(message.confirmed));
      this.send(socket, result);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_SET_LIVE_LOCK') {
      this.engine.setLiveLock(message.enabled);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_SET_ROLE') {
      this.engine.assignRole(message.channelId, message.role);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_INTERCOM') {
      const ack: CommandAckMessage = {
        type: 'COMMAND_ACK',
        cmdId: message.cmdId,
        status: 'ANALYZING',
      };
      this.send(socket, ack);
      // 화면 [보내기]는 명령 단추입니다. 호출어 없이 같은 command-router로 해석합니다
      const result = await this.engine.handleCommand(message.cmdId, message.text);
      this.send(socket, result);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_CONFIRM') {
      const result = await this.engine.confirmPending(message.cmdId);
      this.send(socket, result);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_CANCEL') {
      const result = this.engine.cancelPending(message.cmdId);
      this.send(socket, result);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_CONNECT') {
      if (!this.runtime) {
        throw new Error('이 엔진은 화면에서 콘솔을 바꿀 수 없습니다');
      }
      await this.runtime.connectConsole(message.target, message.host);
      this.engine = this.runtime.engine;
      this.iem?.setEngine(this.engine);
      this.bindPhysical();
      this.send(socket, {
        type: 'COMMAND_RESULT',
        cmdId: `ui-connect-${Date.now()}`,
        status: 'APPLIED',
        summary: '콘솔에 연결했습니다',
        verifiedByConsole: true,
      });
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_OFFLINE_PREP') {
      if (this.runtime) await this.runtime.enterOfflinePrep();
      else this.engine.setOfflinePrep(true);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_SAVE_SETUP') {
      const result = await this.engine.saveChannelSetup(message.rows);
      this.send(socket, result);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_SET_FEEDBACK_MODE') {
      const result = this.engine.setFeedbackMode(message.mode);
      this.send(socket, result);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_UNDO_FILTER') {
      const result = await this.engine.undoLastFeedbackFilter();
      this.send(socket, result);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_RESET_LIVE_FILTERS') {
      const result = await this.engine.resetLiveFeedbackFilters();
      this.send(socket, result);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_INJECT_FEEDBACK') {
      if (!this.runtime?.clearMockFeedback()) {
        throw new Error('가상 XR16에서만 시험용 되울림을 넣을 수 있습니다');
      }
      const freqHz = message.freqHz;
      const levelDb = message.levelDb ?? -8;
      // 폴링이 평평한 스펙트럼을 한 번 본 뒤에 봉우리를 넣어야 급상승으로 잡힙니다.
      // 이 대기 동안 작업 줄을 막으면 폴링이 멈추므로, 잠깐 뒤에 다시 줄에 넣습니다.
      setTimeout(() => {
        void this.enqueueWork(async () => {
          try {
            if (!this.runtime?.injectMockFeedback(freqHz, levelDb)) {
              throw new Error('가상 XR16에서만 시험용 되울림을 넣을 수 있습니다');
            }
            this.send(socket, {
              type: 'COMMAND_RESULT',
              cmdId: `ui-inject-${Date.now()}`,
              status: 'APPLIED',
              summary: `${Math.round(freqHz)}Hz 시험 되울림을 넣었습니다`,
              verifiedByConsole: true,
            });
          } catch (error) {
            const messageText = error instanceof Error ? error.message : '명령을 처리하지 못했습니다';
            this.send(socket, {
              type: 'COMMAND_RESULT',
              cmdId: `ui-inject-${Date.now()}`,
              status: 'FAILED',
              summary: messageText,
              verifiedByConsole: false,
            });
          }
        });
      }, 220);
      return;
    }
    if (message.type === 'UI_LOAD_STYLE') {
      const style = await this.engine.loadStyleDocument(message.styleId);
      this.send(socket, { type: 'UI_STYLE_DOC', style } satisfies UiStyleDocMessage);
      return;
    }
    if (message.type === 'UI_SAVE_STYLE' || message.type === 'UI_CREATE_STYLE') {
      const saved = await this.engine.saveStyleDocument(message.style);
      this.send(socket, { type: 'UI_STYLE_DOC', style: saved } satisfies UiStyleDocMessage);
      this.send(socket, {
        type: 'COMMAND_RESULT',
        cmdId: `ui-style-save-${Date.now()}`,
        status: 'APPLIED',
        summary: `${saved.name} 스타일을 저장했습니다`,
        verifiedByConsole: true,
      });
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_CLONE_STYLE') {
      const cloned = await this.engine.cloneStyleDocument(message.styleId, message.newId, message.newName);
      this.send(socket, { type: 'UI_STYLE_DOC', style: cloned } satisfies UiStyleDocMessage);
      this.send(socket, {
        type: 'COMMAND_RESULT',
        cmdId: `ui-style-clone-${Date.now()}`,
        status: 'APPLIED',
        summary: `${cloned.name} 스타일을 복제했습니다`,
        verifiedByConsole: true,
      });
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_SET_LIGHT_SYNC') {
      this.requireLight().setUserEnabled(Boolean(message.enabled));
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_SET_LIGHT_DEVICE') {
      await this.requireLight().setDevice(message.deviceId);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_SET_LIGHT_RULE') {
      const light = this.requireLight();
      if (typeof message.enabled === 'boolean') light.setRuleEnabled(message.ruleId, message.enabled);
      if (typeof message.sensitivity === 'number') light.setSensitivity(message.ruleId, message.sensitivity);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_REQUEST_LIGHT_DEVICES') {
      await this.requireLight().refreshDevices();
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_IEM_SAVE') {
      const iem = this.requireIem();
      const bus = message.bus ?? {};
      await iem.saveAdminBus({
        busId: String(bus.busId ?? ''),
        ...(typeof bus.label === 'string' ? { label: bus.label } : {}),
        ...(typeof bus.enabled === 'boolean' ? { enabled: bus.enabled } : {}),
        ...(typeof bus.pinCode === 'string' ? { pinCode: bus.pinCode } : {}),
        ...(Array.isArray(bus.visibleChannels) ? { visibleChannels: bus.visibleChannels.map(String) } : {}),
        ...(typeof bus.maxLevelDb === 'number' ? { maxLevelDb: bus.maxLevelDb } : {}),
        ...(typeof bus.ownChannelId === 'string' ? { ownChannelId: bus.ownChannelId } : {}),
        ...(bus.control === null || (typeof bus.control === 'object' && bus.control !== undefined)
          ? { control: bus.control as Record<string, unknown> | null }
          : {}),
      });
      this.sendIemResult(socket, 'save', `${String(bus.busId ?? '')} 인이어 설정을 저장했습니다`);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_IEM_REGEN_TOKEN') {
      await this.requireIem().regenerateToken(message.busId);
      this.sendIemResult(socket, 'token', `${message.busId} 접속 주소를 새로 만들었습니다. 새 QR을 나눠 주세요`);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_IEM_SAVE_DEFAULT') {
      await this.requireIem().saveDefaultBalance(message.busId);
      this.sendIemResult(socket, 'default', `${message.busId} 현재 밸런스를 기본값으로 저장했습니다`);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_IEM_KICK_ALL') {
      this.requireIem().kickAll();
      this.sendIemResult(socket, 'kick', '접속 중인 연주자 연결을 모두 끊었습니다');
      await this.broadcastState();
      return;
    }
    if (message.type === 'COMMAND_UNDO') {
      const cmdId = 'cmdId' in message && message.cmdId ? message.cmdId : 'ui-undo';
      const snapshotId =
        'undoSnapshotId' in message && message.undoSnapshotId ? message.undoSnapshotId : undefined;
      const result = await this.engine.undoByTarget(cmdId, snapshotId);
      this.send(socket, result);
      await this.broadcastState();
    }
  }

  /** 이 화면에 전체 상태를 보내고, 그 상태를 다음 차분의 기준으로 삼습니다 */
  private async sendState(socket: WebSocket): Promise<void> {
    const payload = await this.buildStateMessage();
    const book = this.books.get(socket);
    if (book) book.baseline = baselineOf(payload);
    this.send(socket, payload);
  }

  /**
   * 화면마다 마지막으로 보낸 상태와 비교해 바뀐 것만 보냅니다.
   * forced 채널은 화면이 낙관적으로 바꾼 값을 버리고 엔진 값으로 되돌리게 전체를 보냅니다.
   */
  private async broadcastState(forced: readonly string[] = []): Promise<void> {
    if (this.clients.size === 0) return;
    const payload = await this.buildStateMessage();
    for (const client of this.clients) {
      const book = this.books.get(client);
      if (!book?.baseline) {
        if (book) book.baseline = baselineOf(payload);
        this.send(client, payload);
        continue;
      }
      const { patch, baseline } = diffUiState(book.baseline, payload, forced);
      book.baseline = baseline;
      if (patch) this.send(client, patch);
    }
  }

  private async buildStateMessage(): Promise<UiStateMessage> {
    const lastSnapshotId = this.engine.getLastSnapshotId();
    const state = await this.engine.getUiState();
    const afs2Enabled = state.capabilities.hasFeedbackSuppressor
      ? await this.engine.getAfs2Enabled()
      : false;
    return {
      type: 'UI_STATE',
      state,
      liveLock: this.engine.isLiveLock(),
      lastSnapshotId,
      currentStyleId: this.engine.getCurrentStyleId(),
      offlinePrep: this.engine.isOfflinePrep(),
      connectionTarget: this.engine.getConnectionTarget(),
      connectionHost: this.engine.getConnectionHost(),
      ...this.accessFields(),
      styles: await this.engine.listStyleCards(),
      logs: this.engine.getLogs(),
      afs2Enabled,
      ...this.feedbackFields(),
      lightSync: this.lightFields(),
      iemBuses: this.iem ? await this.iem.adminBuses() : [],
      iemConnectedCount: this.iem?.connectedCount() ?? 0,
    };
  }

  private requireIem(): IemHub {
    if (!this.iem) throw new Error('개인 인이어 서버가 없습니다');
    return this.iem;
  }

  /** 설정 화면에 보여 줄 아이패드 접속 주소 */
  private accessFields(): { lanHost: string; ipadHttpUrl: string; intercomWsUrl: string } {
    const lanHost = detectLanHost();
    return {
      lanHost,
      ipadHttpUrl: `http://${lanHost}:${FIELD_HTTP_PORT}`,
      intercomWsUrl: `ws://${lanHost}:${INTERCOM_WS_PORT}`,
    };
  }

  private feedbackFields(): {
    feedbackMode: FeedbackMode;
    feedbackPath: 'afs2' | 'eq-notch';
    feedbackFilters: AppliedFilter[];
  } {
    const feedback = this.engine.getFeedbackUiState();
    return {
      feedbackMode: feedback.mode,
      feedbackPath: feedback.path,
      feedbackFilters: feedback.filters,
    };
  }

  private async pollFeedback(): Promise<void> {
    const applied = await this.engine.pollFeedback();
    if (applied) await this.broadcastState();
  }

  /** 미터와 조명 감도 막대는 달라진 것만, 조명 상태는 바뀔 때만 보냅니다 */
  private broadcastMeters(): void {
    if (this.clients.size === 0) return;
    const meters = this.engine.isOfflinePrep() ? {} : this.engine.readMeters();
    const lightSync = this.light?.getUiSnapshot() ?? null;
    const levels: Record<string, number> = {};
    for (const rule of lightSync?.rules ?? []) levels[rule.id] = rule.level;
    // 감도 막대 값과 흔들리는 BPM 소수점은 조명 상태 비교에서 뺍니다
    const lightPrint = lightSync
      ? JSON.stringify({ ...lightSync, bpm: Math.round(lightSync.bpm), rules: lightSync.rules.map((rule) => ({ ...rule, level: 0 })) })
      : '';
    for (const client of this.clients) {
      const book = this.books.get(client);
      if (!book) continue;
      const full = book.meters.size === 0;
      const changed = diffMeters(book.meters, meters);
      const light = diffMeters(book.lightLevels, levels, 0.02);
      const hasMeters = Object.keys(changed).length > 0;
      const hasLight = Object.keys(light).length > 0;
      if (hasMeters || hasLight) {
        const payload: UiMeterMessage = {
          type: 'UI_METERS',
          meters: changed,
          ...(hasLight ? { light } : {}),
          ...(full && hasMeters ? { full: true } : {}),
        };
        this.send(client, payload);
      }
      if (lightSync && book.lightPrint !== lightPrint) {
        book.lightPrint = lightPrint;
        this.send(client, { type: 'UI_LIGHT_STATE', lightSync });
      }
    }
  }

  private lightFields(): UiStateMessage['lightSync'] {
    return (
      this.light?.getUiSnapshot() ?? {
        enabled: false,
        deviceId: 'mock-audio',
        devices: [{ id: 'mock-audio', name: '가상 오디오 테스트', inputChannels: 8 }],
        rules: [],
        lightConnected: false,
        lightClientCount: 0,
        lightWsUrl: '',
        bpm: 0,
        musicState: 'OFF',
        musicReason: '연동이 꺼져 있습니다',
        inputMode: 'multitrack',
      }
    );
  }

  private sendIemResult(socket: WebSocket, kind: string, summary: string): void {
    this.send(socket, {
      type: 'COMMAND_RESULT',
      cmdId: `ui-iem-${kind}-${Date.now()}`,
      status: 'APPLIED',
      summary,
      verifiedByConsole: false,
    });
  }

  private requireLight(): LightSyncRuntime {
    if (!this.light) throw new Error('이 엔진에는 소리-조명 연동이 없습니다');
    return this.light;
  }

  private send(socket: WebSocket, message: unknown): void {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }
}

const CHANNEL_MESSAGE_TYPES = new Set<string>(['UI_SET_PARAM', 'UI_SET_DETAIL', 'UI_SET_RECALL_SAFE']);
const SLOW_MESSAGE_TYPES = new Set(['UI_SET_STYLE', 'UI_CONFIRM', 'UI_INTERCOM']);

function isSlowMessage(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as { type?: unknown };
    return typeof parsed.type === 'string' && SLOW_MESSAGE_TYPES.has(parsed.type);
  } catch {
    return false;
  }
}
