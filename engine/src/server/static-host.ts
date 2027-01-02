/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 현장 실행 입구입니다.
 * 빌드된 화면을 HTTP 43200에서 보여 주고,
 * 인터컴 43220, 화면 소켓 43221, 조명 소켓 43222를 같이 켭니다.
 * 엔진 하나만 켜면 맥·윈도우·아이패드 브라우저로 들어올 수 있습니다.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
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
export function startHttp(
  root: string,
  port: number,
  host = '0.0.0.0',
  stop?: { token: string; onStop: () => void },
): Promise<ReturnType<typeof createServer>> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (stop && req.url === ENGINE_STOP_PATH) {
      handleStopRequest(req, res, stop);
      return;
    }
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

/** 맥 앱이 다음 실행 때 남은 옛 엔진에게 「꺼 달라」고 부탁하는 주소 */
export const ENGINE_STOP_PATH = '/__smartmix/stop';

/**
 * 같은 맥(127.0.0.1)에서, 감시기가 만든 일회용 열쇠를 머리글에 실어 보낸 POST만 받습니다.
 * 머리글이 필요하므로 웹페이지가 몰래 보내는 요청(CORS 사전 확인 실패)은 막힙니다.
 */
function handleStopRequest(req: IncomingMessage, res: ServerResponse, stop: { token: string; onStop: () => void }): void {
  const remote = req.socket.remoteAddress ?? '';
  const local = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  const token = req.headers['x-smart-mix-stop-token'];
  if (req.method !== 'POST' || !local || typeof token !== 'string' || !sameToken(token, stop.token)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  res.writeHead(202, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' });
  res.end('stopping');
  stop.onStop();
}

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return expected.length > 0 && a.length === b.length && timingSafeEqual(a, b);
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
  const stopToken = process.env.SMART_MIX_STOP_TOKEN?.trim() ?? '';
  // 켜는 도중(조명 장치 조회 등)에 온 정지 요청은 기억했다가, 종료 준비가 끝나면 바로 처리합니다
  let stopRequestedEarly = false;
  let onStopRequest: () => void = () => {
    stopRequestedEarly = true;
  };
  const http = await startHttp(
    dist,
    STATIC_HTTP_PORT,
    '0.0.0.0',
    stopToken ? { token: stopToken, onStop: () => onStopRequest() } : undefined,
  );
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
  const shutdown = async (reason: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`엔진 종료(${reason}): 포트 ${ENGINE_PORTS.join('·')}를 닫습니다.`);
    // 어느 단계가 멈춰도 프로세스는 반드시 끝나 포트가 풀리게 합니다
    setTimeout(() => {
      console.error(`엔진 종료가 ${SHUTDOWN_DEADLINE_MS}ms를 넘어 강제로 끝냅니다.`);
      process.exit(0);
    }, SHUTDOWN_DEADLINE_MS);
    clearInterval(persist);
    await stepWithin('세션 저장', 800, async () => saveSession(await captureSession(runtime)));
    // 듣기 포트를 먼저 모두 닫아, 다음 엔진이 바로 같은 포트를 열 수 있게 합니다
    const httpClosed = new Promise<void>((resolve) => http.close(() => resolve()));
    http.closeAllConnections();
    await Promise.all([
      stepWithin('화면 소켓 43221', 600, () => ui.stop()),
      stepWithin('인이어 소켓', 600, () => iemWs.stop()),
      stepWithin('인터컴 43220', 600, () => intercom.stop()),
      stepWithin('조명 43222', 600, () => light.stop()),
    ]);
    await stepWithin('현장 화면 43200', 600, () => httpClosed);
    await stepWithin('HiQnet 연결', 600, () => iem.stop());
    await stepWithin('콘솔 연결', 800, () => runtime.stop());
    console.log('엔진을 정상 종료했습니다.');
    process.exit(0);
  };

  // 감시기 밑에서 돌 때는 감시기부터 끕니다. 엔진만 끄면 감시기가 다시 켭니다
  const requestStop = () => {
    const parent = Number(process.env.SMART_MIX_PARENT_PID);
    if (Number.isInteger(parent) && parent > 1 && process.ppid === parent) {
      try {
        process.kill(parent, 'SIGTERM');
        return;
      } catch {
        // 감시기에 신호를 못 보내면 엔진만이라도 끕니다
      }
    }
    void shutdown('정지 요청');
  };

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      void shutdown(signal);
    });
  }
  watchParent(() => void shutdown('감시기 없음'));
  onStopRequest = requestStop;
  if (stopRequestedEarly) requestStop();
}

/** 엔진이 쓰는 듣기 포트. 끌 때 모두 닫혀야 다음 실행이 충돌하지 않습니다 */
export const ENGINE_PORTS = [STATIC_HTTP_PORT, INTERCOM_WS_PORT, UI_WS_PORT, LIGHT_WS_PORT] as const;
const SHUTDOWN_DEADLINE_MS = 3000;

/** 한 단계가 늦어도 다음 단계로 넘어갑니다. 실패는 기록만 남깁니다 */
async function stepWithin(label: string, ms: number, task: () => Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), ms);
  });
  try {
    const result = await Promise.race([task().then(() => 'done' as const), late]);
    if (result === 'late') console.error(`종료 단계가 늦어 건너뜁니다: ${label}`);
  } catch (error) {
    console.error(`종료 단계 실패: ${label} ${error instanceof Error ? error.message : ''}`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 감시기(watchdog)가 강제로 꺼져 엔진만 남으면 포트를 쥔 채 떠돌게 됩니다.
 * 감시기가 알려 준 부모 번호가 바뀌면(부모가 사라지면) 스스로 끕니다.
 */
function watchParent(onGone: () => void): void {
  const expected = Number(process.env.SMART_MIX_PARENT_PID);
  if (!Number.isInteger(expected) || expected <= 1) return;
  const timer = setInterval(() => {
    if (process.ppid !== expected) {
      clearInterval(timer);
      onGone();
    }
  }, 1000);
  timer.unref();
}

const startedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (startedDirectly) {
  void main().catch((error: unknown) => {
    console.error('현장 엔진을 켜지 못했습니다:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
