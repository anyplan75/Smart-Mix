/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 1단계 전체 기능을 자동으로 검사합니다.
 * 가상 XR16과 중앙 엔진을 띄운 뒤 다섯 가지 상황을 순서대로 확인합니다.
 */

import WebSocket from 'ws';
import type {
  CommandAckMessage,
  CommandRequestMessage,
  CommandResultMessage,
  CommandUndoMessage,
  IntercomMessage,
  IntercomSenderRole,
} from '@console-ai-hub/shared';
import { XR16_OSC_PORT, Xr16Adapter } from './adapters/xr16.js';
import { Stage1Engine } from './core/stage1-engine.js';
import { sleep } from './core/units.js';
import { INTERCOM_WS_PORT, IntercomWsServer } from './server/intercom-ws.js';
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

function request(
  cmdId: string,
  role: IntercomSenderRole,
  text: string,
): CommandRequestMessage {
  return {
    type: 'COMMAND_REQUEST',
    cmdId,
    sender: { name: role === 'STAFF' ? '스태프' : '음향감독', role },
    text,
    // 1단계 시험은 명령 단추로 보낸 것과 같이 받습니다
    isCommandButton: true,
    timestamp: Date.now(),
  };
}

async function main(): Promise<void> {
  console.log('1단계 자동 검증을 시작합니다.');
  console.log('가상 XR16과 중앙 엔진, 인터컴 서버를 켭니다.');

  const mock = new MockXr16({ port: XR16_OSC_PORT });
  const adapter = new Xr16Adapter({ port: XR16_OSC_PORT, timeoutMs: 2500 });
  const engine = new Stage1Engine({ adapter });
  const server = new IntercomWsServer({ engine, port: INTERCOM_WS_PORT });
  const results: ScenarioResult[] = [];

  try {
    await mock.start();
    await engine.start();
    engine.assignRole(HOST_CHANNEL, '인도자');
    await server.start();
    const client = await IntercomClient.connect(INTERCOM_WS_PORT);

    results.push(await scenarioAuth(client, engine));
    const applied = await scenarioApply(client, engine);
    results.push(applied.result);
    results.push(await scenarioUndo(client, engine, applied.cmdId, applied.snapshotId, applied.beforeDb));
    results.push(await scenarioMuteAll(client, engine));
    results.push(await scenarioManualHold(client, engine, mock));

    client.close();
  } finally {
    await server.stop();
    await engine.stop();
    await mock.stop();
  }

  console.log('');
  console.log('===== 1단계 검증 결과 =====');
  for (const item of results) {
    console.log(`${item.ok ? '성공' : '실패'} — ${item.name}: ${item.detail}`);
  }
  const failed = results.filter((item) => !item.ok).length;
  if (failed > 0 || results.length !== 5) {
    console.log(`전체 실패: ${failed}개 시나리오가 통과하지 못했습니다.`);
    process.exitCode = 1;
    return;
  }
  console.log('다섯 가지 시나리오가 모두 통과했습니다.');
}

async function scenarioAuth(client: IntercomClient, engine: Stage1Engine): Promise<ScenarioResult> {
  const name = '① 권한 없는 스태프 명령 차단';
  const before = await engine.readFader(HOST_CHANNEL);
  client.send(request('cmd-staff', 'STAFF', '인도자 2데시벨 올려'));
  const ack = (await client.next()) as CommandAckMessage;
  const after = await engine.readFader(HOST_CHANNEL);
  const ok = ack.type === 'COMMAND_ACK' && ack.status === 'REJECTED_AUTH' && Math.abs(after - before) < 0.3;
  return {
    name,
    ok,
    detail: ok ? '스태프 명령이 거절되고 콘솔 값이 그대로입니다' : `ACK=${JSON.stringify(ack)}`,
  };
}

