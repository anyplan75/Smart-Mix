/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 3단계 자동 검증.
 * 스타일 적용·되돌리기, XR16 되울림 노치, Ui24R AFS2 분기를 확인합니다.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { UiSeriesAdapter } from './adapters/ui-series.js';
import { Xr16Adapter } from './adapters/xr16.js';
import { Stage1Engine } from './core/stage1-engine.js';
import { sleep } from './core/units.js';
import { MockUi24r } from './simulator/mock-ui24r.js';
import { MockXr16 } from './simulator/mock-xr16.js';
import { FEEDBACK_MODE_LIVE_PROTECT } from './style/feedback.js';

interface ScenarioResult {
  name: string;
  ok: boolean;
  detail: string;
}

async function main(): Promise<void> {
  console.log('3단계 자동 검증을 시작합니다.');
  const results: ScenarioResult[] = [];
  results.push(await scenarioWorshipAndSafe());
  results.push(await scenarioStyleUndo());
  results.push(await scenarioXr16Notch());
  results.push(await scenarioUiAfs2());

  console.log('');
  console.log('===== 3단계 검증 결과 =====');
  for (const item of results) {
    console.log(`${item.ok ? '성공' : '실패'} — ${item.name}: ${item.detail}`);
  }
  const failed = results.filter((item) => !item.ok).length;
  if (failed > 0 || results.length !== 4) {
    console.log(`전체 실패: ${failed}개 시나리오가 통과하지 못했습니다.`);
    process.exitCode = 1;
    return;
  }
  console.log('네 가지 시나리오가 모두 통과했습니다.');
}

async function scenarioWorshipAndSafe(): Promise<ScenarioResult> {
  const name = '① 찬양팀 스타일과 보호 잠금 채널';
  const dir = await mkdtemp(path.join(os.tmpdir(), 'smartmix-stage3-style-'));
  const mock = new MockXr16({ port: 11031 });
  const adapter = new Xr16Adapter({ port: 11031, timeoutMs: 2500 });
  const engine = new Stage1Engine({ adapter, styleRampMs: 60, stylesDir: dir });
  await mock.start();
  try {
    await engine.start();
    seedRoles(engine);
    engine.setRecallSafe('ch02', true);
    await adapter.setChannelParam('ch01', 'faderDb', 0);
    await adapter.setChannelParam('ch02', 'faderDb', 0);
    const vocalHpfBefore = Number(await adapter.readBackParam('ch02', 'hpfHz'));
    const keysEqBefore = Number(await adapter.readBackDetail('ch03', { kind: 'eq', band: 3, field: 'gainDb' }));
    const applied = await engine.applyStyle('worship');
    const leader = Number(await adapter.readBackParam('ch01', 'faderDb'));
    const vocalHpfAfter = Number(await adapter.readBackParam('ch02', 'hpfHz'));
    const keysEqAfter = Number(await adapter.readBackDetail('ch03', { kind: 'eq', band: 3, field: 'gainDb' }));
    const ok =
      applied.status === 'APPLIED' &&
      Math.abs(leader - 2.5) < 0.4 &&
      Math.abs(vocalHpfAfter - vocalHpfBefore) < 2 &&
      Math.abs(keysEqAfter - (keysEqBefore - 1.5)) < 0.5;
    return {
      name,
      ok,
      detail: ok
        ? `인도자 ${leader.toFixed(1)} dB, 잠긴 보컬 HPF ${vocalHpfAfter} Hz 유지, 건반 EQ ${keysEqAfter.toFixed(1)} dB`
        : `status=${applied.status} leader=${leader} vocalHpf=${vocalHpfAfter} keysEq=${keysEqAfter}`,
    };
  } finally {
    await engine.stop();
    await mock.stop();
    await rm(dir, { recursive: true, force: true });
  }
}

async function scenarioStyleUndo(): Promise<ScenarioResult> {
  const name = '② 스타일 전환 직후 COMMAND_UNDO 복구';
  const dir = await mkdtemp(path.join(os.tmpdir(), 'smartmix-stage3-undo-'));
  const mock = new MockXr16({ port: 11032 });
  const adapter = new Xr16Adapter({ port: 11032, timeoutMs: 2500 });
  const engine = new Stage1Engine({ adapter, styleRampMs: 60, stylesDir: dir });
  await mock.start();
  try {
    await engine.start();
    seedRoles(engine);
    await adapter.setChannelParam('ch01', 'faderDb', -1);
    await adapter.setChannelParam('ch02', 'faderDb', 0);
    await adapter.setChannelParam('ch02', 'hpfHz', 80);
    const beforeLeader = Number(await adapter.readBackParam('ch01', 'faderDb'));
    const beforeHpf = Number(await adapter.readBackParam('ch02', 'hpfHz'));
    const beforeEq = Number(await adapter.readBackDetail('ch02', { kind: 'eq', band: 1, field: 'gainDb' }));
    const applied = await engine.applyStyle('worship');
    if (applied.status !== 'APPLIED' || !applied.undoSnapshotId) {
      return { name, ok: false, detail: `스타일 적용 실패: ${applied.summary}` };
    }
    const undone = await engine.undoByTarget('stage3-undo', applied.undoSnapshotId);
    const afterLeader = Number(await adapter.readBackParam('ch01', 'faderDb'));
    const afterHpf = Number(await adapter.readBackParam('ch02', 'hpfHz'));
    const afterEq = Number(await adapter.readBackDetail('ch02', { kind: 'eq', band: 1, field: 'gainDb' }));
    const ok =
      undone.status === 'APPLIED' &&
      Math.abs(afterLeader - beforeLeader) < 0.4 &&
      Math.abs(afterHpf - beforeHpf) < 2 &&
      Math.abs(afterEq - beforeEq) < 0.5;
    return {
      name,
      ok,
      detail: ok
        ? `되돌린 뒤 인도자 ${afterLeader.toFixed(1)} dB, 보컬 HPF ${afterHpf} Hz`
        : `undo=${undone.status} leader=${afterLeader} hpf=${afterHpf} eq=${afterEq}`,
    };
  } finally {
    await engine.stop();
    await mock.stop();
    await rm(dir, { recursive: true, force: true });
  }
}

