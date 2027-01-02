/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 이 컴퓨터의 내부망 주소를 고릅니다.
 * 아이패드가 같은 와이파이로 들어올 주소를 보여 주기 위해 씁니다.
 * 루프백(127.0.0.1)과 통신사용 공유 주소(100.x, 테일스케일)는 쓰지 않습니다.
 */

import os from 'node:os';
import { isFieldLanHost } from '@console-ai-hub/shared';

/** 현장 화면 HTTP 포트. static-host와 같은 숫자입니다 */
export const FIELD_HTTP_PORT = 43200;

type NetworkMap = ReturnType<typeof os.networkInterfaces>;

/** 네트워크 목록에서 내부망 IPv4를 하나 고릅니다. en0을 먼저 고르고, 없으면 127.0.0.1 */
export function pickLanHost(nets: NetworkMap): string {
  const found: Array<{ name: string; address: string }> = [];
  for (const [name, addrs] of Object.entries(nets)) {
    for (const item of addrs ?? []) {
      const family = String(item.family);
      if (item.internal || (family !== 'IPv4' && family !== '4')) continue;
      if (!isFieldLanHost(item.address)) continue;
      found.push({ name, address: item.address });
    }
  }
  const preferred = found.find((item) => item.name === 'en0') ?? found[0];
  return preferred?.address ?? '127.0.0.1';
}

/** 루프백이 아닌 실제 내부망 IPv4를 하나 고릅니다. 없으면 127.0.0.1 */
export function detectLanHost(): string {
  return pickLanHost(os.networkInterfaces());
}
