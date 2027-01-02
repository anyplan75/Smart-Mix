/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 가상 Si Performer (HiQnet TCP) 입니다. 실제 콘솔 없이 HiQnet 연결기와 개인 인이어를 시험합니다.
 * 기본 포트는 43281입니다. 실제 콘솔의 HiQnet 3804와는 다릅니다.
 * DiscoInfo에 답하고, 세션 열기(Hello)를 먼저 요청하며, MultiParamGet/Set을 주고받습니다.
 * 없는 주소를 물으면 오류 머리말로 답합니다. 실제 콘솔의 세부 동작과 다를 수 있습니다.
 */

import net from 'node:net';
import {
  SI_BUS_MASTER_OBJECT,
  SI_CHANNEL_GAIN_PID,
  SI_CHANNEL_NAMES_OBJECT,
  SI_MASTER_SENDS_OBJECT,
  SI_PERFORMER_PROFILE,
  siBusMasterLevelPid,
  siChannelObject,
  siMixSendsObject,
} from '@console-ai-hub/shared';
import {
  HIQNET_FLAG,
  HIQNET_MSG,
  HIQNET_TYPE,
  HiqnetFrameReader,
  decodeHiqnet,
  decodeMultiParamGet,
  decodeMultiParamSet,
  encodeDiscoPayload,
  encodeHiqnet,
  encodeMultiParamSet,
  parseHiqnetObject,
  dbToSiLevel,
  type HiqnetAddress,
  type HiqnetMessage,
  type HiqnetParam,
} from '../adapters/hiqnet/protocol.js';

export const MOCK_SI_PERFORMER_PORT = 43281;
export const MOCK_SI_PERFORMER_NODE = 0x0033;

export interface MockSiPerformerOptions {
  port?: number;
  node?: number;
}

function key(vd: number, object: number, pid: number): string {
  return `${vd}.${object}:${pid}`;
}

export class MockSiPerformer {
  readonly port: number;
  readonly node: number;
  private server: net.Server | null = null;
  private sockets = new Set<net.Socket>();
  private params = new Map<string, HiqnetParam>();
  /** 연결한 쪽이 Hello를 오류 머리말로 거절한 횟수 */
  helloRefusals = 0;
  setCount = 0;

  constructor(options: MockSiPerformerOptions = {}) {
    this.port = options.port ?? MOCK_SI_PERFORMER_PORT;
    this.node = options.node ?? MOCK_SI_PERFORMER_NODE;
    this.seed();
  }

