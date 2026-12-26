/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 개인 인이어 사용자(연주자) 목록. 이름, 로그인 아이디, 담당 파트, 각자 저장한 인이어 값.
 * 비밀번호와 「이 기기 로그인 유지」 열쇠는 해시로만 저장합니다. 평문은 어디에도 남기지 않습니다.
 * 이 파일은 git에 올리지 않습니다.
 */

import { randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseIemPresetList, type IemPersonalPreset } from '@console-ai-hub/shared';
import { dataDir } from '../runtime-paths.js';

const scrypt = promisify(scryptCallback) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;
const KEY_LENGTH = 32;
const REMEMBER_LIMIT = 10;
const LOCK_FAILS = 10;
const LOCK_MS = 5 * 60_000;

export interface IemRememberToken {
  tokenHash: string;
  deviceId: string;
  createdAt: string;
  lastUsedAt: string;
}

export interface IemUserRecord {
  userId: string;
  loginId: string;
  displayName: string;
  /** 담당 파트. 예: 보컬, 건반 */
  part: string;
  passwordHash: string;
  createdAt: string;
  /** 관리자가 잠시 허용한 끝 시각(ISO). 팀 시간이 아니어도 이때까지는 들어옴 */
  tempAllowUntil: string | null;
  rememberTokens: IemRememberToken[];
  /** 각자 저장한 인이어 값. 콘솔·버스마다 하나. 폰에서 올리거나 메인에서 저장함 */
  presets: IemPersonalPreset[];
  failCount: number;
  lockedUntil: string | null;
}

/** 감독 화면에 보내는 모양. 해시·열쇠는 뺍니다 */
export interface IemPublicUser {
  userId: string;
  loginId: string;
  displayName: string;
  part: string;
  createdAt: string;
  tempAllowUntil: string | null;
  rememberedDevices: number;
  presets: IemPersonalPreset[];
}

export function iemUserStorePath(): string {
  if (process.env.SMART_MIX_IEM_USERS_STORE) return process.env.SMART_MIX_IEM_USERS_STORE;
  return path.join(dataDir(), 'iem-users.json');
}

export function isLoginId(value: string): boolean {
  return /^[a-z0-9._-]{2,24}$/.test(value);
}

