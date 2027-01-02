/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 현장 엔진을 지켜보다가, 예기치 않게 꺼지면 2초 안에 다시 켭니다.
 * 오류와 재시작 기록은 엔진 기록 폴더의 날짜.log 에 남깁니다.
 * 비밀 값은 기록하지 않습니다.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RESTART_DELAY_MS = 400;
const CHILD_STOP_MS = 3500;
/** 맥 앱이 다음 실행 때 이 엔진에게만 정지를 부탁할 수 있는 일회용 열쇠 */
const STOP_TOKEN = randomBytes(24).toString('hex');

/**
 * 맥 앱이 강제 종료되면 감시기에 신호가 오지 않습니다.
 * 앱이 알려 준 번호의 부모가 사라지면 엔진을 끄고 감시기도 끝냅니다.
 */
function watchApp(onGone: () => void): void {
  const expected = Number(process.env.SMART_MIX_APP_PID);
  if (!Number.isInteger(expected) || expected <= 1) return;
  const timer = setInterval(() => {
    if (process.ppid !== expected) {
      clearInterval(timer);
      onGone();
    }
  }, 1000);
  timer.unref();
}

function engineRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..');
}

function logDir(): string {
  const custom = process.env.SMART_MIX_DATA?.trim();
  if (custom) return path.join(custom, 'logs');
  return path.join(engineRoot(), 'logs');
}

/** 맥 앱이 다음 실행 때 남은 옛 엔진을 찾을 수 있게 프로세스 번호를 적어 둡니다 */
function pidFile(): string | null {
  const custom = process.env.SMART_MIX_DATA?.trim();
  return custom ? path.join(custom, 'engine.pid') : null;
}

async function writePidFile(enginePid: number | undefined): Promise<void> {
  const file = pidFile();
  if (!file) return;
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ watchdogPid: process.pid, enginePid: enginePid ?? 0, stopToken: STOP_TOKEN }), 'utf8');
  } catch {
    // 번호 파일을 못 써도 엔진은 켭니다
  }
}

function todayName(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}.log`;
}

async function writeLog(line: string): Promise<void> {
  const stamp = new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
  const text = `[${stamp}] ${line}\n`;
  process.stdout.write(text);
  try {
    await mkdir(logDir(), { recursive: true });
    await appendFile(path.join(logDir(), todayName()), text, 'utf8');
  } catch {
    // 로그 파일을 못 써도 엔진 감시는 계속합니다
  }
}

function openBrowser(url: string): void {
  if (process.env.CONSOLE_HUB_NO_OPEN === '1') return;
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  child.unref();
}

async function waitForHttp(url: string, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch {
      // 아직 안 켜졌으면 잠시 뒤 다시 봅니다
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

async function main(): Promise<void> {
  const hostScript = path.join(engineRoot(), 'dist', 'server', 'static-host.js');
  let child: ChildProcess | null = null;
  let stopping = false;
  let opened = false;

  const startEngine = () => {
    child = spawn(process.execPath, [hostScript], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, SMART_MIX_PARENT_PID: String(process.pid), SMART_MIX_STOP_TOKEN: STOP_TOKEN },
    });
    void writePidFile(child.pid);
    child.stdout?.on('data', (chunk: Buffer) => {
      process.stdout.write(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) void writeLog(`엔진 오류: ${text}`);
    });
    child.on('exit', (code, signal) => {
      child = null;
      if (stopping) return;
      void writeLog(`엔진이 예기치 않게 종료되었습니다. code=${code ?? '없음'} signal=${signal ?? '없음'}`);
      setTimeout(() => {
        if (stopping) return;
        void writeLog('엔진을 다시 시작합니다.');
        startEngine();
      }, RESTART_DELAY_MS);
    });
  };

  const finish = () => {
    const file = pidFile();
    if (file) rmSync(file, { force: true });
    process.exit(0);
  };

  const shutdown = (reason: string) => {
    if (stopping) return;
    stopping = true;
    void writeLog(`정상 종료를 시작합니다(${reason}). 콘솔 연결과 포트를 정리합니다.`);
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      finish();
      return;
    }
    const running = child;
    running.kill('SIGTERM');
    // 엔진은 3초 안에 스스로 끝납니다. 그래도 남으면 강제로 끕니다
    const timer = setTimeout(() => {
      running.kill('SIGKILL');
      finish();
    }, CHILD_STOP_MS);
    running.once('exit', () => {
      clearTimeout(timer);
      void writeLog('엔진을 안전하게 종료했습니다.').finally(finish);
    });
  };

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => shutdown(signal));
  }
  watchApp(() => shutdown('맥 앱 없음'));

  await writeLog('현장 감시기를 시작합니다.');
  startEngine();
  const ready = await waitForHttp('http://127.0.0.1:43200/', 15000);
  if (ready && !opened) {
    opened = true;
    openBrowser('http://127.0.0.1:43200/');
    await writeLog('현장 화면 http://127.0.0.1:43200/ 을 열었습니다.');
  } else if (!ready) {
    await writeLog('15초 안에 현장 화면이 열리지 않았습니다.');
  }
}

void main().catch((error: unknown) => {
  void writeLog(`감시기 오류: ${error instanceof Error ? error.message : '알 수 없는 오류'}`);
  process.exitCode = 1;
});
