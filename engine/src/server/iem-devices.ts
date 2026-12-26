/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 개인 인이어에 접속한 연주자 기기를 기억합니다. 값 저장·접속 허용은 사람(개인 로그인) 기준이고, 기기는 참고용입니다.
 * 브라우저는 MAC 주소를 알려 주지 않으므로, 연주자 브라우저에 남긴 기기 ID가 기본 이름표입니다.
 * 같은 내부망이면 엔진이 ARP 표에서 IP의 MAC을 찾아 참고로 적습니다.
 * 비밀번호·접속 열쇠는 이 파일에 넣지 않습니다.
 */

import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { dataDir } from '../runtime-paths.js';

export interface IemDeviceRecord {
  deviceId: string;
  /** 관리자가 붙인 이름. 비어 있으면 화면에서 「이름 없는 기기」 */
  name: string;
  firstSeenAt: string;
  lastSeenAt: string;
  lastIp: string;
  /** ARP 표에서 찾은 MAC. 못 찾으면 null */
  mac: string | null;
  lastBusId: string;
  userAgent: string;
  /** 이 기기로 마지막에 로그인한 인이어 사용자 */
  lastUserId: string;
}

interface IemDeviceFile {
  devices: IemDeviceRecord[];
}

export function iemDeviceStorePath(): string {
  if (process.env.SMART_MIX_IEM_DEVICES_STORE) return process.env.SMART_MIX_IEM_DEVICES_STORE;
  return path.join(dataDir(), 'iem-devices.json');
}

export function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{16,64}$/.test(value);
}

/** `arp -n` 출력에서 MAC을 꺼냅니다. 콜론 두 자리 형식으로 맞춥니다 */
export function parseArpMac(output: string): string | null {
  const match = output.match(/\bat\s+([0-9a-f]{1,2}(?::[0-9a-f]{1,2}){5})\b/i);
  if (!match?.[1]) return null;
  return match[1]
    .split(':')
    .map((part) => part.padStart(2, '0').toLowerCase())
    .join(':');
}

/** 첫 바이트의 둘째 비트가 켜져 있으면 기기가 임의로 만든 주소(비공개 Wi-Fi 주소)입니다 */
export function isRandomizedMac(mac: string): boolean {
  const first = Number.parseInt(mac.slice(0, 2), 16);
  return Number.isFinite(first) && (first & 0x02) === 0x02;
}

export function normalizeClientIp(raw: string | undefined): string {
  if (!raw) return '';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

/** 같은 내부망 IPv4만 찾습니다. 맥 앱 샌드박스 등에서 막히면 null */
export function lookupMacByIp(ip: string): Promise<string | null> {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || ip.startsWith('127.')) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('/usr/sbin/arp', ['-n', ip], { timeout: 1500 }, (error, stdout) => {
      if (error) {
        resolve(null);
        return;
      }
      resolve(parseArpMac(String(stdout)));
    });
  });
}

export class IemDeviceStore {
  private devices: IemDeviceRecord[] = [];
  private loaded = false;
  private writing: Promise<void> = Promise.resolve();

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const parsed = JSON.parse(await readFile(iemDeviceStorePath(), 'utf8')) as IemDeviceFile;
      if (!Array.isArray(parsed?.devices)) return;
      this.devices = parsed.devices
        .filter((item) => isDeviceId(item?.deviceId))
        .map((item) => ({
          deviceId: item.deviceId,
          name: typeof item.name === 'string' ? item.name : '',
          firstSeenAt: String(item.firstSeenAt ?? ''),
          lastSeenAt: String(item.lastSeenAt ?? ''),
          lastIp: String(item.lastIp ?? ''),
          mac: typeof item.mac === 'string' ? item.mac : null,
          lastBusId: String(item.lastBusId ?? ''),
          userAgent: String(item.userAgent ?? ''),
          lastUserId: String(item.lastUserId ?? ''),
        }));
    } catch {
      this.devices = [];
    }
  }

  list(): IemDeviceRecord[] {
    return [...this.devices].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  }

  get(deviceId: string): IemDeviceRecord | undefined {
    return this.devices.find((item) => item.deviceId === deviceId);
  }

  require(deviceId: string): IemDeviceRecord {
    const device = this.get(deviceId);
    if (!device) throw new Error('기억하지 않은 기기입니다');
    return device;
  }

  async touch(
    input: { deviceId: string; ip: string; busId: string; userAgent: string; userId?: string },
    now = new Date(),
  ): Promise<IemDeviceRecord> {
    let device = this.get(input.deviceId);
    const at = now.toISOString();
    if (!device) {
      device = {
        deviceId: input.deviceId,
        name: '',
        firstSeenAt: at,
        lastSeenAt: at,
        lastIp: input.ip,
        mac: null,
        lastBusId: input.busId,
        userAgent: input.userAgent.slice(0, 200),
        lastUserId: '',
      };
      this.devices.push(device);
      this.prune();
    }
    device.lastSeenAt = at;
    device.lastIp = input.ip;
    device.lastBusId = input.busId;
    if (input.userAgent) device.userAgent = input.userAgent.slice(0, 200);
    if (input.userId) device.lastUserId = input.userId;
    await this.persist();
    return device;
  }

  /** 기기가 너무 많이 쌓이면 이름도 값도 없는 오래된 기기부터 지웁니다 */
  private prune(): void {
    const limit = 300;
    if (this.devices.length <= limit) return;
    const removable = this.devices
      .filter((item) => !item.name)
      .sort((a, b) => a.lastSeenAt.localeCompare(b.lastSeenAt));
    const drop = new Set(removable.slice(0, this.devices.length - limit).map((item) => item.deviceId));
    this.devices = this.devices.filter((item) => !drop.has(item.deviceId));
  }

  async setMac(deviceId: string, mac: string | null): Promise<boolean> {
    const device = this.get(deviceId);
    if (!device || !mac || device.mac === mac) return false;
    device.mac = mac;
    await this.persist();
    return true;
  }

  async rename(deviceId: string, name: string): Promise<void> {
    this.require(deviceId).name = name.trim().replace(/\s+/g, ' ').slice(0, 30);
    await this.persist();
  }

  async forget(deviceId: string): Promise<void> {
    this.devices = this.devices.filter((item) => item.deviceId !== deviceId);
    await this.persist();
  }

  private persist(): Promise<void> {
    const snapshot = `${JSON.stringify({ devices: this.devices }, null, 2)}\n`;
    this.writing = this.writing
      .then(async () => {
        const file = iemDeviceStorePath();
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, snapshot, 'utf8');
      })
      .catch(() => undefined);
    return this.writing;
  }
}
