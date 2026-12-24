/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 이 컴퓨터의 내부망 주소를 고릅니다.
 * 아이패드가 같은 와이파이로 들어올 주소를 보여 주기 위해 씁니다.
 * 루프백(127.0.0.1)과 통신사용 공유 주소(100.64로 시작)는 쓰지 않습니다.
 */

import os from 'node:os';

/** 현장 화면 HTTP 포트. static-host와 같은 숫자입니다 */
export const FIELD_HTTP_PORT = 8080;

function isPrivateLan(address: string): boolean {
  if (address.startsWith('192.168.')) return true;
  if (address.startsWith('10.')) return true;
  const parts = address.split('.').map((part) => Number(part));
  return parts[0] === 172 && parts[1] !== undefined && parts[1] >= 16 && parts[1] <= 31;
}

/** 루프백이 아닌 실제 내부망 IPv4를 하나 고릅니다. 없으면 127.0.0.1 */
export function detectLanHost(): string {
  const nets = os.networkInterfaces();
  const found: Array<{ name: string; address: string }> = [];
  for (const [name, addrs] of Object.entries(nets)) {
    for (const item of addrs ?? []) {
      const family = String(item.family);
      if (item.internal || (family !== 'IPv4' && family !== '4')) continue;
      if (!isPrivateLan(item.address)) continue;
      found.push({ name, address: item.address });
    }
  }
  const preferred = found.find((item) => item.name === 'en0') ?? found[0];
  return preferred?.address ?? '127.0.0.1';
}
