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

