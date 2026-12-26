/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * HiQnet(하만) 메시지를 만들고 읽습니다.
 * 근거: HARMAN「HiQnet Third Party Programmer's Guide v2」, 「Quick-Start Guide」.
 * 모든 숫자는 큰 자리 먼저(big-endian)로 보냅니다. 기본 머리말은 25바이트입니다.
 */

export const HIQNET_PORT = 3804;
export const HIQNET_VERSION = 2;
export const HIQNET_HEADER_LENGTH = 25;
export const HIQNET_BROADCAST_NODE = 0xffff;

export const HIQNET_MSG = {
  DISCO_INFO: 0x0000,
  GOODBYE: 0x0007,
  HELLO: 0x0008,
  MULTI_PARAM_SET: 0x0100,
  MULTI_PARAM_GET: 0x0103,
} as const;

export const HIQNET_FLAG = {
  INFO: 0x0004,
  ERROR: 0x0008,
  GUARANTEED: 0x0020,
  MULTI_PART: 0x0040,
  SESSION: 0x0100,
} as const;

export const HIQNET_TYPE = {
  BYTE: 0,
  UBYTE: 1,
  WORD: 2,
  UWORD: 3,
  LONG: 4,
  ULONG: 5,
  FLOAT32: 6,
  FLOAT64: 7,
  BLOCK: 8,
  STRING: 9,
} as const;

/** 장치(노드) 16비트 + 가상 장치(VD) 8비트 + 객체 24비트 */
export interface HiqnetAddress {
  node: number;
  vd: number;
  object: number;
}

export interface HiqnetParam {
  pid: number;
  type: number;
  value: number | string;
}

export interface HiqnetMessage {
  headerLength: number;
  source: HiqnetAddress;
  dest: HiqnetAddress;
  messageId: number;
  flags: number;
  hopCount: number;
  sequence: number;
  /** 오류 머리말이 붙은 경우의 오류 번호 */
  errorCode: number | null;
  payload: Buffer;
}

/**
 * "1.0.0.4" 처럼 적은 VD·객체 주소를 읽습니다. (VD.객체1.객체2.객체3)
 * 노드까지 적은 다섯 칸 "노드.VD.객체1.객체2.객체3"도 받습니다.
 */
export function parseHiqnetObject(text: string): { node: number | null; vd: number; object: number } {
  const parts = text.trim().split('.').map((part) => Number(part));
  if (parts.some((part) => !Number.isInteger(part) || part < 0)) {
    throw new Error(`HiQnet 주소를 읽지 못했습니다: ${text}`);
  }
  if (parts.length === 4) {
    const [vd, o1, o2, o3] = parts as [number, number, number, number];
    if ([vd, o1, o2, o3].some((part) => part > 255)) throw new Error(`HiQnet 주소 범위가 틀렸습니다: ${text}`);
    return { node: null, vd, object: (o1 << 16) | (o2 << 8) | o3 };
  }
  if (parts.length === 5) {
    const [node, vd, o1, o2, o3] = parts as [number, number, number, number, number];
    if (node > 0xffff || [vd, o1, o2, o3].some((part) => part > 255)) {
      throw new Error(`HiQnet 주소 범위가 틀렸습니다: ${text}`);
    }
    return { node, vd, object: (o1 << 16) | (o2 << 8) | o3 };
  }
  throw new Error(`HiQnet 주소는 VD.객체.객체.객체 네 칸이어야 합니다: ${text}`);
}

export function formatHiqnetObject(vd: number, object: number): string {
  return `${vd}.${(object >> 16) & 0xff}.${(object >> 8) & 0xff}.${object & 0xff}`;
}

function writeAddress(buffer: Buffer, offset: number, address: HiqnetAddress): void {
  buffer.writeUInt16BE(address.node & 0xffff, offset);
  buffer.writeUInt8(address.vd & 0xff, offset + 2);
  buffer.writeUIntBE(address.object & 0xffffff, offset + 3, 3);
}

function readAddress(buffer: Buffer, offset: number): HiqnetAddress {
  return {
    node: buffer.readUInt16BE(offset),
    vd: buffer.readUInt8(offset + 2),
    object: buffer.readUIntBE(offset + 3, 3),
  };
}

export interface EncodeOptions {
  source: HiqnetAddress;
  dest: HiqnetAddress;
  messageId: number;
  flags?: number;
  sequence?: number;
  payload?: Buffer;
  /** 오류 머리말(FLAGS 0x0008)을 붙일 때 */
  error?: { code: number; text: string };
}

export function encodeHiqnet(options: EncodeOptions): Buffer {
  const payload = options.payload ?? Buffer.alloc(0);
  let extra = Buffer.alloc(0);
  let flags = options.flags ?? HIQNET_FLAG.GUARANTEED;
  if (options.error) {
    flags |= HIQNET_FLAG.ERROR;
    extra = Buffer.concat([uword(options.error.code), encodeString(options.error.text)]);
  }
  const headerLength = HIQNET_HEADER_LENGTH + extra.length;
  const header = Buffer.alloc(HIQNET_HEADER_LENGTH);
  header.writeUInt8(HIQNET_VERSION, 0);
  header.writeUInt8(headerLength, 1);
  header.writeUInt32BE(headerLength + payload.length, 2);
  writeAddress(header, 6, options.source);
  writeAddress(header, 12, options.dest);
  header.writeUInt16BE(options.messageId, 18);
  header.writeUInt16BE(flags, 20);
  header.writeUInt8(5, 22);
  header.writeUInt16BE((options.sequence ?? 0) & 0xffff, 23);
  return Buffer.concat([header, extra, payload]);
}

