/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 6단계 자동 검증.
 * 가상 오디오와 가상 스마트 라이트 수신기로 킥 펄스, 건반 색상,
 * 멘트 구간 자동 진정, 설교 전환 시 꺼짐을 확인합니다.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import type { LightMessage } from '@console-ai-hub/shared';
import { Xr16Adapter } from './adapters/xr16.js';
import { Stage1Engine } from './core/stage1-engine.js';
import { LightSyncRuntime } from './audio/light-sync-runtime.js';
import { MOCK_AUDIO_DEVICE_ID, setMockTalkMode } from './simulator/mock-audio.js';
import { MockXr16 } from './simulator/mock-xr16.js';

interface ScenarioResult {
  name: string;
  ok: boolean;
  detail: string;
}

interface TimedMessage {
  at: number;
  message: LightMessage;
}

async function main(): Promise<void> {
  console.log('6단계 자동 검증을 시작합니다.');
  const results: ScenarioResult[] = [];
  results.push(await scenarioKickPulse());
  results.push(await scenarioKeysColor());
  results.push(await scenarioTalkCalm());
  results.push(await scenarioSermonOff());

  console.log('\n===== 6단계 검증 결과 =====');
  for (const item of results) {
    console.log(`${item.ok ? '성공' : '실패'} — ${item.name}: ${item.detail}`);
  }
  const failed = results.filter((item) => !item.ok).length;
  if (failed > 0) {
    console.log(`${failed}개 시나리오가 실패했습니다.`);
    process.exitCode = 1;
    return;
  }
  console.log('네 가지 시나리오가 모두 통과했습니다.');
}

async function scenarioKickPulse(): Promise<ScenarioResult> {
  const name = '① 킥 타격 시 LIGHT_PULSE';
  const light = new LightSyncRuntime({ host: '127.0.0.1', wsPort: 19160, oscPort: 19161 });
  const inbox: TimedMessage[] = [];
  try {
    await light.start();
    light.applyStyleEnabled(true);
    await light.loop.stop();
    const socket = await connectLight(19160, inbox);
    inbox.length = 0;
    await light.loop.start();
    const pulse = await waitFor(inbox, (item) => item.message.type === 'LIGHT_PULSE', 400);
    socket.close();
    if (!pulse || pulse.message.type !== 'LIGHT_PULSE') {
      return { name, ok: false, detail: 'LIGHT_PULSE를 받지 못했습니다' };
    }
    return {
      name,
      ok: pulse.message.targetGroup === 'LOW_HIT' || pulse.message.targetGroup === 'HIGH_HIT',
      detail: `LIGHT_PULSE 수신, 타격 그룹 ${pulse.message.targetGroup}, 세기 ${pulse.message.intensity.toFixed(3)}`,
    };
  } catch (error) {
    return { name, ok: false, detail: errorText(error) };
  } finally {
    await light.stop();
  }
}

async function scenarioKeysColor(): Promise<ScenarioResult> {
  const name = '② 건반 스펙트럼 이동 시 LIGHT_COLOR_SHIFT';
  const light = new LightSyncRuntime({ host: '127.0.0.1', wsPort: 19162, oscPort: 19163 });
  const inbox: TimedMessage[] = [];
  try {
    await light.start();
    light.applyStyleEnabled(true);
    await light.loop.stop();
    const socket = await connectLight(19162, inbox);
    inbox.length = 0;
    await light.loop.start();
    await sleep(2800);
    socket.close();
    const colors = inbox.filter(
      (item) => item.message.type === 'LIGHT_COLOR_SHIFT' && item.message.source === 'KEYS_CENTROID',
    );
    const values = colors.map((item) =>
      item.message.type === 'LIGHT_COLOR_SHIFT' ? item.message.normalizedValue : 0,
    );
    if (values.length < 8) {
      return { name, ok: false, detail: `색상 신호가 ${values.length}회뿐입니다` };
    }
    const first = values[0] ?? 0;
    const peakIndex = values.reduce((best, value, index) => (value > (values[best] ?? 0) ? index : best), 0);
    const peak = values[peakIndex] ?? 0;
    const ascent = values.slice(0, peakIndex + 1);
    const smooth = isSmoothRise(ascent);
    const moved = peak - first >= 0.4 || (first <= 0.2 && peak >= 0.7);
    const ok = first <= 0.2 && peak <= 1 && peak >= 0.7 && moved && (smooth || peak - first >= 0.5);
    return {
      name,
      ok,
      detail: `색상 ${values.length}회, 처음 ${first.toFixed(3)} → 최고 ${peak.toFixed(3)}${smooth ? '' : ', 증가가 고르지 않음'}`,
    };
  } catch (error) {
    return { name, ok: false, detail: errorText(error) };
  } finally {
    await light.stop();
  }
}

