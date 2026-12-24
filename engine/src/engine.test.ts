/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 실제 콘솔 없이 어댑터·안전장치·스냅샷·램퍼를 검증합니다.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { X32M32Adapter, X32_OSC_PORT } from './adapters/x32-m32.js';
import { Xr16Adapter, XR16_OSC_PORT } from './adapters/xr16.js';
import { UiSeriesAdapter } from './adapters/ui-series.js';
import { createDefaultConsoleState } from './core/default-state.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Stage1Engine } from './core/stage1-engine.js';
import {
  StyleEngine,
  approximateEqRules,
  defaultStyleDocuments,
} from './style/style-engine.js';
import { DEFAULT_RAMP_MS, rampChannelFader } from './core/ramper.js';
import {
  DANGEROUS_BOOST_DB,
  MANUAL_OVERRIDE_MS,
  evaluateChannelCommand,
  evaluateMuteAll,
  filterAutomatableChannels,
  markManualOverride,
} from './core/safety-guard.js';
import { SnapshotStore, UNDO_DEADLINE_MS } from './core/snapshot.js';
import { MockUi24r, MOCK_UI24R_PORT } from './simulator/mock-ui24r.js';
import { MockXr16 } from './simulator/mock-xr16.js';

describe('안전장치', () => {
  it('잠긴 채널은 자동 명령에서 빠진다', () => {
    const state = createDefaultConsoleState('XR16');
    const ch = state.channels.ch01;
    assert.ok(ch);
    ch.recallSafe = true;
    const decision = evaluateChannelCommand(state, {
      source: 'style',
      channelId: 'ch01',
      param: 'faderDb',
      value: -3,
    });
    assert.equal(decision.action, 'SKIP');
    if (decision.action === 'SKIP') assert.equal(decision.reason, 'RECALL_SAFE');
    assert.equal(filterAutomatableChannels(state).some((c) => c.channelId === 'ch01'), false);
  });

  it('물리 조작 후 5초 동안 자동 제어를 보류한다', () => {
    const state = createDefaultConsoleState('XR16');
    const ch = state.channels.ch02;
    assert.ok(ch);
    const now = 1_000_000;
    markManualOverride(ch, now);
    assert.equal(ch.manualOverrideUntil, now + MANUAL_OVERRIDE_MS);
    const blocked = evaluateChannelCommand(
      state,
      { source: 'auto', channelId: 'ch02', param: 'faderDb', value: -2 },
      now + 1000,
    );
    assert.equal(blocked.action, 'SKIP');
    const allowed = evaluateChannelCommand(
      state,
      { source: 'auto', channelId: 'ch02', param: 'faderDb', value: -2 },
      now + MANUAL_OVERRIDE_MS + 1,
    );
    assert.equal(allowed.action, 'ALLOW');
  });

  it('전체 음소거와 +6dB 급증폭은 NEED_CONFIRM이다', () => {
    const mute = evaluateMuteAll({ source: 'auto', type: 'MUTE_ALL' });
    assert.equal(mute.action, 'NEED_CONFIRM');
    const state = createDefaultConsoleState('XR16');
    const ch = state.channels.ch01;
    assert.ok(ch);
    ch.faderDb = 0;
    const boost = evaluateChannelCommand(state, {
      source: 'auto',
      channelId: 'ch01',
      param: 'faderDb',
      value: DANGEROUS_BOOST_DB,
    });
    assert.equal(boost.action, 'NEED_CONFIRM');
  });
});

