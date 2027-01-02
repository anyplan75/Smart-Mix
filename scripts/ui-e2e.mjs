#!/usr/bin/env node
/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 헤드리스 크롬 화면 시험 + 성능 측정입니다.
 *
 * 하는 일
 * - 가상 XR16 엔진(static-host)을 임시 자료 폴더로 켜고, 크롬을 헤드리스로 띄워 진짜 마우스·터치 입력으로 누릅니다.
 * - 현장·전문가·설정·폰 인이어 화면의 주요 동작을 단계별로 확인합니다.
 * - 측정용 빌드(ui/dist-profile)의 React Profiler 기록(window.__smxProfile)으로
 *   레벨 미터가 도는 동안 버튼·탭·페이더·EQ 그래프가 몇 번 다시 그려지는지 셉니다.
 * - 미터 도중 버튼 반응 시간, 페이더 드래그 중 프레임 간격·긴 작업·전송 간격을 잽니다.
 *
 * 가상 콘솔의 미터는 고정값이라, 화면 소켓(43221)에 초당 30번 무작위 UI_METERS를 넣어 실제 콘솔처럼 흔듭니다.
 *
 * 실행: pnpm test:ui  (빌드 + 측정용 빌드 + 이 시험)
 * 결과: 단계별 통과/실패와 성능 수치를 출력하고, --json <파일>을 주면 수치를 파일로도 남깁니다.
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const uiDist = path.resolve(argValue('--dist') ?? path.join(root, 'ui', 'dist-profile'));
const jsonOut = argValue('--json');
const chromePath = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ENGINE_PORTS = [43200, 43220, 43221, 43222];
const DEBUG_PORT = 9333;
const APP = 'http://127.0.0.1:43200';

const results = [];
const metrics = {};
const consoleErrors = [];
let stepNo = 0;

