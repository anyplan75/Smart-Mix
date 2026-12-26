/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 현장 실행 입구입니다.
 * 빌드된 화면을 HTTP 8080에서 보여 주고,
 * 인터컴 9100, 화면 소켓 9101, 조명 소켓 9102를 같이 켭니다.
 * 엔진 하나만 켜면 맥·윈도우·아이패드 브라우저로 들어올 수 있습니다.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Xr16Adapter } from '../adapters/xr16.js';
import { Stage1Engine } from '../core/stage1-engine.js';
import { IntercomWsServer, INTERCOM_WS_PORT } from './intercom-ws.js';
import { loadSession, saveSession, type RuntimeSession } from './session-store.js';
import { UiRuntime, type UiConsoleTarget } from './ui-runtime.js';
import { UiWsServer, UI_WS_PORT } from './ui-ws.js';
import { LIGHT_WS_PORT } from './light-bridge.js';
import { LightSyncRuntime, rolesFromChannels } from '../audio/light-sync-runtime.js';
import { IemHub, IemWsServer } from './iem-ws.js';

import { FIELD_HTTP_PORT } from './lan-host.js';
import { uiDistDir as runtimeUiDistDir } from '../runtime-paths.js';

/** 현장 화면을 보여 주는 HTTP 포트 */
export const STATIC_HTTP_PORT = FIELD_HTTP_PORT;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function uiDistDir(): string {
  return runtimeUiDistDir();
}

function isConsoleTarget(value: string): value is UiConsoleTarget {
  return ['M32', 'X32', 'XR16', 'UI24R', 'UI12', 'SI_PERFORMER', 'MOCK_XR16', 'MOCK_UI24R', 'MOCK_SI_PERFORMER'].includes(value);
}

async function captureSession(runtime: UiRuntime): Promise<RuntimeSession> {
  const state = await runtime.engine.getUiState();
  const target = runtime.engine.getConnectionTarget();
  return {
    target: isConsoleTarget(target) ? target : 'MOCK_XR16',
    host: runtime.engine.getConnectionHost() || '127.0.0.1',
    styleId: runtime.engine.getCurrentStyleId() || 'default',
    channels: Object.values(state.channels).map((channel) => ({
      channelId: channel.channelId,
      role: channel.role,
      recallSafe: Boolean(channel.recallSafe),
    })),
  };
}

/** 저장된 역할과 보호 잠금을 바로 다시 붙입니다 */
function restoreRoles(runtime: UiRuntime, session: RuntimeSession): void {
  for (const channel of session.channels) {
    runtime.engine.assignRole(channel.channelId, channel.role);
    runtime.engine.setRecallSafe(channel.channelId, channel.recallSafe);
  }
}

/** 스타일 페이더는 시간이 걸리므로, 포트를 연 뒤에 다시 적용합니다 */
async function restoreStyle(runtime: UiRuntime, session: RuntimeSession): Promise<void> {
  if (!session.styleId || session.styleId === 'default') return;
  try {
    await runtime.engine.applyStyle(session.styleId, true);
  } catch (error) {
    console.error('저장된 스타일을 다시 적용하지 못했습니다:', error instanceof Error ? error.message : error);
  }
}

async function sendFile(res: ServerResponse, filePath: string): Promise<void> {
  const body = await readFile(filePath);
  const type = MIME[path.extname(filePath)] ?? 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
  res.end(body);
}

/** 없는 주소(/iem-guide, /iem/aux1 등)는 index.html을 돌려 화면이 주소를 보고 페이지를 고릅니다 */
export function startHttp(root: string, port: number, host = '0.0.0.0'): Promise<ReturnType<typeof createServer>> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
        const safe = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
        let filePath = path.join(root, safe === '/' ? 'index.html' : safe);
        if (!filePath.startsWith(root)) {
          res.writeHead(403);
          res.end('forbidden');
          return;
        }
        try {
          const info = await stat(filePath);
          if (info.isDirectory()) filePath = path.join(filePath, 'index.html');
        } catch {
          filePath = path.join(root, 'index.html');
        }
        await sendFile(res, filePath);
      } catch {
        res.writeHead(500);
        res.end('화면 파일을 읽지 못했습니다');
      }
    })();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

async function main(): Promise<void> {
  const dist = uiDistDir();
  try {
    await stat(path.join(dist, 'index.html'));
  } catch {
    throw new Error('화면 빌드 결과 ui/dist가 없습니다. 먼저 pnpm build를 실행하세요');
  }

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
  const engine = new Stage1Engine({
    adapter,
    lightSync: light.asControl(),
  });
  const runtime = new UiRuntime(engine);
  runtimeRef = runtime;
  const saved = await loadSession();

  if (saved) {
    await runtime.connectConsole(saved.target, saved.host);
    restoreRoles(runtime, saved);
    console.log(`마지막 콘솔 ${saved.target} ${saved.host} 와 역할을 복구했습니다.`);
  } else {
    await runtime.startDefault();
  }

  const intercom = new IntercomWsServer({
    engine: runtime.engine,
    host: '0.0.0.0',
    port: INTERCOM_WS_PORT,
  });
  const iem = new IemHub(runtime.engine);
  await iem.start();
  const ui = new UiWsServer({ runtime, light, iem, host: '0.0.0.0', port: UI_WS_PORT });
  const iemWs = new IemWsServer(iem);
  await intercom.start();
  await ui.start();
  // 현장 화면은 소리 장치 목록보다 먼저 엽니다. 장치 조회가 늦어도 화면은 열립니다.
  const http = await startHttp(dist, STATIC_HTTP_PORT);
  iemWs.attachHttp(http);
  await light.start();
  if (saved) {
    void restoreStyle(runtime, saved).then(() => {
      console.log(`저장된 스타일 ${saved.styleId} 을 다시 적용했습니다.`);
    });
  }

  const persist = setInterval(() => {
    void captureSession(runtime)
      .then((session) => saveSession(session))
      .catch(() => undefined);
  }, 1000);

  console.log(`현장 화면 http://127.0.0.1:${STATIC_HTTP_PORT}`);
  console.log(`인터컴 ws://127.0.0.1:${INTERCOM_WS_PORT}`);
  console.log(`화면 소켓 ws://127.0.0.1:${UI_WS_PORT}`);
  console.log(`조명 소켓 ws://127.0.0.1:${LIGHT_WS_PORT}`);
  console.log(`개인 인이어 http://127.0.0.1:${STATIC_HTTP_PORT}/iem/aux1`);
  console.log(`조명 소리 입력 ${light.loop.getDeviceId()}`);

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(persist);
    try {
      await saveSession(await captureSession(runtime));
    } catch {
      // 저장에 실패해도 연결은 정리합니다
    }
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await ui.stop();
    await iemWs.stop();
    await iem.stop();
    await intercom.stop();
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

const startedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (startedDirectly) {
  void main().catch((error: unknown) => {
    console.error('현장 엔진을 켜지 못했습니다:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
