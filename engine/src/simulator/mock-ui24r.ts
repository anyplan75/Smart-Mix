/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 실제 Ui24R처럼 WebSocket에서 글자 명령에 대답하는 가상 서버입니다.
 * 시험용 기본 포트는 43280입니다. 현장 화면 HTTP가 43200을 쓰므로 겹치지 않게 했습니다.
 * 실제 장비의 80 포트와는 다릅니다.
 */

import { WebSocketServer, type WebSocket } from 'ws';
import type { ConsoleKind, ConsoleState } from '@console-ai-hub/shared';
import { cloneConsoleState, createDefaultConsoleState } from '../core/default-state.js';
import {
  parseUiDetailPath,
  readDetail,
  writeDetail,
  type ChannelDetail,
  type DetailValue,
} from '../core/channel-detail.js';
import { dbToUiMix, sleep, uiMixToDb } from '../core/units.js';

export const MOCK_UI24R_PORT = 43280;

export interface MockUi24rOptions {
  host?: string;
  port?: number;
  kind?: 'UI24R' | 'UI12';
}

export class MockUi24r {
  readonly port: number;
  private readonly host: string;
  private readonly kind: 'UI24R' | 'UI12';
  private server: WebSocketServer | null = null;
  private clients = new Set<WebSocket>();
  private state: ConsoleState;
  private extras = new Map<string, string>([
    ['afs.enabled', '0'],
    ['m.afs.enabled', '0'],
    ['m.afs.clearall', '0'],
  ]);
  private delayMs = 0;
  private failMode = false;
  private queue: Promise<void> = Promise.resolve();
  /** 채널 입력 미터(dB). 페이더와 따로 둡니다 */
  private meters = new Map<string, number>();

