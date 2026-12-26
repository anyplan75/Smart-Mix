/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * HiQnet TCP(기본 3804) 연결 하나를 맡습니다.
 * 순서: 연결 → DiscoInfo로 인사 → 콘솔 노드 주소 받기 → 값 읽기(MultiParamGet)·쓰기(MultiParamSet).
 * 콘솔이 Hello(세션 열기)를 보내면 안내서대로 오류 머리말로 거절해 세션 없이 씁니다.
 */

import net from 'node:net';
import {
  HIQNET_BROADCAST_NODE,
  HIQNET_FLAG,
  HIQNET_MSG,
  HIQNET_PORT,
  HiqnetFrameReader,
  decodeDiscoPayload,
  decodeHiqnet,
  decodeMultiParamSet,
  encodeDiscoPayload,
  encodeHiqnet,
  encodeMultiParamGet,
  encodeMultiParamSet,
  type HiqnetAddress,
  type HiqnetMessage,
  type HiqnetParam,
} from './protocol.js';

/** 이 허브가 HiQnet 망에서 쓰는 자기 노드 주소 */
export const SMART_MIX_HIQNET_NODE = 0x0a5e;
const KEEPALIVE_MS = 5000;

export interface HiqnetClientOptions {
  host: string;
  port?: number;
  /** 콘솔 노드 주소. 0이면 콘솔의 DiscoInfo 답에서 배웁니다 */
  consoleNode?: number;
  localNode?: number;
  timeoutMs?: number;
}

/** 우리가 묻지 않았는데 콘솔이 보낸 값(사람이 콘솔을 만짐)만 받습니다 */
export type HiqnetParamListener = (vd: number, object: number, params: HiqnetParam[]) => void;