describe('XR16 모의 콘솔', () => {
  const mock = new MockXr16({ port: XR16_OSC_PORT });
  const adapter = new Xr16Adapter({ port: XR16_OSC_PORT, timeoutMs: 2000 });

  before(async () => {
    await mock.start();
    await adapter.connect();
  });

  after(async () => {
    await adapter.disconnect();
    await mock.stop();
  });

  it('연결 후 값을 바꾸고 다시 읽어 확인한다', async () => {
    await adapter.setChannelParam('ch01', 'faderDb', -4);
    const read = await adapter.readBackParam('ch01', 'faderDb');
    assert.equal(typeof read, 'number');
    assert.ok(Math.abs(Number(read) - -4) < 0.3);
    assert.ok(mock.xremoteCount >= 1);
  });

  it('EQ와 게이트 값을 바꾸고 다시 읽어 확인한다', async () => {
    await adapter.setChannelDetail('ch01', { kind: 'eq', band: 0, field: 'gainDb' }, 3);
    const gain = Number(await adapter.readBackDetail('ch01', { kind: 'eq', band: 0, field: 'gainDb' }));
    assert.ok(Math.abs(gain - 3) < 0.3);
    await adapter.setChannelDetail('ch01', { kind: 'gate', field: 'enabled' }, true);
    assert.equal(await adapter.readBackDetail('ch01', { kind: 'gate', field: 'enabled' }), true);
  });

  it('물리 페이더 조작이 이벤트로 온다', async () => {
    const event = await new Promise<{ channelId: string; param: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('물리 이벤트 없음')), 1500);
      adapter.onPhysicalChange((ev) => {
        if (ev.channelId === 'ch03' && ev.param === 'faderDb') {
          clearTimeout(timer);
          resolve(ev);
        }
      });
      void mock.forcePhysicalFader('ch03', -8);
    });
    assert.equal(event.channelId, 'ch03');
  });

  it('통신 오류면 읽기가 실패한다', async () => {
    mock.setError(true);
    await assert.rejects(() => adapter.readBackParam('ch01', 'faderDb'));
    mock.setError(false);
  });
});

describe('X32 모의 연결', () => {
  it('10023 포트로 값을 쓰고 다시 읽는다', async () => {
    const mock = new MockXr16({ port: X32_OSC_PORT, kind: 'X32' });
    const adapter = new X32M32Adapter({ port: X32_OSC_PORT, timeoutMs: 3000 });
    await mock.start();
    try {
      await adapter.connect();
      await adapter.setChannelParam('ch01', 'faderDb', -6);
      const read = await adapter.readBackParam('ch01', 'mute');
      assert.equal(read, false);
      await adapter.setChannelParam('ch01', 'mute', true);
      assert.equal(await adapter.readBackParam('ch01', 'mute'), true);
    } finally {
      await adapter.disconnect();
      await mock.stop();
    }
  });
});

