/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 현장 엔진을 지켜보다가, 예기치 않게 꺼지면 2초 안에 다시 켭니다.
 * 오류와 재시작 기록은 엔진 기록 폴더의 날짜.log 에 남깁니다.
 * 비밀 값은 기록하지 않습니다.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RESTART_DELAY_MS = 400;

function engineRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..');
}

function logDir(): string {
  const custom = process.env.SMART_MIX_DATA?.trim();
  if (custom) return path.join(custom, 'logs');
  return path.join(engineRoot(), 'logs');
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
      env: process.env,
    });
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

  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    void writeLog('정상 종료를 시작합니다. 콘솔 연결과 포트를 정리합니다.');
    if (!child || child.killed) {
      process.exit(0);
      return;
    }
    child.kill('SIGTERM');
    const timer = setTimeout(() => {
      child?.kill('SIGKILL');
      process.exit(0);
    }, 4000);
    child.once('exit', () => {
      clearTimeout(timer);
      void writeLog('엔진을 안전하게 종료했습니다.');
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await writeLog('현장 감시기를 시작합니다.');
  startEngine();
  const ready = await waitForHttp('http://127.0.0.1:8080/', 15000);
  if (ready && !opened) {
    opened = true;
    openBrowser('http://127.0.0.1:8080/');
    await writeLog('현장 화면 http://127.0.0.1:8080/ 을 열었습니다.');
  } else if (!ready) {
    await writeLog('15초 안에 현장 화면이 열리지 않았습니다.');
  }
}

void main().catch((error: unknown) => {
  void writeLog(`감시기 오류: ${error instanceof Error ? error.message : '알 수 없는 오류'}`);
  process.exitCode = 1;
});
