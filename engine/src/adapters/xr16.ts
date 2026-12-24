/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * Behringer XR16 연결기.
 * OSC UDP 포트 10024를 쓰고, 10초마다 /xremote를 보냅니다.
 */

import { OscConsoleAdapter, type OscAdapterOptions } from './osc-console-adapter.js';

export const XR16_OSC_PORT = 10024;

export class Xr16Adapter extends OscConsoleAdapter {
  constructor(options: Omit<OscAdapterOptions, 'port' | 'kind'> & { port?: number } = {}) {
    super({
      ...(options.host !== undefined ? { host: options.host } : {}),
      port: options.port ?? XR16_OSC_PORT,
      kind: 'XR16',
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });
  }
}