describe('Ui24R 모의 콘솔', () => {
  const mock = new MockUi24r({ port: MOCK_UI24R_PORT });
  const adapter = new UiSeriesAdapter({ port: MOCK_UI24R_PORT, timeoutMs: 2000 });

  before(async () => {
    await mock.start();
    await adapter.connect();
  });

  after(async () => {
    await adapter.disconnect();
    await mock.stop();
  });

  it('페이더를 바꾸고 AFS2를 제어한다', async () => {
    await adapter.setChannelParam('ch01', 'faderDb', -5);
    const read = Number(await adapter.readBackParam('ch01', 'faderDb'));
    assert.ok(Math.abs(read - -5) < 0.4);
    await adapter.setAfs2Enabled(true);
    assert.equal(await adapter.getAfs2Enabled(), true);
    await adapter.clearAfs2Filters();
    await adapter.setChannelDetail('ch01', { kind: 'comp', field: 'thresholdDb' }, -12);
    const thr = Number(await adapter.readBackDetail('ch01', { kind: 'comp', field: 'thresholdDb' }));
    assert.ok(Math.abs(thr - -12) < 0.3);
  });

  it('물리 페이더와 지연을 흉내 낸다', async () => {
    const physical = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Ui 물리 이벤트 없음')), 1500);
      adapter.onPhysicalChange((ev) => {
        if (ev.channelId === 'ch02') {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    await mock.forcePhysicalFader('ch02', -7);
    await physical;

    mock.setDelay(80);
    const started = Date.now();
    await adapter.readBackParam('ch01', 'mute');
    assert.ok(Date.now() - started >= 70);
    mock.setDelay(0);
  });
});

describe('스냅샷과 램퍼', () => {
  it('XR16에서 1초 안에 되돌리고, 기본 램프 시간은 1500ms이다', async () => {
    assert.equal(DEFAULT_RAMP_MS, 1500);
    assert.equal(UNDO_DEADLINE_MS, 1000);
    const mock = new MockXr16({ port: 11024 });
    const adapter = new Xr16Adapter({ port: 11024, timeoutMs: 2000 });
    await mock.start();
    try {
      await adapter.connect();
      const store = new SnapshotStore();
      const beforeState = await adapter.getFullState();
      const id = store.capture(beforeState);
      await adapter.setChannelParam('ch01', 'faderDb', -12);
      const started = Date.now();
      await store.undo(id, adapter);
      assert.ok(Date.now() - started <= UNDO_DEADLINE_MS);
      const restored = Number(await adapter.readBackParam('ch01', 'faderDb'));
      assert.ok(Math.abs(restored - 0) < 0.3);

      const sent = await rampChannelFader(adapter, 'ch04', 0, -6, {
        durationMs: 120,
        steps: 4,
      });
      assert.equal(sent.length, 4);
      assert.ok(Math.abs((sent[0] ?? 0) - -1.5) < 0.01);
      const afterRamp = Number(await adapter.readBackParam('ch04', 'faderDb'));
      assert.ok(Math.abs(afterRamp - -6) < 0.3);
    } finally {
      await adapter.disconnect();
      await mock.stop();
    }
  });
});

describe('스타일 엔진', () => {
  it('JSON을 저장·불러오고 복제·삭제한다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'smartmix-styles-'));
    const engine = new StyleEngine(dir);
    try {
      await engine.ensureReady();
      const cards = await engine.list();
      assert.deepEqual(
        cards.map((item) => item.name),
        ['찬양팀', '설교', '기도회', '영상 상영'],
      );
      const worship = await engine.load('worship');
      assert.equal(worship.rules[0]?.fader?.offsetDb, 2.5);
      await engine.save({ ...worship, hint: '시험용 힌트' });
      const saved = JSON.parse(await readFile(path.join(dir, 'worship.json'), 'utf8')) as { hint: string };
      assert.equal(saved.hint, '시험용 힌트');
      const cloned = await engine.clone('sermon', 'sermon-copy');
      assert.equal(cloned.id, 'sermon-copy');
      assert.equal((await engine.load('sermon-copy')).name.includes('복사'), true);
      await engine.delete('sermon-copy');
      await assert.rejects(() => engine.load('sermon-copy'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('6밴드 규칙을 4밴드 콘솔에 맞출 때 우선순위 높은 4개만 남긴다', () => {
    const state = createDefaultConsoleState('XR16');
    const channel = state.channels.ch01;
    assert.ok(channel);
    const planned = approximateEqRules(
      [
        { frequencyHz: 80, deltaDb: -1, priority: 10 },
        { frequencyHz: 250, deltaDb: -2, priority: 90 },
        { frequencyHz: 1000, deltaDb: -0.5, priority: 30 },
        { frequencyHz: 4000, deltaDb: 1, priority: 20 },
        { frequencyHz: 8000, deltaDb: 0.5, priority: 80 },
        { frequencyHz: 12000, deltaDb: 2, priority: 5 },
      ],
      state.capabilities,
      channel.eq,
    );
    assert.equal(planned.length, 4);
    const gains = planned.map((item) => item.gainDb).sort((a, b) => a - b);
    assert.deepEqual(gains, [-2, -0.5, 0.5, 1]);
    assert.equal(
      planned.some((item) => Math.abs(item.gainDb - 2) < 0.01),
      false,
    );
  });

  it('역할 표찰이 같으면 채널 번호가 바뀌어도 같은 규칙을 적용한다', async () => {
    const mock = new MockXr16({ port: 11026 });
    const adapter = new Xr16Adapter({ port: 11026, timeoutMs: 2000 });
    const dir = await mkdtemp(path.join(os.tmpdir(), 'smartmix-style-role-'));
    const engine = new Stage1Engine({ adapter, styleRampMs: 40, stylesDir: dir });
    await mock.start();
    try {
      await engine.start();
      engine.assignRole('ch01', '');
      engine.assignRole('ch02', '');
      engine.assignRole('ch05', '인도자');
      engine.assignRole('ch06', '보컬');
      await adapter.setChannelParam('ch06', 'faderDb', 0);
      await adapter.setChannelParam('ch05', 'faderDb', 0);
      await adapter.setChannelParam('ch01', 'faderDb', -1);
      const result = await engine.applyStyle('worship');
      assert.equal(result.status, 'APPLIED');
      const leader = Number(await adapter.readBackParam('ch05', 'faderDb'));
      assert.ok(Math.abs(leader - 2.5) < 0.4);
      const untouched = Number(await adapter.readBackParam('ch01', 'faderDb'));
      assert.ok(Math.abs(untouched - -1) < 0.4);
      const hpf = Number(await adapter.readBackParam('ch06', 'hpfHz'));
      assert.ok(Math.abs(hpf - 120) < 2);
    } finally {
      await engine.stop();
      await mock.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('잠긴 채널과 방금 만진 채널은 스타일에서 빠지고, 1초 안에 되돌린다', async () => {
    const mock = new MockXr16({ port: 11027 });
    const adapter = new Xr16Adapter({ port: 11027, timeoutMs: 2000 });
    const dir = await mkdtemp(path.join(os.tmpdir(), 'smartmix-style-safe-'));
    const engine = new Stage1Engine({ adapter, styleRampMs: 40, stylesDir: dir });
    await mock.start();
    try {
      await engine.start();
      engine.assignRole('ch01', '인도자');
      engine.assignRole('ch02', '보컬');
      engine.assignRole('ch05', '설교자');
      await adapter.setChannelParam('ch01', 'faderDb', 0);
      await adapter.setChannelParam('ch02', 'faderDb', 0);
      await adapter.setChannelParam('ch05', 'faderDb', -3);
      engine.setRecallSafe('ch01', true);
      const locked = await engine.applyStyle('worship');
      assert.equal(locked.status, 'APPLIED');
      const lockedFader = Number(await adapter.readBackParam('ch01', 'faderDb'));
      assert.ok(Math.abs(lockedFader - 0) < 0.4);

      engine.setRecallSafe('ch01', false);
      await adapter.setChannelParam('ch01', 'faderDb', 0);
      const state = await engine.getUiState();
      const ch01 = state.channels.ch01;
      assert.ok(ch01);
      markManualOverride(ch01);
      const skipped = await engine.applyStyle('worship');
      assert.equal(skipped.status, 'APPLIED');
      const held = Number(await adapter.readBackParam('ch01', 'faderDb'));
      assert.ok(Math.abs(held - 0) < 0.4);

      ch01.manualOverrideUntil = null;
      await adapter.setChannelParam('ch01', 'faderDb', -2);
      await adapter.setChannelParam('ch05', 'faderDb', -3);
      const before = Number(await adapter.readBackParam('ch05', 'faderDb'));
      const applied = await engine.applyStyle('sermon');
      assert.equal(applied.status, 'APPLIED');
      assert.ok(applied.undoSnapshotId);
      const after = Number(await adapter.readBackParam('ch05', 'faderDb'));
      assert.ok(Math.abs(after - (before + 1.5)) < 0.5);
      const started = Date.now();
      const undone = await engine.undoByTarget('style-undo', applied.undoSnapshotId);
      assert.equal(undone.status, 'APPLIED');
      assert.ok(Date.now() - started <= UNDO_DEADLINE_MS);
      const restored = Number(await adapter.readBackParam('ch05', 'faderDb'));
      assert.ok(Math.abs(restored - before) < 0.4);
    } finally {
      await engine.stop();
      await mock.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('기본 스타일 문서에 네 가지 이름이 있다', () => {
    const names = defaultStyleDocuments().map((item) => item.name);
    assert.deepEqual(names, ['찬양팀', '설교', '기도회', '영상 상영']);
  });
});

describe('지연', () => {
  it('XR16 응답이 늦어도 다시 읽는다', async () => {
    const mock = new MockXr16({ port: 11025 });
    const adapter = new Xr16Adapter({ port: 11025, timeoutMs: 2000 });
    await mock.start();
    try {
      await adapter.connect();
      mock.setDelay(60);
      const started = Date.now();
      await adapter.setChannelParam('ch01', 'gainDb', 3);
      assert.ok(Date.now() - started >= 50);
      mock.setDelay(0);
    } finally {
      await adapter.disconnect();
      await mock.stop();
    }
  });
});

