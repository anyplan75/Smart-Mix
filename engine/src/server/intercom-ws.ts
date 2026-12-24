/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 스마트 인터컴과 쇼 컨트롤이 붙는 WebSocket 서버입니다.
 * 기본 포트는 9100이고, 5초마다 살아 있는지 확인합니다.
 */

import { WebSocketServer, type WebSocket } from 'ws';
import {
  HEARTBEAT_INTERVAL_MS,
  type CommandAckMessage,
  type CommandRequestMessage,
  type CommandResultMessage,
  type CommandUndoMessage,
  type HeartbeatPingMessage,
  type IntercomMessage,
} from '@console-ai-hub/shared';
import type { Stage1Engine } from '../core/stage1-engine.js';

export const INTERCOM_WS_PORT = 9100;

export interface IntercomWsServerOptions {
  engine: Stage1Engine;
  host?: string;
  port?: number;
}

interface ClientSession {
  socket: WebSocket;
  lastSeen: number;
}

export class IntercomWsServer {
  private readonly engine: Stage1Engine;
  private readonly host: string;
  private readonly port: number;
  private server: WebSocketServer | null = null;
  private clients = new Set<ClientSession>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: IntercomWsServerOptions) {
    this.engine = options.engine;
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? INTERCOM_WS_PORT;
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
      const session: ClientSession = { socket, lastSeen: Date.now() };
      this.clients.add(session);
      socket.on('message', (data) => {
        void this.handleMessage(session, String(data));
      });
      socket.on('close', () => {
        this.clients.delete(session);
      });
    });
    this.heartbeatTimer = setInterval(() => {
      this.beat();
    }, HEARTBEAT_INTERVAL_MS);
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const client of this.clients) {
      client.socket.close();
    }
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

  private beat(): void {
    const now = Date.now();
    const ping: HeartbeatPingMessage = { type: 'HEARTBEAT_PING', timestamp: now };
    for (const client of this.clients) {
      if (now - client.lastSeen > HEARTBEAT_INTERVAL_MS * 3) {
        client.socket.close();
        this.clients.delete(client);
        continue;
      }
      this.send(client.socket, ping);
    }
  }

  private async handleMessage(session: ClientSession, raw: string): Promise<void> {
    session.lastSeen = Date.now();
    let message: IntercomMessage;
    try {
      message = JSON.parse(raw) as IntercomMessage;
    } catch {
      return;
    }
    if (message.type === 'HEARTBEAT_PING') {
      this.send(session.socket, { type: 'HEARTBEAT_PONG', timestamp: Date.now() });
      return;
    }
    if (message.type === 'HEARTBEAT_PONG') {
      return;
    }
    if (message.type === 'COMMAND_REQUEST') {
      await this.handleCommand(session.socket, message);
      return;
    }
    if (message.type === 'COMMAND_UNDO') {
      await this.handleUndo(session.socket, message);
    }
  }

  private async handleCommand(socket: WebSocket, request: CommandRequestMessage): Promise<void> {
    const role = request.sender.role;
    if (role !== 'DIRECTOR' && role !== 'AUDIO_ENG') {
      const ack: CommandAckMessage = {
        type: 'COMMAND_ACK',
        cmdId: request.cmdId,
        status: 'REJECTED_AUTH',
      };
      this.send(socket, ack);
      return;
    }
    const ack: CommandAckMessage = {
      type: 'COMMAND_ACK',
      cmdId: request.cmdId,
      status: 'ANALYZING',
    };
    this.send(socket, ack);
    const result = await this.engine.handleCommand(request.cmdId, request.text);
    this.send(socket, result);
  }

  private async handleUndo(socket: WebSocket, message: CommandUndoMessage): Promise<void> {
    const cmdId = 'cmdId' in message && message.cmdId ? message.cmdId : 'undo';
    const snapshotId =
      'undoSnapshotId' in message && message.undoSnapshotId ? message.undoSnapshotId : undefined;
    const result: CommandResultMessage = await this.engine.undoByTarget(cmdId, snapshotId);
    this.send(socket, result);
  }

  private send(socket: WebSocket, message: IntercomMessage): void {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }
}