async function scenarioTalkCalm(): Promise<ScenarioResult> {
  const name = '③ 멘트 구간 자동 진정 TALK_CALM';
  const light = new LightSyncRuntime({ host: '127.0.0.1', wsPort: 19164, oscPort: 19165 });
  const inbox: TimedMessage[] = [];
  try {
    await light.start();
    await light.setDevice(MOCK_AUDIO_DEVICE_ID);
    light.applyStyleEnabled(true);
    const socket = await connectLight(19164, inbox);
    const playing = await waitFor(
      inbox,
      (item) => item.message.type === 'LIGHT_PULSE' || (item.message.type === 'MUSIC_STATE' && item.message.state === 'PLAYING'),
      1500,
    );
    if (!playing) {
      socket.close();
      return { name, ok: false, detail: '멘트 전에 연주 신호를 받지 못했습니다' };
    }
    inbox.length = 0;
    setMockTalkMode(true);
    const calm = await waitFor(
      inbox,
      (item) => item.message.type === 'MUSIC_STATE' && item.message.state === 'TALK_CALM',
      4000,
    );
    socket.close();
    if (!calm || calm.message.type !== 'MUSIC_STATE') {
      return { name, ok: false, detail: '멘트 구간에서 TALK_CALM을 받지 못했습니다' };
    }
    return {
      name,
      ok: calm.message.state === 'TALK_CALM',
      detail: `MUSIC_STATE ${calm.message.state}, 이유 ${calm.message.reason}`,
    };
  } catch (error) {
    return { name, ok: false, detail: errorText(error) };
  } finally {
    setMockTalkMode(false);
    await light.stop();
  }
}

async function scenarioSermonOff(): Promise<ScenarioResult> {
  const name = '④ 설교 스타일 전환 시 자동 차단 OFF';
  const mock = new MockXr16({ port: 11061 });
  const adapter = new Xr16Adapter({ port: 11061, timeoutMs: 2000 });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'smartmix-stage6-'));
  const light = new LightSyncRuntime({ host: '127.0.0.1', wsPort: 19166, oscPort: 19167 });
  const engine = new Stage1Engine({
    adapter,
    styleRampMs: 40,
    stylesDir: dir,
    lightSync: light.asControl(),
  });
  const inbox: TimedMessage[] = [];
  await mock.start();
  try {
    await light.start();
    await light.setDevice(MOCK_AUDIO_DEVICE_ID);
    await engine.start();
    const worship = await engine.applyStyle('worship');
    if (worship.status !== 'APPLIED') {
      return { name, ok: false, detail: `찬양팀 적용 실패: ${worship.summary}` };
    }
    const socket = await connectLight(19166, inbox);
    const pulse = await waitFor(inbox, (item) => item.message.type === 'LIGHT_PULSE', 800);
    if (!pulse) {
      socket.close();
      return { name, ok: false, detail: '찬양팀에서 킥 펄스가 나가지 않았습니다' };
    }
    inbox.length = 0;
    const sermon = await engine.applyStyle('sermon');
    const off = await waitFor(
      inbox,
      (item) => item.message.type === 'MUSIC_STATE' && item.message.state === 'OFF',
      800,
    );
    await sleep(400);
    socket.close();
    const leftover = inbox.filter(
      (item) => item.message.type !== 'MUSIC_STATE' && item.message.type !== 'LIGHT_SYNC_STATE',
    );
    const ok =
      sermon.status === 'APPLIED' &&
      Boolean(off) &&
      leftover.length === 0 &&
      !engine.isAudioLightSyncEnabled();
    return {
      name,
      ok,
      detail: off
        ? leftover.length === 0
          ? '설교로 바꾼 뒤 MUSIC_STATE OFF를 받았고, 다른 조명 신호는 나가지 않았습니다'
          : `설교 뒤에도 자동 신호 ${leftover.length}회 전송됨`
        : '설교 전환 뒤 MUSIC_STATE OFF를 받지 못했습니다',
    };
  } catch (error) {
    return { name, ok: false, detail: errorText(error) };
  } finally {
    await light.stop();
    await engine.stop();
    await mock.stop();
    await rm(dir, { recursive: true, force: true });
  }
}

async function connectLight(port: number, inbox: TimedMessage[]): Promise<WebSocket> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  socket.on('message', (data) => {
    inbox.push({ at: Date.now(), message: JSON.parse(String(data)) as LightMessage });
  });
  return socket;
}

async function waitFor(
  inbox: TimedMessage[],
  match: (item: TimedMessage) => boolean,
  timeoutMs: number,
): Promise<TimedMessage | null> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const found = inbox.find(match);
    if (found) return found;
    await sleep(5);
  }
  return inbox.find(match) ?? null;
}

/** 음계가 올라가는 동안 값이 크게 떨어지지 않고 전체적으로 커지는지 봅니다 */
function isSmoothRise(values: number[]): boolean {
  if (values.length < 6) return false;
  let drops = 0;
  for (let i = 1; i < values.length; i += 1) {
    const prev = values[i - 1] ?? 0;
    const next = values[i] ?? 0;
    if (next + 0.08 < prev) drops += 1;
  }
  const first = values[0] ?? 0;
  const last = values[values.length - 1] ?? 0;
  return drops <= Math.max(2, Math.floor(values.length * 0.2)) && last >= first + 0.5;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

void main();
