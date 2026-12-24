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
import { LightBridge, LIGHT_WS_PORT } from './light-bridge.js';
import { LightRuleEngine } from '../audio/light-rule-engine.js';
import { LightSyncLoop, channelNumberFromId } from '../audio/light-sync-loop.js';

import { FIELD_HTTP_PORT } from './lan-host.js';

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
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', '..', 'ui', 'dist');
}

function isConsoleTarget(value: string): value is UiConsoleTarget {
  return ['M32', 'X32', 'XR16', 'UI24R', 'UI12', 'MOCK_XR16', 'MOCK_UI24R'].includes(value);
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

function startHttp(root: string, port: number): Promise<ReturnType<typeof createServer>> {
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
    server.listen(port, '0.0.0.0', () => resolve(server));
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
  const lightBridge = new LightBridge({ host: '0.0.0.0', wsPort: LIGHT_WS_PORT });
  const lightRules = new LightRuleEngine();
  const engine = new Stage1Engine({
    adapter,
    lightSync: {
      setEnabled(enabled: boolean) {
        lightBridge.setEnabled(enabled);
        lightRules.setEnabled(enabled);
      },
      isEnabled() {
        return lightBridge.isEnabled() && lightRules.isEnabled();
      },
      setKillSwitch(on: boolean) {
        lightBridge.setKillSwitch(on);
        lightRules.setKillSwitch(on);
      },
    },
  });
  const runtime = new UiRuntime(engine);
  const lightLoop = new LightSyncLoop({
    rules: lightRules,
    bridge: lightBridge,
    readRoles: async () => {
      const state = await runtime.engine.getUiState();
      return Object.values(state.channels)
        .map((channel) => ({
          channel: channelNumberFromId(channel.channelId),
          role: channel.role,
        }))
        .filter((item) => item.channel > 0);
    },
  });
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
  const ui = new UiWsServer({ runtime, host: '0.0.0.0', port: UI_WS_PORT });
  await intercom.start();
  await ui.start();
  await lightBridge.start();
  await lightLoop.start();
  const http = await startHttp(dist, STATIC_HTTP_PORT);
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
  console.log(`조명 소리 입력 ${lightLoop.getDeviceId()}`);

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
    await intercom.stop();
    await lightLoop.stop();
    await lightBridge.stop();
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
