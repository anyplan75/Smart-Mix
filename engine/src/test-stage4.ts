/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 4단계 자동 검증.
 * 복합 문장, 타임아웃 전환, 전체 음소거 승인, 되돌리기를 인터컴으로 확인합니다.
 * 실제 인공지능 열쇠가 없어도 모의 응답으로 검사합니다.
 */

import WebSocket from 'ws';
import type {
  CommandAckMessage,
  CommandConfirmMessage,
  CommandRequestMessage,
  CommandResultMessage,
  CommandUndoMessage,
  IntercomMessage,
} from '@console-ai-hub/shared';
import { LLM_TIMEOUT_MS, LlmClient } from './ai/llm-client.js';
import { Xr16Adapter } from './adapters/xr16.js';
import { Stage1Engine } from './core/stage1-engine.js';
import { IntercomWsServer } from './server/intercom-ws.js';
import { MockXr16 } from './simulator/mock-xr16.js';

const HOST_CHANNEL = 'ch01';

interface ScenarioResult {
  name: string;
  ok: boolean;
  detail: string;
}

class IntercomClient {
  private socket: WebSocket;
  private inbox: IntercomMessage[] = [];
  private waiters: Array<(message: IntercomMessage) => void> = [];

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on('message', (data) => {
      const message = JSON.parse(String(data)) as IntercomMessage;
      const waiter = this.waiters.shift();
      if (waiter) waiter(message);
      else this.inbox.push(message);
    });
  }

  static async connect(port: number): Promise<IntercomClient> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', (error) => reject(error));
    });
    return new IntercomClient(socket);
  }

  send(message: IntercomMessage): void {
    this.socket.send(JSON.stringify(message));
  }

  async next(timeoutMs = 4000): Promise<IntercomMessage> {
    const queued = this.inbox.shift();
    if (queued) return queued;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('서버 응답이 없습니다')), timeoutMs);
      this.waiters.push((message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
  }

  close(): void {
    this.socket.close();
  }
}

function request(cmdId: string, text: string): CommandRequestMessage {
  return {
    type: 'COMMAND_REQUEST',
    cmdId,
    sender: { name: '음향감독', role: 'AUDIO_ENG' },
    text,
    timestamp: Date.now(),
  };
}

/** 모의 인공지능이 돌려줄 Gemini 모양의 응답입니다 */
function geminiResponse(commands: unknown): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify(commands) }] } }],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

