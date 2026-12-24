/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 원격 화면 전용 WebSocket 서버입니다.
 * 기본 포트는 9101이고, 미터는 초당 25회로 묶어 보냅니다.
 */

import { WebSocketServer, type WebSocket } from 'ws';
import type { CommandUndoMessage, ConsoleState } from '@console-ai-hub/shared';
import type { ChannelParam, ChannelParamValue } from '../adapters/base-adapter.js';
import type { Stage1Engine } from '../core/stage1-engine.js';

export const UI_WS_PORT = 9101;
/** 초당 25회. 20~30회 범위 안입니다 */
export const METER_INTERVAL_MS = 40;

export interface UiWsServerOptions {
  engine: Stage1Engine;
  host?: string;
  port?: number;
}

type UiInbound =
  | { type: 'UI_SET_PARAM'; channelId: string; param: ChannelParam; value: ChannelParamValue }
  | { type: 'UI_SET_RECALL_SAFE'; channelId: string; recallSafe: boolean }
  | { type: 'UI_SET_STYLE'; styleId: string }
  | { type: 'UI_SET_LIVE_LOCK'; enabled: boolean }
  | { type: 'UI_SET_ROLE'; channelId: string; role: string }
  | CommandUndoMessage
  | { type: 'UI_REQUEST_STATE' };

export interface UiStateMessage {
  type: 'UI_STATE';
  state: ConsoleState;
  liveLock: boolean;
  lastSnapshotId: string | null;
  currentStyleId: string;
  offlinePrep: boolean;
}

export interface UiMeterMessage {
  type: 'UI_METERS';
  meters: Record<string, number>;
  timestamp: number;
}

export class UiWsServer {
  private readonly engine: Stage1Engine;
  private readonly host: string;
  private readonly port: number;
  private server: WebSocketServer | null = null;
  private clients = new Set<WebSocket>();
  private meterTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: UiWsServerOptions) {
    this.engine = options.engine;
    this.host = options.host ?? '0.0.0.0';
    this.port = options.port ?? UI_WS_PORT;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const server = new WebSocketServer({ host: this.host, port: this.port });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('listening', () => resolve());
      server.once('error', (error) => reject(error));
    });
    server.on('connection', (socket) => {
      this.clients.add(socket);
      void this.sendState(socket);
      socket.on('message', (data) => {
        void this.handleMessage(socket, String(data));
      });
      socket.on('close', () => {
        this.clients.delete(socket);
      });
    });
    this.meterTimer = setInterval(() => {
      this.broadcastMeters();
    }, METER_INTERVAL_MS);
  }

  async stop(): Promise<void> {
    if (this.meterTimer) {
      clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
    for (const client of this.clients) client.close();
    this.clients.clear();
    if (!this.server) return;
    await new Promise<void>((resolve, reject) => {
      this.server?.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    this.server = null;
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
    }
  }

  private async dispatch(socket: WebSocket, message: UiInbound): Promise<void> {
    if (message.type === 'UI_REQUEST_STATE') {
      await this.sendState(socket);
      return;
    }
    if (message.type === 'UI_SET_PARAM') {
      const result = await this.engine.applyUiParam(message.channelId, message.param, message.value);
      this.send(socket, result);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_SET_RECALL_SAFE') {
      const result = this.engine.setRecallSafe(message.channelId, message.recallSafe);
      this.send(socket, result);
      await this.broadcastState();
      return;
    }
    if (message.type === 'UI_SET_STYLE') {
      const result = this.engine.setStyle(message.styleId);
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
    if (message.type === 'COMMAND_UNDO') {
      const cmdId = 'cmdId' in message && message.cmdId ? message.cmdId : 'ui-undo';
      const snapshotId =
        'undoSnapshotId' in message && message.undoSnapshotId ? message.undoSnapshotId : undefined;
      const result = await this.engine.undoByTarget(cmdId, snapshotId);
      this.send(socket, result);
      await this.broadcastState();
    }
  }

  private async sendState(socket: WebSocket): Promise<void> {
    const payload = await this.buildStateMessage();
    this.send(socket, payload);
  }

  private async broadcastState(): Promise<void> {
    const payload = await this.buildStateMessage();
    for (const client of this.clients) this.send(client, payload);
  }

  private async buildStateMessage(): Promise<UiStateMessage> {
    // 콘솔을 다시 읽는 동안 1초가 지나지 않게, 되돌리기 번호는 먼저 적어 둡니다
    const lastSnapshotId = this.engine.getLastSnapshotId();
    const state = await this.engine.getUiState();
    return {
      type: 'UI_STATE',
      state,
      liveLock: this.engine.isLiveLock(),
      lastSnapshotId,
      currentStyleId: this.engine.getCurrentStyleId(),
      offlinePrep: this.engine.isOfflinePrep(),
    };
  }

  private broadcastMeters(): void {
    const payload: UiMeterMessage = {
      type: 'UI_METERS',
      meters: this.engine.readMeters(),
      timestamp: Date.now(),
    };
    for (const client of this.clients) this.send(client, payload);
  }

  private send(socket: WebSocket, message: unknown): void {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }
}
