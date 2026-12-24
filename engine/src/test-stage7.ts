/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 7단계 자동 검증.
 * 개인 인이어 비밀번호, 센드 반영, 다른 버스·메인 차단, 최대 음량 제한,
 * 버스 마스터를 바꿔도 채널 센드가 그대로인지 확인합니다.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { Xr16Adapter } from './adapters/xr16.js';
import { Stage1Engine } from './core/stage1-engine.js';
import { IemHub, IemWsServer } from './server/iem-ws.js';
import { MockXr16 } from './simulator/mock-xr16.js';

const OSC_PORT = 11071;
const HTTP_PORT = 18087;

interface ScenarioResult {
  name: string;
  ok: boolean;
  detail: string;
}

class IemClient {
  private socket: WebSocket;
  private inbox: Array<Record<string, unknown>> = [];
  private waiters: Array<(message: Record<string, unknown>) => void> = [];

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on('message', (data) => {
      const message = JSON.parse(String(data)) as Record<string, unknown>;
      const waiter = this.waiters.shift();
      if (waiter) waiter(message);
      else this.inbox.push(message);
    });
  }

  static async connect(port: number): Promise<IemClient> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/iem-ws`);
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    return new IemClient(socket);
  }

  send(message: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(message));
  }

  async next(timeoutMs = 4000): Promise<Record<string, unknown>> {
    const queued = this.inbox.shift();
    if (queued) return queued;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('인이어 서버 응답이 없습니다')), timeoutMs);
      this.waiters.push((message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
  }

  async waitFor(type: string, timeoutMs = 4000): Promise<Record<string, unknown>> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const message = await this.next(timeoutMs);
      if (message.type === type) return message;
    }
    throw new Error(`${type} 응답이 없습니다`);
  }

  close(): void {
    this.socket.close();
  }
}

async function main(): Promise<void> {
  console.log('7단계 자동 검증을 시작합니다.');
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'smartmix-iem-'));
  process.env.SMART_MIX_IEM_STORE = path.join(tempDir, 'iem-config.json');
  const mock = new MockXr16({ port: OSC_PORT });
  await mock.start();
  const adapter = new Xr16Adapter({ port: OSC_PORT, timeoutMs: 2500 });
  const engine = new Stage1Engine({ adapter });
  await engine.start();
  const hub = new IemHub(engine);
  await hub.start();
  await hub.saveAdminBus({ busId: 'aux1', enabled: true, pinCode: '2468', maxLevelDb: 0 });
  await hub.saveAdminBus({ busId: 'aux2', enabled: true, pinCode: '1357', maxLevelDb: 0 });
  const buses = await hub.adminBuses();
  const aux1 = buses.find((bus) => bus.busId === 'aux1');
  if (!aux1) throw new Error('aux1 설정이 없습니다');

  const http = createServer((_req, res) => {
    res.writeHead(200);
    res.end('iem');
  });
  const iemWs = new IemWsServer(hub);
  iemWs.attachHttp(http);
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(HTTP_PORT, '127.0.0.1', () => resolve());
  });

  const results: ScenarioResult[] = [];
  try {
    results.push(await scenarioWrongPin(aux1.accessToken));
    results.push(await scenarioSendApplied(engine, aux1.accessToken));
    results.push(await scenarioRejectOthers(engine, aux1.accessToken));
    results.push(await scenarioClamp(engine, aux1.accessToken));
    results.push(await scenarioMasterKeepsSends(engine, aux1.accessToken));
  } finally {
    await iemWs.stop();
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await engine.stop();
    await mock.stop();
    await rm(tempDir, { recursive: true, force: true });
  }

  console.log('\n===== 7단계 검증 결과 =====');
  for (const item of results) {
    console.log(`${item.ok ? '성공' : '실패'} — ${item.name}: ${item.detail}`);
  }
  const failed = results.filter((item) => !item.ok).length;
  if (failed > 0) {
    console.log(`${failed}개 시나리오가 실패했습니다.`);
    process.exitCode = 1;
    return;
  }
  console.log('다섯 가지 시나리오가 모두 통과했습니다.');
}

async function openAuthed(token: string, pin: string): Promise<IemClient> {
  const client = await IemClient.connect(HTTP_PORT);
  client.send({ type: 'IEM_HELLO', busId: 'aux1', accessToken: token });
  await client.waitFor('IEM_NEED_PIN');
  client.send({ type: 'IEM_LOGIN', pin });
  return client;
}

async function scenarioWrongPin(token: string): Promise<ScenarioResult> {
  const name = '① 틀린 비밀번호 거부';
  const client = await IemClient.connect(HTTP_PORT);
  try {
    client.send({ type: 'IEM_HELLO', busId: 'aux1', accessToken: token });
    await client.waitFor('IEM_NEED_PIN');
    client.send({ type: 'IEM_LOGIN', pin: '0000' });
    const reject = await client.waitFor('IEM_REJECT');
    const ok = String(reject.reason ?? '').includes('비밀번호');
    return { name, ok, detail: String(reject.reason ?? '') };
  } catch (error) {
    return { name, ok: false, detail: error instanceof Error ? error.message : '실패' };
  } finally {
    client.close();
  }
}

async function scenarioSendApplied(engine: Stage1Engine, token: string): Promise<ScenarioResult> {
  const name = '② 정상 접속 후 aux1 1번 채널 센드 반영';
  const client = await openAuthed(token, '2468');
  try {
    const session = await client.waitFor('IEM_SESSION');
    if (!session.sessionId) return { name, ok: false, detail: '세션이 없습니다' };
    await client.waitFor('IEM_STATE');
    client.send({ type: 'IEM_SET_SEND', channelId: 'ch01', levelDb: -12 });
    await client.waitFor('IEM_STATE');
    const actual = await engine.readIemSend('ch01', 0, 'levelDb');
    const ok = typeof actual === 'number' && Math.abs(actual - -12) < 0.3;
    return { name, ok, detail: `콘솔 aux1 ch01 센드 ${String(actual)} dB` };
  } catch (error) {
    return { name, ok: false, detail: error instanceof Error ? error.message : '실패' };
  } finally {
    client.close();
  }
}

async function scenarioRejectOthers(engine: Stage1Engine, token: string): Promise<ScenarioResult> {
  const name = '③ aux1 세션의 aux2·메인 변경 차단';
  const beforeAux2 = await engine.readIemSend('ch01', 1, 'levelDb');
  const beforeState = await engine.getUiState();
  const beforeMain = beforeState.channels.ch01?.faderDb;
  const client = await openAuthed(token, '2468');
  try {
    await client.waitFor('IEM_SESSION');
    await client.waitFor('IEM_STATE');
    client.send({ type: 'IEM_SET_SEND', channelId: 'ch01', busId: 'aux2', levelDb: -3 });
    const rejectBus = await client.waitFor('IEM_REJECT');
    client.send({ type: 'UI_SET_PARAM', channelId: 'ch01', param: 'faderDb', value: -8 });
    const rejectMain = await client.waitFor('IEM_REJECT');
    const afterAux2 = await engine.readIemSend('ch01', 1, 'levelDb');
    const afterMain = (await engine.getUiState()).channels.ch01?.faderDb;
    const aux2Same = beforeAux2 === afterAux2;
    const mainSame = beforeMain === afterMain;
    const ok =
      aux2Same &&
      mainSame &&
      String(rejectBus.reason ?? '').includes('다른 버스') &&
      String(rejectMain.reason ?? '').includes('할 수 없습니다');
    return {
      name,
      ok,
      detail: `aux2 ${String(afterAux2)} 유지, 메인 ${String(afterMain)} 유지, 거부: ${String(rejectBus.reason)} / ${String(rejectMain.reason)}`,
    };
  } catch (error) {
    return { name, ok: false, detail: error instanceof Error ? error.message : '실패' };
  } finally {
    client.close();
  }
}

async function scenarioClamp(engine: Stage1Engine, token: string): Promise<ScenarioResult> {
  const name = '④ +5dB 요청이 maxLevelDb 0dB로 제한';
  const client = await openAuthed(token, '2468');
  try {
    await client.waitFor('IEM_SESSION');
    await client.waitFor('IEM_STATE');
    client.send({ type: 'IEM_SET_SEND', channelId: 'ch01', levelDb: 5 });
    await client.waitFor('IEM_STATE');
    const actual = await engine.readIemSend('ch01', 0, 'levelDb');
    const ok = typeof actual === 'number' && Math.abs(actual - 0) < 0.3;
    return { name, ok, detail: `요청 +5 dB, 콘솔 ${String(actual)} dB` };
  } catch (error) {
    return { name, ok: false, detail: error instanceof Error ? error.message : '실패' };
  } finally {
    client.close();
  }
}

async function scenarioMasterKeepsSends(engine: Stage1Engine, token: string): Promise<ScenarioResult> {
  const name = '⑤ 버스 마스터를 바꿔도 채널 센드는 그대로';
  const client = await openAuthed(token, '2468');
  try {
    await client.waitFor('IEM_SESSION');
    await client.waitFor('IEM_STATE');
    client.send({ type: 'IEM_SET_SEND', channelId: 'ch01', levelDb: -12 });
    await client.waitFor('IEM_STATE');
    client.send({ type: 'IEM_SET_SEND', channelId: 'ch02', levelDb: -18 });
    await client.waitFor('IEM_STATE');
    const before1 = await engine.readIemSend('ch01', 0, 'levelDb');
    const before2 = await engine.readIemSend('ch02', 0, 'levelDb');
    client.send({ type: 'IEM_SET_MASTER', levelDb: -6 });
    const state = await client.waitFor('IEM_STATE');
    const after1 = await engine.readIemSend('ch01', 0, 'levelDb');
    const after2 = await engine.readIemSend('ch02', 0, 'levelDb');
    const master = await engine.readIemBusMaster(0);
    const sendSame =
      typeof before1 === 'number' &&
      typeof after1 === 'number' &&
      typeof before2 === 'number' &&
      typeof after2 === 'number' &&
      Math.abs(after1 - before1) < 0.3 &&
      Math.abs(after2 - before2) < 0.3;
    const masterOk = typeof master === 'number' && Math.abs(master - -6) < 0.4;
    const shown = Number(state.masterDb);
    const ok = sendSame && masterOk && Math.abs(shown - -6) < 0.4;
    return {
      name,
      ok,
      detail: `마스터 ${String(master)} dB, ch01 센드 ${String(before1)}→${String(after1)}, ch02 센드 ${String(before2)}→${String(after2)}`,
    };
  } catch (error) {
    return { name, ok: false, detail: error instanceof Error ? error.message : '실패' };
  } finally {
    client.close();
  }
}

void main().catch((error: unknown) => {
  console.error('7단계 검증을 실행하지 못했습니다:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
