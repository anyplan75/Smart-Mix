/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 페이더를 한 번에 점프시키지 않고,
 * 정해진 시간 동안 조금씩 나눠 보냅니다.
 */

import type { BaseConsoleAdapter } from '../adapters/base-adapter.js';
import { sleep } from './units.js';

export const DEFAULT_RAMP_MS = 1500;

export interface RampOptions {
  durationMs?: number;
  steps?: number;
}

/**
 * fromDb에서 toDb까지 부드럽게 움직입니다.
 * 기본 시간은 1500ms입니다.
 */
export async function rampChannelFader(
  adapter: BaseConsoleAdapter,
  channelId: string,
  fromDb: number,
  toDb: number,
  options: RampOptions = {},
): Promise<number[]> {
  const durationMs = options.durationMs ?? DEFAULT_RAMP_MS;
  const steps = Math.max(2, options.steps ?? Math.round(durationMs / 50));
  const sent: number[] = [];
  const started = Date.now();
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const value = fromDb + (toDb - fromDb) * t;
    await adapter.setChannelParam(channelId, 'faderDb', value);
    sent.push(value);
    const elapsed = Date.now() - started;
    const targetElapsed = (durationMs * i) / steps;
    const wait = targetElapsed - elapsed;
    if (wait > 0 && i < steps) {
      await sleep(wait);
    }
  }
  return sent;
}
