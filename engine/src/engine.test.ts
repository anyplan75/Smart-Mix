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
import {
  DEFAULT_HOLD_MS,
  DEFAULT_MAX_LIVE_CUT_DB,
  FEEDBACK_MODE_LIVE_PROTECT,
  FEEDBACK_MODE_OFF,
  FEEDBACK_MODE_SOUNDCHECK,
  FeedbackEngine,
  type RtaFrame,
} from './style/feedback.js';
import { markManualOverride as markOverride } from './core/safety-guard.js';
import {
  LlmClient,
  LLM_SYSTEM_PROMPT,
  buildConsoleContext,
  parseLlmCommands,
} from './ai/llm-client.js';
import { parseOfflineRule } from './ai/offline-rule.js';
import { CommandRouter } from './ai/command-router.js';
import { IntercomWsServer, acceptIntercomCommand } from './server/intercom-ws.js';
import WebSocket from 'ws';
import type { AudioLightRule, CommandAckMessage, CommandResultMessage, LightPulseMessage } from '@console-ai-hub/shared';
import { clampUnit } from '@console-ai-hub/shared';
import {
  ANALYSIS_FRAME_SIZE,
  ANALYSIS_SAMPLE_RATE,
  LightRuleEvaluator,
  createAnalysisWorker,
  analyzeChannel,
  bandEnergyDb,
  detectPitchHz,
  followEnvelope,
  listAudioDevices,
  openAudioStream,
  combineStereoWithMeters,
} from './audio/multitrack-analyzer.js';
import { MOCK_AUDIO_DEVICE_ID, MockAudioDevice } from './simulator/mock-audio.js';
import {
  CHORUS_PRESET_COOLDOWN_MS,
  LightRuleEngine,
  TALK_CALM_HOLD_MS,
} from './audio/light-rule-engine.js';
import { resolveLightInputMode } from './audio/multitrack-analyzer.js';
import {
  LIGHT_SEND_LIMIT_PER_SEC,
  LightBridge,
  createOscReceiver,
} from './server/light-bridge.js';
import { LightSyncLoop } from './audio/light-sync-loop.js';
import { LightSyncRuntime } from './audio/light-sync-runtime.js';
import type { ChannelAnalysis } from './audio/multitrack-analyzer.js';
import type { LightMessage } from '@console-ai-hub/shared';
import type { ConsoleKind } from '@console-ai-hub/shared';
import {
  buildIemGuideCards,
  buildIemUrl,
  defaultSiPerformerRoute,
  iemUnsupportedLabels,
  isFieldLanHost,
  siBusMasterLevelPid,
  siMixSendsObject,
} from '@console-ai-hub/shared';
import { pickLanHost } from './server/lan-host.js';
import { IemHub, IemWsServer } from './server/iem-ws.js';
import { createServer } from 'node:http';
import {
  decodeHiqnet,
  decodeMultiParamGet,
  decodeMultiParamSet,
  dbToSiLevel,
  encodeHiqnet,
  encodeMultiParamGet,
  encodeMultiParamSet,
  encodeString,
  HIQNET_MSG,
  HIQNET_TYPE,
  HiqnetFrameReader,
  parseHiqnetObject,
  siLevelToDb,
} from './adapters/hiqnet/protocol.js';
import { HiqnetClient, HiqnetClientPool } from './adapters/hiqnet/client.js';
import { SiPerformerAdapter } from './adapters/si-performer.js';
import { MockSiPerformer } from './simulator/mock-si-performer.js';
import { HiqnetIemRoute } from './server/iem-control.js';
import { UiRuntime } from './server/ui-runtime.js';
import { startHttp } from './server/static-host.js';
import { mkdir, writeFile } from 'node:fs/promises';
import {
  decideIemAccess,
  isSlotActive,
  normalizeIemTeamConfig,
  planIemPresetApply,
  queueIemPendingSync,
  type IemPersonalPreset,
  type IemTeamConfig,
} from '@console-ai-hub/shared';
import { isRandomizedMac, parseArpMac } from './server/iem-devices.js';
import { hashPassword, verifyPassword } from './server/iem-users.js';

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

  it('버스 마스터를 바꿔도 채널 센드는 그대로다', async () => {
    await adapter.setChannelDetail('ch01', { kind: 'send', busIndex: 0, field: 'levelDb' }, -12);
    const sendBefore = Number(await adapter.readBackDetail('ch01', { kind: 'send', busIndex: 0, field: 'levelDb' }));
    await adapter.setBusMaster(0, -6);
    const master = await adapter.readBusMaster(0);
    const sendAfter = Number(await adapter.readBackDetail('ch01', { kind: 'send', busIndex: 0, field: 'levelDb' }));
    assert.ok(Math.abs(master - -6) < 0.3);
    assert.ok(Math.abs(sendAfter - sendBefore) < 0.3);
    assert.ok(Math.abs(Number(mock.getState().buses[0]?.faderDb) - -6) < 0.3);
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
      await adapter.setChannelDetail('ch02', { kind: 'send', busIndex: 1, field: 'levelDb' }, -18);
      const sendBefore = Number(await adapter.readBackDetail('ch02', { kind: 'send', busIndex: 1, field: 'levelDb' }));
      await adapter.setBusMaster(1, -4);
      assert.ok(Math.abs((await adapter.readBusMaster(1)) - -4) < 0.3);
      const sendAfter = Number(await adapter.readBackDetail('ch02', { kind: 'send', busIndex: 1, field: 'levelDb' }));
      assert.ok(Math.abs(sendAfter - sendBefore) < 0.3);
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

  it('버스 마스터를 바꿔도 채널 센드는 그대로다', async () => {
    await adapter.setChannelDetail('ch01', { kind: 'send', busIndex: 0, field: 'levelDb' }, -15);
    const sendBefore = Number(await adapter.readBackDetail('ch01', { kind: 'send', busIndex: 0, field: 'levelDb' }));
    await adapter.setBusMaster(0, -7);
    assert.ok(Math.abs((await adapter.readBusMaster(0)) - -7) < 0.4);
    const sendAfter = Number(await adapter.readBackDetail('ch01', { kind: 'send', busIndex: 0, field: 'levelDb' }));
    assert.ok(Math.abs(sendAfter - sendBefore) < 0.3);
    assert.ok(Math.abs(Number(mock.getState().buses[0]?.faderDb) - -7) < 0.4);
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

  it('스타일은 여러 채널을 동시에 페이드해서, 페이드 한 번 시간 안에 끝난다', async () => {
    const rampMs = 400;
    const mock = new MockXr16({ port: 11029 });
    const adapter = new Xr16Adapter({ port: 11029, timeoutMs: 2000 });
    const dir = await mkdtemp(path.join(os.tmpdir(), 'smartmix-style-parallel-'));
    const engine = new Stage1Engine({ adapter, styleRampMs: rampMs, stylesDir: dir });
    await mock.start();
    try {
      await engine.start();
      const roles = ['인도자', '보컬', '건반', '설교자'];
      for (const [index, role] of roles.entries()) {
        const channelId = `ch0${index + 1}`;
        engine.assignRole(channelId, role);
        await adapter.setChannelParam(channelId, 'faderDb', -10);
      }
      const started = Date.now();
      const result = await engine.applyStyle('worship');
      const elapsed = Date.now() - started;
      assert.equal(result.status, 'APPLIED');
      assert.match(result.summary, /찬양팀/);
      // 하나씩 차례로 하면 움직인 채널 수 × 400ms가 걸립니다
      assert.ok(elapsed < rampMs * 2.5, `스타일 적용 ${elapsed}ms`);
    } finally {
      await engine.stop();
      await mock.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('조명 연동 화면 스위치', () => {
  it('스타일 적용 전이라도 화면에서 켜면 켜지고, 끄면 꺼지며, 설교 스타일이 오면 다시 꺼진다', async () => {
    const light = new LightSyncRuntime({ host: '127.0.0.1', wsPort: 19170, oscPort: 19171 });
    await light.start();
    try {
      assert.equal(light.isEnabled(), false);
      light.setUserEnabled(true);
      assert.equal(light.isEnabled(), true);
      light.setUserEnabled(false);
      assert.equal(light.isEnabled(), false);
      light.setUserEnabled(true);
      light.applyStyleEnabled(false);
      assert.equal(light.isEnabled(), false);
    } finally {
      await light.stop();
    }
  });
});

describe('되울림 방지 엔진', () => {
  it('모드를 끄기·사운드체크·공연 보호로 바꾼다', () => {
    const engine = new FeedbackEngine({ capabilities: createDefaultConsoleState('XR16').capabilities });
    assert.equal(engine.getMode(), FEEDBACK_MODE_OFF);
    engine.setMode(FEEDBACK_MODE_SOUNDCHECK);
    assert.equal(engine.getMode(), FEEDBACK_MODE_SOUNDCHECK);
    engine.setMode(FEEDBACK_MODE_LIVE_PROTECT);
    assert.equal(engine.getMode(), FEEDBACK_MODE_LIVE_PROTECT);
    engine.setMode(FEEDBACK_MODE_OFF);
    assert.equal(engine.getMode(), FEEDBACK_MODE_OFF);
    assert.equal(DEFAULT_HOLD_MS, 400);
    assert.equal(DEFAULT_MAX_LIVE_CUT_DB, -6);
  });

  it('공연 보호는 3중 조건이 모두 맞을 때만 필터를 건다', async () => {
    const engine = new FeedbackEngine({
      capabilities: createDefaultConsoleState('XR16').capabilities,
      holdMs: 400,
    });
    engine.setMode(FEEDBACK_MODE_LIVE_PROTECT);

    await engine.ingest(flatFrame(0));
    await engine.ingest(wideFrame(50, 2500, -10));
    const wide = await engine.ingest(wideFrame(500, 2500, -10));
    assert.equal(wide, null);

    engine.setMode(FEEDBACK_MODE_LIVE_PROTECT);
    await engine.ingest(peakFrame(10, 2500, -12));
    const noRise = await engine.ingest(peakFrame(500, 2500, -12));
    assert.equal(noRise, null);

    engine.setMode(FEEDBACK_MODE_OFF);
    engine.setMode(FEEDBACK_MODE_LIVE_PROTECT);
    await engine.ingest(flatFrame(0));
    await engine.ingest(peakFrame(40, 2500, -8));
    const tooShort = await engine.ingest(peakFrame(200, 2500, -8));
    assert.equal(tooShort, null);

    await engine.ingest(peakFrame(460, 2500, -8));
    const applied = engine.getLiveFilters();
    assert.equal(applied.length, 1);
    assert.equal(applied[0]?.kind, 'live');
    assert.ok(Math.abs((applied[0]?.freqHz ?? 0) - 2500) < 1);
  });

  it('실시간 필터는 기본 -6dB보다 더 깎지 않는다', async () => {
    const engine = new FeedbackEngine({ capabilities: createDefaultConsoleState('XR16').capabilities });
    engine.setMode(FEEDBACK_MODE_LIVE_PROTECT);
    await engine.ingest(flatFrame(0));
    await engine.ingest(peakFrame(20, 1800, -6));
    await engine.ingest(peakFrame(450, 1800, -6));
    const live = engine.getLiveFilters()[0];
    assert.ok(live);
    assert.ok((live?.gainDb ?? -99) >= -6);
    engine.setMaxLiveCutDb(-3);
    assert.equal(engine.getMaxLiveCutDb(), -3);
  });

  it('실시간 필터만 지우고, 직전 필터 하나만 취소한다', async () => {
    const engine = new FeedbackEngine({ capabilities: createDefaultConsoleState('XR16').capabilities });
    engine.setMode(FEEDBACK_MODE_SOUNDCHECK);
    await engine.ingest(flatFrame(0));
    await engine.ingest(peakFrame(100, 1200, -8));
    assert.equal(engine.getFixedFilters().length, 1);

    engine.setMode(FEEDBACK_MODE_LIVE_PROTECT);
    await engine.ingest(flatFrame(200));
    await engine.ingest(peakFrame(240, 2500, -7));
    await engine.ingest(peakFrame(700, 2500, -7));
    assert.equal(engine.getLiveFilters().length, 1);

    await engine.resetLiveFilters();
    assert.equal(engine.getLiveFilters().length, 0);
    assert.equal(engine.getFixedFilters().length, 1);

    const undone = await engine.undoLastFilter();
    assert.equal(undone?.kind, 'fixed');
    assert.equal(engine.getFixedFilters().length, 0);
  });

  it('Ui24R은 AFS2 경로, XR16은 EQ 노치 경로를 고른다', () => {
    const xr = new FeedbackEngine({ capabilities: createDefaultConsoleState('XR16').capabilities });
    const ui = new FeedbackEngine({ capabilities: createDefaultConsoleState('UI24R').capabilities });
    const x32 = new FeedbackEngine({ capabilities: createDefaultConsoleState('X32').capabilities });
    assert.equal(xr.getApplyPath(), 'eq-notch');
    assert.equal(x32.getApplyPath(), 'eq-notch');
    assert.equal(ui.getApplyPath(), 'afs2');
  });

  it('잠긴 채널에는 노치를 걸지 않는다', async () => {
    const state = createDefaultConsoleState('XR16');
    const ch = state.channels.ch01;
    assert.ok(ch);
    ch.recallSafe = true;
    const engine = new FeedbackEngine({
      capabilities: state.capabilities,
      targetChannelId: 'ch01',
    });
    engine.rememberState(state);
    engine.setMode(FEEDBACK_MODE_LIVE_PROTECT);
    await engine.ingest(flatFrame(0));
    await engine.ingest(peakFrame(20, 2500, -8));
    const skipped = await engine.ingest(peakFrame(450, 2500, -8));
    assert.equal(skipped, null);
    assert.equal(engine.getLiveFilters().length, 0);

    ch.recallSafe = false;
    markOverride(ch);
    engine.rememberState(state);
    const held = await engine.ingest(peakFrame(900, 2500, -8));
    assert.equal(held, null);
  });

  it('가상 XR16에 되울림을 넣으면 마스터 노치가 걸린다', async () => {
    const mock = new MockXr16({ port: 11028 });
    const adapter = new Xr16Adapter({ port: 11028, timeoutMs: 2000 });
    await mock.start();
    try {
      await adapter.connect();
      mock.injectFeedback(2500, -8);
      const spectrum = await adapter.readRtaSpectrum();
      const peak = spectrum.reduce((best, bin) => (bin.levelDb > best.levelDb ? bin : best), spectrum[0]!);
      assert.ok(Math.abs(peak.freqHz - 2500) < 1);

      const engine = new FeedbackEngine({
        capabilities: createDefaultConsoleState('XR16').capabilities,
        adapter,
      });
      engine.setMode(FEEDBACK_MODE_LIVE_PROTECT);
      await engine.ingest({ timestamp: 0, bins: mock.getRtaSpectrum().map((bin) => ({ ...bin, levelDb: -60 })) });
      await engine.ingest({ timestamp: 30, bins: mock.getRtaSpectrum() });
      const applied = await engine.ingest({ timestamp: 450, bins: mock.getRtaSpectrum() });
      assert.ok(applied);
      const notch = await adapter.readMasterNotch(0);
      assert.equal(notch.enabled, true);
      assert.ok(Math.abs(notch.frequencyHz - 2500) < 2);
      assert.ok(notch.gainDb >= -6);
    } finally {
      await adapter.disconnect();
      await mock.stop();
    }
  });

  it('가상 Ui24R에서 AFS2 고정·실시간 필터를 제어한다', async () => {
    const mock = new MockUi24r({ port: 18081 });
    const adapter = new UiSeriesAdapter({ port: 18081, timeoutMs: 2000 });
    await mock.start();
    try {
      await adapter.connect();
      const engine = new FeedbackEngine({
        capabilities: createDefaultConsoleState('UI24R').capabilities,
        adapter,
      });
      engine.setMode(FEEDBACK_MODE_SOUNDCHECK);
      await engine.ingest(flatFrame(0));
      const fixed = await engine.ingest(peakFrame(120, 2500, -8));
      assert.equal(fixed?.path, 'afs2');
      const stored = await adapter.readAfs2Filter('fixed', 0);
      assert.equal(stored.enabled, true);
      assert.ok(Math.abs(stored.freqHz - 2500) < 2);

      engine.setMode(FEEDBACK_MODE_LIVE_PROTECT);
      await engine.ingest(flatFrame(200));
      await engine.ingest(peakFrame(230, 3100, -7));
      await engine.ingest(peakFrame(700, 3100, -7));
      const live = await adapter.readAfs2Filter('live', 0);
      assert.equal(live.enabled, true);

      await engine.resetLiveFilters();
      const liveAfter = await adapter.readAfs2Filter('live', 0);
      const fixedAfter = await adapter.readAfs2Filter('fixed', 0);
      assert.equal(liveAfter.enabled, false);
      assert.equal(fixedAfter.enabled, true);
    } finally {
      await adapter.disconnect();
      await mock.stop();
    }
  });
});

function flatFrame(timestamp: number): RtaFrame {
  return { timestamp, bins: makeBins() };
}

function peakFrame(timestamp: number, freqHz: number, levelDb: number): RtaFrame {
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

function wideFrame(timestamp: number, freqHz: number, levelDb: number): RtaFrame {
  const frame = peakFrame(timestamp, freqHz, levelDb);
  const index = frame.bins.findIndex((bin) => Math.abs(bin.freqHz - freqHz) < 1);
  for (const offset of [-2, -1, 1, 2]) {
    const bin = frame.bins[index + offset];
    if (bin) bin.levelDb = levelDb - 1;
  }
  return frame;
}

function makeBins(): Array<{ freqHz: number; levelDb: number }> {
  const bins: Array<{ freqHz: number; levelDb: number }> = [];
  for (let i = 0; i < 31; i += 1) {
    const t = i / 30;
    bins.push({ freqHz: 40 * (16000 / 40) ** t, levelDb: -60 });
  }
  return bins;
}

describe('자연어 분석기', () => {
  const exampleJson = JSON.stringify([
    { action: 'EQ_ADJUST', targetRole: 'worship_leader', freqHz: 300, gainDeltaDb: -2.0, q: 1.8 },
    { action: 'EQ_ADJUST', targetRole: 'worship_leader', freqHz: 4000, gainDeltaDb: 1.5, q: 1.2 },
    { action: 'FADER_DELTA', targetRole: 'worship_leader', deltaDb: 1.5 },
  ]);

  function contextState() {
    const state = createDefaultConsoleState('XR16');
    const leader = state.channels.ch01;
    if (leader) {
      leader.role = '인도자';
      leader.name = '인도 마이크';
      leader.faderDb = -1;
    }
    return state;
  }

  it('분석 요청에 기종·역할·페이더·스타일을 넣는다', async () => {
    let sent = '';
    const client = new LlmClient({
      apiKey: 'test-key',
      fetchImpl: async (_url, init) => {
        sent = String(init?.body ?? '');
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: exampleJson }] } }] }),
          { status: 200 },
        );
      },
    });
    const result = await client.analyze('인도자 목소리가 먹먹하니까 맑게 빼주고 조금만 키워줘', {
      kind: 'XR16',
      currentStyleId: 'worship',
      state: contextState(),
    });
    assert.equal(result.ok, true);
    assert.match(sent, /XR16/);
    assert.match(sent, /인도자/);
    assert.match(sent, /인도 마이크/);
    assert.match(sent, /worship/);
    assert.match(sent, /-1.0dB/);
    assert.match(LLM_SYSTEM_PROMPT, /먹먹해/);
    assert.match(LLM_SYSTEM_PROMPT, /±1.5dB/);
    const summary = buildConsoleContext({ kind: 'XR16', currentStyleId: 'worship', state: contextState() });
    assert.match(summary, /음소거|소리 켜짐/);
  });

  it('JSON 배열이 아니면 거부한다', () => {
    const rejected = parseLlmCommands('인도자를 조금 키우면 됩니다');
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.reason, 'BAD_JSON');
  });

  it('예시 문장의 모의 응답을 명령으로 읽는다', () => {
    const parsed = parseLlmCommands(exampleJson);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.commands.length, 3);
    assert.equal(parsed.commands[0]?.action, 'EQ_ADJUST');
    assert.equal(parsed.commands[2]?.action, 'FADER_DELTA');
    if (parsed.commands[2]?.action === 'FADER_DELTA') {
      assert.equal(parsed.commands[2].deltaDb, 1.5);
      assert.equal(parsed.commands[2].targetRole, 'worship_leader');
    }
  });

  it('±5.5dB를 넘는 값은 잘라 낸다', () => {
    const parsed = parseLlmCommands(
      JSON.stringify([{ action: 'FADER_DELTA', targetRole: 'worship_leader', deltaDb: 9 }]),
    );
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.clamped, true);
    if (parsed.commands[0]?.action === 'FADER_DELTA') {
      assert.equal(parsed.commands[0].deltaDb, 5.5);
    }
  });

  it('열쇠가 없으면 호출하지 않고 실패를 돌려준다', async () => {
    let called = false;
    const client = new LlmClient({
      apiKey: '',
      fetchImpl: async () => {
        called = true;
        return new Response('{}', { status: 200 });
      },
    });
    const result = await client.analyze('인도자 조금 키워줘', {
      kind: 'XR16',
      currentStyleId: 'worship',
      state: contextState(),
    });
    assert.equal(called, false);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'NO_KEY');
  });

  it('응답이 늦으면 시간 초과로 실패한다', async () => {
    const client = new LlmClient({
      apiKey: 'test-key',
      timeoutMs: 40,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    });
    const result = await client.analyze('인도자 조금 키워줘', {
      kind: 'XR16',
      currentStyleId: 'worship',
      state: contextState(),
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'TIMEOUT');
  });

  it('열쇠가 있을 때만 실제 호출을 한 번 확인한다', { skip: !process.env.GEMINI_API_KEY }, async () => {
    const client = new LlmClient();
    const result = await client.analyze('인도자 목소리가 먹먹하니까 맑게 빼주고 조금만 키워줘', {
      kind: 'XR16',
      currentStyleId: 'worship',
      state: contextState(),
    });
    assert.equal(result.ok, true);
  });
});