  async start(): Promise<void> {
    if (this.server) return;
    const server = net.createServer((socket) => this.accept(socket));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, '127.0.0.1', () => resolve());
    });
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    const server = this.server;
    this.server = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** 시험용: 콘솔에 저장된 값을 바로 읽습니다 */
  read(objectText: string, pid: number): number | string | undefined {
    const { vd, object } = parseHiqnetObject(objectText);
    return this.params.get(key(vd, object, pid))?.value;
  }

  /** 시험용: 사람이 콘솔 표면을 만진 것처럼 값을 바꾸고 모든 연결에 알립니다 */
  surfaceSet(objectText: string, pid: number, value: number): void {
    const { vd, object } = parseHiqnetObject(objectText);
    const param: HiqnetParam = { pid, type: HIQNET_TYPE.LONG, value };
    this.params.set(key(vd, object, pid), param);
    for (const socket of this.sockets) this.sendParams(socket, { node: 0, vd: 0, object: 0 }, vd, object, [param]);
  }

  private seed(): void {
    const inputs = SI_PERFORMER_PROFILE.sendInputCount;
    const put = (objectText: string, pid: number, type: number, value: number | string) => {
      const { vd, object } = parseHiqnetObject(objectText);
      this.params.set(key(vd, object, pid), { pid, type, value });
    };
    for (let n = 1; n <= inputs; n += 1) {
      put(SI_MASTER_SENDS_OBJECT, n, HIQNET_TYPE.LONG, 1);
      put(SI_MASTER_SENDS_OBJECT, inputs + n, HIQNET_TYPE.LONG, 0);
    }
    for (let mix = 1; mix <= SI_PERFORMER_PROFILE.mixCount; mix += 1) {
      for (let n = 1; n <= inputs; n += 1) {
        put(siMixSendsObject(mix), n, HIQNET_TYPE.LONG, 1);
        put(siMixSendsObject(mix), inputs + n, HIQNET_TYPE.LONG, dbToSiLevel(-90));
      }
      put(SI_BUS_MASTER_OBJECT, mix, HIQNET_TYPE.LONG, 1);
      put(SI_BUS_MASTER_OBJECT, siBusMasterLevelPid(mix), HIQNET_TYPE.LONG, 0);
    }
    for (let n = 1; n <= SI_PERFORMER_PROFILE.channelCount; n += 1) {
      put(SI_CHANNEL_NAMES_OBJECT, n, HIQNET_TYPE.STRING, `CH ${n}`);
      put(siChannelObject(n), SI_CHANNEL_GAIN_PID, HIQNET_TYPE.LONG, 0);
    }
  }

  private accept(socket: net.Socket): void {
    this.sockets.add(socket);
    const reader = new HiqnetFrameReader();
    socket.on('data', (chunk) => {
      for (const frame of reader.push(Buffer.from(chunk))) {
        try {
          this.handle(socket, decodeHiqnet(frame));
        } catch {
          // 깨진 메시지는 버립니다
        }
      }
    });
    socket.on('error', () => undefined);
    socket.on('close', () => this.sockets.delete(socket));
  }

  private handle(socket: net.Socket, message: HiqnetMessage): void {
    const self: HiqnetAddress = { node: this.node, vd: message.dest.vd, object: message.dest.object };
    if (message.messageId === HIQNET_MSG.DISCO_INFO) {
      if ((message.flags & HIQNET_FLAG.INFO) !== 0) return;
      socket.write(
        encodeHiqnet({
          source: { node: this.node, vd: 0, object: 0 },
          dest: { node: message.source.node, vd: 0, object: 0 },
          messageId: HIQNET_MSG.DISCO_INFO,
          flags: HIQNET_FLAG.GUARANTEED | HIQNET_FLAG.INFO,
          payload: encodeDiscoPayload({ node: this.node, ip: '127.0.0.1' }),
        }),
      );
      const hello = Buffer.alloc(4);
      hello.writeUInt16BE(0x1234, 0);
      hello.writeUInt16BE(0x01ff, 2);
      socket.write(
        encodeHiqnet({
          source: { node: this.node, vd: 0, object: 0 },
          dest: { node: message.source.node, vd: 0, object: 0 },
          messageId: HIQNET_MSG.HELLO,
          payload: hello,
        }),
      );
      return;
    }
    if (message.messageId === HIQNET_MSG.HELLO) {
      if (message.errorCode !== null) this.helloRefusals += 1;
      return;
    }
    if (message.messageId === HIQNET_MSG.MULTI_PARAM_GET) {
      const pids = decodeMultiParamGet(message.payload);
      const { vd, object } = message.dest;
      const found = pids.map((pid) => this.params.get(key(vd, object, pid)));
      if (found.some((item) => !item)) {
        socket.write(
          encodeHiqnet({
            source: self,
            dest: message.source,
            messageId: message.messageId,
            flags: HIQNET_FLAG.INFO,
            error: { code: 0x0002, text: 'Unknown parameter' },
          }),
        );
        return;
      }
      this.sendParams(socket, message.source, vd, object, found as HiqnetParam[]);
      return;
    }
    if (message.messageId === HIQNET_MSG.MULTI_PARAM_SET) {
      const { vd, object } = message.dest;
      const params = decodeMultiParamSet(message.payload);
      for (const param of params) {
        if (!this.params.has(key(vd, object, param.pid))) continue;
        this.params.set(key(vd, object, param.pid), param);
        this.setCount += 1;
      }
      for (const other of this.sockets) {
        if (other !== socket) this.sendParams(other, { node: 0, vd: 0, object: 0 }, vd, object, params);
      }
    }
  }

  private sendParams(socket: net.Socket, dest: HiqnetAddress, vd: number, object: number, params: HiqnetParam[]): void {
    socket.write(
      encodeHiqnet({
        source: { node: this.node, vd, object },
        dest,
        messageId: HIQNET_MSG.MULTI_PARAM_SET,
        flags: HIQNET_FLAG.GUARANTEED,
        payload: encodeMultiParamSet(params),
      }),
    );
  }
}