async function main(): Promise<void> {
  console.log('4단계 자동 검증을 시작합니다.');
  const results: ScenarioResult[] = [];
  results.push(await scenarioComplexPhrase());
  results.push(await scenarioTimeoutFallback());
  const mute = await scenarioMuteConfirm();
  results.push(mute.result);
  if (mute.ready) {
    results.push(await scenarioMuteUndo(mute));
  } else {
    results.push({
      name: '④ 전체 음소거 직후 되돌리기',
      ok: false,
      detail: '앞 시나리오가 준비되지 않아 되돌리기를 건너뛰었습니다',
    });
    await mute.cleanup();
  }

  console.log('');
  console.log('===== 4단계 검증 결과 =====');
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

async function scenarioComplexPhrase(): Promise<ScenarioResult> {
  const name = '① 복합 음향 표현의 EQ·페이더 동시 적용';
  const mock = new MockXr16({ port: 11044 });
  const adapter = new Xr16Adapter({ port: 11044, timeoutMs: 2500 });
  const engine = new Stage1Engine({
    adapter,
    llmClient: new LlmClient({
      apiKey: 'test-key',
      fetchImpl: async () =>
        geminiResponse([
          { action: 'EQ_ADJUST', targetRole: 'worship_leader', freqHz: 300, gainDeltaDb: -2, q: 1.8 },
          { action: 'EQ_ADJUST', targetRole: 'worship_leader', freqHz: 4000, gainDeltaDb: 1.5, q: 1.2 },
          { action: 'FADER_DELTA', targetRole: 'worship_leader', deltaDb: 1.5 },
        ]),
    }),
  });
  const server = new IntercomWsServer({ engine, port: 19104 });
  await mock.start();
  try {
    await engine.start();
    engine.assignRole(HOST_CHANNEL, '인도자');
    await adapter.setChannelParam(HOST_CHANNEL, 'faderDb', 0);
    await server.start();
    const client = await IntercomClient.connect(19104);
    const beforeFader = Number(await adapter.readBackParam(HOST_CHANNEL, 'faderDb'));
    const beforeLow = Number(await adapter.readBackDetail(HOST_CHANNEL, { kind: 'eq', band: 1, field: 'gainDb' }));
    const beforeHigh = Number(await adapter.readBackDetail(HOST_CHANNEL, { kind: 'eq', band: 3, field: 'gainDb' }));

    client.send(request('cmd-complex', '콘솔아 인도자 목소리가 먹먹하니까 맑게 빼주고 조금 올려줘'));
    const ack = (await client.next()) as CommandAckMessage;
    const resultMsg = (await client.next(6000)) as CommandResultMessage;
    const afterFader = Number(await adapter.readBackParam(HOST_CHANNEL, 'faderDb'));
    const afterLow = Number(await adapter.readBackDetail(HOST_CHANNEL, { kind: 'eq', band: 1, field: 'gainDb' }));
    const afterHigh = Number(await adapter.readBackDetail(HOST_CHANNEL, { kind: 'eq', band: 3, field: 'gainDb' }));
    client.close();

    const ok =
      ack.status === 'ANALYZING' &&
      resultMsg.type === 'COMMAND_RESULT' &&
      resultMsg.status === 'APPLIED' &&
      resultMsg.verifiedByConsole === true &&
      resultMsg.engineUsed === 'CLOUD_AI' &&
      Math.abs(afterFader - (beforeFader + 1.5)) < 0.35 &&
      Math.abs(afterLow - (beforeLow - 2)) < 0.4 &&
      Math.abs(afterHigh - (beforeHigh + 1.5)) < 0.4;
    return {
      name,
      ok,
      detail: ok
        ? `페이더 ${afterFader.toFixed(1)} dB, 저역 EQ ${afterLow.toFixed(1)} dB, 고역 EQ ${afterHigh.toFixed(1)} dB, 처리 ${resultMsg.engineUsed}`
        : `RESULT=${JSON.stringify(resultMsg)} fader=${afterFader} low=${afterLow} high=${afterHigh}`,
    };
  } finally {
    await server.stop();
    await engine.stop();
    await mock.stop();
  }
}

async function scenarioTimeoutFallback(): Promise<ScenarioResult> {
  const name = '② 인공지능 타임아웃 뒤 오프라인 규칙 전환';
  const mock = new MockXr16({ port: 11045 });
  const adapter = new Xr16Adapter({ port: 11045, timeoutMs: 2500 });
  const engine = new Stage1Engine({
    adapter,
    llmClient: new LlmClient({
      apiKey: 'test-key',
      timeoutMs: LLM_TIMEOUT_MS,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    }),
  });
  const server = new IntercomWsServer({ engine, port: 19105 });
  await mock.start();
  try {
    await engine.start();
    engine.assignRole(HOST_CHANNEL, '인도자');
    await adapter.setChannelParam(HOST_CHANNEL, 'faderDb', 0);
    await server.start();
    const client = await IntercomClient.connect(19105);
    const before = Number(await adapter.readBackParam(HOST_CHANNEL, 'faderDb'));
    const started = Date.now();
    client.send(request('cmd-timeout', '음향 인도자 2데시벨 올려'));
    const ack = (await client.next()) as CommandAckMessage;
    const resultMsg = (await client.next(8000)) as CommandResultMessage;
    const elapsed = Date.now() - started;
    const after = Number(await adapter.readBackParam(HOST_CHANNEL, 'faderDb'));
    client.close();

    const ok =
      ack.status === 'ANALYZING' &&
      elapsed >= LLM_TIMEOUT_MS - 50 &&
      resultMsg.status === 'APPLIED' &&
      resultMsg.verifiedByConsole === true &&
      resultMsg.engineUsed === 'OFFLINE_RULE' &&
      Math.abs(after - (before + 2)) < 0.35;
    return {
      name,
      ok,
      detail: ok
        ? `${elapsed}ms 뒤 오프라인 규칙으로 ${before.toFixed(1)} → ${after.toFixed(1)} dB`
        : `elapsed=${elapsed} RESULT=${JSON.stringify(resultMsg)} after=${after}`,
    };
  } finally {
    await server.stop();
    await engine.stop();
    await mock.stop();
  }
}

interface MuteReady {
  ready: true;
  result: ScenarioResult;
  client: IntercomClient;
  engine: Stage1Engine;
  adapter: Xr16Adapter;
  cleanup: () => Promise<void>;
  cmdId: string;
  snapshotId?: string;
}

interface MuteNotReady {
  ready: false;
  result: ScenarioResult;
  cleanup: () => Promise<void>;
}

async function scenarioMuteConfirm(): Promise<MuteReady | MuteNotReady> {
  const name = '③ 전체 음소거 확인 뒤 실제 적용';
  const mock = new MockXr16({ port: 11046 });
  const adapter = new Xr16Adapter({ port: 11046, timeoutMs: 2500 });
  const engine = new Stage1Engine({
    adapter,
    llmClient: new LlmClient({ apiKey: '' }),
  });
  const server = new IntercomWsServer({ engine, port: 19106 });
  const cleanup = async () => {
    await server.stop();
    await engine.stop();
    await mock.stop();
  };
  await mock.start();
  try {
    await engine.start();
    engine.assignRole(HOST_CHANNEL, '인도자');
    await adapter.setChannelParam(HOST_CHANNEL, 'mute', false);
    await server.start();
    const client = await IntercomClient.connect(19106);
    const cmdId = 'cmd-mute-all';
    client.send(request(cmdId, '콘솔아 전체 음소거'));
    const ack = (await client.next()) as CommandAckMessage;
    const need = (await client.next()) as CommandResultMessage;
    const stillOpen = Boolean(await adapter.readBackParam(HOST_CHANNEL, 'mute'));
    const confirm: CommandConfirmMessage = { type: 'COMMAND_CONFIRM', cmdId, timestamp: Date.now() };
    client.send(confirm);
    const applied = (await client.next()) as CommandResultMessage;
    const muted = Boolean(await adapter.readBackParam(HOST_CHANNEL, 'mute'));
    const ok =
      ack.status === 'ANALYZING' &&
      need.status === 'NEED_CONFIRM' &&
      need.engineUsed === 'OFFLINE_RULE' &&
      stillOpen === false &&
      applied.status === 'APPLIED' &&
      applied.verifiedByConsole === true &&
      muted === true;
    const result: ScenarioResult = {
      name,
      ok,
      detail: ok
        ? '확인 전에는 그대로이고, 승인 뒤에 음소거를 콘솔에서 확인했습니다'
        : `NEED=${JSON.stringify(need)} APPLIED=${JSON.stringify(applied)} mute=${muted}`,
    };
    if (!ok) {
      client.close();
      await cleanup();
      return { ready: false, result, cleanup: async () => undefined };
    }
    return {
      ready: true,
      result,
      client,
      engine,
      adapter,
      cmdId,
      ...(applied.undoSnapshotId !== undefined ? { snapshotId: applied.undoSnapshotId } : {}),
      cleanup: async () => {
        client.close();
        await cleanup();
      },
    };
  } catch (error) {
    await cleanup();
    return {
      ready: false,
      result: {
        name,
        ok: false,
        detail: error instanceof Error ? error.message : '전체 음소거 확인에 실패했습니다',
      },
      cleanup: async () => undefined,
    };
  }
}

async function scenarioMuteUndo(mute: MuteReady): Promise<ScenarioResult> {
  const name = '④ 전체 음소거 직후 되돌리기';
  try {
    const undo: CommandUndoMessage = mute.snapshotId
      ? { type: 'COMMAND_UNDO', timestamp: Date.now(), undoSnapshotId: mute.snapshotId }
      : { type: 'COMMAND_UNDO', timestamp: Date.now(), cmdId: mute.cmdId };
    mute.client.send(undo);
    const resultMsg = (await mute.client.next()) as CommandResultMessage;
    const muted = Boolean(await mute.adapter.readBackParam(HOST_CHANNEL, 'mute'));
    const ok =
      resultMsg.status === 'APPLIED' &&
      resultMsg.verifiedByConsole === true &&
      muted === false;
    return {
      name,
      ok,
      detail: ok ? '전체 음소거가 바로 해제되고 원래 상태로 돌아왔습니다' : `mute=${muted} RESULT=${JSON.stringify(resultMsg)}`,
    };
  } finally {
    await mute.cleanup();
  }
}

void main().catch((error: unknown) => {
  console.error('검증 중 오류가 났습니다:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