/** 개인 비밀번호는 4자 이상. 숫자 PIN도 됩니다 */
export function isUserPassword(value: string): boolean {
  return typeof value === 'string' && value.length >= 4 && value.length <= 64;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, saltHex, keyHex] = stored.split('$');
  if (kind !== 'scrypt' || !saltHex || !keyHex) return false;
  const expected = Buffer.from(keyHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function toPublic(user: IemUserRecord): IemPublicUser {
  return {
    userId: user.userId,
    loginId: user.loginId,
    displayName: user.displayName,
    part: user.part,
    createdAt: user.createdAt,
    tempAllowUntil: user.tempAllowUntil,
    rememberedDevices: user.rememberTokens.length,
    presets: structuredClone(user.presets),
  };
}

export class IemUserStore {
  private users: IemUserRecord[] = [];
  private loaded = false;
  private writing: Promise<void> = Promise.resolve();

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const parsed = JSON.parse(await readFile(iemUserStorePath(), 'utf8')) as { users?: IemUserRecord[] };
      this.users = (Array.isArray(parsed?.users) ? parsed.users : [])
        .filter((item) => typeof item?.userId === 'string' && typeof item?.passwordHash === 'string')
        .map((item) => ({
          userId: item.userId,
          loginId: String(item.loginId ?? ''),
          displayName: String(item.displayName ?? ''),
          part: String(item.part ?? ''),
          passwordHash: item.passwordHash,
          createdAt: String(item.createdAt ?? ''),
          tempAllowUntil: typeof item.tempAllowUntil === 'string' ? item.tempAllowUntil : null,
          rememberTokens: Array.isArray(item.rememberTokens) ? item.rememberTokens : [],
          presets: parseIemPresetList(JSON.stringify(item.presets ?? [])),
          failCount: Number(item.failCount) || 0,
          lockedUntil: typeof item.lockedUntil === 'string' ? item.lockedUntil : null,
        }));
    } catch {
      this.users = [];
    }
  }

  count(): number {
    return this.users.length;
  }

  list(): IemPublicUser[] {
    return this.users.map(toPublic).sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  get(userId: string): IemUserRecord | undefined {
    return this.users.find((item) => item.userId === userId);
  }

  require(userId: string): IemUserRecord {
    const user = this.get(userId);
    if (!user) throw new Error('등록되지 않은 사용자입니다');
    return user;
  }

  publicUser(userId: string): IemPublicUser | undefined {
    const user = this.get(userId);
    return user ? toPublic(user) : undefined;
  }

  /** 새로 등록하거나 고칩니다. 새 사용자는 비밀번호가 꼭 있어야 합니다 */
  async save(input: { userId?: string; loginId: string; displayName: string; part: string; password?: string }, now = new Date()): Promise<IemPublicUser> {
    const loginId = input.loginId.trim().toLowerCase();
    if (!isLoginId(loginId)) throw new Error('아이디는 영어 소문자·숫자·점·밑줄 2~24자로 적어 주세요');
    const displayName = input.displayName.trim().replace(/\s+/g, ' ').slice(0, 30);
    if (!displayName) throw new Error('이름을 적어 주세요');
    const clash = this.users.find((item) => item.loginId === loginId && item.userId !== input.userId);
    if (clash) throw new Error('이미 쓰는 아이디입니다');
    if (input.password !== undefined && input.password !== '' && !isUserPassword(input.password)) {
      throw new Error('비밀번호는 4~64자로 적어 주세요');
    }
    let user = input.userId ? this.get(input.userId) : undefined;
    if (!user) {
      if (!input.password) throw new Error('새 사용자는 비밀번호를 정해 주세요');
      user = {
        userId: `u${randomBytes(6).toString('hex')}`,
        loginId,
        displayName,
        part: '',
        passwordHash: await hashPassword(input.password),
        createdAt: now.toISOString(),
        tempAllowUntil: null,
        rememberTokens: [],
        presets: [],
        failCount: 0,
        lockedUntil: null,
      };
      this.users.push(user);
    } else if (input.password) {
      user.passwordHash = await hashPassword(input.password);
      user.rememberTokens = [];
    }
    user.loginId = loginId;
    user.displayName = displayName;
    user.part = input.part.trim().slice(0, 30);
    await this.persist();
    return toPublic(user);
  }

  /** 관리자 비밀번호 재설정. 「로그인 유지」 열쇠도 모두 지웁니다 */
  async resetPassword(userId: string, password: string): Promise<void> {
    if (!isUserPassword(password)) throw new Error('비밀번호는 4~64자로 적어 주세요');
    const user = this.require(userId);
    user.passwordHash = await hashPassword(password);
    user.rememberTokens = [];
    user.failCount = 0;
    user.lockedUntil = null;
    await this.persist();
  }

  async remove(userId: string): Promise<void> {
    this.users = this.users.filter((item) => item.userId !== userId);
    await this.persist();
  }

  /** 아이디·비밀번호 확인. 10번 틀리면 5분 잠급니다 */
  async login(loginId: string, password: string, now = new Date()): Promise<IemUserRecord> {
    const user = this.users.find((item) => item.loginId === loginId.trim().toLowerCase());
    if (!user) throw new Error('아이디나 비밀번호가 틀렸습니다');
    if (user.lockedUntil && Date.parse(user.lockedUntil) > now.getTime()) {
      throw new Error('여러 번 틀려 잠시 잠겼습니다. 5분 뒤 다시 하세요');
    }
    if (!(await verifyPassword(password, user.passwordHash))) {
      user.failCount += 1;
      if (user.failCount >= LOCK_FAILS) {
        user.failCount = 0;
        user.lockedUntil = new Date(now.getTime() + LOCK_MS).toISOString();
      }
      await this.persist();
      throw new Error('아이디나 비밀번호가 틀렸습니다');
    }
    user.failCount = 0;
    user.lockedUntil = null;
    await this.persist();
    return user;
  }

  /** 「이 기기 로그인 유지」 열쇠를 만듭니다. 기기에는 원래 열쇠, 파일에는 해시만 둡니다 */
  async issueRememberToken(userId: string, deviceId: string, now = new Date()): Promise<string> {
    const user = this.require(userId);
    const token = randomBytes(24).toString('hex');
    const at = now.toISOString();
    user.rememberTokens = [
      { tokenHash: hashToken(token), deviceId, createdAt: at, lastUsedAt: at },
      ...user.rememberTokens.filter((item) => item.deviceId !== deviceId),
    ].slice(0, REMEMBER_LIMIT);
    await this.persist();
    return token;
  }

  async loginWithToken(token: string, deviceId: string, now = new Date()): Promise<IemUserRecord | null> {
    if (!/^[0-9a-f]{48}$/.test(token)) return null;
    const hash = hashToken(token);
    for (const user of this.users) {
      const entry = user.rememberTokens.find((item) => item.tokenHash === hash && item.deviceId === deviceId);
      if (!entry) continue;
      entry.lastUsedAt = now.toISOString();
      await this.persist();
      return user;
    }
    return null;
  }

  async forgetToken(userId: string, deviceId: string): Promise<void> {
    const user = this.get(userId);
    if (!user) return;
    user.rememberTokens = user.rememberTokens.filter((item) => item.deviceId !== deviceId);
    await this.persist();
  }

  async setTempAllow(userId: string, until: string | null): Promise<void> {
    this.require(userId).tempAllowUntil = until;
    await this.persist();
  }

  findPreset(userId: string, consoleKey: string, busId: string): IemPersonalPreset | undefined {
    return this.get(userId)?.presets.find((item) => item.consoleKey === consoleKey && item.busId === busId);
  }

  async putPreset(userId: string, preset: IemPersonalPreset): Promise<void> {
    const user = this.require(userId);
    user.presets = [
      preset,
      ...user.presets.filter((item) => !(item.consoleKey === preset.consoleKey && item.busId === preset.busId)),
    ].slice(0, 100);
    await this.persist();
  }

  async removePreset(userId: string, consoleKey: string, busId: string): Promise<void> {
    const user = this.require(userId);
    user.presets = user.presets.filter((item) => !(item.consoleKey === consoleKey && item.busId === busId));
    await this.persist();
  }

  private persist(): Promise<void> {
    const snapshot = `${JSON.stringify({ users: this.users }, null, 2)}\n`;
    this.writing = this.writing
      .then(async () => {
        const file = iemUserStorePath();
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, snapshot, 'utf8');
      })
      .catch(() => undefined);
    return this.writing;
  }
}