describe('오프라인 규칙과 자동 전환', () => {
  const phrases = [
    '인도자 조금 올려',
    '인도자 음소거',
    '찬양팀 스타일로 바꿔',
    '되울림 보호 켜',
    '방금 거 취소',
  ];

  it('다섯 가지 오프라인 명령을 0.01초 안에 알아듣는다', () => {
    const started = Date.now();
    const parsed = phrases.map((text) => parseOfflineRule(text));
    const elapsed = Date.now() - started;
    assert.ok(elapsed <= 10, `오프라인 해석이 ${elapsed}ms 걸렸습니다`);
    assert.equal(parsed[0]?.ok, true);
    assert.equal(parsed[1]?.ok, true);
    assert.equal(parsed[2]?.ok, true);
    assert.equal(parsed[3]?.ok, true);
    assert.equal(parsed[4]?.ok, true);
    if (parsed[0]?.ok && parsed[0].commands[0]?.action === 'FADER_DELTA') {
      assert.equal(parsed[0].commands[0].deltaDb, 1.5);
    }
    if (parsed[1]?.ok) assert.equal(parsed[1].commands[0]?.action, 'MUTE');
    if (parsed[2]?.ok && parsed[2].commands[0]?.action === 'APPLY_STYLE') {
      assert.equal(parsed[2].commands[0].styleId, 'worship');
    }
    if (parsed[3]?.ok && parsed[3].commands[0]?.action === 'FEEDBACK_MODE') {
      assert.equal(parsed[3].commands[0].mode, 2);
    }
    if (parsed[4]?.ok) assert.equal(parsed[4].commands[0]?.action, 'UNDO');
  });

  it('많이와 큰 숫자는 안전 범위로 자른다', () => {
    const many = parseOfflineRule('인도자 많이 내려');
    const huge = parseOfflineRule('인도자 9데시벨 올려');
    assert.equal(many.ok, true);
    assert.equal(huge.ok, true);
    if (many.ok && many.commands[0]?.action === 'FADER_DELTA') assert.equal(many.commands[0].deltaDb, -4.5);
    if (huge.ok && huge.commands[0]?.action === 'FADER_DELTA') assert.equal(huge.commands[0].deltaDb, 5.5);
  });

  it('클라우드가 성공하면 CLOUD_AI를 고른다', async () => {
    const llm = new LlmClient({
      apiKey: 'test-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify([{ action: 'FADER_DELTA', targetRole: 'worship_leader', deltaDb: 1.5 }]) }],
                },
              },
            ],
          }),
          { status: 200 },
        ),
    });
    const router = new CommandRouter(llm);
    const state = createDefaultConsoleState('XR16');
    const routed = await router.route('인도자 조금 올려', {
      kind: 'XR16',
      currentStyleId: 'worship',
      state,
    });
    assert.equal(routed.ok, true);
    if (routed.ok) assert.equal(routed.engineUsed, 'CLOUD_AI');
  });

  it('키 없음·오류·시간 초과면 오프라인 규칙으로 넘어간다', async () => {
    const state = createDefaultConsoleState('XR16');
    const context = { kind: 'XR16', currentStyleId: 'default', state };

    const noKey = await new CommandRouter(new LlmClient({ apiKey: '' })).route('인도자 조금 올려', context);
    assert.equal(noKey.ok, true);
    if (noKey.ok) assert.equal(noKey.engineUsed, 'OFFLINE_RULE');

    const httpError = await new CommandRouter(
      new LlmClient({
        apiKey: 'test-key',
        fetchImpl: async () => new Response('nope', { status: 500 }),
      }),
    ).route('인도자 조금 올려', context);
    assert.equal(httpError.ok, true);
    if (httpError.ok) assert.equal(httpError.engineUsed, 'OFFLINE_RULE');

    const timeout = await new CommandRouter(
      new LlmClient({
        apiKey: 'test-key',
        timeoutMs: 40,
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const error = new Error('aborted');
              error.name = 'AbortError';
              reject(error);
            });
          }),
      }),
    ).route('인도자 조금 올려', context);
    assert.equal(timeout.ok, true);
    if (timeout.ok) assert.equal(timeout.engineUsed, 'OFFLINE_RULE');
  });

  it('인터컴 응답에 처리 엔진이 들어간다', async () => {
    const mock = new MockXr16({ port: 11041 });
    const adapter = new Xr16Adapter({ port: 11041, timeoutMs: 2000 });
    const engine = new Stage1Engine({
      adapter,
      llmClient: new LlmClient({ apiKey: '' }),
    });
    const server = new IntercomWsServer({ engine, port: 19101 });
    await mock.start();
    try {
      await engine.start();
      engine.assignRole('ch01', '인도자');
      await server.start();
      const socket = new WebSocket('ws://127.0.0.1:19101');
      const inbox: unknown[] = [];
      socket.on('message', (data) => inbox.push(JSON.parse(String(data))));
      await new Promise<void>((resolve, reject) => {
        socket.once('open', () => resolve());
        socket.once('error', reject);
      });
      socket.send(
        JSON.stringify({
          type: 'COMMAND_REQUEST',
          cmdId: 'route-1',
          sender: { name: '시험', role: 'AUDIO_ENG' },
          text: '인도자 조금 올려',
          isCommandButton: true,
          timestamp: Date.now(),
        }),
      );
      const started = Date.now();
      while (Date.now() - started < 2000 && !inbox.some((item) => (item as CommandResultMessage).type === 'COMMAND_RESULT')) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const ack = inbox.find((item) => (item as CommandAckMessage).type === 'COMMAND_ACK') as CommandAckMessage | undefined;
      const result = inbox.find((item) => (item as CommandResultMessage).type === 'COMMAND_RESULT') as
        | CommandResultMessage
        | undefined;
      assert.equal(ack?.status, 'ANALYZING');
      assert.equal(result?.engineUsed, 'OFFLINE_RULE');
      assert.equal(result?.status, 'APPLIED');
      socket.close();
    } finally {
      await server.stop();
      await engine.stop();
      await mock.stop();
    }
  });

  it('호출어 없는 일반 대화는 명령을 실행하지 않는다', async () => {
    assert.equal(acceptIntercomCommand('인도자 조금 올려'), null);
    assert.equal(acceptIntercomCommand('콘솔아 인도자 조금 올려'), '인도자 조금 올려');
    assert.equal(acceptIntercomCommand('음향, 전체 음소거'), '전체 음소거');
    assert.equal(acceptIntercomCommand('인도자 조금 올려', true), '인도자 조금 올려');

    const mock = new MockXr16({ port: 11042 });
    const adapter = new Xr16Adapter({ port: 11042, timeoutMs: 2000 });
    const engine = new Stage1Engine({
      adapter,
      llmClient: new LlmClient({ apiKey: '' }),
    });
    const server = new IntercomWsServer({ engine, port: 19102 });
    await mock.start();
    try {
      await engine.start();
      engine.assignRole('ch01', '인도자');
      const before = await engine.readFader('ch01');
      await server.start();
      const socket = new WebSocket('ws://127.0.0.1:19102');
      const inbox: unknown[] = [];
      socket.on('message', (data) => inbox.push(JSON.parse(String(data))));
      await new Promise<void>((resolve, reject) => {
        socket.once('open', () => resolve());
        socket.once('error', reject);
      });
      socket.send(
        JSON.stringify({
          type: 'COMMAND_REQUEST',
          cmdId: 'chat-1',
          sender: { name: '시험', role: 'AUDIO_ENG' },
          text: '인도자 조금 올려',
          timestamp: Date.now(),
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
      const after = await engine.readFader('ch01');
      assert.equal(inbox.length, 0);
      assert.ok(Math.abs(after - before) < 0.3);
      socket.close();
    } finally {
      await server.stop();
      await engine.stop();
      await mock.stop();
    }
  });
});

describe('조명용 오디오 분석', () => {
  it('조명 신호 값은 0과 1 사이로 자른다', () => {
    const pulse: LightPulseMessage = {
      type: 'LIGHT_PULSE',
      targetGroup: 'LOW_HIT',
      intensity: clampUnit(1.4),
      durationMs: 120,
    };
    assert.equal(pulse.intensity, 1);
    assert.equal(clampUnit(-0.2), 0);
  });

  it('가상 킥은 60~90Hz 에너지가 다른 대역보다 크다', () => {
    const mock = new MockAudioDevice();
    // 킥이 울리는 첫 구간을 봅니다
    const frame = mock.read(ANALYSIS_FRAME_SIZE)[0]!;
    const kickBand = bandEnergyDb(frame, ANALYSIS_SAMPLE_RATE, 60, 90);
    const otherBand = bandEnergyDb(frame, ANALYSIS_SAMPLE_RATE, 1000, 2000);
    assert.ok(kickBand > otherBand + 10, `킥 ${kickBand} / 다른 대역 ${otherBand}`);
  });

  it('가상 건반 음높낮이를 읽는다', () => {
    const mock = new MockAudioDevice();
    // 첫 음(130.81Hz)이 충분히 이어진 뒤를 봅니다
    mock.read(Math.floor(ANALYSIS_SAMPLE_RATE * 0.04));
    const frame = mock.read(ANALYSIS_FRAME_SIZE)[4]!;
    const pitch = detectPitchHz(frame, ANALYSIS_SAMPLE_RATE);
    assert.ok(Math.abs(pitch - 130.81) < 12, `읽은 음높낮이 ${pitch}`);
  });

  it('attack과 release가 신호를 바로 튀지 않게 한다', () => {
    const state = { value: 0 };
    const risen = followEnvelope(state, 1, 20, 80, 200);
    assert.ok(risen > 0 && risen < 1, `올라간 값 ${risen}`);
    const fallen = followEnvelope(state, 0, 20, 80, 200);
    assert.ok(fallen > 0 && fallen < risen, `내려간 값 ${fallen}`);
  });

  it('장치 목록 조회는 예외 없이 끝난다', async () => {
    const devices = await listAudioDevices();
    assert.ok(Array.isArray(devices));
    for (const device of devices) {
      assert.ok(device.id);
      assert.ok(device.name);
      assert.ok(device.inputChannels > 0);
    }
  });

  it('가상 장치를 열면 채널별 스트림을 받는다', async () => {
    const stream = await openAudioStream(MOCK_AUDIO_DEVICE_ID);
    try {
      assert.equal(stream.source, 'mock');
      assert.equal(stream.channelCount, 8);
      const channels = stream.read(ANALYSIS_FRAME_SIZE);
      assert.equal(channels.length, 8);
      const kickBand = bandEnergyDb(channels[0]!, ANALYSIS_SAMPLE_RATE, 60, 90);
      const otherBand = bandEnergyDb(channels[0]!, ANALYSIS_SAMPLE_RATE, 1000, 2000);
      assert.ok(kickBand > otherBand + 10);
    } finally {
      stream.close();
    }
  });

  it('없는 실제 장치를 열어도 예외 없이 끝난다', async () => {
    const stream = await openAudioStream('없는-장치');
    try {
      assert.equal(stream.source, 'unavailable');
      assert.deepEqual(stream.read(ANALYSIS_FRAME_SIZE), []);
    } finally {
      stream.close();
    }
  });

  it('실제 입력 장치를 열면 빈 스트림이 아니라 샘플이 들어온다', async () => {
    const devices = await listAudioDevices();
    // 콘솔이 없어도 웹캠·독 입력으로 수신 경로를 확인합니다
    const preferred =
      devices.find((item) => /webcam|웹캠|dock|독/i.test(item.name)) ??
      devices.find((item) => item.inputChannels > 0);
    if (!preferred) {
      assert.fail('이 컴퓨터에 입력 장치가 없어 실제 수신을 확인할 수 없습니다');
    }
    const stream = await openAudioStream(preferred.id);
    try {
      assert.equal(stream.source, 'usb');
      assert.ok(stream.channelCount >= 1);
      const ready = await stream.waitForFrames(ANALYSIS_FRAME_SIZE, 2000);
      assert.equal(ready, true, '실제 장치에서 분석 한 칸만큼의 샘플이 와야 합니다');
      assert.ok(stream.receivedFrames > 0, `받은 샘플 수 ${stream.receivedFrames}`);
      const channels = stream.read(ANALYSIS_FRAME_SIZE);
      assert.equal(channels.length, stream.channelCount);
      for (const channel of channels) {
        assert.equal(channel.length, ANALYSIS_FRAME_SIZE);
      }
    } finally {
      stream.close();
    }
  });

  it('작업 스레드에서도 킥 대역을 계산한다', async () => {
    const mock = new MockAudioDevice();
    const frame = mock.read(ANALYSIS_FRAME_SIZE)[0]!;
    const worker = createAnalysisWorker();
    try {
      const result = await new Promise<{ bandDb: number; pitchHz: number }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('작업 스레드 응답이 없습니다')), 2000);
        worker.once('message', (message: { bandDb: number; pitchHz: number }) => {
          clearTimeout(timer);
          resolve(message);
        });
        worker.once('error', reject);
        worker.postMessage({
          samples: Array.from(frame),
          sampleRate: ANALYSIS_SAMPLE_RATE,
          lowHz: 60,
          highHz: 90,
        });
      });
      assert.ok(result.bandDb > -40, `작업 스레드 킥 에너지 ${result.bandDb}`);
    } finally {
      await worker.terminate();
    }
  });

  it('킥 규칙이 조명 펄스 신호를 계산한다', () => {
    const mock = new MockAudioDevice();
    const frames = mock.read(ANALYSIS_FRAME_SIZE);
    const envelope = { value: 0 };
    const kick = analyzeChannel(1, frames[0]!, ANALYSIS_SAMPLE_RATE, { lowHz: 60, highHz: 90 }, envelope, 20, 80);
    const rule: AudioLightRule = {
      id: 'kick-pulse',
      condition: { kind: 'FREQ_BAND', channel: 1, lowHz: 60, highHz: 90, thresholdDb: -40 },
      attackMs: 20,
      releaseMs: 80,
      cooldownMs: 100,
      output: 'LIGHT_PULSE',
      durationMs: 120,
    };
    const started = Date.now();
    const messages = new LightRuleEvaluator().evaluate([rule], [kick], 1000, true);
    assert.ok(Date.now() - started < 30);
    assert.equal(messages.some((item) => item.type === 'LIGHT_PULSE'), true);
    assert.equal(messages.some((item) => item.type === 'LIGHT_SYNC_STATE'), true);
  });
});