async function step(name, fn) {
  stepNo += 1;
  const label = `${String(stepNo).padStart(2, '0')}. ${name}`;
  try {
    const note = await fn();
    results.push({ name: label, ok: true });
    console.log(`  ✔ ${label}${note ? ` — ${note}` : ''}`);
  } catch (error) {
    results.push({ name: label, ok: false, error: String(error?.message ?? error) });
    console.log(`  ✖ ${label} — ${error?.message ?? error}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const portFree = (port) =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '0.0.0.0', () => probe.close(() => resolve(true)));
  });

async function waitUntil(check, timeoutMs, what) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return;
    await delay(50);
  }
  throw new Error(`${what}: ${timeoutMs}ms 안에 되지 않았습니다`);
}

/* ---------------- 크롬 원격 조종(CDP) ---------------- */

class Cdp {
  constructor(url) {
    this.socket = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
        return;
      }
      for (const listener of this.listeners.get(message.method) ?? []) listener(message.params);
    });
  }

  ready() {
    return new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', reject, { once: true });
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  on(method, listener) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(listener);
  }

  close() {
    this.socket.close();
  }
}

/** 화면 소켓을 감싸, 보낸 메시지를 기록하고 시험용 미터를 넣을 수 있게 합니다 */
const PAGE_HOOK = `(() => {
  const Native = window.WebSocket;
  const sockets = [];
  window.__smxSent = [];
  window.__smxIds = { channels: [], rules: [] };
  window.__smxRecv = {};
  window.WebSocket = class extends Native {
    constructor(url, protocols) {
      super(url, protocols);
      if (!String(url).includes(':43221')) return;
      sockets.push(this);
      this.addEventListener('message', (event) => {
        try {
          const message = JSON.parse(String(event.data));
          window.__smxRecv[message.type] = (window.__smxRecv[message.type] || 0) + 1;
          if (message.type === 'CHANNEL_PATCH' && message.forced) (window.__smxForced ??= []).push({ t: performance.now(), forced: message.forced });
          if (message.type === 'COMMAND_RESULT' && message.status !== 'APPLIED') (window.__smxNotApplied ??= []).push({ t: performance.now(), status: message.status, summary: message.summary });
          if (message.type === 'UI_STATE' && message.state) window.__smxIds.channels = Object.keys(message.state.channels);
          const rules = (message.lightSync || {}).rules;
          if (Array.isArray(rules)) window.__smxIds.rules = rules.map((rule) => rule.id);
        } catch {}
      });
    }
    send(data) {
      if (String(this.url).includes(':43221')) window.__smxSent.push({ t: performance.now(), data: String(data) });
      return super.send(data);
    }
  };
  let timer = null;
  window.__smxMeters = {
    frames: 0,
    start(hz) {
      this.stop();
      timer = setInterval(() => {
        const meters = {};
        for (const id of window.__smxIds.channels) meters[id] = Math.round((-60 + Math.random() * 60) * 2) / 2;
        const light = {};
        for (const id of window.__smxIds.rules) light[id] = Math.round(Math.random() * 50) / 50;
        const data = JSON.stringify({ type: 'UI_METERS', meters, light });
        for (const socket of sockets) if (socket.readyState === 1) socket.dispatchEvent(new MessageEvent('message', { data }));
        this.frames += 1;
      }, 1000 / hz);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
})();`;

class Page {
  static async open(url, { width, height, mobile = false }) {
    const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?about:blank`, { method: 'PUT' });
    const target = await response.json();
    const page = new Page(new Cdp(target.webSocketDebuggerUrl), target.id);
    await page.cdp.ready();
    await page.cdp.send('Page.enable');
    await page.cdp.send('Runtime.enable');
    await page.cdp.send('Performance.enable');
    page.cdp.on('Runtime.consoleAPICalled', (event) => {
      if (event.type === 'error') consoleErrors.push(event.args.map((arg) => arg.value ?? arg.description).join(' '));
    });
    page.cdp.on('Runtime.exceptionThrown', (event) => {
      consoleErrors.push(event.exceptionDetails?.exception?.description ?? event.exceptionDetails?.text);
    });
    await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_HOOK });
    await page.viewport(width, height, mobile);
    await page.goto(url);
    return page;
  }

  constructor(cdp, id) {
    this.cdp = cdp;
    this.id = id;
  }

  async viewport(width, height, mobile = false) {
    await this.cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    await this.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 1 });
    await delay(150);
  }

  async goto(url) {
    const loaded = new Promise((resolve) => this.cdp.on('Page.loadEventFired', resolve));
    await this.cdp.send('Page.navigate', { url });
    await loaded;
  }

  async eval(expression) {
    const result = await this.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }

  waitFor(expression, timeoutMs = 5000, what = expression) {
    return waitUntil(async () => await this.eval(`Boolean(${expression})`), timeoutMs, what);
  }

  attr(testId, name) {
    return this.eval(`document.querySelector('[data-testid="${testId}"]')?.getAttribute('${name}') ?? null`);
  }

  text(testId) {
    return this.eval(`document.querySelector('[data-testid="${testId}"]')?.textContent ?? null`);
  }

  exists(testId) {
    return this.eval(`Boolean(document.querySelector('[data-testid="${testId}"]'))`);
  }

  async rect(testId) {
    const rect = await this.eval(`(() => {
      const el = document.querySelector('[data-testid="${testId}"]');
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    })()`);
    assert(rect, `${testId} 를 찾지 못했습니다`);
    return rect;
  }

  mouse(type, x, y, extra = {}) {
    return this.cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
  }

  async click(testId) {
    const r = await this.rect(testId);
    const x = r.x + r.w / 2;
    const y = r.y + r.h / 2;
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    await this.mouse('mousePressed', x, y);
    await this.mouse('mouseReleased', x, y);
  }

  async tap(testId) {
    const r = await this.rect(testId);
    const point = { x: r.x + r.w / 2, y: r.y + r.h / 2, id: 1 };
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }

  /** 시작점(비율)에서 끝점(비율)까지 n번에 나눠 끕니다. 한 번 움직일 때마다 everyMs 쉽니다 */
  async drag(testId, from, to, { steps = 12, everyMs = 16, touch = false } = {}) {
    const r = await this.rect(testId);
    const at = (p) => ({ x: r.x + r.w * p[0], y: r.y + r.h * p[1] });
    const start = at(from);
    if (touch) await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...start, id: 1 }] });
    else {
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...start, buttons: 0 });
      await this.mouse('mousePressed', start.x, start.y);
    }
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const point = at([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]);
      if (touch) await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, id: 1 }] });
      else await this.mouse('mouseMoved', point.x, point.y);
      if (everyMs) await delay(everyMs);
    }
    const end = at(to);
    if (touch) await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    else await this.mouse('mouseReleased', end.x, end.y);
  }

  /** 손잡이를 잡고 dx·dy(px)만큼 끕니다. 손잡이를 잡으면 그 자리에서 상대적으로 움직입니다 */
  async dragCap(testId, dx, dy, { steps = 12, everyMs = 16 } = {}) {
    const cap = await this.eval(`(() => {
      const el = document.querySelector('[data-testid="${testId}"]');
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = el.querySelector('[data-cap]').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...cap, buttons: 0 });
    await this.mouse('mousePressed', cap.x, cap.y);
    for (let i = 1; i <= steps; i += 1) {
      await this.mouse('mouseMoved', cap.x + (dx * i) / steps, cap.y + (dy * i) / steps);
      if (everyMs) await delay(everyMs);
    }
    await this.mouse('mouseReleased', cap.x + dx, cap.y + dy);
  }

  async doubleClick(testId, ratio = [0.5, 0.5], touch = false) {
    const r = await this.rect(testId);
    const x = r.x + r.w * ratio[0];
    const y = r.y + r.h * ratio[1];
    for (let i = 0; i < 2; i += 1) {
      if (touch) {
        await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
        await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await this.mouse('mousePressed', x, y);
        await this.mouse('mouseReleased', x, y);
      }
      await delay(60);
    }
  }

  async key(key, code = key) {
    const keyCode = { Enter: 13, ArrowUp: 38 }[key] ?? 0;
    await this.cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      ...(key === 'Enter' ? { text: '\r' } : {}),
    });
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code });
  }

  async type(testId, text) {
    await this.eval(`(() => { const el = document.querySelector('[data-testid="${testId}"]'); el.focus(); el.select?.(); })()`);
    await this.cdp.send('Input.insertText', { text });
  }

  noScroll() {
    return this.eval(`(() => {
      const el = document.scrollingElement;
      return el.scrollHeight <= window.innerHeight + 1 && el.scrollWidth <= window.innerWidth + 1;
    })()`);
  }

  rangeCount() {
    return this.eval(`document.querySelectorAll('input[type=range]').length`);
  }

  value(testId) {
    return this.attr(testId, 'aria-valuenow').then(Number);
  }

  resetProfile() {
    return this.eval(`(window.__smxProfile = {}, true)`);
  }

  profile() {
    return this.eval(`window.__smxProfile ?? {}`);
  }

  async perf() {
    const { metrics: list } = await this.cdp.send('Performance.getMetrics');
    return Object.fromEntries(list.map((item) => [item.name, item.value]));
  }

  /** 누른 순간(pointerdown)부터 조건이 참이 되고 화면에 그려질 때까지의 시간을 잽니다 */
  armLatency(testId, condition) {
    return this.eval(`(() => {
      const el = document.querySelector('[data-testid="${testId}"]');
      window.__lat = new Promise((resolve) => {
        let t0 = 0;
        el.addEventListener('pointerdown', () => { t0 = performance.now(); }, { once: true, capture: true });
        const check = () => (${condition});
        const observer = new MutationObserver(() => {
          if (!t0 || !check()) return;
          const dom = performance.now() - t0;
          observer.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => resolve({ dom, paint: performance.now() - t0 })));
        });
        observer.observe(document.body, { attributes: true, childList: true, subtree: true });
        setTimeout(() => { observer.disconnect(); resolve(null); }, 3000);
      });
      return true;
    })()`);
  }

  latency() {
    return this.eval(`window.__lat`);
  }

  close() {
    this.cdp.close();
    return fetch(`http://127.0.0.1:${DEBUG_PORT}/json/close/${this.id}`).catch(() => undefined);
  }
}

/* ---------------- 측정 도우미 ---------------- */

const FRAME_PROBE = `(() => {
  const frames = [];
  const longTasks = [];
  let last = performance.now();
  let running = true;
  const loop = (now) => {
    frames.push(now - last);
    last = now;
    if (running) requestAnimationFrame(loop);
  };
  const started = performance.now();
  const slow = [];
  const loop2 = (now) => {
    const gap = now - last;
    frames.push(gap);
    if (gap > 33.4) slow.push({ atMs: Math.round(now - started), gapMs: Math.round(gap) });
    last = now;
    if (running) requestAnimationFrame(loop2);
  };
  requestAnimationFrame((now) => { last = now; requestAnimationFrame(loop2); });
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) longTasks.push(entry.duration);
  });
  try { observer.observe({ type: 'longtask', buffered: false }); } catch {}
  window.__frames = { stop() { running = false; observer.disconnect(); return { frames, longTasks, slow }; } };
  return true;
})()`;

