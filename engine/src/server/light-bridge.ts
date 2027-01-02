/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 조명 신호를 스마트 라이트로 보냅니다.
 * WebSocket 43222와 OSC(UDP, 기본 43223)를 같이 쓰며, 초당 최대 30회만 보냅니다.
 * 연동이 꺼져 있으면 꺼짐 상태만 보내고, 수동 조작 중에는 해당 신호를 잠시 보류합니다.
 */

import { createSocket, type Socket } from 'node:dgram';
import { Client } from 'node-osc';
import { WebSocketServer, type WebSocket } from 'ws';
import type { LightMessage, ManualOverrideMessage } from '@console-ai-hub/shared';

/** 조명 WebSocket 기본 포트 */
export const LIGHT_WS_PORT = 43222;
/** 조명 OSC 기본 포트. 현장에서 바꿀 수 있습니다 */
export const LIGHT_OSC_PORT = 43223;
/** 초당 보낼 수 있는 최대 횟수 */
export const LIGHT_SEND_LIMIT_PER_SEC = 30;

export interface LightBridgeOptions {
  host?: string;
  wsPort?: number;
  oscHost?: string;
  oscPort?: number;
}

interface OverrideHold {
  zones: string[];
  untilMs: number;
}

/**
 * 조명 신호를 받는 쪽과 연결합니다.
 * 시험에서는 포트를 바꿔 로컬 수신기로 확인할 수 있습니다.
 */
export class LightBridge {
  private readonly host: string;
  private readonly wsPort: number;
  private readonly oscHost: string;
  private oscPort: number;
  private server: WebSocketServer | null = null;
  private clients = new Set<WebSocket>();
  private osc: Client | null = null;
  private enabled = false;
  private killSwitch = false;
  private readonly sentAt: number[] = [];
  private override: OverrideHold | null = null;

  constructor(options: LightBridgeOptions = {}) {
    this.host = options.host ?? '0.0.0.0';
    this.wsPort = options.wsPort ?? LIGHT_WS_PORT;
    this.oscHost = options.oscHost ?? '127.0.0.1';
    this.oscPort = options.oscPort ?? readOscPort();
  }

  getWsPort(): number {
    return this.wsPort;
  }

  getOscPort(): number {
    return this.oscPort;
  }

