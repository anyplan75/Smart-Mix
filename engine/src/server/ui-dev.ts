/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 화면을 시험할 때 가상 XR16과 화면용 서버를 같이 켭니다.
 */

import { Xr16Adapter } from '../adapters/xr16.js';
import { Stage1Engine } from '../core/stage1-engine.js';
import { UiRuntime } from './ui-runtime.js';
import { UiWsServer, UI_WS_PORT } from './ui-ws.js';

async function main(): Promise<void> {
  const adapter = new Xr16Adapter({ timeoutMs: 2500 });
  const engine = new Stage1Engine({ adapter });
  const runtime = new UiRuntime(engine);
  const server = new UiWsServer({ runtime, host: '0.0.0.0', port: UI_WS_PORT });

  await runtime.startDefault();
  await server.start();
  console.log(`가상 XR16과 화면 서버가 켜졌습니다. ws://127.0.0.1:${UI_WS_PORT}`);

  const shutdown = async () => {
    await server.stop();
    await runtime.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
}

void main().catch((error: unknown) => {
  console.error('화면 서버를 켜지 못했습니다:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