describe('조명 규칙과 전송', () => {
  it('가상 킥이 조명 펄스를 만든다', () => {
    const engine = new LightRuleEngine();
    engine.setEnabled(true);
    const channels = analyzeMockWindow(new MockAudioDevice());
    const messages = engine.evaluate(channels, 1000);
    const pulse = messages.find((item) => item.type === 'LIGHT_PULSE');
    assert.ok(pulse && pulse.type === 'LIGHT_PULSE');
    assert.equal(pulse.targetGroup, 'LOW_HIT');
  });

  it('가상 건반 스펙트럼 무게중심을 색상 값으로 바꾼다', () => {
    const mock = new MockAudioDevice();
    mock.read(ANALYSIS_SAMPLE_RATE / 10);
    const engine = new LightRuleEngine();
    engine.setEnabled(true);
    const messages = engine.evaluate(analyzeMockWindow(mock), 1200);
    const color = messages.find((item) => item.type === 'LIGHT_COLOR_SHIFT' && item.source === 'KEYS_CENTROID');
    assert.ok(color && color.type === 'LIGHT_COLOR_SHIFT');
    assert.equal(color.source, 'KEYS_CENTROID');
    assert.ok(color.normalizedValue >= 0 && color.normalizedValue <= 1);
  });

  it('인도자 음량과 드럼이 1초 유지되면 후렴 프리셋을 만든다', () => {
    const engine = new LightRuleEngine();
    engine.setEnabled(true);
    const quiet = chorusFrame(0.2, 0.7);
    const loud = chorusFrame(0.7, 0.7);
    engine.evaluate(quiet, 0);
    engine.evaluate(loud, 100);
    const early = engine.evaluate(loud, 900);
    assert.equal(early.some((item) => item.type === 'LIGHT_PRESET_TRIGGER'), false);
    const ready = engine.evaluate(loud, 1200);
    const preset = ready.find((item) => item.type === 'LIGHT_PRESET_TRIGGER');
    assert.ok(preset && preset.type === 'LIGHT_PRESET_TRIGGER');
    assert.equal(preset.mood, 'CHORUS_BRIGHT');
  });

  it('후렴 프리셋은 4초 동안 다시 실행하지 않는다', () => {
    const engine = new LightRuleEngine();
    engine.setEnabled(true);
    engine.evaluate(chorusFrame(0.2, 0.7), 0);
    engine.evaluate(chorusFrame(0.7, 0.7), 100);
    const first = engine.evaluate(chorusFrame(0.7, 0.7), 1200);
    assert.equal(first.some((item) => item.type === 'LIGHT_PRESET_TRIGGER'), true);
    const blocked = engine.evaluate(chorusFrame(0.7, 0.7), 1200 + CHORUS_PRESET_COOLDOWN_MS - 10);
    assert.equal(blocked.some((item) => item.type === 'LIGHT_PRESET_TRIGGER'), false);
    const again = engine.evaluate(chorusFrame(0.7, 0.7), 1200 + CHORUS_PRESET_COOLDOWN_MS);
    assert.equal(again.some((item) => item.type === 'LIGHT_PRESET_TRIGGER'), true);
  });

  it('killSwitch를 켜면 조명 자동 신호가 바로 멈춘다', () => {
    const engine = new LightRuleEngine();
    engine.setEnabled(true);
    engine.setKillSwitch(true);
    const messages = engine.evaluate(analyzeMockWindow(new MockAudioDevice()), 1000);
    assert.equal(messages.some((item) => item.type === 'LIGHT_PULSE'), false);
    assert.equal(messages.some((item) => item.type === 'LIGHT_COLOR_SHIFT'), false);
    assert.equal(messages.some((item) => item.type === 'LIGHT_PRESET_TRIGGER'), false);
  });

  it('설교로 바꾸면 소리-조명 연동이 꺼진다', async () => {
    const mock = new MockXr16({ port: 11048 });
    const adapter = new Xr16Adapter({ port: 11048, timeoutMs: 2000 });
    const dir = await mkdtemp(path.join(os.tmpdir(), 'smartmix-light-style-'));
    const bridge = new LightBridge({ host: '127.0.0.1', wsPort: 19122, oscPort: 19123 });
    const rules = new LightRuleEngine();
    const engine = new Stage1Engine({
      adapter,
      styleRampMs: 40,
      stylesDir: dir,
      lightSync: {
        setEnabled(enabled: boolean) {
          bridge.setEnabled(enabled);
          rules.setEnabled(enabled);
        },
        isEnabled() {
          return bridge.isEnabled() && rules.isEnabled();
        },
      },
    });
    await mock.start();
    try {
      await engine.start();
      const worship = await engine.applyStyle('worship');
      assert.equal(worship.status, 'APPLIED');
      assert.equal(engine.isAudioLightSyncEnabled(), true);
      const sermon = await engine.applyStyle('sermon');
      assert.equal(sermon.status, 'APPLIED');
      assert.equal(engine.isAudioLightSyncEnabled(), false);
      const prayer = await engine.applyStyle('prayer');
      assert.equal(prayer.status, 'APPLIED');
      assert.equal(engine.isAudioLightSyncEnabled(), true);
      const video = await engine.applyStyle('video');
      assert.equal(video.status, 'APPLIED');
      assert.equal(engine.isAudioLightSyncEnabled(), false);
    } finally {
      await engine.stop();
      await mock.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('조명 신호는 초당 30회를 넘기지 않는다', async () => {
    const bridge = new LightBridge({ host: '127.0.0.1', wsPort: 19124, oscHost: '127.0.0.1', oscPort: 19125 });
    await bridge.start();
    bridge.setEnabled(true);
    try {
      const burst: LightMessage[] = Array.from({ length: 40 }, () => ({
        type: 'LIGHT_PULSE',
        targetGroup: 'LOW_HIT',
        intensity: 0.5,
        durationMs: 80,
      }));
      const sent = await bridge.send(burst);
      assert.equal(sent, LIGHT_SEND_LIMIT_PER_SEC);
    } finally {
      await bridge.stop();
    }
  });

  it('WebSocket과 OSC로 조명 신호를 로컬 수신기에 보낸다', async () => {
    const bridge = new LightBridge({ host: '127.0.0.1', wsPort: 19126, oscHost: '127.0.0.1', oscPort: 19127 });
    const osc = await createOscReceiver(19127);
    await bridge.start();
    bridge.setEnabled(true);
    const socket = new WebSocket('ws://127.0.0.1:19126');
    const received: LightMessage[] = [];
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('open', () => resolve());
        socket.once('error', reject);
      });
      socket.on('message', (data) => {
        received.push(JSON.parse(String(data)) as LightMessage);
      });
      const payload: LightMessage[] = [
        { type: 'LIGHT_PULSE', targetGroup: 'LOW_HIT', intensity: 0.8, durationMs: 120 },
        { type: 'LIGHT_COLOR_SHIFT', source: 'KEYS_CENTROID', normalizedValue: 0.14 },
        { type: 'LIGHT_PRESET_TRIGGER', mood: 'CHORUS_BRIGHT', fadeMs: 300 },
      ];
      const sent = await bridge.send(payload);
      assert.equal(sent, 3);
      await waitMs(80);
      assert.equal(received.some((item) => item.type === 'LIGHT_PULSE'), true);
      assert.equal(received.some((item) => item.type === 'LIGHT_COLOR_SHIFT'), true);
      assert.equal(received.some((item) => item.type === 'LIGHT_PRESET_TRIGGER'), true);
      assert.equal(osc.messages.some((item) => item.address === '/light/pulse'), true);
      assert.equal(osc.messages.some((item) => item.address === '/light/color'), true);
      assert.equal(osc.messages.some((item) => item.address === '/light/preset'), true);

      bridge.setEnabled(false);
      const blocked = await bridge.send(payload);
      assert.equal(blocked, 0);
      bridge.setEnabled(true);
      bridge.setKillSwitch(true);
      const killed = await bridge.send(payload);
      assert.equal(killed, 0);
    } finally {
      socket.close();
      await bridge.stop();
      await osc.close();
    }
  });

  it('자동 루프가 가상 킥을 보내고, 연동을 끄면 바로 멈춘다', async () => {
    const bridge = new LightBridge({ host: '127.0.0.1', wsPort: 19140, oscHost: '127.0.0.1', oscPort: 19141 });
    const rules = new LightRuleEngine();
    const loop = new LightSyncLoop({ rules, bridge, deviceId: MOCK_AUDIO_DEVICE_ID });
    await bridge.start();
    rules.setEnabled(true);
    bridge.setEnabled(true);
    const socket = new WebSocket('ws://127.0.0.1:19140');
    const received: LightMessage[] = [];
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('open', () => resolve());
        socket.once('error', reject);
      });
      socket.on('message', (data) => {
        received.push(JSON.parse(String(data)) as LightMessage);
      });
      await loop.start();
      const started = Date.now();
      while (Date.now() - started < 1500 && !received.some((item) => item.type === 'LIGHT_PULSE')) {
        await waitMs(30);
      }
      assert.equal(received.some((item) => item.type === 'LIGHT_PULSE'), true);
      rules.setEnabled(false);
      bridge.setEnabled(false);
      received.length = 0;
      await waitMs(400);
      assert.equal(received.some((item) => item.type === 'LIGHT_PULSE'), false);
      rules.setEnabled(true);
      bridge.setEnabled(true);
      rules.setKillSwitch(true);
      bridge.setKillSwitch(true);
      received.length = 0;
      await waitMs(400);
      assert.equal(received.some((item) => item.type === 'LIGHT_PULSE'), false);
    } finally {
      await loop.stop();
      socket.close();
      await bridge.stop();
    }
  });

  it('악기 없이 목소리만 2초 이어지면 멘트 상태를 만든다', () => {
    const engine = new LightRuleEngine();
    engine.setEnabled(true);
    engine.evaluate(talkFrame(0.6, 0.7), 0);
    const early = engine.evaluate(talkFrame(0.6, 0.05), 1000);
    assert.equal(early.some((item) => item.type === 'MUSIC_STATE' && item.state === 'TALK_CALM'), false);
    const ready = engine.evaluate(talkFrame(0.6, 0.05), 1000 + TALK_CALM_HOLD_MS);
    assert.equal(ready.some((item) => item.type === 'MUSIC_STATE' && item.state === 'TALK_CALM'), true);
    const back = engine.evaluate(talkFrame(0.6, 0.7), 1000 + TALK_CALM_HOLD_MS + 50);
    assert.equal(back.some((item) => item.type === 'MUSIC_STATE' && item.state === 'PLAYING'), true);
  });

  it('연동을 끄면 꺼짐 상태를 알린다', () => {
    const engine = new LightRuleEngine();
    engine.setEnabled(true);
    engine.evaluate(analyzeMockWindow(new MockAudioDevice()), 1000);
    engine.setEnabled(false);
    const messages = engine.evaluate(analyzeMockWindow(new MockAudioDevice()), 1100);
    assert.equal(messages.some((item) => item.type === 'MUSIC_STATE' && item.state === 'OFF'), true);
    assert.equal(messages.some((item) => item.type === 'LIGHT_PULSE'), false);
  });

  it('XR16 메인 2채널은 미터와 합치는 방식으로 고른다', () => {
    assert.equal(resolveLightInputMode('XR16', 2), 'stereo-meters');
    assert.equal(resolveLightInputMode('UI12', 2), 'stereo-meters');
    assert.equal(resolveLightInputMode('M32', 32), 'multitrack');
    assert.equal(resolveLightInputMode('XR16', 8), 'multitrack');
  });

  it('XR16 미터는 페이더가 아니라 콘솔 OSC에서 읽는다', async () => {
    const mock = new MockXr16({ port: 11072 });
    const adapter = new Xr16Adapter({ port: 11072, timeoutMs: 2000 });
    await mock.start();
    try {
      await adapter.connect();
      await adapter.setChannelParam('ch01', 'faderDb', 0);
      mock.setMeter('ch01', -18);
      mock.setMeter('ch02', -42);
      const meters = await adapter.refreshMeters();
      assert.ok(Math.abs((meters.ch01 ?? 0) - -18) < 0.2, `ch01 미터 ${meters.ch01}`);
      assert.ok(Math.abs((meters.ch02 ?? 0) - -42) < 0.2, `ch02 미터 ${meters.ch02}`);
      const fader = Number(await adapter.readBackParam('ch01', 'faderDb'));
      assert.ok(Math.abs(fader - 0) < 0.3);
    } finally {
      await adapter.disconnect();
      await mock.stop();
    }
  });

  it('Ui12 미터는 페이더가 아니라 콘솔에서 읽는다', async () => {
    const mock = new MockUi24r({ port: 18092, kind: 'UI12' });
    const adapter = new UiSeriesAdapter({ port: 18092, kind: 'UI12', timeoutMs: 2000 });
    await mock.start();
    try {
      await adapter.connect();
      await adapter.setChannelParam('ch01', 'faderDb', -6);
      mock.setMeter('ch01', -21);
      mock.setMeter('ch03', -48);
      const meters = await adapter.refreshMeters();
      assert.ok(Math.abs((meters.ch01 ?? 0) - -21) < 0.2, `ch01 미터 ${meters.ch01}`);
      assert.ok(Math.abs((meters.ch03 ?? 0) - -48) < 0.2, `ch03 미터 ${meters.ch03}`);
    } finally {
      await adapter.disconnect();
      await mock.stop();
    }
  });

  it('엔진 미터는 페이더가 아니라 콘솔 미터를 따른다', async () => {
    const mock = new MockXr16({ port: 11073 });
    const adapter = new Xr16Adapter({ port: 11073, timeoutMs: 2000 });
    const engine = new Stage1Engine({ adapter });
    await mock.start();
    try {
      await engine.start();
      mock.setMeter('ch01', -15);
      await adapter.setChannelParam('ch01', 'faderDb', -3);
      const meters = await engine.refreshConsoleMeters();
      assert.ok(Math.abs((meters.ch01 ?? 0) - -15) < 0.2, `엔진 미터 ${meters.ch01}`);
      assert.notEqual(meters.ch01, -3);
    } finally {
      await engine.stop();
      await mock.stop();
    }
  });

  it('메인 2채널과 콘솔 미터를 합치면 미터가 큰 채널이 더 크게 반응한다', () => {
    const left = new Float32Array(ANALYSIS_FRAME_SIZE);
    const right = new Float32Array(ANALYSIS_FRAME_SIZE);
    for (let i = 0; i < left.length; i += 1) {
      left[i] = 0.2;
      right[i] = 0.2;
    }
    const channels = combineStereoWithMeters(
      [left, right],
      { ch01: -6, ch02: -54 },
      ANALYSIS_SAMPLE_RATE,
      new Map(),
    );
    const loud = channels.find((item) => item.channel === 1);
    const quiet = channels.find((item) => item.channel === 2);
    assert.ok(loud && quiet);
    assert.ok(loud.envelope > quiet.envelope, `큰 미터 ${loud.envelope} / 작은 미터 ${quiet.envelope}`);
  });

  it('수동 조작이 오면 해당 신호를 보류하고, 시간이 지나면 다시 보낸다', async () => {
    const bridge = new LightBridge({ host: '127.0.0.1', wsPort: 19170, oscHost: '127.0.0.1', oscPort: 19171 });
    await bridge.start();
    bridge.setEnabled(true);
    const socket = new WebSocket('ws://127.0.0.1:19170');
    const received: LightMessage[] = [];
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('open', () => resolve());
        socket.once('error', reject);
      });
      socket.on('message', (data) => {
        received.push(JSON.parse(String(data)) as LightMessage);
      });
      socket.send(
        JSON.stringify({
          type: 'MANUAL_OVERRIDE',
          active: true,
          targetZones: ['LOW_HIT'],
          durationSec: 0.3,
        }),
      );
      await waitMs(40);
      const held = await bridge.send([
        { type: 'LIGHT_PULSE', targetGroup: 'LOW_HIT', intensity: 0.8, durationMs: 120 },
      ]);
      assert.equal(held, 0);
      await waitMs(350);
      const resumed = await bridge.send([
        { type: 'LIGHT_PULSE', targetGroup: 'LOW_HIT', intensity: 0.8, durationMs: 120 },
      ]);
      assert.equal(resumed, 1);
      await waitMs(80);
      assert.equal(received.some((item) => item.type === 'LIGHT_PULSE'), true);
    } finally {
      socket.close();
      await bridge.stop();
    }
  });
});