export function decodeHiqnet(buffer: Buffer): HiqnetMessage {
  if (buffer.length < HIQNET_HEADER_LENGTH) throw new Error('HiQnet 머리말이 짧습니다');
  if (buffer.readUInt8(0) !== HIQNET_VERSION) throw new Error('HiQnet 판이 2가 아닙니다');
  const headerLength = buffer.readUInt8(1);
  const length = buffer.readUInt32BE(2);
  const flags = buffer.readUInt16BE(20);
  let errorCode: number | null = null;
  if ((flags & HIQNET_FLAG.ERROR) !== 0 && headerLength >= HIQNET_HEADER_LENGTH + 2) {
    errorCode = buffer.readUInt16BE(HIQNET_HEADER_LENGTH);
  }
  return {
    headerLength,
    source: readAddress(buffer, 6),
    dest: readAddress(buffer, 12),
    messageId: buffer.readUInt16BE(18),
    flags,
    hopCount: buffer.readUInt8(22),
    sequence: buffer.readUInt16BE(23),
    errorCode,
    payload: buffer.subarray(headerLength, length),
  };
}

/** TCP는 이어진 흐름이라, 메시지 길이 칸을 보고 한 통씩 잘라 냅니다 */
export class HiqnetFrameReader {
  private pending = Buffer.alloc(0);

  push(chunk: Buffer): Buffer[] {
    this.pending = Buffer.concat([this.pending, chunk]);
    const frames: Buffer[] = [];
    while (this.pending.length >= 6) {
      const length = this.pending.readUInt32BE(2);
      if (length < HIQNET_HEADER_LENGTH || length > 1024 * 1024) {
        this.pending = Buffer.alloc(0);
        break;
      }
      if (this.pending.length < length) break;
      frames.push(this.pending.subarray(0, length));
      this.pending = this.pending.subarray(length);
    }
    return frames;
  }
}

function uword(value: number): Buffer {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16BE(value & 0xffff, 0);
  return buffer;
}

/** HiQnet 글자: 바이트 수(UWORD) + 큰 자리 먼저 UCS-2 + 끝 NULL */
export function encodeString(text: string): Buffer {
  const body = Buffer.alloc((text.length + 1) * 2);
  for (let i = 0; i < text.length; i += 1) body.writeUInt16BE(text.charCodeAt(i), i * 2);
  return Buffer.concat([uword(body.length), body]);
}

function decodeString(buffer: Buffer, offset: number): { value: string; size: number } {
  const bytes = buffer.readUInt16BE(offset);
  let value = '';
  for (let i = 0; i + 1 < bytes; i += 2) {
    const code = buffer.readUInt16BE(offset + 2 + i);
    if (code === 0) break;
    value += String.fromCharCode(code);
  }
  return { value, size: 2 + bytes };
}

function encodeValue(type: number, value: number | string): Buffer {
  if (type === HIQNET_TYPE.STRING) return encodeString(String(value));
  const n = Number(value);
  const sizes: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 8 };
  const size = sizes[type];
  if (size === undefined) throw new Error(`보낼 수 없는 HiQnet 자료형입니다: ${type}`);
  const buffer = Buffer.alloc(size);
  if (type === HIQNET_TYPE.BYTE) buffer.writeInt8(n, 0);
  else if (type === HIQNET_TYPE.UBYTE) buffer.writeUInt8(n, 0);
  else if (type === HIQNET_TYPE.WORD) buffer.writeInt16BE(n, 0);
  else if (type === HIQNET_TYPE.UWORD) buffer.writeUInt16BE(n, 0);
  else if (type === HIQNET_TYPE.LONG) buffer.writeInt32BE(n, 0);
  else if (type === HIQNET_TYPE.ULONG) buffer.writeUInt32BE(n >>> 0, 0);
  else if (type === HIQNET_TYPE.FLOAT32) buffer.writeFloatBE(n, 0);
  else buffer.writeDoubleBE(n, 0);
  return buffer;
}