async function scenarioXr16Notch(): Promise<ScenarioResult> {
  const name = '③ XR16 행사 중 보호에서 2500Hz 노치';
  const mock = new MockXr16({ port: 11033 });
  const adapter = new Xr16Adapter({ port: 11033, timeoutMs: 2500 });
  const engine = new Stage1Engine({ adapter });
  await mock.start();
  try {
    await engine.start();
    engine.setFeedbackMode(FEEDBACK_MODE_LIVE_PROTECT);
    await engine.pollFeedback();
    mock.injectFeedback(2500, -8);
    await engine.pollFeedback();
    await sleep(450);
    await engine.pollFeedback();
    const notch = await adapter.readMasterNotch(0);
    const ok =
      notch.enabled &&
      Math.abs(notch.frequencyHz - 2500) < 2 &&
      notch.gainDb >= -6 &&
      notch.gainDb < 0;
    return {
      name,
      ok,
      detail: ok
        ? `노치 ${notch.frequencyHz} Hz, ${notch.gainDb} dB`
        : `enabled=${notch.enabled} freq=${notch.frequencyHz} gain=${notch.gainDb}`,
    };
  } finally {
    await engine.stop();
    await mock.stop();
  }
}

async function scenarioUiAfs2(): Promise<ScenarioResult> {
  const name = '④ Ui24R 연결 시 AFS2 명령 분기';
  const mock = new MockUi24r({ port: 18082 });
  const adapter = new UiSeriesAdapter({ port: 18082, timeoutMs: 2500 });
  const engine = new Stage1Engine({ adapter });
  await mock.start();
  try {
    await engine.start();
    const path = engine.getFeedbackUiState().path;
    engine.setFeedbackMode(FEEDBACK_MODE_LIVE_PROTECT);
    await engine.ingestFeedbackFrame(flatFrame(0));
    await engine.ingestFeedbackFrame(peakFrame(30, 2500, -8));
    await engine.ingestFeedbackFrame(peakFrame(460, 2500, -8));
    const live = await adapter.readAfs2Filter('live', 0);
    const notchReader = adapter as { readMasterNotch?: unknown };
    const ok =
      path === 'afs2' &&
      live.enabled &&
      Math.abs(live.freqHz - 2500) < 2 &&
      live.gainDb >= -6 &&
      typeof notchReader.readMasterNotch !== 'function';
    return {
      name,
      ok,
      detail: ok
        ? `AFS2 실시간 필터 ${live.freqHz} Hz, ${live.gainDb} dB`
        : `path=${path} live=${JSON.stringify(live)}`,
    };
  } finally {
    await engine.stop();
    await mock.stop();
  }
}

function seedRoles(engine: Stage1Engine): void {
  engine.assignRole('ch01', '인도자');
  engine.assignRole('ch02', '보컬');
  engine.assignRole('ch03', '건반');
  engine.assignRole('ch04', '설교자');
}

function flatFrame(timestamp: number) {
  return { timestamp, bins: makeBins() };
}

function peakFrame(timestamp: number, freqHz: number, levelDb: number) {
  const bins = makeBins();
  let nearest = 0;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < bins.length; i += 1) {
    const distance = Math.abs((bins[i]?.freqHz ?? 0) - freqHz);
    if (distance < best) {
      best = distance;
      nearest = i;
    }
  }
  const bin = bins[nearest];
  if (bin) {
    bin.freqHz = freqHz;
    bin.levelDb = levelDb;
  }
  return { timestamp, bins };
}

function makeBins(): Array<{ freqHz: number; levelDb: number }> {
  const bins: Array<{ freqHz: number; levelDb: number }> = [];
  for (let i = 0; i < 31; i += 1) {
    const t = i / 30;
    bins.push({ freqHz: 40 * (16000 / 40) ** t, levelDb: -60 });
  }
  return bins;
}

void main().catch((error: unknown) => {
  console.error('검증 중 오류가 났습니다:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