function analyzeMockWindow(mock: MockAudioDevice): ChannelAnalysis[] {
  const frames = mock.read(ANALYSIS_FRAME_SIZE);
  return frames.map((samples, index) =>
    analyzeChannel(
      index + 1,
      samples,
      ANALYSIS_SAMPLE_RATE,
      index === 0 ? { lowHz: 60, highHz: 90 } : { lowHz: 80, highHz: 1200 },
      { value: 0 },
      20,
      80,
    ),
  );
}

function talkFrame(leader: number, instruments: number): ChannelAnalysis[] {
  return [
    { channel: 1, bandDb: instruments > 0.2 ? -20 : -80, pitchHz: 0, envelope: instruments, centroidHz: 70, centroidNorm: 0, onset: false },
    { channel: 2, bandDb: -18, pitchHz: 220, envelope: leader, centroidHz: 220, centroidNorm: 0.1, onset: false },
    { channel: 3, bandDb: instruments > 0.2 ? -16 : -80, pitchHz: 0, envelope: instruments, centroidHz: 90, centroidNorm: 0, onset: false },
    { channel: 5, bandDb: instruments > 0.2 ? -22 : -80, pitchHz: 0, envelope: instruments, centroidHz: 261, centroidNorm: 0.14, onset: false },
  ];
}