  constructor(options: MockUi24rOptions = {}) {
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? MOCK_UI24R_PORT;
    this.kind = options.kind ?? 'UI24R';
    this.state = createDefaultConsoleState(this.kind);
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
    const server = new WebSocketServer({ host: this.host, port: this.port });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('listening', () => resolve());
      server.once('error', (error) => reject(error));
    });
    server.on('connection', (socket) => {
      this.clients.add(socket);
      this.sendDump(socket);
      socket.on('message', (data) => {
        this.queue = this.queue.then(() => this.handleMessage(socket, String(data))).catch(() => undefined);
      });
      socket.on('close', () => {
        this.clients.delete(socket);
      });
    });
  }

  async stop(): Promise<void> {
    for (const client of this.clients) {
      client.close();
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

  getState(): ConsoleState {
    return cloneConsoleState(this.state);
  }

  async forcePhysicalFader(channelId: string, faderDb: number): Promise<void> {
    const channel = this.requireChannel(channelId);
    channel.faderDb = faderDb;
    const index = Number.parseInt(channelId.slice(2), 10) - 1;
    this.broadcast(`SETD^i.${index}.mix^${dbToUiMix(faderDb)}`);
  }

  setDelay(ms: number): void {
    this.delayMs = Math.max(0, ms);
  }

  setError(enabled: boolean): void {
    this.failMode = enabled;
  }

  private requireChannel(channelId: string) {
    const channel = this.state.channels[channelId];
    if (!channel) throw new Error(`없는 채널입니다: ${channelId}`);
    return channel;
  }

  private sendDump(socket: WebSocket): void {
    const lines: string[] = [];
    for (const channel of Object.values(this.state.channels)) {
      const index = Number.parseInt(channel.channelId.slice(2), 10) - 1;
      lines.push(`SETD^i.${index}.mix^${dbToUiMix(channel.faderDb)}`);
      lines.push(`SETD^i.${index}.mute^${channel.mute ? 1 : 0}`);
      lines.push(`SETD^i.${index}.gain^${channel.gainDb}`);
      lines.push(`SETD^i.${index}.hpf^${channel.hpfHz}`);
      lines.push(`SETS^i.${index}.name^${channel.name}`);
    }
    for (const bus of this.state.buses) {
      lines.push(`SETD^a.${bus.busIndex}.mix^${dbToUiMix(bus.faderDb)}`);
      lines.push(`SETD^a.${bus.busIndex}.mute^${bus.mute ? 1 : 0}`);
    }
    for (const [path, value] of this.extras) {
      lines.push(`SETD^${path}^${value}`);
    }
    socket.send(lines.join('\n'));
  }

  private async handleMessage(socket: WebSocket, raw: string): Promise<void> {
    if (this.failMode) return;
    if (this.delayMs > 0) await sleep(this.delayMs);
    const text = raw.replace(/^3:::/, '').trim();
    if (!text || text === 'ALIVE' || text === '2::') return;
    if (text.startsWith('GET^')) {
      const path = text.slice(4);
      const value = this.readPath(path);
      if (value === undefined) return;
      const kind = path.endsWith('.name') ? 'SETS' : 'SETD';
      socket.send(`${kind}^${path}^${value}`);
      return;
    }
    const parsed = /^(SETD|SETS)\^([^^]+)\^(.*)$/.exec(text);
    if (!parsed || parsed[2] === undefined || parsed[3] === undefined) return;
    this.writePath(parsed[2], parsed[3]);
    this.broadcast(`${parsed[1]}^${parsed[2]}^${parsed[3]}`);
  }

  private readPath(path: string): string | undefined {
    if (path === 'meters') {
      return Object.keys(this.state.channels)
        .sort()
        .map((channelId) => String(this.meters.get(channelId) ?? -90))
        .join(',');
    }
    const meterPath = /^i\.(\d+)\.meter$/.exec(path);
    if (meterPath && meterPath[1] !== undefined) {
      const channelId = `ch${String(Number.parseInt(meterPath[1], 10) + 1).padStart(2, '0')}`;
      return String(this.meters.get(channelId) ?? -90);
    }
    if (this.extras.has(path)) return this.extras.get(path);
    if (path.startsWith('afs.') || path.startsWith('m.afs.')) {
      if (path.endsWith('.on')) return '0';
      if (path.endsWith('.gain')) return '0';
      if (path.endsWith('.q')) return '8';
      if (path.endsWith('.freq')) return '1000';
      return '0';
    }
    const detail = parseUiDetailPath(path);
    if (detail) {
      const channel = this.state.channels[detail.channelId];
      if (!channel) return undefined;
      try {
        return this.toUiDetail(detail.detail, readDetail(channel, detail.detail));
      } catch {
        return undefined;
      }
    }
    const busMix = /^a\.(\d+)\.(mix|mute)$/.exec(path);
    if (busMix && busMix[1] !== undefined && busMix[2]) {
      const bus = this.state.buses[Number.parseInt(busMix[1], 10)];
      if (!bus) return undefined;
      return busMix[2] === 'mix' ? String(dbToUiMix(bus.faderDb)) : bus.mute ? '1' : '0';
    }
    const match = /^i\.(\d+)\.(mix|mute|gain|hpf|name)$/.exec(path);
    if (!match || match[1] === undefined || match[2] === undefined) return undefined;
    const channelId = `ch${String(Number.parseInt(match[1], 10) + 1).padStart(2, '0')}`;
    const channel = this.state.channels[channelId];
    if (!channel) return undefined;
    switch (match[2]) {
      case 'mix':
        return String(dbToUiMix(channel.faderDb));
      case 'mute':
        return channel.mute ? '1' : '0';
      case 'gain':
        return String(channel.gainDb);
      case 'hpf':
        return String(channel.hpfHz);
      case 'name':
        return channel.name;
      default:
        return undefined;
    }
  }

  private writePath(path: string, value: string): void {
    if (this.extras.has(path) || path.startsWith('afs.') || path.startsWith('m.afs.')) {
      this.extras.set(path, value);
      return;
    }
    const detail = parseUiDetailPath(path);
    if (detail) {
      const channel = this.state.channels[detail.channelId];
      if (!channel) return;
      try {
        writeDetail(channel, detail.detail, this.fromUiDetail(detail.detail, value));
      } catch {
        // 없는 밴드·센드는 무시합니다
      }
      return;
    }
    const busMix = /^a\.(\d+)\.(mix|mute)$/.exec(path);
    if (busMix && busMix[1] !== undefined && busMix[2]) {
      const bus = this.state.buses[Number.parseInt(busMix[1], 10)];
      if (!bus) return;
      if (busMix[2] === 'mix') bus.faderDb = uiMixToDb(Number(value));
      else bus.mute = Number(value) === 1;
      return;
    }
    const match = /^i\.(\d+)\.(mix|mute|gain|hpf|name)$/.exec(path);
    if (!match || match[1] === undefined || match[2] === undefined) return;
    const channelId = `ch${String(Number.parseInt(match[1], 10) + 1).padStart(2, '0')}`;
    const channel = this.state.channels[channelId];
    if (!channel) return;
    switch (match[2]) {
      case 'mix':
        channel.faderDb = uiMixToDb(Number(value));
        break;
      case 'mute':
        channel.mute = Number(value) === 1;
        break;
      case 'gain':
        channel.gainDb = Number(value);
        break;
      case 'hpf':
        channel.hpfHz = Number(value);
        break;
      case 'name':
        channel.name = value;
        break;
    }
  }

  private toUiDetail(detail: ChannelDetail, value: DetailValue): string {
    if (detail.field === 'enabled' || detail.field === 'muted') return Boolean(value) ? '1' : '0';
    return String(Number(value));
  }

  private fromUiDetail(detail: ChannelDetail, raw: string): DetailValue {
    if (detail.field === 'enabled' || detail.field === 'muted') return Number(raw) === 1;
    return Number(raw);
  }

  private broadcast(message: string): void {
    for (const client of this.clients) {
      if (client.readyState === client.OPEN) {
        client.send(message);
      }
    }
  }
}
