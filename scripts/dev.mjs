/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 가상 콘솔 + 중앙 엔진 + 원격 화면을 한 번에 켭니다.
 * macOS와 Windows에서 같이 쓰려고 Node로만 프로세스를 띄웁니다.
 */

import { spawn } from 'node:child_process';

const children = [];

function run(script) {
  const child = spawn('pnpm', ['run', script], {
    stdio: 'inherit',
    shell: true,
  });
  children.push(child);
  child.on('exit', (code, signal) => {
    if (signal) return;
    if (code && code !== 0) {
      shutdown();
      process.exit(code);
    }
  });
  return child;
}

function shutdown() {
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
}

run('dev:engine');
run('dev:ui');

process.on('SIGINT', () => {
  shutdown();
  process.exit(0);
});
process.on('SIGTERM', () => {
  shutdown();
  process.exit(0);
});