async function scenarioApply(
  client: IntercomClient,
  engine: Stage1Engine,
): Promise<{ result: ScenarioResult; cmdId: string; snapshotId?: string; beforeDb: number }> {
  const name = '② 인도자 2데시벨 올리기';
  const beforeDb = await engine.readFader(HOST_CHANNEL);
  const cmdId = 'cmd-boost';
  client.send(request(cmdId, 'AUDIO_ENG', '인도자 2데시벨 올려'));
  const ack = (await client.next()) as CommandAckMessage;
  const resultMsg = (await client.next()) as CommandResultMessage;
  const after = await engine.readFader(HOST_CHANNEL);
  const ok =
    ack.type === 'COMMAND_ACK' &&
    ack.status === 'ANALYZING' &&
    resultMsg.type === 'COMMAND_RESULT' &&
    resultMsg.status === 'APPLIED' &&
    resultMsg.verifiedByConsole === true &&
    Math.abs(after - (beforeDb + 2)) < 0.35;
  return {
    result: {
      name,
      ok,
      detail: ok
        ? `콘솔 재확인 완료, 페이더 ${beforeDb.toFixed(1)} → ${after.toFixed(1)} dB`
        : `ACK=${ack.status} RESULT=${JSON.stringify(resultMsg)} 실제=${after}`,
    },
    cmdId,
    ...(resultMsg.undoSnapshotId !== undefined ? { snapshotId: resultMsg.undoSnapshotId } : {}),
    beforeDb,
  };
}

async function scenarioUndo(
  client: IntercomClient,
  engine: Stage1Engine,
  cmdId: string,
  snapshotId: string | undefined,
  beforeDb: number,
): Promise<ScenarioResult> {
  const name = '③ 직전 명령 되돌리기';
  const undo: CommandUndoMessage = snapshotId
    ? { type: 'COMMAND_UNDO', timestamp: Date.now(), undoSnapshotId: snapshotId }
    : { type: 'COMMAND_UNDO', timestamp: Date.now(), cmdId };
  client.send(undo);
  const resultMsg = (await client.next()) as CommandResultMessage;
  const after = await engine.readFader(HOST_CHANNEL);
  const ok =
    resultMsg.type === 'COMMAND_RESULT' &&
    resultMsg.status === 'APPLIED' &&
    resultMsg.verifiedByConsole === true &&
    Math.abs(after - beforeDb) < 0.35;
  return {
    name,
    ok,
    detail: ok ? `원래 수치 ${beforeDb.toFixed(1)} dB로 돌아왔습니다` : `실제=${after}, RESULT=${JSON.stringify(resultMsg)}`,
  };
}

async function scenarioMuteAll(client: IntercomClient, engine: Stage1Engine): Promise<ScenarioResult> {
  const name = '④ 전체 음소거 자동 차단';
  const beforeMute = Boolean(await engine.refreshState().then((state) => state.channels[HOST_CHANNEL]?.mute));
  client.send(request('cmd-mute-all', 'DIRECTOR', '전체 음소거'));
  const ack = (await client.next()) as CommandAckMessage;
  const resultMsg = (await client.next()) as CommandResultMessage;
  const afterMute = Boolean((await engine.refreshState()).channels[HOST_CHANNEL]?.mute);
  const ok =
    ack.status === 'ANALYZING' &&
    resultMsg.status === 'NEED_CONFIRM' &&
    beforeMute === afterMute;
  return {
    name,
    ok,
    detail: ok ? '전체 음소거는 확인이 필요하다고 돌려주고, 콘솔은 그대로입니다' : JSON.stringify(resultMsg),
  };
}

async function scenarioManualHold(
  client: IntercomClient,
  engine: Stage1Engine,
  mock: MockXr16,
): Promise<ScenarioResult> {
  const name = '⑤ 물리 페이더 조작 후 5초 보류';
  await mock.forcePhysicalFader(HOST_CHANNEL, -6);
  await sleep(120);
  const heldAt = await engine.readFader(HOST_CHANNEL);
  client.send(request('cmd-hold', 'AUDIO_ENG', '인도자 2데시벨 올려'));
  const ack = (await client.next()) as CommandAckMessage;
  const resultMsg = (await client.next()) as CommandResultMessage;
  const after = await engine.readFader(HOST_CHANNEL);
  const ok =
    ack.status === 'ANALYZING' &&
    resultMsg.status !== 'APPLIED' &&
    Math.abs(after - heldAt) < 0.35 &&
    Math.abs(heldAt - -6) < 0.35;
  return {
    name,
    ok,
    detail: ok
      ? '사람이 만진 뒤 자동 명령이 적용되지 않았습니다'
      : `held=${heldAt} after=${after} RESULT=${JSON.stringify(resultMsg)}`,
  };
}

void main().catch((error: unknown) => {
  console.error('검증 중 오류가 났습니다:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