  setOscPort(port: number): void {
    this.oscPort = port;
    this.osc?.close();
    this.osc = new Client(this.oscHost, this.oscPort);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setKillSwitch(on: boolean): void {
    this.killSwitch = on;
  }

  isKillSwitchOn(): boolean {
    return this.killSwitch;
  }

  /** 스마트 라이트 수신기가 몇 대 붙어 있는지 봅니다 */
  getClientCount(): number {
    return this.clients.size;
  }

  /** 시험과 화면에서 수동 조작 보류가 남았는지 봅니다 */
  isOverrideActive(nowMs = Date.now()): boolean {
    this.expireOverride(nowMs);
    return this.override !== null;
  }

  /** 스마트 라이트가 보낸 수동 조작 신호를 받습니다 */
  applyManualOverride(message: ManualOverrideMessage, nowMs = Date.now()): void {
    if (!message.active || message.durationSec <= 0) {
      this.override = null;
      return;
    }
    this.override = {
      zones: message.targetZones.map((item) => item.trim()).filter(Boolean),
      untilMs: nowMs + message.durationSec * 1000,
    };
  }

  async start(): Promise<void> {
    if (this.server) return;
    const server = new WebSocketServer({ host: this.host, port: this.wsPort });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('listening', () => resolve());
      server.once('error', (error) => reject(error));
    });
    server.on('connection', (socket) => {
      this.clients.add(socket);
      socket.on('message', (data) => {
        this.handleInbound(String(data));
      });
      socket.on('close', () => {
        this.clients.delete(socket);
      });
    });
    this.osc = new Client(this.oscHost, this.oscPort);
  }

  async stop(): Promise<void> {
    for (const socket of this.clients) socket.terminate();
    this.clients.clear();
    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (this.osc) {
      await this.osc.close();
      this.osc = null;
    }
    this.override = null;
  }

  /**
   * 조명 신호를 보냅니다.
   * 꺼져 있으면 음악 상태만 보내고, 비상 정지면 보내지 않습니다.
   * 초당 30회를 넘기면 남는 신호는 버립니다.
   */
  async send(messages: LightMessage[]): Promise<number> {
    this.expireOverride(Date.now());
    let sent = 0;
    for (const message of messages) {
      if (this.killSwitch && message.type !== 'MUSIC_STATE') continue;
      if (!this.canSend(message)) continue;
      if (!this.allowSend()) break;
      this.broadcast(message);
      await this.sendOsc(message);
      this.sentAt.push(Date.now());
      sent += 1;
    }
    return sent;
  }

  private canSend(message: LightMessage): boolean {
    if (message.type === 'MUSIC_STATE') return true;
    if (!this.enabled) return false;
    return !this.isHeld(message);
  }

  private isHeld(message: LightMessage): boolean {
    if (!this.override) return false;
    const zones = this.override.zones;
    if (zones.length === 0 || zones.includes('*') || zones.includes('ALL')) return true;
    if (message.type === 'LIGHT_PULSE') return zones.includes(message.targetGroup);
    if (message.type === 'LIGHT_COLOR_SHIFT') return zones.includes(message.source);
    if (message.type === 'LIGHT_BPM_SYNC') return zones.includes('BPM') || zones.includes('LIGHT_BPM_SYNC');
    if (message.type === 'LIGHT_PRESET_TRIGGER') return zones.includes(message.mood);
    return false;
  }

  private expireOverride(nowMs: number): void {
    if (this.override && nowMs >= this.override.untilMs) this.override = null;
  }

  private handleInbound(text: string): void {
    try {
      const parsed = JSON.parse(text) as Partial<ManualOverrideMessage>;
      if (parsed.type !== 'MANUAL_OVERRIDE') return;
      if (typeof parsed.active !== 'boolean') return;
      if (!Array.isArray(parsed.targetZones)) return;
      if (typeof parsed.durationSec !== 'number') return;
      this.applyManualOverride({
        type: 'MANUAL_OVERRIDE',
        active: parsed.active,
        targetZones: parsed.targetZones.map((item) => String(item)),
        durationSec: parsed.durationSec,
      });
    } catch {
      // 스마트 라이트가 보낸 글이 JSON이 아니면 무시합니다
    }
  }

  private allowSend(): boolean {
    const now = Date.now();
    while (this.sentAt.length > 0 && now - (this.sentAt[0] ?? 0) >= 1000) {
      this.sentAt.shift();
    }
    return this.sentAt.length < LIGHT_SEND_LIMIT_PER_SEC;
  }

  private broadcast(message: LightMessage): void {
    const text = JSON.stringify(message);
    for (const socket of this.clients) {
      if (socket.readyState === socket.OPEN) socket.send(text);
    }
  }

  private async sendOsc(message: LightMessage): Promise<void> {
    if (!this.osc) return;
    if (message.type === 'LIGHT_PULSE') {
      await this.osc.send('/light/pulse', message.targetGroup, message.intensity, message.durationMs);
      return;
    }
    if (message.type === 'LIGHT_COLOR_SHIFT') {
      await this.osc.send('/light/color', message.source, message.normalizedValue);
      return;
    }
    if (message.type === 'LIGHT_PRESET_TRIGGER') {
      await this.osc.send('/light/preset', message.mood, message.fadeMs);
      return;
    }
    if (message.type === 'LIGHT_BPM_SYNC') {
      await this.osc.send('/light/bpm', message.bpm, message.beatPhase, message.isDownbeat ? 1 : 0);
      return;
    }
    if (message.type === 'MUSIC_STATE') {
      await this.osc.send('/light/music', message.state, message.reason);
      return;
    }
    await this.osc.send('/light/sync', message.enabled ? 1 : 0, message.activeRuleIds.join(','));
  }
}

function readOscPort(): number {
  const raw = process.env.LIGHT_OSC_PORT;
  if (!raw) return LIGHT_OSC_PORT;
  const port = Number(raw);
  return Number.isInteger(port) && port > 0 ? port : LIGHT_OSC_PORT;
}

/** 시험용으로 OSC를 받는 작은 수신기 */
export async function createOscReceiver(port: number): Promise<{
  socket: Socket;
  messages: Array<{ address: string; args: unknown[] }>;
  close: () => Promise<void>;
}> {
  const socket = createSocket('udp4');
  const messages: Array<{ address: string; args: unknown[] }> = [];
  socket.on('message', (buffer) => {
    const parsed = parseOscPacket(buffer);
    if (parsed) messages.push(parsed);
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(port, '127.0.0.1', () => resolve());
  });
  return {
    socket,
    messages,
    close: () =>
      new Promise((resolve) => {
        socket.close(() => resolve());
      }),
  };
}

function parseOscPacket(buffer: Buffer): { address: string; args: unknown[] } | null {
  const address = readOscString(buffer, 0);
  if (!address) return null;
  let offset = address.next;
  const types = readOscString(buffer, offset);
  if (!types || !types.value.startsWith(',')) return { address: address.value, args: [] };
  offset = types.next;
  const args: unknown[] = [];
  for (const tag of types.value.slice(1)) {
    if (tag === 'i') {
      args.push(buffer.readInt32BE(offset));
      offset += 4;
    } else if (tag === 'f') {
      args.push(buffer.readFloatBE(offset));
      offset += 4;
    } else if (tag === 's') {
      const text = readOscString(buffer, offset);
      if (!text) break;
      args.push(text.value);
      offset = text.next;
    }
  }
  return { address: address.value, args };
}

function readOscString(buffer: Buffer, start: number): { value: string; next: number } | null {
  if (start >= buffer.length) return null;
  let end = start;
  while (end < buffer.length && buffer[end] !== 0) end += 1;
  const value = buffer.subarray(start, end).toString('utf8');
  const next = end + 1 + ((4 - ((end + 1) % 4)) % 4);
  return { value, next };
}
