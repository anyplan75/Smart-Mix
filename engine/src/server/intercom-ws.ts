/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 스마트 인터컴과 쇼 컨트롤이 붙는 WebSocket 서버입니다.
 * 기본 포트는 43220이고, 5초마다 살아 있는지 확인합니다.
 * 문장 해석은 command-router를 쓰며, 외부 인공지능을 먼저 부릅니다.
 */

import { WebSocketServer, type WebSocket } from 'ws';
import {
  HEARTBEAT_INTERVAL_MS,
  type CommandAckMessage,
  type CommandConfirmMessage,
  type CommandRequestMessage,
  type CommandResultMessage,
  type CommandUndoMessage,
  type HeartbeatPingMessage,
  type IntercomMessage,
} from '@console-ai-hub/shared';
import type { Stage1Engine } from '../core/stage1-engine.js';

export const INTERCOM_WS_PORT = 43220;

/** 명령으로 받을 때 문장 앞에 붙이는 호출어 */
export const INTERCOM_WAKE_WORDS = ['콘솔아', '음향'] as const;

export interface IntercomWsServerOptions {
  engine: Stage1Engine;
  host?: string;
  port?: number;
}

interface ClientSession {
  socket: WebSocket;
  lastSeen: number;
}

/**
 * 명령 단추이거나 호출어로 시작할 때만 실제 지시 문장을 돌려줍니다.
 * 그 밖의 일반 대화는 null이라 콘솔을 바꾸지 않습니다.
 */
export function acceptIntercomCommand(text: string, isCommandButton?: boolean): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (isCommandButton) return trimmed;
  for (const word of INTERCOM_WAKE_WORDS) {
    if (!trimmed.startsWith(word)) continue;
    const rest = trimmed.slice(word.length).replace(/^[\s,，:：]+/, '').trim();
    return rest || null;
  }
  return null;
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
      client.socket.terminate();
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
    if (message.type === 'COMMAND_CONFIRM') {
      await this.handleConfirm(session.socket, message);
      return;
    }
    if (message.type === 'COMMAND_UNDO') {
      await this.handleUndo(session.socket, message);
    }
  }

  private async handleCommand(socket: WebSocket, request: CommandRequestMessage): Promise<void> {
    const commandText = acceptIntercomCommand(request.text, request.isCommandButton);
    // 일반 대화는 응답 없이 무시하고, 콘솔 값도 그대로 둡니다
    if (!commandText) return;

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
    // 해석은 엔진의 command-router가 합니다. 확인이 필요하면 엔진이 15초 동안 대기합니다
    const result = await this.engine.handleCommand(request.cmdId, commandText);
    this.send(socket, result);
  }

  private async handleConfirm(socket: WebSocket, message: CommandConfirmMessage): Promise<void> {
    const cmdId = 'cmdId' in message && message.cmdId ? message.cmdId : '';
    if (!cmdId) {
      const failed: CommandResultMessage = {
        type: 'COMMAND_RESULT',
        cmdId: 'confirm',
        status: 'FAILED',
        summary: '확인할 명령 번호가 없습니다',
        verifiedByConsole: false,
      };
      this.send(socket, failed);
      return;
    }
    const result = await this.engine.confirmPending(cmdId);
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