interface GetWaiter {
  vd: number;
  object: number;
  pids: Set<number>;
  values: Map<number, HiqnetParam>;
  resolve: (values: Map<number, HiqnetParam>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class HiqnetClient {
  readonly host: string;
  readonly port: number;
  private consoleNode: number;
  private readonly localNode: number;
  private readonly timeoutMs: number;
  private socket: net.Socket | null = null;
  private reader = new HiqnetFrameReader();
  private sequence = 1;
  private keepAlive: ReturnType<typeof setInterval> | null = null;
  private discoWaiter: ((message: HiqnetMessage) => void) | null = null;
  private getWaiters: GetWaiter[] = [];
  private listeners: HiqnetParamListener[] = [];
  private ioChain: Promise<void> = Promise.resolve();
  private connected = false;
  /** 콘솔이 세션을 열자고 해서 거절한 횟수. 시험용 */
  refusedHelloCount = 0;

  constructor(options: HiqnetClientOptions) {
    this.host = options.host;
    this.port = options.port ?? HIQNET_PORT;
    this.consoleNode = options.consoleNode ?? 0;
    this.localNode = options.localNode ?? SMART_MIX_HIQNET_NODE;
    this.timeoutMs = options.timeoutMs ?? 1500;
  }

  isConnected(): boolean {
    return this.connected;
  }

  getConsoleNode(): number {
    return this.consoleNode;
  }

  onParams(listener: HiqnetParamListener): void {
    this.listeners.push(listener);
  }

  async connect(): Promise<void> {
    if (this.connected) return;
    const socket = net.createConnection({ host: this.host, port: this.port });
    this.socket = socket;
    socket.setNoDelay(true);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`HiQnet 콘솔(${this.host}:${this.port})에 연결하지 못했습니다`));
      }, this.timeoutMs * 2);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    socket.on('data', (chunk) => {
      for (const frame of this.reader.push(Buffer.from(chunk))) this.handleFrame(frame);
    });
    socket.on('error', () => undefined);
    socket.on('close', () => {
      this.connected = false;
      this.failWaiters(new Error('HiQnet 연결이 끊어졌습니다'));
    });

    const disco = new Promise<HiqnetMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.discoWaiter = null;
        reject(new Error('HiQnet 콘솔이 DiscoInfo에 답하지 않았습니다'));
      }, this.timeoutMs * 2);
      this.discoWaiter = (message) => {
        clearTimeout(timer);
        this.discoWaiter = null;
        resolve(message);
      };
    });
    this.sendDisco(HIQNET_FLAG.GUARANTEED);
    try {
      const reply = await disco;
      if (!this.consoleNode) {
        this.consoleNode = reply.source.node || decodeDiscoPayload(reply.payload).node;
      }
    } catch (error) {
      socket.destroy();
      this.socket = null;
      throw error;
    }
    this.connected = true;
    this.keepAlive = setInterval(() => this.sendDisco(HIQNET_FLAG.GUARANTEED | HIQNET_FLAG.INFO), KEEPALIVE_MS);
  }

  async close(): Promise<void> {
    if (this.keepAlive) {
      clearInterval(this.keepAlive);
      this.keepAlive = null;
    }
    this.failWaiters(new Error('HiQnet 연결을 닫았습니다'));
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    if (this.connected) {
      this.write({ messageId: HIQNET_MSG.GOODBYE, dest: this.consoleAddress(0, 0), payload: nodePayload(this.localNode) }, socket);
    }
    this.connected = false;
    await new Promise<void>((resolve) => {
      socket.end(() => resolve());
      setTimeout(resolve, 200);
    });
    socket.destroy();
  }

  /** 한 객체 안의 여러 값을 한 번에 읽습니다 */
  async get(vd: number, object: number, pids: number[]): Promise<Map<number, HiqnetParam>> {
    return this.enqueue(() => this.getNow(vd, object, pids));
  }

  /** 값을 보낸 뒤 같은 값을 다시 읽어 돌려줍니다 */
  async setAndRead(vd: number, object: number, params: HiqnetParam[]): Promise<Map<number, HiqnetParam>> {
    return this.enqueue(async () => {
      this.ensureConnected();
      this.write({
        messageId: HIQNET_MSG.MULTI_PARAM_SET,
        dest: this.consoleAddress(vd, object),
        payload: encodeMultiParamSet(params),
      });
      return this.getNow(
        vd,
        object,
        params.map((param) => param.pid),
      );
    });
  }

  private getNow(vd: number, object: number, pids: number[]): Promise<Map<number, HiqnetParam>> {
    this.ensureConnected();
    const result = new Promise<Map<number, HiqnetParam>>((resolve, reject) => {
      const waiter: GetWaiter = {
        vd,
        object,
        pids: new Set(pids),
        values: new Map(),
        resolve,
        reject,
        timer: setTimeout(() => {
          this.getWaiters = this.getWaiters.filter((item) => item !== waiter);
          reject(new Error(`HiQnet 값 응답이 없습니다 (${vd}.${object} PID ${pids.join(',')})`));
        }, this.timeoutMs),
      };
      this.getWaiters.push(waiter);
    });
    this.write({
      messageId: HIQNET_MSG.MULTI_PARAM_GET,
      dest: this.consoleAddress(vd, object),
      payload: encodeMultiParamGet(pids),
    });
    return result;
  }

  private handleFrame(frame: Buffer): void {
    let message: HiqnetMessage;
    try {
      message = decodeHiqnet(frame);
    } catch {
      return;
    }
    if (message.messageId === HIQNET_MSG.DISCO_INFO) {
      if ((message.flags & HIQNET_FLAG.INFO) !== 0) this.discoWaiter?.(message);
      return;
    }
    if (message.messageId === HIQNET_MSG.HELLO && (message.flags & HIQNET_FLAG.INFO) === 0) {
      this.refusedHelloCount += 1;
      this.write({
        messageId: HIQNET_MSG.HELLO,
        dest: message.source,
        flags: HIQNET_FLAG.GUARANTEED | HIQNET_FLAG.INFO,
        error: { code: 0, text: '' },
      });
      return;
    }
    if (message.errorCode !== null) {
      const waiter = this.getWaiters.find(
        (item) => item.vd === message.source.vd && item.object === message.source.object,
      );
      if (waiter) {
        clearTimeout(waiter.timer);
        this.getWaiters = this.getWaiters.filter((item) => item !== waiter);
        waiter.reject(new Error(`콘솔이 HiQnet 주소를 거절했습니다 (오류 ${message.errorCode})`));
      }
      return;
    }
    if (message.messageId !== HIQNET_MSG.MULTI_PARAM_SET) return;
    let params: HiqnetParam[];
    try {
      params = decodeMultiParamSet(message.payload);
    } catch {
      return;
    }
    const { vd, object } = message.source;
    let solicited = false;
    for (const waiter of [...this.getWaiters]) {
      if (waiter.vd !== vd || waiter.object !== object) continue;
      solicited = true;
      for (const param of params) {
        if (waiter.pids.has(param.pid)) waiter.values.set(param.pid, param);
      }
      if (waiter.values.size === waiter.pids.size) {
        clearTimeout(waiter.timer);
        this.getWaiters = this.getWaiters.filter((item) => item !== waiter);
        waiter.resolve(waiter.values);
      }
    }
    if (solicited) return;
    for (const listener of this.listeners) listener(vd, object, params);
  }

  private sendDisco(flags: number): void {
    this.write({
      messageId: HIQNET_MSG.DISCO_INFO,
      dest: { node: this.consoleNode || HIQNET_BROADCAST_NODE, vd: 0, object: 0 },
      flags,
      payload: encodeDiscoPayload({ node: this.localNode }),
    });
  }

  private consoleAddress(vd: number, object: number): HiqnetAddress {
    return { node: this.consoleNode || HIQNET_BROADCAST_NODE, vd, object };
  }

  private write(
    message: { messageId: number; dest: HiqnetAddress; payload?: Buffer; flags?: number; error?: { code: number; text: string } },
    socket: net.Socket | null = this.socket,
  ): void {
    if (!socket || socket.destroyed) return;
    const frame = encodeHiqnet({
      source: { node: this.localNode, vd: 0, object: 0 },
      dest: message.dest,
      messageId: message.messageId,
      ...(message.flags !== undefined ? { flags: message.flags } : {}),
      ...(message.payload ? { payload: message.payload } : {}),
      ...(message.error ? { error: message.error } : {}),
      sequence: this.sequence,
    });
    this.sequence = (this.sequence % 0xffff) + 1;
    socket.write(frame);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.ioChain.then(task, task);
    this.ioChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private ensureConnected(): void {
    if (!this.connected || !this.socket) throw new Error('HiQnet 콘솔에 연결되어 있지 않습니다');
  }

  private failWaiters(error: Error): void {
    for (const waiter of this.getWaiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.getWaiters = [];
  }
}

function nodePayload(node: number): Buffer {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16BE(node, 0);
  return buffer;
}

/** 같은 콘솔 주소에는 연결 하나만 씁니다. 인이어 버스 여러 개가 함께 씁니다 */
export class HiqnetClientPool {
  private clients = new Map<string, HiqnetClient>();
  private connecting = new Map<string, Promise<HiqnetClient>>();

  async get(options: HiqnetClientOptions): Promise<HiqnetClient> {
    const key = `${options.host}:${options.port ?? HIQNET_PORT}:${options.consoleNode ?? 0}`;
    const existing = this.clients.get(key);
    if (existing?.isConnected()) return existing;
    const inFlight = this.connecting.get(key);
    if (inFlight) return inFlight;
    const client = new HiqnetClient(options);
    const promise = client
      .connect()
      .then(() => {
        this.clients.set(key, client);
        return client;
      })
      .finally(() => {
        this.connecting.delete(key);
      });
    this.connecting.set(key, promise);
    return promise;
  }

  async closeAll(): Promise<void> {
    const clients = [...this.clients.values()];
    this.clients.clear();
    await Promise.all(clients.map((client) => client.close()));
  }
}