function decodeValue(buffer: Buffer, offset: number, type: number): { value: number | string; size: number } {
  switch (type) {
    case HIQNET_TYPE.BYTE:
      return { value: buffer.readInt8(offset), size: 1 };
    case HIQNET_TYPE.UBYTE:
      return { value: buffer.readUInt8(offset), size: 1 };
    case HIQNET_TYPE.WORD:
      return { value: buffer.readInt16BE(offset), size: 2 };
    case HIQNET_TYPE.UWORD:
      return { value: buffer.readUInt16BE(offset), size: 2 };
    case HIQNET_TYPE.LONG:
      return { value: buffer.readInt32BE(offset), size: 4 };
    case HIQNET_TYPE.ULONG:
      return { value: buffer.readUInt32BE(offset), size: 4 };
    case HIQNET_TYPE.FLOAT32:
      return { value: buffer.readFloatBE(offset), size: 4 };
    case HIQNET_TYPE.FLOAT64:
      return { value: buffer.readDoubleBE(offset), size: 8 };
    case HIQNET_TYPE.STRING:
      return decodeString(buffer, offset);
    case HIQNET_TYPE.BLOCK: {
      const bytes = buffer.readUInt16BE(offset);
      return { value: buffer.subarray(offset + 2, offset + 2 + bytes).toString('hex'), size: 2 + bytes };
    }
    default:
      throw new Error(`읽을 수 없는 HiQnet 자료형입니다: ${type}`);
  }
}

export function encodeMultiParamSet(params: HiqnetParam[]): Buffer {
  const parts: Buffer[] = [uword(params.length)];
  for (const param of params) {
    const head = Buffer.alloc(3);
    head.writeUInt16BE(param.pid, 0);
    head.writeUInt8(param.type, 2);
    parts.push(head, encodeValue(param.type, param.value));
  }
  return Buffer.concat(parts);
}

export function decodeMultiParamSet(payload: Buffer): HiqnetParam[] {
  const count = payload.readUInt16BE(0);
  const params: HiqnetParam[] = [];
  let offset = 2;
  for (let i = 0; i < count; i += 1) {
    const pid = payload.readUInt16BE(offset);
    const type = payload.readUInt8(offset + 2);
    const decoded = decodeValue(payload, offset + 3, type);
    params.push({ pid, type, value: decoded.value });
    offset += 3 + decoded.size;
  }
  return params;
}

export function encodeMultiParamGet(pids: number[]): Buffer {
  const buffer = Buffer.alloc(2 + pids.length * 2);
  buffer.writeUInt16BE(pids.length, 0);
  pids.forEach((pid, index) => buffer.writeUInt16BE(pid, 2 + index * 2));
  return buffer;
}

export function decodeMultiParamGet(payload: Buffer): number[] {
  const count = payload.readUInt16BE(0);
  const pids: number[] = [];
  for (let i = 0; i < count; i += 1) pids.push(payload.readUInt16BE(2 + i * 2));
  return pids;
}

export interface DiscoInfo {
  node: number;
  keepAliveMs: number;
  ip: string;
}

/** 퀵스타트 안내서의 47바이트 DiscoInfo 몸통(TCP/IP 네트워크 정보 포함) */
export function encodeDiscoPayload(info: { node: number; keepAliveMs?: number; ip?: string; mac?: Buffer }): Buffer {
  const buffer = Buffer.alloc(47);
  const mac = info.mac ?? Buffer.from([0x02, 0x53, 0x4d, 0x49, 0x58, 0x01]);
  let offset = 0;
  buffer.writeUInt16BE(info.node, offset);
  offset += 2;
  buffer.writeUInt8(1, offset);
  offset += 1;
  buffer.writeUInt16BE(16, offset);
  offset += 2;
  mac.copy(buffer, offset + 10);
  offset += 16;
  buffer.writeUInt32BE(1024 * 1024, offset);
  offset += 4;
  buffer.writeUInt16BE(info.keepAliveMs ?? 10000, offset);
  offset += 2;
  buffer.writeUInt8(1, offset);
  offset += 1;
  mac.copy(buffer, offset);
  offset += 6;
  buffer.writeUInt8(1, offset);
  offset += 1;
  const ip = (info.ip ?? '0.0.0.0').split('.').map((part) => Number(part) & 0xff);
  for (let i = 0; i < 4; i += 1) buffer.writeUInt8(ip[i] ?? 0, offset + i);
  offset += 4;
  for (const part of [255, 255, 255, 0]) {
    buffer.writeUInt8(part, offset);
    offset += 1;
  }
  return buffer;
}

export function decodeDiscoPayload(payload: Buffer): DiscoInfo {
  const node = payload.readUInt16BE(0);
  const serialLength = payload.readUInt16BE(3);
  let offset = 5 + serialLength + 4;
  const keepAliveMs = payload.length >= offset + 2 ? payload.readUInt16BE(offset) : 10000;
  offset += 2 + 1 + 6 + 1;
  const ip =
    payload.length >= offset + 4
      ? [0, 1, 2, 3].map((i) => payload.readUInt8(offset + i)).join('.')
      : '';
  return { node, keepAliveMs, ip };
}

/** Si 시리즈 페이더 값: LONG, 0dB = 0, 1dB = 64 (HiQontrol 해독 자료 기준) */
export const SI_DB_STEP = 64;
export const SI_MIN_DB = -138;

export function siLevelToDb(raw: number): number {
  const db = raw / SI_DB_STEP;
  return db <= SI_MIN_DB + 0.5 ? -90 : Math.max(-90, db);
}

export function dbToSiLevel(db: number): number {
  if (db <= -90) return Math.round(SI_MIN_DB * SI_DB_STEP);
  return Math.round(Math.min(10, db) * SI_DB_STEP);
}