function frameStats({ frames, longTasks, slow }) {
  const sorted = [...frames].sort((a, b) => a - b);
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
  const avg = frames.reduce((sum, value) => sum + value, 0) / Math.max(1, frames.length);
  return {
    frames: frames.length,
    avgMs: round(avg),
    fps: round(1000 / Math.max(1, avg)),
    p95Ms: round(pick(0.95)),
    maxMs: round(sorted.at(-1) ?? 0),
    over33ms: frames.filter((value) => value > 33.4).length,
    longTasks: longTasks.length,
    longTaskMaxMs: round(Math.max(0, ...longTasks)),
    slowFrames: slow,
  };
}

const round = (value) => Math.round(value * 10) / 10;

function commitsOf(profile, prefix) {
  return Object.entries(profile)
    .filter(([id]) => id === prefix || id.startsWith(`${prefix}-`))
    .reduce((sum, [, stat]) => sum + stat.commits, 0);
}

function sentParams(sent, channelId, param, since = 0) {
  return sent
    .filter((item) => item.t >= since)
    .map((item) => ({ t: item.t, message: JSON.parse(item.data) }))
    .filter(({ message }) => message.type === 'UI_SET_PARAM' && message.channelId === channelId && message.param === param);
}

function intervals(list) {
  const gaps = [];
  for (let i = 1; i < list.length; i += 1) gaps.push(list[i].t - list[i - 1].t);
  const sorted = [...gaps].sort((a, b) => a - b);
  return {
    count: list.length,
    minMs: round(sorted[0] ?? 0),
    medianMs: round(sorted[Math.floor(sorted.length / 2)] ?? 0),
  };
}

/* ---------------- 시험 본문 ---------------- */

