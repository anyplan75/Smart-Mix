/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * Behringer X32 / Midas M32 연결기.
 * OSC UDP 포트 10023을 쓰고, 10초마다 /xremote를 보냅니다.
 */

import { OscConsoleAdapter, type OscAdapterOptions } from './osc-console-adapter.js';

export const X32_OSC_PORT = 10023;

export class X32M32Adapter extends OscConsoleAdapter {
  constructor(
    options: Omit<OscAdapterOptions, 'port' | 'kind'> & {
      port?: number;
      kind?: 'X32' | 'M32';
    } = {},
  ) {
    super({
      ...(options.host !== undefined ? { host: options.host } : {}),
      port: options.port ?? X32_OSC_PORT,
      kind: options.kind ?? 'X32',
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });
  }
}