function chorusFrame(leader: number, drums: number): ChannelAnalysis[] {
  return [
    { channel: 1, bandDb: -20, pitchHz: 70, envelope: drums, centroidHz: 70, centroidNorm: 0, onset: drums > 0.3 },
    { channel: 2, bandDb: -18, pitchHz: 220, envelope: leader, centroidHz: 220, centroidNorm: 0.1, onset: false },
    { channel: 3, bandDb: -16, pitchHz: 90, envelope: drums, centroidHz: 90, centroidNorm: 0, onset: drums > 0.3 },
    { channel: 5, bandDb: -22, pitchHz: 261.63, envelope: 0.4, centroidHz: 261.63, centroidNorm: 0.14, onset: false },
  ];
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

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


/** 콘솔 종류만 바꿔 끼우는 가짜 엔진. 인이어 버스 목록이 콘솔 기준으로 바뀌는지 볼 때 씁니다 */
function fakeIemEngine(kind: ConsoleKind) {
  let state = createDefaultConsoleState(kind);
  return {
    engine: {
      getUiState: async () => state,
      readIemBusMaster: async () => null,
      getIemCapabilities: () => ({
        method: 'OSC',
        methodLabel: 'OSC',
        sendLevel: true,
        sendMute: true,
        busMaster: true,
        meters: true,
      }),
    } as unknown as Stage1Engine,
    switchTo(next: ConsoleKind) {
      state = createDefaultConsoleState(next);
    },
  };
}

describe('개인 인이어 안내 페이지', () => {
  let tempDir = '';
  let previousStore: string | undefined;

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'smartmix-iem-guide-'));
    previousStore = process.env.SMART_MIX_IEM_STORE;
    process.env.SMART_MIX_IEM_STORE = path.join(tempDir, 'iem-config.json');
  });

  after(async () => {
    if (previousStore === undefined) delete process.env.SMART_MIX_IEM_STORE;
    else process.env.SMART_MIX_IEM_STORE = previousStore;
    await rm(tempDir, { recursive: true, force: true });
  });

  it('연주자 주소는 엔진 내부망 IP·8080·버스·접속 열쇠로 만든다', () => {
    assert.equal(buildIemUrl('192.168.0.20', 8080, 'aux3', 'abc123'), 'http://192.168.0.20:8080/iem/aux3?t=abc123');
  });

  it('100.x(테일스케일)·루프백은 현장 주소로 쓰지 않는다', () => {
    assert.equal(isFieldLanHost('192.168.1.5'), true);
    assert.equal(isFieldLanHost('10.0.0.7'), true);
    assert.equal(isFieldLanHost('172.20.1.1'), true);
    assert.equal(isFieldLanHost('172.32.1.1'), false);
    assert.equal(isFieldLanHost('100.101.2.3'), false);
    assert.equal(isFieldLanHost('127.0.0.1'), false);
    const v4 = (address: string) => ({
      address,
      netmask: '255.255.255.0',
      family: 'IPv4' as const,
      mac: '00:00:00:00:00:00',
      internal: false,
      cidr: null,
    });
    assert.equal(pickLanHost({ utun3: [v4('100.88.1.2')], en1: [v4('10.0.0.9')], en0: [v4('192.168.0.20')] }), '192.168.0.20');
    assert.equal(pickLanHost({ utun3: [v4('100.88.1.2')], en1: [v4('10.0.0.9')] }), '10.0.0.9');
    assert.equal(pickLanHost({ utun3: [v4('100.88.1.2')] }), '127.0.0.1');
  });

  it('콘솔 모델이 바뀌면 안내 카드가 그 콘솔 버스 수로 바뀌고 주소는 유지된다', async () => {
    const fake = fakeIemEngine('XR16');
    const hub = new IemHub(fake.engine);
    await hub.start();
    const counts: Record<string, number> = {};
    let aux1Url = '';
    for (const kind of ['XR16', 'X32', 'UI24R', 'UI12', 'M32'] as ConsoleKind[]) {
      fake.switchTo(kind);
      const buses = await hub.adminBuses();
      const state = await fake.engine.getUiState();
      const cards = buildIemGuideCards(buses, state.channels);
      counts[kind] = cards.length;
      assert.deepEqual(
        cards.map((card) => card.busId),
        Array.from({ length: cards.length }, (_, i) => `aux${i + 1}`),
      );
      for (const card of cards) {
        assert.match(card.url, new RegExp(`^http://[^/]+:8080/iem/${card.busId}\\?t=[0-9a-f]+$`));
        assert.doesNotMatch(card.url, /\/\/100\./);
      }
      assert.equal(cards[0]?.performerName, state.channels.ch01?.name);
      if (!aux1Url) aux1Url = cards[0]?.url ?? '';
      assert.equal(cards[0]?.url, aux1Url);
    }
    assert.deepEqual(counts, { XR16: 6, X32: 16, UI24R: 10, UI12: 4, M32: 16 });
  });

  it('화면에서 가상 XR16 → 가상 Ui24R로 바꾸면 인이어 버스가 6개에서 10개가 된다', async () => {
    const engine = new Stage1Engine({ adapter: new Xr16Adapter({ timeoutMs: 2500 }) });
    const runtime = new UiRuntime(engine);
    await runtime.startDefault();
    const hub = new IemHub(runtime.engine);
    try {
      await hub.start();
      assert.equal((await hub.adminBuses()).length, 6);
      await runtime.connectConsole('MOCK_UI24R', '127.0.0.1');
      hub.setEngine(runtime.engine);
      assert.equal((await hub.adminBuses()).length, 10);
    } finally {
      await runtime.stop();
    }
  });

  it('현장 HTTP는 /iem-guide 주소에 화면 파일을 돌려준다', async () => {
    const dist = path.join(tempDir, 'dist');
    await mkdir(dist, { recursive: true });
    await writeFile(path.join(dist, 'index.html'), '<div id="root">guide</div>');
    const server = await startHttp(dist, 18089, '127.0.0.1');
    try {
      const res = await fetch('http://127.0.0.1:18089/iem-guide');
      assert.equal(res.status, 200);
      assert.match(await res.text(), /guide/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 인이어 시험용 연주자 화면 대신 웹소켓으로 직접 말을 겁니다 */
async function openIemSocket(port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/iem-ws`);
  const inbox: Array<Record<string, unknown>> = [];
  socket.on('message', (data) => inbox.push(JSON.parse(String(data)) as Record<string, unknown>));
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  const waitFor = async (type: string, test: (message: Record<string, unknown>) => boolean = () => true) => {
    const started = Date.now();
    while (Date.now() - started < 4000) {
      const index = inbox.findIndex((message) => message.type === type && test(message));
      if (index >= 0) return inbox.splice(index, 1)[0] as Record<string, unknown>;
      await delay(20);
    }
    throw new Error(`${type} 응답이 없습니다`);
  };
  return {
    send: (message: Record<string, unknown>) => socket.send(JSON.stringify(message)),
    waitFor,
    clear: () => inbox.splice(0, inbox.length),
    close: () => socket.close(),
  };
}

describe('HiQnet · Si Performer', () => {
  it('HiQnet 메시지 길이와 값이 공개 자료와 맞고 다시 읽힌다', () => {
    const address = { node: 0x33, vd: 1, object: 4 };
    const set = encodeHiqnet({
      source: { node: 0x0a5e, vd: 0, object: 0 },
      dest: address,
      messageId: HIQNET_MSG.MULTI_PARAM_SET,
      payload: encodeMultiParamSet([{ pid: 81, type: HIQNET_TYPE.LONG, value: -640 }]),
    });
    assert.equal(set.length, 34);
    assert.equal(set.readUInt32BE(2), 34);
    const decoded = decodeHiqnet(set);
    assert.deepEqual(decoded.dest, address);
    assert.equal(decoded.errorCode, null);
    assert.deepEqual(decodeMultiParamSet(decoded.payload), [{ pid: 81, type: HIQNET_TYPE.LONG, value: -640 }]);

    const get = encodeHiqnet({
      source: { node: 0x0a5e, vd: 0, object: 0 },
      dest: address,
      messageId: HIQNET_MSG.MULTI_PARAM_GET,
      payload: encodeMultiParamGet([5]),
    });
    assert.equal(get.length, 29);
    assert.deepEqual(decodeMultiParamGet(decodeHiqnet(get).payload), [5]);

    assert.equal(encodeString('AB').length, 2 + 6);
    const named = encodeMultiParamSet([{ pid: 1, type: HIQNET_TYPE.STRING, value: '보컬 1' }]);
    assert.deepEqual(decodeMultiParamSet(named), [{ pid: 1, type: HIQNET_TYPE.STRING, value: '보컬 1' }]);

    const reader = new HiqnetFrameReader();
    const both = Buffer.concat([set, get]);
    assert.equal(reader.push(both.subarray(0, 10)).length, 0);
    assert.equal(reader.push(both.subarray(10)).length, 2);

    assert.deepEqual(parseHiqnetObject('1.0.0.4'), { node: null, vd: 1, object: 4 });
    assert.deepEqual(parseHiqnetObject('51.1.0.0.22'), { node: 51, vd: 1, object: 22 });
    assert.throws(() => parseHiqnetObject('1.x.0'));
    assert.equal(dbToSiLevel(-10), -640);
    assert.equal(siLevelToDb(-640), -10);
    assert.ok(siLevelToDb(dbToSiLevel(-200)) <= -90);
  });

  it('가상 Si Performer에 붙으면 노드를 배우고 세션 요청(Hello)을 거절한다', async () => {
    const mock = new MockSiPerformer({ port: 13814 });
    await mock.start();
    const client = new HiqnetClient({ host: '127.0.0.1', port: 13814 });
    try {
      await client.connect();
      assert.equal(client.getConsoleNode(), 0x33);
      const started = Date.now();
      while (mock.helloRefusals === 0 && Date.now() - started < 1500) await delay(20);
      assert.ok(mock.helloRefusals >= 1);
      const values = await client.get(1, 44, [1]);
      assert.equal(values.get(1)?.value, 'CH 1');
      await assert.rejects(() => client.get(1, 999, [1]), /HiQnet/);
    } finally {
      await client.close();
      await mock.stop();
    }
  });

  it('Si Performer 어댑터로 페이더·센드·버스 마스터를 바꾸고 다시 읽는다', async () => {
    const mock = new MockSiPerformer({ port: 13815 });
    await mock.start();
    const adapter = new SiPerformerAdapter({ port: 13815, timeoutMs: 1500 });
    try {
      await adapter.connect();
      const state = await adapter.getFullState();
      assert.equal(state.kind, 'SI_PERFORMER');
      assert.equal(Object.keys(state.channels).length, 32);
      assert.equal(state.buses.length, 14);
      assert.equal(state.channels.ch01?.name, 'CH 1');

      await adapter.setChannelParam('ch01', 'faderDb', -6);
      assert.equal(mock.read('1.0.0.22', 81), dbToSiLevel(-6));
      await adapter.setChannelParam('ch02', 'mute', true);
      assert.equal(mock.read('1.0.0.22', 2), 0);

      await adapter.setChannelDetail('ch03', { kind: 'send', busIndex: 2, field: 'levelDb' }, -12);
      assert.equal(mock.read(siMixSendsObject(3), 83), dbToSiLevel(-12));
      await adapter.setBusMaster(2, -3);
      assert.equal(mock.read('1.0.0.1', siBusMasterLevelPid(3)), dbToSiLevel(-3));
      assert.equal(await adapter.readBusMaster(2), -3);

      await assert.rejects(() => adapter.setChannelParam('ch01', 'hpfHz', 120), /지원 안 됨/);
      const caps = adapter.iemCapabilities();
      assert.equal(caps.method, 'HIQNET');
      assert.deepEqual(iemUnsupportedLabels(caps), ['미터']);

      let physical = 0;
      adapter.onPhysicalChange(() => {
        physical += 1;
      });
      mock.surfaceSet('1.0.0.22', 85, dbToSiLevel(-20));
      const started = Date.now();
      while (physical === 0 && Date.now() - started < 1500) await delay(20);
      assert.ok(physical >= 1);
    } finally {
      await adapter.disconnect();
      await mock.stop();
    }
  });

  it('인이어 설정에 적은 HiQnet 주소대로 QR 연주자가 콘솔을 조절한다', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'smartmix-iem-hiqnet-'));
    const previousStore = process.env.SMART_MIX_IEM_STORE;
    process.env.SMART_MIX_IEM_STORE = path.join(tempDir, 'iem-config.json');
    const mock = new MockSiPerformer({ port: 13816 });
    await mock.start();
    const fake = fakeIemEngine('XR16');
    const hub = new IemHub(fake.engine);
    const http = createServer((_req, res) => res.end('iem'));
    const iemWs = new IemWsServer(hub);
    iemWs.attachHttp(http);
    await new Promise<void>((resolve) => http.listen(18093, '127.0.0.1', () => resolve()));
    try {
      await hub.start();
      const route = { ...defaultSiPerformerRoute(2, '127.0.0.1'), port: 13816 };
      await hub.saveAdminBus({
        busId: 'aux1',
        enabled: true,
        pinCode: '2468',
        maxLevelDb: 0,
        control: { mixName: 'MIX 3', route: 'hiqnet', hiqnet: route },
      });
      const buses = await hub.adminBuses();
      const aux1 = buses.find((bus) => bus.busId === 'aux1');
      assert.equal(aux1?.control?.mixName, 'MIX 3');
      assert.equal(aux1?.capabilities.method, 'HIQNET');
      assert.equal(buses.find((bus) => bus.busId === 'aux2')?.capabilities.method, 'OSC');
      const cards = buildIemGuideCards(buses, (await fake.engine.getUiState()).channels);
      assert.equal(cards[0]?.mixName, 'MIX 3');
      assert.deepEqual(cards[0]?.unsupported, ['미터']);

      const client = await openIemSocket(18093);
      try {
        client.send({ type: 'IEM_HELLO', busId: 'aux1', accessToken: aux1?.accessToken ?? '' });
        await client.waitFor('IEM_NEED_PIN');
        client.send({ type: 'IEM_LOGIN', pin: '2468' });
        await client.waitFor('IEM_SESSION');
        const first = await client.waitFor('IEM_STATE');
        assert.equal(first.mixName, 'MIX 3');
        assert.equal((first.capabilities as { meters: boolean }).meters, false);

        client.send({ type: 'IEM_SET_SEND', channelId: 'ch01', levelDb: -12 });
        await client.waitFor('IEM_STATE', (message) =>
          (message.channels as Array<{ channelId: string; levelDb: number }>).some(
            (channel) => channel.channelId === 'ch01' && Math.abs(channel.levelDb - -12) < 0.3,
          ),
        );
        assert.equal(mock.read(siMixSendsObject(3), 81), dbToSiLevel(-12));

        client.send({ type: 'IEM_SET_SEND_MUTE', channelId: 'ch02', muted: true });
        await client.waitFor('IEM_STATE', (message) =>
          (message.channels as Array<{ channelId: string; muted: boolean }>).some(
            (channel) => channel.channelId === 'ch02' && channel.muted,
          ),
        );
        assert.equal(mock.read(siMixSendsObject(3), 2), 0);

        client.send({ type: 'IEM_SET_MASTER', levelDb: -4 });
        await client.waitFor('IEM_STATE', (message) => Math.abs(Number(message.masterDb) - -4) < 0.3);
        assert.equal(mock.read('1.0.0.1', siBusMasterLevelPid(3)), dbToSiLevel(-4));
      } finally {
        client.close();
      }

      await hub.saveAdminBus({
        busId: 'aux1',
        control: { mixName: 'MIX 3', route: 'hiqnet', hiqnet: { ...route, masterObject: '' } },
      });
      const limited = (await hub.adminBuses()).find((bus) => bus.busId === 'aux1');
      assert.equal(limited?.capabilities.busMaster, false);
      const again = await openIemSocket(18093);
      try {
        again.send({ type: 'IEM_HELLO', busId: 'aux1', accessToken: limited?.accessToken ?? '' });
        await again.waitFor('IEM_NEED_PIN');
        again.send({ type: 'IEM_LOGIN', pin: '2468' });
        await again.waitFor('IEM_STATE');
        again.send({ type: 'IEM_SET_MASTER', levelDb: -1 });
        const reject = await again.waitFor('IEM_REJECT');
        assert.match(String(reject.reason), /지원 안 됨/);
      } finally {
        again.close();
      }
    } finally {
      await iemWs.stop();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      await hub.stop();
      await mock.stop();
      if (previousStore === undefined) delete process.env.SMART_MIX_IEM_STORE;
      else process.env.SMART_MIX_IEM_STORE = previousStore;
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('화면에서 가상 Si Performer로 바꾸면 콘솔 연결로 14개 믹스를 HiQnet으로 조절한다', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'smartmix-iem-si-'));
    const previousStore = process.env.SMART_MIX_IEM_STORE;
    process.env.SMART_MIX_IEM_STORE = path.join(tempDir, 'iem-config.json');
    const engine = new Stage1Engine({ adapter: new Xr16Adapter({ timeoutMs: 2500 }) });
    const runtime = new UiRuntime(engine);
    await runtime.startDefault();
    const hub = new IemHub(runtime.engine);
    try {
      await hub.start();
      await runtime.connectConsole('MOCK_SI_PERFORMER', '127.0.0.1');
      hub.setEngine(runtime.engine);
      const buses = await hub.adminBuses();
      assert.equal(buses.length, 14);
      assert.equal(buses[0]?.capabilities.method, 'HIQNET');
      assert.equal((await runtime.engine.getUiState()).kind, 'SI_PERFORMER');
      assert.equal(await runtime.engine.applyIemSend('ch01', 0, 'levelDb', -9), true);
    } finally {
      await hub.stop();
      await runtime.stop();
      if (previousStore === undefined) delete process.env.SMART_MIX_IEM_STORE;
      else process.env.SMART_MIX_IEM_STORE = previousStore;
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('마스터 주소를 비운 HiQnet 경로는 마스터 조절을 "지원 안 됨"으로 거절한다', async () => {
    const pool = new HiqnetClientPool();
    const route = new HiqnetIemRoute(
      { ...defaultSiPerformerRoute(0, '127.0.0.1'), masterObject: '', sendOnPidBase: 0 },
      pool,
    );
    assert.deepEqual(iemUnsupportedLabels(route.capabilities()), ['채널 켜기·끄기', '내 마스터', '미터']);
    await assert.rejects(() => route.setMaster(0, -3), /이 콘솔에서는 지원 안 됨: 내 마스터/);
    await assert.rejects(() => route.setSend('ch01', 0, 'muted', true), /지원 안 됨/);
    await pool.closeAll();
  });
});


/** 시험용 인이어 현장: 가상 Si Performer + 시계를 손으로 움직이는 IemHub */
async function startIemField(port: number, httpPort: number, startAt: Date) {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'smartmix-iem-people-'));
  const keys = ['SMART_MIX_IEM_STORE', 'SMART_MIX_IEM_DEVICES_STORE', 'SMART_MIX_IEM_TEAMS_STORE', 'SMART_MIX_IEM_USERS_STORE'];
  const previous = keys.map((key) => process.env[key]);
  process.env.SMART_MIX_IEM_STORE = path.join(tempDir, 'iem-config.json');
  process.env.SMART_MIX_IEM_DEVICES_STORE = path.join(tempDir, 'iem-devices.json');
  process.env.SMART_MIX_IEM_TEAMS_STORE = path.join(tempDir, 'iem-teams.json');
  process.env.SMART_MIX_IEM_USERS_STORE = path.join(tempDir, 'iem-users.json');
  const mock = new MockSiPerformer({ port });
  await mock.start();
  const fake = fakeIemEngine('XR16');
  let now = startAt;
  const hub = new IemHub(fake.engine, { clock: () => now, tickMs: 0 });
  const http = createServer((_req, res) => res.end('iem'));
  const iemWs = new IemWsServer(hub);
  iemWs.attachHttp(http);
  await new Promise<void>((resolve) => http.listen(httpPort, '127.0.0.1', () => resolve()));
  await hub.start();
  for (const index of [0, 1]) {
    await hub.saveAdminBus({
      busId: `aux${index + 1}`,
      enabled: true,
      pinCode: '2468',
      maxLevelDb: 0,
      control: { mixName: `MIX ${index + 1}`, route: 'hiqnet', hiqnet: { ...defaultSiPerformerRoute(index, '127.0.0.1'), port } },
    });
  }
  const tokens = Object.fromEntries((await hub.adminBuses()).map((bus) => [bus.busId, bus.accessToken]));
  const sockets: Array<{ close(): void }> = [];
  const open = async (busId: string, deviceId: string) => {
    const client = await openIemSocket(httpPort);
    sockets.push(client);
    client.send({ type: 'IEM_HELLO', busId, accessToken: tokens[busId] ?? '', deviceId });
    return client;
  };
  const login = async (busId: string, deviceId: string, loginId: string, password: string, remember = false) => {
    const client = await open(busId, deviceId);
    const need = await client.waitFor('IEM_NEED_PIN');
    assert.equal(need.loginMode, 'user');
    client.send({ type: 'IEM_USER_LOGIN', loginId, password, remember });
    return client;
  };
  return {
    hub,
    mock,
    tempDir,
    open,
    login,
    setNow(next: Date) {
      now = next;
    },
    async stop() {
      for (const socket of sockets) socket.close();
      await iemWs.stop();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      await hub.stop();
      await mock.stop();
      keys.forEach((key, index) => {
        const value = previous[index];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      });
      await rm(tempDir, { recursive: true, force: true });
    },
  };
}

const DEVICE_A = 'a'.repeat(32);
const DEVICE_B = 'b'.repeat(32);
const DEVICE_C = 'c'.repeat(32);
/** 2026-12-27(일) 엔진 맥 현지 시각 */
const sunday = (h: number, m = 0, s = 0) => new Date(2026, 11, 27, h, m, s);

describe('개인 인이어 사용자·팀·자동 적용', () => {
  it('팀 규칙: 구성원·비구성원·중복 구성원·자정 넘는 시간대·수동 팀·팀 없음', () => {
    const config: IemTeamConfig = normalizeIemTeamConfig({
      teams: [
        { teamId: 'reh', name: '리허설', memberUserIds: ['ua', 'ub'], allowedBusIds: [], slots: [{ slotId: 's1', label: '', days: [0], start: '10:00', end: '12:00' }] },
        { teamId: 'svc', name: '예배', memberUserIds: ['ub', 'uc'], allowedBusIds: ['aux1'], slots: [{ slotId: 's2', label: '', days: [0], start: '12:00', end: '13:00' }] },
        { teamId: 'night', name: '철야', memberUserIds: ['ua'], allowedBusIds: [], slots: [{ slotId: 's3', label: '', days: [6], start: '23:00', end: '01:00' }] },
      ],
      adminPin: '9999',
    });
    const at11 = sunday(11);
    assert.equal(decideIemAccess(config, { userId: 'ua', busId: 'aux2', tempAllowUntil: null }, at11).allowed, true);
    assert.equal(decideIemAccess(config, { userId: 'ub', busId: 'aux2', tempAllowUntil: null }, at11).allowed, true);
    const outsider = decideIemAccess(config, { userId: 'uc', busId: 'aux1', tempAllowUntil: null }, at11);
    assert.equal(outsider.allowed, false);
    assert.equal(outsider.reason, '지금은 접속할 수 없습니다(현재 팀: 리허설)');
    const nobody = decideIemAccess(config, { userId: 'zz', busId: 'aux1', tempAllowUntil: null }, at11);
    assert.match(nobody.reason, /어느 팀에도 들어 있지 않은 사용자/);
    assert.match(decideIemAccess(config, { userId: null, busId: 'aux1', tempAllowUntil: null }, at11).reason, /개인 로그인/);
    const at1230 = sunday(12, 30);
    assert.equal(decideIemAccess(config, { userId: 'ub', busId: 'aux1', tempAllowUntil: null }, at1230).allowed, true);
    assert.match(decideIemAccess(config, { userId: 'ub', busId: 'aux2', tempAllowUntil: null }, at1230).reason, /이 믹스를 쓸 수 없습니다/);
    assert.equal(decideIemAccess(config, { userId: 'ua', busId: 'aux1', tempAllowUntil: null }, at1230).allowed, false);
    const temp = decideIemAccess(config, { userId: 'ua', busId: 'aux1', tempAllowUntil: sunday(13).toISOString() }, at1230);
    assert.equal(temp.mode, 'temp');
    const slot = config.teams[2]?.slots[0];
    assert.ok(slot);
    assert.equal(isSlotActive(slot, new Date(2026, 11, 26, 23, 30)), true);
    assert.equal(isSlotActive(slot, new Date(2026, 11, 27, 0, 30)), true);
    assert.equal(isSlotActive(slot, new Date(2026, 11, 27, 1, 30)), false);
    const manual = { ...config, manualTeamIds: ['svc'] };
    assert.equal(decideIemAccess(manual, { userId: 'ua', busId: 'aux1', tempAllowUntil: null }, at11).allowed, false);
    assert.equal(decideIemAccess(manual, { userId: 'uc', busId: 'aux1', tempAllowUntil: null }, at11).allowed, true);
    const open = decideIemAccess(normalizeIemTeamConfig({}), { userId: null, busId: 'aux1', tempAllowUntil: null }, at11);
    assert.equal(open.mode, 'open');
  });

  it('폰 「내 설정으로」 계획은 0 dB로 낮추고 없는 채널·못 하는 조작은 건너뛴다', () => {
    const preset: IemPersonalPreset = {
      name: '보컬',
      consoleKey: 'XR16',
      busId: 'aux1',
      savedAt: sunday(10).toISOString(),
      masterDb: 4,
      sends: [
        { channelId: 'ch01', levelDb: 6, muted: false },
        { channelId: 'ch99', levelDb: -3 },
      ],
    };
    const plan = planIemPresetApply(preset, {
      capabilities: { method: 'HIQNET', methodLabel: '', sendLevel: true, sendMute: false, busMaster: false, meters: false },
      channelIds: ['ch01', 'ch02'],
      maxLevelDb: 0,
    });
    assert.deepEqual(plan.sends, [{ channelId: 'ch01', levelDb: 0 }]);
    assert.equal(plan.masterDb, undefined);
    assert.deepEqual(plan.skippedMissing, ['ch99']);
    assert.deepEqual(plan.skippedUnsupported.sort(), ['내 마스터', '채널 켜기·끄기'].sort());
    assert.equal(plan.clampedCount, 1);
    const older = { ...preset, savedAt: sunday(9).toISOString() };
    const queued = queueIemPendingSync(queueIemPendingSync([], preset), older);
    assert.equal(queued.length, 1);
    assert.equal(queued[0]?.savedAt, preset.savedAt);
  });

  it('ARP 결과에서 MAC을 읽고 비공개(무작위) 주소를 알아본다', () => {
    assert.equal(parseArpMac('? (192.168.0.31) at 3a:1b:c:d:e:f on en0 ifscope [ethernet]'), '3a:1b:0c:0d:0e:0f');
    assert.equal(parseArpMac('? (192.168.0.31) at (incomplete) on en0 ifscope [ethernet]'), null);
    assert.equal(isRandomizedMac('3a:1b:0c:0d:0e:0f'), true);
    assert.equal(isRandomizedMac('a4:83:e7:00:00:01'), false);
  });

  it('개인 로그인: 비밀번호는 해시로만 저장, 틀린 비밀번호 거절, 로그인 유지·로그아웃·관리자 재설정', async () => {
    const stored = await hashPassword('pass1234');
    assert.doesNotMatch(stored, /pass1234/);
    assert.equal(await verifyPassword('pass1234', stored), true);
    assert.equal(await verifyPassword('pass1235', stored), false);

    const field = await startIemField(13817, 18094, sunday(11));
    try {
      const pinFirst = await field.open('aux1', DEVICE_A);
      assert.equal((await pinFirst.waitFor('IEM_NEED_PIN')).loginMode, 'pin');
      pinFirst.send({ type: 'IEM_LOGIN', pin: '2468' });
      await pinFirst.waitFor('IEM_SESSION');
      const alice = await field.hub.saveUser({ loginId: 'alice', displayName: '앨리스', part: '보컬', password: 'pass1234' });
      assert.match(String((await pinFirst.waitFor('IEM_CLOSED')).reason), /개인 로그인으로 바뀌어/);
      const saved = await readFile(path.join(field.tempDir, 'iem-users.json'), 'utf8');
      assert.doesNotMatch(saved, /pass1234/);
      assert.match(saved, /scrypt\$/);

      const pinNow = await field.open('aux1', DEVICE_A);
      await pinNow.waitFor('IEM_NEED_PIN');
      pinNow.send({ type: 'IEM_LOGIN', pin: '2468' });
      assert.match(String((await pinNow.waitFor('IEM_REJECT')).reason), /개인 아이디로 로그인/);

      const wrong = await field.login('aux1', DEVICE_A, 'alice', 'nope0000');
      assert.match(String((await wrong.waitFor('IEM_REJECT')).reason), /아이디나 비밀번호가 틀렸습니다/);

      const phone = await field.login('aux1', DEVICE_A, 'alice', 'pass1234', true);
      const session = await phone.waitFor('IEM_SESSION');
      assert.equal((session.user as { displayName: string }).displayName, '앨리스');
      const token = String(session.rememberToken);
      assert.match(token, /^[0-9a-f]{48}$/);
      assert.doesNotMatch(await readFile(path.join(field.tempDir, 'iem-users.json'), 'utf8'), new RegExp(token));
      const state = await phone.waitFor('IEM_STATE');
      assert.equal((state.user as { loginId: string }).loginId, 'alice');
      assert.equal(field.hub.adminDevices()[0]?.lastUserName, '앨리스');

      const again = await field.open('aux1', DEVICE_A);
      await again.waitFor('IEM_NEED_PIN');
      again.send({ type: 'IEM_TOKEN_LOGIN', token });
      await again.waitFor('IEM_SESSION');
      const otherDevice = await field.open('aux1', DEVICE_B);
      await otherDevice.waitFor('IEM_NEED_PIN');
      otherDevice.send({ type: 'IEM_TOKEN_LOGIN', token });
      assert.equal((await otherDevice.waitFor('IEM_NEED_PIN')).tokenInvalid, true);

      again.send({ type: 'IEM_LOGOUT' });
      await again.waitFor('IEM_LOGGED_OUT');
      const afterLogout = await field.open('aux1', DEVICE_A);
      await afterLogout.waitFor('IEM_NEED_PIN');
      afterLogout.send({ type: 'IEM_TOKEN_LOGIN', token });
      assert.equal((await afterLogout.waitFor('IEM_NEED_PIN')).tokenInvalid, true);

      await field.hub.resetUserPassword(alice.userId, 'newpass99');
      assert.match(String((await phone.waitFor('IEM_CLOSED')).reason), /관리자가 비밀번호를 바꿨습니다/);
      const old = await field.login('aux1', DEVICE_A, 'alice', 'pass1234');
      await old.waitFor('IEM_REJECT');
      const fresh = await field.login('aux1', DEVICE_A, 'alice', 'newpass99');
      await fresh.waitFor('IEM_SESSION');
    } finally {
      await field.stop();
    }
  });

  it('팀 시간: 구성원만 접속, 시간대가 바뀌면 비구성원 끊김, 중복 구성원 유지, 관리자 PIN 임시 허용', async () => {
    const field = await startIemField(13818, 18095, sunday(11));
    try {
      const alice = await field.hub.saveUser({ loginId: 'alice', displayName: '앨리스', part: '보컬', password: 'pass1234' });
      const bob = await field.hub.saveUser({ loginId: 'bob', displayName: '밥', part: '건반', password: 'pass1234' });
      const carol = await field.hub.saveUser({ loginId: 'carol', displayName: '캐럴', part: '드럼', password: 'pass1234' });
      await field.hub.saveUser({ loginId: 'dave', displayName: '데이브', part: '', password: 'pass1234' });
      await field.hub.saveTeams({
        teams: [
          { teamId: 'reh', name: '리허설', memberUserIds: [alice.userId, bob.userId], allowedBusIds: [], slots: [{ slotId: 's1', label: '', days: [0], start: '10:00', end: '12:00' }] },
          { teamId: 'svc', name: '예배', memberUserIds: [bob.userId, carol.userId], allowedBusIds: ['aux1'], slots: [{ slotId: 's2', label: '', days: [0], start: '12:00', end: '13:00' }] },
        ],
        adminPin: '9999',
      });
      const a = await field.login('aux2', DEVICE_A, 'alice', 'pass1234');
      await a.waitFor('IEM_SESSION');
      const b = await field.login('aux1', DEVICE_B, 'bob', 'pass1234');
      await b.waitFor('IEM_SESSION');
      const c = await field.login('aux1', DEVICE_C, 'carol', 'pass1234');
      const denied = await c.waitFor('IEM_DENIED');
      assert.equal(denied.reason, '지금은 접속할 수 없습니다(현재 팀: 리허설)');
      c.send({ type: 'IEM_SET_SEND', channelId: 'ch01', levelDb: -3 });
      await c.waitFor('IEM_REJECT');

      const d = await field.login('aux1', 'd'.repeat(32), 'dave', 'pass1234');
      const unregistered = await d.waitFor('IEM_DENIED');
      assert.match(String(unregistered.reason), /어느 팀에도 들어 있지 않은 사용자/);
      assert.equal(unregistered.adminPinEnabled, true);
      d.send({ type: 'IEM_ADMIN_PIN', pin: '1111' });
      assert.match(String((await d.waitFor('IEM_REJECT')).reason), /관리자 비밀번호가 틀렸습니다/);
      d.send({ type: 'IEM_ADMIN_PIN', pin: '9999' });
      await d.waitFor('IEM_SESSION');

      field.setNow(sunday(12, 0, 5));
      await field.hub.tick();
      assert.equal((await a.waitFor('IEM_CLOSED')).reason, '지금은 접속할 수 없습니다(현재 팀: 예배)');
      b.clear();
      b.send({ type: 'IEM_SET_SEND', channelId: 'ch01', levelDb: -6 });
      await b.waitFor('IEM_STATE');
      const c2 = await field.login('aux1', DEVICE_C, 'carol', 'pass1234');
      await c2.waitFor('IEM_SESSION');
      const users = field.hub.adminUsers();
      assert.deepEqual(users.find((user) => user.loginId === 'bob')?.teamNames, ['리허설', '예배']);
      assert.equal(users.find((user) => user.loginId === 'bob')?.connectedBusId, 'aux1');

      await field.hub.setManualTeams(['reh']);
      assert.match(String((await c2.waitFor('IEM_CLOSED')).reason), /현재 팀: 리허설/);
    } finally {
      await field.stop();
    }
  });

  it('폰↔메인 동기화: 폰 저장이 메인에 올라가고, 메인에서 고친 값이 폰에 내려가며, 오래된 값은 지고, 폰에서 적용할 때 0 dB 제한', async () => {
    const field = await startIemField(13819, 18096, sunday(11));
    try {
      const alice = await field.hub.saveUser({ loginId: 'alice', displayName: '앨리스', part: '보컬', password: 'pass1234' });
      const phone = await field.login('aux1', DEVICE_A, 'alice', 'pass1234');
      await phone.waitFor('IEM_SESSION');
      assert.equal((await phone.waitFor('IEM_MAIN_PRESET')).preset, null);
      const state = await phone.waitFor('IEM_STATE');
      const consoleKey = String(state.consoleKey);
      const mine: IemPersonalPreset = {
        name: '앨리스',
        consoleKey,
        busId: 'aux1',
        savedAt: sunday(11).toISOString(),
        masterDb: -2,
        sends: [{ channelId: 'ch01', levelDb: -8, muted: false }],
      };
      phone.send({ type: 'IEM_SYNC_PRESET', preset: mine });
      assert.equal((await phone.waitFor('IEM_SYNC_RESULT')).accepted, true);
      let main = field.hub.adminUsers()[0]?.presets[0];
      assert.equal(main?.source, 'phone');
      assert.equal(main?.sends[0]?.levelDb, -8);

      field.setNow(sunday(11, 5));
      await field.hub.updateUserPreset(alice.userId, { consoleKey, busId: 'aux1', sends: [{ channelId: 'ch01', levelDb: -4, muted: false }] });
      const pushed = await phone.waitFor('IEM_MAIN_PRESET', (message) => message.preset !== null);
      assert.equal((pushed.preset as IemPersonalPreset).source, 'main');
      assert.equal((pushed.preset as IemPersonalPreset).sends[0]?.levelDb, -4);

      phone.send({ type: 'IEM_SYNC_PRESET', preset: { ...mine, savedAt: sunday(11, 1).toISOString() } });
      const lost = await phone.waitFor('IEM_SYNC_RESULT');
      assert.equal(lost.accepted, false);
      assert.equal((lost.preset as IemPersonalPreset).source, 'main');
      main = field.hub.adminUsers()[0]?.presets[0];
      assert.equal(main?.sends[0]?.levelDb, -4);

      const secondPhone = await field.login('aux1', DEVICE_B, 'alice', 'pass1234');
      const down = await secondPhone.waitFor('IEM_MAIN_PRESET');
      assert.equal((down.preset as IemPersonalPreset).sends[0]?.levelDb, -4);

      phone.send({
        type: 'IEM_APPLY_PRESET',
        sends: [
          { channelId: 'ch01', levelDb: 6 },
          { channelId: 'ch99', levelDb: -3 },
        ],
        masterDb: 3,
      });
      const result = await phone.waitFor('IEM_PRESET_RESULT');
      assert.deepEqual(result.skippedMissing, ['ch99']);
      assert.equal(result.appliedMaster, true);
      assert.equal(field.mock.read(siMixSendsObject(1), 81), dbToSiLevel(0));
      assert.equal(field.mock.read('1.0.0.1', siBusMasterLevelPid(1)), dbToSiLevel(0));
    } finally {
      await field.stop();
    }
  });

  it('팀 시간 자동 적용(스마트큐 방식): 예고 → 자동 GO 페이드 → 기록, 대기·GO, 건너뛰기, 취소, 되돌리기', async () => {
    const field = await startIemField(13820, 18097, sunday(11, 59, 0));
    try {
      const hub = field.hub;
      const alice = await hub.saveUser({ loginId: 'alice', displayName: '앨리스', part: '보컬', password: 'pass1234' });
      const consoleKey = 'HIQNET:127.0.0.1:13820';
      await hub.saveTeams({
        teams: [
          { teamId: 'svc', name: '예배', memberUserIds: [alice.userId], allowedBusIds: [], slots: [{ slotId: 's1', label: '', days: [0], start: '12:00', end: '13:00' }] },
        ],
        autoApply: true,
        fadeSec: 1,
      });
      const preset = await hub.saveUserPreset(alice.userId, 'aux1');
      assert.equal(preset.consoleKey, consoleKey);
      await hub.updateUserPreset(alice.userId, {
        consoleKey,
        busId: 'aux1',
        masterDb: 5,
        sends: [{ channelId: 'ch01', levelDb: -10, muted: false }],
      });
      field.mock.surfaceSet(siMixSendsObject(1), 81, dbToSiLevel(-30));

      field.setNow(sunday(12, 10));
      await hub.saveTeams(hub.teamConfig());
      await hub.tick();
      assert.equal(hub.cueStatus().log.some((entry) => entry.kind === 'AUTO_GO'), false);
      assert.equal(field.mock.read(siMixSendsObject(1), 81), dbToSiLevel(-30));
      field.setNow(sunday(13, 0, 1));
      await hub.tick();
      field.setNow(sunday(11, 59, 0));
      await hub.saveTeams(hub.teamConfig());
      await hub.tick();
      field.setNow(sunday(11, 59, 31));
      await hub.tick();
      field.setNow(sunday(11, 59, 50));
      await hub.tick();
      let log = hub.cueStatus().log;
      assert.equal(log.filter((entry) => entry.kind === 'STANDBY').length, 2);

      field.setNow(sunday(12, 0, 1));
      await hub.tick();
      log = hub.cueStatus().log;
      assert.ok(log.some((entry) => entry.kind === 'AUTO_GO' && /aux1←앨리스/.test(entry.text)));
      assert.ok(log.some((entry) => entry.kind === 'DONE'));
      assert.equal(field.mock.read(siMixSendsObject(1), 81), dbToSiLevel(-10));
      assert.equal(field.mock.read('1.0.0.1', siBusMasterLevelPid(1)), dbToSiLevel(0));

      await hub.cueUndo();
      assert.equal(field.mock.read(siMixSendsObject(1), 81), dbToSiLevel(-30));
      assert.ok(hub.cueStatus().log.some((entry) => entry.kind === 'UNDO'));

      field.setNow(sunday(13, 0, 1));
      await hub.tick();
      await hub.saveTeams({ ...hub.teamConfig(), autoApply: false });
      field.setNow(sunday(13, 5));
      hub.cueSkip('svc');
      assert.equal(hub.cueStatus().upcoming.find((item) => item.teamId === 'svc')?.skipped, true);
      field.setNow(new Date(2027, 0, 3, 12, 0, 2));
      await hub.tick();
      assert.ok(hub.cueStatus().log.some((entry) => entry.kind === 'SKIP' && /적용하지 않았습니다/.test(entry.text)));
      assert.equal(field.mock.read(siMixSendsObject(1), 81), dbToSiLevel(-30));

      field.setNow(new Date(2027, 0, 3, 13, 0, 1));
      await hub.tick();
      field.setNow(new Date(2027, 0, 10, 12, 0, 2));
      await hub.tick();
      assert.deepEqual(hub.cueStatus().waitingTeamIds, ['svc']);
      assert.ok(hub.cueStatus().log.some((entry) => entry.kind === 'WAIT'));
      await hub.saveTeams({ ...hub.teamConfig(), fadeSec: 3 });
      await hub.cueGo('svc');
      await delay(400);
      assert.ok(hub.cueStatus().running);
      hub.cueCancel();
      const started = Date.now();
      while (hub.cueStatus().running && Date.now() - started < 5000) await delay(50);
      assert.ok(hub.cueStatus().log.some((entry) => entry.kind === 'CANCEL'));
      assert.equal(field.mock.read(siMixSendsObject(1), 81), dbToSiLevel(-30));
    } finally {
      await field.stop();
    }
  });
});
