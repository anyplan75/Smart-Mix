/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 화면을 시험할 때 가상 XR16과 화면용 서버를 같이 켭니다.
 * 소리-조명 연동과 43222도 같이 켜서, 현장 화면 패널을 바로 시험할 수 있습니다.
 */

import { Xr16Adapter } from '../adapters/xr16.js';
import { Stage1Engine } from '../core/stage1-engine.js';
import { UiRuntime } from './ui-runtime.js';
import { UiWsServer, UI_WS_PORT } from './ui-ws.js';
import { LIGHT_WS_PORT } from './light-bridge.js';
import { LightSyncRuntime, rolesFromChannels } from '../audio/light-sync-runtime.js';
import { IemHub } from './iem-ws.js';

async function main(): Promise<void> {
  const adapter = new Xr16Adapter({ timeoutMs: 2500 });
  let runtimeRef: UiRuntime | null = null;
  const light = new LightSyncRuntime({
    host: '0.0.0.0',
    wsPort: LIGHT_WS_PORT,
    readRoles: async () => {
      if (!runtimeRef) return [];
      const state = await runtimeRef.engine.getUiState();
      return rolesFromChannels(Object.values(state.channels));
    },
    readConsoleKind: async () => {
      if (!runtimeRef) return 'XR16';
      const state = await runtimeRef.engine.getUiState();
      return state.kind;
    },
    readMeters: () => runtimeRef?.engine.readMeters() ?? {},
  });
  const engine = new Stage1Engine({ adapter, lightSync: light.asControl() });
  const runtime = new UiRuntime(engine);
  runtimeRef = runtime;
  await runtime.startDefault();
  const iem = new IemHub(runtime.engine);
  await iem.start();
  const server = new UiWsServer({ runtime, light, iem, host: '0.0.0.0', port: UI_WS_PORT });

  await server.start();
  await light.start();
  console.log(`가상 XR16과 화면 서버가 켜졌습니다. ws://127.0.0.1:${UI_WS_PORT}`);
  console.log(`조명 소켓 ws://127.0.0.1:${LIGHT_WS_PORT}`);

  const shutdown = async () => {
    await server.stop();
    await light.stop();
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