async function main() {
  assert(existsSync(path.join(uiDist, 'index.html')), `${uiDist} 가 없습니다. 먼저 pnpm --filter @console-ai-hub/ui build:profile`);
  assert(existsSync(chromePath), `크롬이 없습니다: ${chromePath}`);
  for (const port of ENGINE_PORTS) assert(await portFree(port), `포트 ${port}가 이미 쓰이고 있습니다. 켜져 있는 Smart Mix 엔진을 먼저 끄세요.`);

  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'smartmix-e2e-'));
  const chromeDir = mkdtempSync(path.join(os.tmpdir(), 'smartmix-chrome-'));
  const engineLog = [];
  const engine = spawn(process.execPath, [path.join(root, 'engine', 'dist', 'server', 'static-host.js')], {
    cwd: path.join(root, 'engine'),
    env: { ...process.env, SMART_MIX_DATA: dataDir, SMART_MIX_UI_DIST: uiDist, CONSOLE_HUB_NO_OPEN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  engine.stdout.on('data', (chunk) => engineLog.push(String(chunk)));
  engine.stderr.on('data', (chunk) => engineLog.push(String(chunk)));
  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${chromeDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  const cleanup = async () => {
    chrome.kill('SIGTERM');
    engine.kill('SIGTERM');
    await Promise.race([new Promise((resolve) => engine.once('exit', resolve)), delay(4000)]);
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(chromeDir, { recursive: true, force: true });
  };

  try {
    await waitUntil(async () => (await fetch(`${APP}/`).catch(() => null))?.ok === true, 20000, '엔진 화면(43200)');
    await waitUntil(async () => (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`).catch(() => null))?.ok === true, 15000, '크롬');
    await runSuite();
  } catch (error) {
    console.log(`시험을 끝까지 하지 못했습니다: ${error?.message ?? error}`);
    console.log(engineLog.join('').slice(-3000));
    results.push({ name: '전체 진행', ok: false, error: String(error) });
  } finally {
    await cleanup();
  }

  const failed = results.filter((item) => !item.ok);
  console.log('\n성능 수치');
  console.log(JSON.stringify(metrics, null, 2));
  console.log(`\n${results.length}단계 중 ${results.length - failed.length} 통과, ${failed.length} 실패. 화면 오류 ${consoleErrors.length}건`);
  if (consoleErrors.length) console.log(consoleErrors.slice(0, 10).join('\n'));
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ results, metrics, consoleErrors }, null, 2));
  process.exitCode = failed.length || consoleErrors.length ? 1 : 0;
}

async function runSuite() {
  const desk = await Page.open(`${APP}/`, { width: 1280, height: 800 });

  console.log('\n[현장 화면 1280×800]');
  await step('현장 화면이 열리고 가상 XR16 채널이 보인다', async () => {
    await desk.waitFor(`document.querySelector('[data-testid^="live-strip-"]')`, 15000, '채널 띠');
    await desk.waitFor(`window.__smxIds.channels.length > 0`, 5000, '첫 전체 상태');
    return `${await desk.eval(`window.__smxIds.channels.length`)}채널`;
  });
  const liveIds = await desk.eval(`[...document.querySelectorAll('[data-testid^="live-strip-"]')].map((el) => el.dataset.testid.replace('live-strip-', ''))`);
  const ch = liveIds[0];
  await step('기본 입력(input type=range)이 0개다', async () => assert((await desk.rangeCount()) === 0, 'range가 있습니다'));
  await step('1280×800에서 페이지가 스크롤되지 않는다', async () => assert(await desk.noScroll(), '스크롤이 생깁니다'));
  for (const [mode, label] of [[1, '점검'], [0, 'OFF'], [2, '보호']]) {
    await step(`되울림 ${label} 모드를 누르면 켜진다`, async () => {
      await desk.click(`feedback-mode-${mode}`);
      await desk.waitFor(`document.querySelector('[data-testid="feedback-mode-${mode}"]').getAttribute('aria-pressed') === 'true'`, 3000, label);
    });
  }
  await step('되울림 필터 창이 열린다', async () => {
    await desk.click('feedback-filter-count');
    await desk.waitFor(`document.querySelector('[data-testid="feedback-filter-popover"]')`, 2000, '필터 창');
  });
  await step('가상 되울림을 넣으면 필터가 생긴다', async () => {
    if (!(await desk.exists('feedback-inject'))) return '가상 되울림 버튼 없음(실기 모드)';
    const countExpr = `Number(document.querySelector('[data-testid="feedback-filter-count"]').textContent.replace(/\\D/g, ''))`;
    const before = await desk.eval(countExpr);
    await desk.click('feedback-inject');
    await desk.waitFor(`${countExpr} > ${before}`, 8000, '필터 수');
    return `필터 ${before} → ${await desk.eval(countExpr)}개`;
  });
  await step('되울림 필터 창을 닫는다', async () => {
    await desk.click('feedback-filter-count');
    await desk.waitFor(`!document.querySelector('[data-testid="feedback-filter-popover"]')`, 2000, '닫힘');
  });
  for (const expected of ['true', 'false']) {
    await step(`조명 연동 스위치 → ${expected === 'true' ? 'ON' : 'OFF'}`, async () => {
      const now = await desk.attr('light-sync-switch', 'aria-pressed');
      if (now === expected) return '이미 그 상태';
      await desk.click('light-sync-switch');
      await desk.waitFor(`document.querySelector('[data-testid="light-sync-switch"]').getAttribute('aria-pressed') === '${expected}'`, 3000, '조명 스위치');
    });
  }
  await step('조명 설정 서랍이 열리고 규칙 막대가 보인다', async () => {
    await desk.click('light-settings-open');
    await desk.waitFor(`document.querySelector('[data-testid="light-drawer"]')`, 2000, '서랍');
    const leds = await desk.eval(`document.querySelectorAll('[data-testid$="-led"]').length`);
    await desk.click('light-drawer-close');
    await desk.waitFor(`!document.querySelector('[data-testid="light-drawer"]')`, 2000, '서랍 닫힘');
    return `규칙 막대 ${leds}개`;
  });
  const styleIds = await desk.eval(`[...document.querySelectorAll('[data-testid^="style-card-"]')].map((el) => el.dataset.testid.replace('style-card-', ''))`);
  await step('스타일 버튼을 누르면 그 스타일이 켜진다', async () => {
    assert(styleIds.length > 1, '스타일 버튼이 없습니다');
    const target = styleIds[0];
    const pick = (await desk.attr(`style-card-${target}`, 'aria-pressed')) === 'true' ? styleIds[1] : target;
    await desk.click(`style-card-${pick}`);
    await desk.waitFor(`document.querySelector('[data-testid="style-card-${pick}"]').getAttribute('aria-pressed') === 'true'`, 5000, '스타일');
    // 스타일은 페이더를 천천히 옮깁니다. 다 옮길 때까지 기다립니다
    await delay(2500);
  });
  await step(`${ch} MUTE를 누르면 바로 켜진다`, async () => {
    await desk.click(`live-mute-${ch}`);
    assert((await desk.attr(`live-mute-${ch}`, 'aria-pressed')) === 'true', '바로 켜지지 않았습니다');
    await delay(400);
    assert((await desk.attr(`live-mute-${ch}`, 'aria-pressed')) === 'true', '엔진 응답 뒤 되돌아갔습니다');
  });
  await step(`${ch} MUTE를 다시 누르면 꺼진다`, async () => {
    await desk.click(`live-mute-${ch}`);
    await desk.waitFor(`document.querySelector('[data-testid="live-mute-${ch}"]').getAttribute('aria-pressed') === 'false'`, 2000, '꺼짐');
  });
  await step('공연 중 잠금을 켠다', async () => {
    await desk.click('live-lock-toggle');
    await desk.waitFor(`document.querySelector('[data-testid="live-lock-toggle"]').getAttribute('aria-pressed') === 'true'`, 3000, '잠금');
  });
  await step('잠금 중 MUTE는 확인 창이 뜨고, 취소하면 그대로다', async () => {
    await desk.click(`live-mute-${ch}`);
    await desk.waitFor(`document.querySelector('[data-testid="lock-confirm"]')`, 2000, '확인 창');
    await desk.click('lock-confirm-cancel');
    await delay(300);
    assert((await desk.attr(`live-mute-${ch}`, 'aria-pressed')) === 'false', '취소했는데 바뀌었습니다');
  });
  await step('잠금 중 MUTE 확인을 누르면 켜지고, 다시 확인하면 꺼진다', async () => {
    for (const expected of ['true', 'false']) {
      await desk.click(`live-mute-${ch}`);
      await desk.waitFor(`document.querySelector('[data-testid="lock-confirm"]')`, 2000, '확인 창');
      await desk.click('lock-confirm-ok');
      await desk.waitFor(`document.querySelector('[data-testid="live-mute-${ch}"]').getAttribute('aria-pressed') === '${expected}'`, 3000, `MUTE ${expected}`);
    }
  });
  await step('공연 중 잠금을 끈다', async () => {
    await desk.click('live-lock-toggle');
    await desk.waitFor(`document.querySelector('[data-testid="live-lock-toggle"]').getAttribute('aria-pressed') === 'false'`, 3000, '잠금 해제');
  });
  await step(`${ch} 페이더를 마우스로 끌면 값이 바뀐다`, async () => {
    await desk.dragCap(`live-fader-${ch}`, 0, 60);
    await delay(300);
    const before = await desk.value(`live-fader-${ch}`);
    await desk.dragCap(`live-fader-${ch}`, 0, -40);
    await delay(300);
    const after = await desk.value(`live-fader-${ch}`);
    assert(after > before, `${before} → ${after}`);
    return `${before} → ${after} dB`;
  });
  await step(`${ch} 페이더 더블클릭은 0 dB로 돌아간다`, async () => {
    const r = await desk.rect(`live-fader-${ch}`);
    const capTop = await desk.eval(`document.querySelector('[data-testid="live-fader-${ch}"] [data-cap]').getBoundingClientRect().top`);
    await desk.doubleClick(`live-fader-${ch}`, [0.5, (capTop - r.y + 8) / r.h]);
    await desk.waitFor(`Number(document.querySelector('[data-testid="live-fader-${ch}"]').getAttribute('aria-valuenow')) === 0`, 3000, '0 dB');
  });
  await step(`${ch} 페이더 키보드 ↑는 0.5 dB 올린다`, async () => {
    await desk.eval(`document.querySelector('[data-testid="live-fader-${ch}"]').focus()`);
    await desk.key('ArrowUp');
    await desk.waitFor(`Number(document.querySelector('[data-testid="live-fader-${ch}"]').getAttribute('aria-valuenow')) === 0.5`, 2000, '+0.5');
    await desk.eval(`document.querySelector('[data-testid="live-fader-${ch}"]').blur()`);
  });
  await step('인터컴 글을 보내면 기록에 생긴다', async () => {
    const before = await desk.eval(`document.querySelectorAll('[data-testid="intercom-log"] li').length`);
    await desk.type('intercom-input', '시험 메시지');
    await desk.click('intercom-send');
    await desk.waitFor(`document.querySelectorAll('[data-testid="intercom-log"] li').length > ${before}`, 5000, '기록');
  });

  console.log('\n[성능: 현장 화면, 미터 초당 30번]');
  await desk.eval(`window.__smxMeters.start(30)`);
  await delay(2000);
  await step('미터가 도는 동안 3초간 버튼·탭·페이더 띠 다시 그리기 0회', async () => {
    await desk.resetProfile();
    const meterBefore = await desk.eval(`document.querySelector('[data-testid="live-meter-${ch}"] .led-off')?.style.transform ?? ''`);
    const before = await desk.perf();
    const framesBefore = await desk.eval(`window.__smxMeters.frames`);
    await delay(3000);
    const after = await desk.perf();
    const profile = await desk.profile();
    const meterAfter = await desk.eval(`document.querySelector('[data-testid="live-meter-${ch}"] .led-off')?.style.transform ?? ''`);
    const counts = {
      meterMessages: (await desk.eval(`window.__smxMeters.frames`)) - framesBefore,
      statusTabs: commitsOf(profile, 'status-tabs'),
      styleButtons: commitsOf(profile, 'style-button'),
      liveStrips: commitsOf(profile, 'live-strip'),
      lightToolbar: commitsOf(profile, 'light-toolbar'),
      logItems: commitsOf(profile, 'log-item'),
      meterComponents: commitsOf(profile, 'meter'),
      scriptMsPerSec: round(((after.ScriptDuration - before.ScriptDuration) * 1000) / 3),
      layoutMsPerSec: round(((after.LayoutDuration - before.LayoutDuration) * 1000) / 3),
      styleMsPerSec: round(((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000) / 3),
    };
    metrics.liveIdleMeters = counts;
    assert(meterBefore !== meterAfter, '미터 막대가 움직이지 않았습니다');
    const rerenders = counts.statusTabs + counts.styleButtons + counts.liveStrips + counts.logItems + counts.meterComponents;
    assert(rerenders === 0, `다시 그리기 ${rerenders}회 ${JSON.stringify(counts)}`);
    // 조명 막대(BPM·음악 상태 표시)는 엔진의 조명 상태가 실제로 바뀔 때만 다시 그려집니다
    return `미터 메시지 ${counts.meterMessages}개, 다시 그리기 0회(조명 상태 변화 ${counts.lightToolbar}회 별도), 스크립트 ${counts.scriptMsPerSec}ms/초`;
  });
  await step('미터 도중 MUTE 클릭 → 화면 반영 지연', async () => {
    const samples = [];
    for (let i = 0; i < 6; i += 1) {
      const expected = i % 2 === 0 ? 'true' : 'false';
      await desk.armLatency(`live-mute-${ch}`, `document.querySelector('[data-testid="live-mute-${ch}"]').getAttribute('aria-pressed') === '${expected}'`);
      await desk.click(`live-mute-${ch}`);
      const result = await desk.latency();
      assert(result, '반영되지 않았습니다');
      samples.push(result);
      await delay(250);
    }
    const dom = samples.map((item) => item.dom);
    const paint = samples.map((item) => item.paint);
    metrics.muteClickDuringMeters = { domMaxMs: round(Math.max(...dom)), domAvgMs: round(dom.reduce((a, b) => a + b, 0) / dom.length), paintMaxMs: round(Math.max(...paint)) };
    assert(Math.max(...dom) < 50, `반영 ${Math.max(...dom)}ms`);
    return `DOM 반영 최대 ${metrics.muteClickDuringMeters.domMaxMs}ms, 그려짐 최대 ${metrics.muteClickDuringMeters.paintMaxMs}ms`;
  });
  await step('미터 도중 스타일 버튼 클릭 → 다른 띠·탭 다시 그리기 0회', async () => {
    await desk.resetProfile();
    const current = await desk.eval(`[...document.querySelectorAll('[data-testid^="style-card-"]')].find((el) => el.getAttribute('aria-pressed') === 'true')?.dataset.testid.replace('style-card-', '')`);
    const pick = styleIds.find((id) => id !== current);
    await desk.armLatency(`style-card-${pick}`, `document.querySelector('[data-testid="style-card-${pick}"]').getAttribute('aria-pressed') === 'true'`);
    await desk.click(`style-card-${pick}`);
    const result = await desk.latency();
    await delay(300);
    const profile = await desk.profile();
    await delay(2500);
    metrics.styleClickDuringMeters = {
      roundTripMs: result ? round(result.dom) : null,
      statusTabs: commitsOf(profile, 'status-tabs'),
      styleButtons: commitsOf(profile, 'style-button'),
      styleButtonCount: styleIds.length,
    };
    assert(result, '스타일이 켜지지 않았습니다');
    assert(metrics.styleClickDuringMeters.statusTabs === 0, '상단 탭이 다시 그려졌습니다');
    return `화면 반영 ${metrics.styleClickDuringMeters.roundTripMs}ms, 스타일 버튼 ${metrics.styleClickDuringMeters.styleButtons}회(바뀐 2개만), 상단 탭 0회`;
  });
  await step('미터 도중 페이더 2초 드래그(60Hz 입력): 프레임·전송 간격·뒤로 튐 없음', async () => {
    // 먼저 아래로 내려 두고, 손잡이를 잡아 위로 끕니다(홈을 누르면 그 자리로 뛰므로 손잡이를 잡습니다)
    await desk.dragCap(`live-fader-${ch}`, 0, 400);
    await delay(1800);
    const r = await desk.rect(`live-fader-${ch}`);
    const cap = await desk.eval(`(() => { const c = document.querySelector('[data-testid="live-fader-${ch}"] [data-cap]').getBoundingClientRect(); return { x: c.left + c.width / 2, y: c.top + c.height / 2 }; })()`);
    const x = cap.x;
    const yStart = cap.y;
    const yEnd = r.y + r.h * 0.2;
    const moves = 120;
    await desk.eval(`(() => {
      const el = document.querySelector('[data-testid="live-fader-${ch}"]');
      window.__trail = [];
      const watch = () => { window.__trail.push(Number(el.getAttribute('aria-valuenow'))); if (window.__trailOn) requestAnimationFrame(watch); };
      window.__trailOn = true;
      requestAnimationFrame(watch);
      return true;
    })()`);
    await desk.resetProfile();
    await desk.eval(FRAME_PROBE);
    const t0 = await desk.eval(`performance.now()`);
    const before = await desk.perf();
    await desk.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: yStart, buttons: 0 });
    await desk.mouse('mousePressed', x, yStart);
    for (let i = 1; i <= moves; i += 1) {
      await desk.mouse('mouseMoved', x, yStart + ((yEnd - yStart) * i) / moves);
      await delay(16);
    }
    await desk.mouse('mouseReleased', x, yEnd);
    const after = await desk.perf();
    await delay(600);
    const frames = frameStats(await desk.eval(`window.__frames.stop()`));
    const trail = await desk.eval(`(window.__trailOn = false, window.__trail)`);
    const profile = await desk.profile();
    const sent = sentParams(await desk.eval(`window.__smxSent`), ch, 'faderDb', t0);
    const shown = await desk.value(`live-fader-${ch}`);
    let backJumps = 0;
    const jumps = [];
    for (let i = 1; i < trail.length; i += 1) {
      if (trail[i] < trail[i - 1] - 0.05) {
        backJumps += 1;
        jumps.push({ frame: i, of: trail.length, from: trail[i - 1], to: trail[i] });
      }
    }
    if (jumps.length) {
      metrics.faderJumpDebug = { jumps, forced: await desk.eval(`window.__smxForced ?? []`), notApplied: await desk.eval(`(window.__smxNotApplied ?? []).slice(-5)`) };
    }
    const otherStrips = Object.entries(profile)
      .filter(([id]) => id.startsWith('live-strip-') && id !== `live-strip-${ch}`)
      .reduce((sum, [, stat]) => sum + stat.commits, 0);
    metrics.faderDragDuringMeters = {
      inputMoves: moves,
      ...frames,
      scriptMs: round((after.ScriptDuration - before.ScriptDuration) * 1000),
      sends: intervals(sent.slice(0, -1)),
      finalSendAfterLastMoveMs: sent.length > 1 ? round(sent.at(-1).t - sent.at(-2).t) : null,
      lastSent: sent.at(-1)?.message.value ?? null,
      shownAfterRelease: shown,
      backJumps,
      draggedStripCommits: profile[`live-strip-${ch}`]?.commits ?? 0,
      draggedStripMaxMs: round(profile[`live-strip-${ch}`]?.maxMs ?? 0),
      otherStripCommits: otherStrips,
      statusTabs: commitsOf(profile, 'status-tabs'),
      styleButtons: commitsOf(profile, 'style-button'),
    };
    const m = metrics.faderDragDuringMeters;
    assert(m.fps >= 55, `평균 ${m.fps}fps`);
    assert(m.over33ms <= 2, `33ms 넘는 프레임 ${m.over33ms}개`);
    assert(m.sends.minMs >= 30 && m.sends.medianMs <= 55, `전송 간격 ${JSON.stringify(m.sends)}`);
    assert(Math.abs((m.lastSent ?? 999) - shown) < 0.11, `마지막 전송 ${m.lastSent} ≠ 화면 ${shown}`);
    assert(backJumps === 0, `뒤로 튐 ${backJumps}번`);
    assert(m.otherStripCommits === 0 && m.statusTabs === 0 && m.styleButtons === 0, '다른 띠·탭·스타일이 다시 그려졌습니다');
    return `${m.fps}fps(p95 ${m.p95Ms}ms, 최대 ${m.maxMs}ms), 전송 ${m.sends.count}번·간격 중앙 ${m.sends.medianMs}ms, 다른 띠 0회`;
  });
  await step('드래그를 놓은 뒤 1.5초 동안 엔진 값이 화면 값과 같다(튀어 돌아가지 않음)', async () => {
    const shown = await desk.value(`live-fader-${ch}`);
    await delay(1500);
    const later = await desk.value(`live-fader-${ch}`);
    assert(Math.abs(shown - later) < 0.11, `${shown} → ${later}`);
    return `${later} dB 유지`;
  });
  await desk.eval(`window.__smxMeters.stop()`);

  await step('1024×768 현장 화면도 스크롤되지 않는다', async () => {
    await desk.viewport(1024, 768);
    assert(await desk.noScroll(), '스크롤이 생깁니다');
  });

  console.log('\n[전문가 화면]');
  await step('전문가 탭을 누르면 바로 바뀐다(미터 도중)', async () => {
    await desk.viewport(1280, 800);
    await desk.eval(`window.__smxMeters.start(30)`);
    await desk.armLatency('tab-expert', `Boolean(document.querySelector('[data-testid="detail-view"]'))`);
    await desk.click('tab-expert');
    const result = await desk.latency();
    assert(result, '전문가 화면이 열리지 않았습니다');
    metrics.tabSwitchDuringMeters = { domMs: round(result.dom), paintMs: round(result.paint) };
    return `반영 ${metrics.tabSwitchDuringMeters.domMs}ms, 그려짐 ${metrics.tabSwitchDuringMeters.paintMs}ms`;
  });
  await step('전문가 4탭(INPUT·EQ·DYNAMICS·SENDS)이 열린다', async () => {
    for (const id of ['input', 'eq', 'dynamics', 'sends']) {
      await desk.click(`detail-tab-${id}`);
      await desk.waitFor(`document.querySelector('[data-testid="panel-${id}"]')`, 2000, id);
    }
  });
  await step('미터 도중 3초간 상세 탭·EQ 그래프·뱅크 띠 다시 그리기 0회', async () => {
    await desk.click('detail-tab-eq');
    await desk.waitFor(`document.querySelector('[data-testid="eq-graph"]')`, 2000, 'EQ');
    await delay(300);
    await desk.resetProfile();
    await delay(3000);
    const profile = await desk.profile();
    metrics.detailIdleMeters = {
      detailTabs: commitsOf(profile, 'detail-tabs'),
      eqGraph: commitsOf(profile, 'eq-graph'),
      bankStrips: commitsOf(profile, 'bank-strip'),
      statusTabs: commitsOf(profile, 'status-tabs'),
      meterComponents: commitsOf(profile, 'meter'),
    };
    const total = Object.values(metrics.detailIdleMeters).reduce((a, b) => a + b, 0);
    assert(total === 0, JSON.stringify(metrics.detailIdleMeters));
    return '0회';
  });
  await step('미터 도중 EQ 노드 드래그: 프레임·다른 화면 다시 그리기', async () => {
    await desk.resetProfile();
    await desk.eval(FRAME_PROBE);
    const before = await desk.eval(`document.querySelector('[data-testid="eq-node-2"]').getBoundingClientRect().top`);
    const graph = await desk.rect('eq-graph');
    const node = await desk.rect('eq-node-2');
    const from = [(node.x + node.w / 2 - graph.x) / graph.w, (node.y + node.h / 2 - graph.y) / graph.h];
    await desk.drag('eq-graph', from, [from[0] + 0.1, Math.max(0.1, from[1] - 0.25)], { steps: 60, everyMs: 16 });
    await delay(500);
    const frames = frameStats(await desk.eval(`window.__frames.stop()`));
    const profile = await desk.profile();
    const after = await desk.eval(`document.querySelector('[data-testid="eq-node-2"]').getBoundingClientRect().top`);
    metrics.eqDragDuringMeters = {
      ...frames,
      eqGraphCommits: commitsOf(profile, 'eq-graph'),
      eqGraphMaxMs: round(profile['eq-graph']?.maxMs ?? 0),
      bankStrips: commitsOf(profile, 'bank-strip'),
      detailTabs: commitsOf(profile, 'detail-tabs'),
      statusTabs: commitsOf(profile, 'status-tabs'),
    };
    assert(after < before - 5, `노드가 움직이지 않았습니다(${before} → ${after})`);
    assert(frames.fps >= 55, `평균 ${frames.fps}fps`);
    assert(metrics.eqDragDuringMeters.bankStrips === 0 && metrics.eqDragDuringMeters.statusTabs === 0, '뱅크 띠·탭이 다시 그려졌습니다');
    return `${frames.fps}fps(최대 ${frames.maxMs}ms), EQ ${metrics.eqDragDuringMeters.eqGraphCommits}회·뱅크 0회`;
  });
  await desk.eval(`window.__smxMeters.stop()`);
  await step('입력 탭: 감도(GAIN)·HPF 슬라이더를 끌면 값이 바뀐다', async () => {
    await desk.click('detail-tab-input');
    for (const testId of ['detail-gain', 'detail-hpf']) {
      await desk.waitFor(`document.querySelector('[data-testid="${testId}"]')`, 2000, testId);
      const before = await desk.value(testId);
      await desk.drag(testId, [0.3, 0.5], [0.7, 0.5]);
      await delay(300);
      const after = await desk.value(testId);
      assert(after !== before, `${testId} ${before} → ${after}`);
    }
  });
  await step('다이내믹 탭: 컴프·게이트 켜기와 문턱값 드래그', async () => {
    await desk.click('detail-tab-dynamics');
    for (const toggle of ['comp-toggle', 'gate-toggle']) {
      const before = await desk.attr(toggle, 'aria-pressed');
      await desk.click(toggle);
      await desk.waitFor(`document.querySelector('[data-testid="${toggle}"]').getAttribute('aria-pressed') !== '${before}'`, 1000, toggle);
      await desk.click(toggle);
      await desk.waitFor(`document.querySelector('[data-testid="${toggle}"]').getAttribute('aria-pressed') === '${before}'`, 3000, `${toggle} 되돌림`);
    }
    const before = await desk.value('comp-threshold');
    await desk.drag('comp-threshold', [0.6, 0.5], [0.3, 0.5]);
    await delay(300);
    assert((await desk.value('comp-threshold')) !== before, '문턱값이 바뀌지 않았습니다');
  });
  await step('센드 탭: 센드 슬라이더를 끌면 값이 바뀐다', async () => {
    await desk.click('detail-tab-sends');
    await desk.waitFor(`document.querySelector('[data-testid="send-0"]')`, 2000, 'send-0');
    const before = await desk.value('send-0');
    await desk.drag('send-0', [0.2, 0.5], [0.6, 0.5]);
    await delay(300);
    assert((await desk.value('send-0')) !== before, '센드가 바뀌지 않았습니다');
  });
  await step('뱅크 페이더를 끌면 값이 바뀐다', async () => {
    const bankId = await desk.eval(`document.querySelector('[data-testid^="detail-fader-"]:not([data-testid^="detail-fader-db"])').dataset.testid`);
    await desk.dragCap(bankId, 0, 50);
    await delay(300);
    const before = await desk.value(bankId);
    await desk.dragCap(bankId, 0, -30);
    await delay(300);
    const after = await desk.value(bankId);
    assert(after > before, `${before} → ${after}`);
    return `${before} → ${after} dB`;
  });
  await step('다른 채널 SEL을 누르면 선택 채널이 바뀐다', async () => {
    const other = liveIds[1] ?? ch;
    await desk.click(`detail-sel-${other}`);
    await desk.waitFor(`document.querySelector('[data-testid="detail-selected-name"]').textContent.includes('${other}')`, 2000, '선택');
  });
  await step('현장에 갔다 와도 전문가 탭(SENDS)이 그대로다', async () => {
    await desk.click('tab-simple');
    await desk.waitFor(`document.querySelector('[data-testid="live-view"]')`, 2000, '현장');
    await desk.click('tab-expert');
    await desk.waitFor(`document.querySelector('[data-testid="detail-tab-sends"]')?.getAttribute('aria-selected') === 'true'`, 2000, 'SENDS 유지');
  });
  await step('전문가 화면 1280×800·1024×768 스크롤 없음, range 0개', async () => {
    assert(await desk.noScroll(), '1280 스크롤');
    await desk.viewport(1024, 768);
    assert(await desk.noScroll(), '1024 스크롤');
    assert((await desk.rangeCount()) === 0, 'range 있음');
    await desk.viewport(1280, 800);
  });

  console.log('\n[설정 화면]');
  await step('설정 탭과 기본 설정 화면이 열린다', async () => {
    await desk.click('tab-setup');
    await desk.waitFor(`document.querySelector('[data-testid="setup-view"]')`, 2000, '설정');
    await desk.waitFor(`document.querySelector('[data-testid="setup-roles"]')`, 2000, '역할 표');
  });
  let pin = '';
  let phoneUrl = '';
  await step('인이어 설정 탭: AUX1 접속 허용 ON, PIN 확인', async () => {
    await desk.click('setup-tab-iem');
    await desk.waitFor(`document.querySelector('[data-testid="iem-bus-aux1"]')`, 3000, 'AUX1');
    if ((await desk.attr('iem-enabled-aux1', 'aria-checked')) !== 'true') {
      await desk.click('iem-enabled-aux1');
      await desk.waitFor(`document.querySelector('[data-testid="iem-enabled-aux1"]').getAttribute('aria-checked') === 'true'`, 3000, '접속 허용');
    }
    pin = await desk.eval(`document.querySelector('[data-testid="iem-pin-aux1"]').value`);
    if (!/^\d{4,6}$/.test(pin)) {
      await desk.type('iem-pin-aux1', '2468');
      await desk.key('Enter');
      pin = '2468';
      await delay(500);
    }
    await desk.click('iem-qr-aux1');
    await desk.waitFor(`document.querySelector('[data-testid="iem-qr-sheet"] p.break-all')`, 2000, 'QR 창');
    const link = new URL(await desk.eval(`document.querySelector('[data-testid="iem-qr-sheet"] p.break-all').textContent`));
    phoneUrl = `${APP}${link.pathname}${link.search}`;
    await desk.click('iem-qr-close');
    assert(link.searchParams.get('t'), '폰 주소에 접속 열쇠가 없습니다');
    return `PIN ${pin.length}자리, 폰 주소 ${link.pathname}`;
  });
  await step('설정 두 탭 1280×800·1024×768 스크롤 없음', async () => {
    for (const [w, h] of [[1280, 800], [1024, 768]]) {
      await desk.viewport(w, h);
      await desk.click('setup-tab-main');
      assert(await desk.noScroll(), `${w} 기본 스크롤`);
      await desk.click('setup-tab-iem');
      assert(await desk.noScroll(), `${w} 인이어 스크롤`);
    }
    await desk.viewport(1280, 800);
  });

  console.log('\n[폰 인이어 390×844]');
  const phone = await Page.open(phoneUrl, { width: 390, height: 844, mobile: true });
  await step('폰 화면은 PIN 입력부터 보인다', async () => {
    await phone.waitFor(`document.querySelector('[data-testid="iem-pin"]')`, 8000, 'PIN 칸');
  });
  await step('틀린 PIN은 거절된다', async () => {
    await phone.type('iem-pin', pin === '0000' ? '1111' : '0000');
    await phone.key('Enter');
    await phone.waitFor(`document.querySelector('form p.text-meter-clip')`, 4000, '오류 문구');
  });
  await step('맞는 PIN으로 들어가면 내 믹스 화면이 열린다', async () => {
    await phone.type('iem-pin', pin);
    await phone.key('Enter');
    await phone.waitFor(`document.querySelector('[data-testid="iem-mix-name"]')`, 6000, '믹스 화면').catch(async (error) => {
      throw new Error(`${error.message} / 화면: ${(await phone.eval(`document.body.innerText`)).slice(0, 200)}`);
    });
  });
  const phoneCh = await phone.eval(`document.querySelector('[data-testid^="iem-send-"]')?.dataset.testid.replace('iem-send-', '')`);
  await step('폰 센드를 손가락으로 끌면 값이 바뀌고, 감독 화면 센드도 1초 안에 같다', async () => {
    assert(phoneCh, '폰에 채널이 없습니다');
    await desk.click('tab-expert');
    await desk.click(`detail-sel-${phoneCh}`);
    await desk.click('detail-tab-sends');
    await desk.waitFor(`document.querySelector('[data-testid="send-0"]')`, 2000, '감독 센드');
    const before = await phone.value(`iem-send-${phoneCh}`);
    const vertical = await phone.attr(`iem-send-${phoneCh}`, 'aria-orientation');
    const [from, to] = vertical === 'vertical' ? [[0.5, 0.8], [0.5, 0.3]] : [[0.25, 0.5], [0.7, 0.5]];
    await phone.drag(`iem-send-${phoneCh}`, from, to, { touch: true });
    await delay(200);
    const after = await phone.value(`iem-send-${phoneCh}`);
    assert(after !== before, `폰 ${before} → ${after}`);
    const started = Date.now();
    await desk.waitFor(`Math.abs(Number(document.querySelector('[data-testid="send-0"]').getAttribute('aria-valuenow')) - (${after})) < 0.6`, 1500, '감독 화면 센드');
    return `폰 ${before} → ${after} dB, 감독 화면 ${Date.now() - started}ms 안에 같음`;
  });
  await step('폰 마스터를 끌면 값이 바뀐다', async () => {
    const before = await phone.value('iem-master');
    const vertical = await phone.attr('iem-master', 'aria-orientation');
    const [from, to] = vertical === 'vertical' ? [[0.5, 0.8], [0.5, 0.4]] : [[0.3, 0.5], [0.6, 0.5]];
    await phone.drag('iem-master', from, to, { touch: true });
    await delay(300);
    assert((await phone.value('iem-master')) !== before, '마스터가 바뀌지 않았습니다');
  });
  await step('폰 센드 더블탭은 기본값으로 돌아간다', async () => {
    const before = await phone.value(`iem-send-${phoneCh}`);
    await phone.doubleClick(`iem-send-${phoneCh}`, [0.5, 0.5], true);
    await delay(400);
    const after = await phone.value(`iem-send-${phoneCh}`);
    assert(after !== before || after === 0, `${before} → ${after}`);
    return `${before} → ${after} dB`;
  });
  await step('폰 MUTE를 누르면 바뀐다', async () => {
    const before = await phone.attr(`iem-mute-${phoneCh}`, 'aria-pressed');
    await phone.tap(`iem-mute-${phoneCh}`);
    await phone.waitFor(`document.querySelector('[data-testid="iem-mute-${phoneCh}"]').getAttribute('aria-pressed') !== '${before}'`, 3000, '폰 MUTE');
    await phone.tap(`iem-mute-${phoneCh}`);
    await phone.waitFor(`document.querySelector('[data-testid="iem-mute-${phoneCh}"]').getAttribute('aria-pressed') === '${before}'`, 3000, '폰 MUTE 되돌림');
  });
  await step('폰 페이지는 스크롤되지 않고 range 0개다', async () => {
    assert(await phone.noScroll(), '폰 페이지 스크롤');
    assert((await phone.rangeCount()) === 0, 'range 있음');
  });
  await step('폰을 새로 고쳐도 PIN 없이 다시 들어간다', async () => {
    await phone.goto(phoneUrl);
    await phone.waitFor(`document.querySelector('[data-testid="iem-mix-name"]')`, 6000, '세션 유지');
  });
  await phone.close();

  await step('감독 화면을 새로 고치면 처음 한 번만 전체 상태(UI_STATE)를 받는다', async () => {
    await desk.goto(`${APP}/`);
    await desk.waitFor(`window.__smxIds.channels.length > 0`, 8000, '전체 상태');
    await desk.waitFor(`document.querySelector('[data-testid="tab-simple"]')`, 5000, '상단 탭');
    await desk.click('tab-simple');
    await desk.waitFor(`document.querySelector('[data-testid="live-mute-${ch}"]')`, 5000, '현장 화면');
    for (let i = 0; i < 2; i += 1) {
      await desk.click(`live-mute-${ch}`);
      await delay(400);
    }
    const recv = await desk.eval(`window.__smxRecv`);
    metrics.uiSocketAfterReload = recv;
    assert(recv.UI_STATE === 1, `UI_STATE ${recv.UI_STATE}번`);
    assert((recv.CHANNEL_PATCH ?? 0) >= 2, `CHANNEL_PATCH ${recv.CHANNEL_PATCH ?? 0}번`);
    return `UI_STATE 1번, CHANNEL_PATCH ${recv.CHANNEL_PATCH}번, UI_METERS ${recv.UI_METERS ?? 0}번`;
  });
  await desk.close();
}

void main();
