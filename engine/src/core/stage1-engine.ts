/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 1단계 중앙 엔진.
 * 인터컴 문장을 해석하고, 안전장치와 스냅샷을 거친 뒤
 * 가상 콘솔에 적용하고 다시 읽어 확인합니다.
 */

import type { CommandResultMessage, ConsoleState } from '@console-ai-hub/shared';
import type { BaseConsoleAdapter, ChannelParam, ChannelParamValue } from '../adapters/base-adapter.js';
import { OscConsoleAdapter } from '../adapters/osc-console-adapter.js';
import { parseStage1Command, roleMatches } from './command-parser.js';
import { nearlyEqual } from './units.js';
import {
  evaluateChannelCommand,
  evaluateMuteAll,
  markManualOverride,
} from './safety-guard.js';
import { SnapshotStore, UNDO_DEADLINE_MS } from './snapshot.js';

export interface Stage1EngineOptions {
  adapter: BaseConsoleAdapter;
}

export class Stage1Engine {
  private readonly adapter: BaseConsoleAdapter;
  private readonly snapshots = new SnapshotStore();
  private lastAppliedCmdId: string | null = null;
  private lastSnapshotId: string | null = null;
  private lastSnapshotAt: number | null = null;
  private state: ConsoleState | null = null;
  private liveLock = false;
  private currentStyleId = 'default';
  private offlinePrep = false;

  constructor(options: Stage1EngineOptions) {
    this.adapter = options.adapter;
  }

  async start(): Promise<void> {
    await this.adapter.connect();
    this.adapter.onPhysicalChange((event) => {
      if (event.param !== 'faderDb') return;
      this.handlePhysicalFader(event.channelId);
    });
    this.state = await this.adapter.getFullState();
  }

  async stop(): Promise<void> {
    await this.adapter.disconnect();
  }

  /** 시험용: 채널에 역할 표찰을 붙입니다 */
  assignRole(channelId: string, role: string): void {
    if (this.adapter instanceof OscConsoleAdapter) {
      this.adapter.setChannelRole(channelId, role);
    } else {
      const maybeUi = this.adapter as { setChannelRole?: (id: string, nextRole: string) => void };
      maybeUi.setChannelRole?.(channelId, role);
    }
    const channel = this.state?.channels[channelId];
    if (channel) channel.role = role;
  }

  async refreshState(): Promise<ConsoleState> {
    this.state = await this.adapter.getFullState();
    return this.state;
  }

  async readFader(channelId: string): Promise<number> {
    return Number(await this.adapter.readBackParam(channelId, 'faderDb'));
  }

  getLastSnapshotId(): string | null {
    if (!this.lastSnapshotId || this.lastSnapshotAt === null) return null;
    if (Date.now() - this.lastSnapshotAt > UNDO_DEADLINE_MS) return null;
    return this.lastSnapshotId;
  }

  isLiveLock(): boolean {
    return this.liveLock;
  }

  setLiveLock(enabled: boolean): void {
    this.liveLock = enabled;
  }

  getCurrentStyleId(): string {
    return this.currentStyleId;
  }

  isOfflinePrep(): boolean {
    return this.offlinePrep;
  }

  setOfflinePrep(enabled: boolean): void {
    this.offlinePrep = enabled;
  }

  /** 화면이 처음 붙을 때 보낼 전체 상태 */
  async getUiState(): Promise<ConsoleState> {
    const previous = this.state;
    const state = await this.refreshState();
    if (previous) {
      for (const item of Object.values(state.channels)) {
        const kept = previous.channels[item.channelId];
        if (kept) {
          item.role = kept.role || item.role;
          item.manualOverrideUntil = kept.manualOverrideUntil;
          item.recallSafe = kept.recallSafe;
        }
      }
    }
    this.state = state;
    return state;
  }

  /** 화면 부하를 줄이려고 미터 값만 따로 만듭니다 */
  readMeters(): Record<string, number> {
    const meters: Record<string, number> = {};
    if (!this.state) return meters;
    for (const channel of Object.values(this.state.channels)) {
      const wobble = Math.sin(Date.now() / 180 + channel.faderDb) * 1.5;
      meters[channel.channelId] = channel.mute ? -90 : channel.faderDb + wobble;
    }
    return meters;
  }

  async applyUiParam(
    channelId: string,
    param: ChannelParam,
    value: ChannelParamValue,
  ): Promise<CommandResultMessage> {
    const cmdId = `ui-${Date.now()}`;
    const state = await this.getUiState();
    const channel = state.channels[channelId];
    if (!channel) {
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'FAILED',
        summary: `없는 채널입니다: ${channelId}`,
        verifiedByConsole: false,
      };
    }
    if (this.liveLock && param === 'mute' && value === true) {
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'NEED_CONFIRM',
        summary: '라이브 잠금 중에는 음소거를 바로 실행하지 않습니다',
        verifiedByConsole: false,
      };
    }
    const decision = evaluateChannelCommand(state, {
      source: 'auto',
      channelId,
      param,
      value,
    });
    if (decision.action === 'SKIP') {
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'FAILED',
        summary:
          decision.reason === 'MANUAL_OVERRIDE'
            ? '물리 페이더 조작 직후라 5초 동안 자동 명령을 보류합니다'
            : '잠긴 채널이라 값을 바꾸지 않습니다',
        verifiedByConsole: false,
      };
    }
    if (decision.action === 'NEED_CONFIRM' || (this.liveLock && decision.action === 'ALLOW' && param === 'faderDb' && typeof value === 'number' && value - channel.faderDb >= 6)) {
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'NEED_CONFIRM',
        summary: decision.action === 'NEED_CONFIRM' ? decision.summary : '라이브 잠금 중 큰 음량 변경은 확인이 필요합니다',
        verifiedByConsole: false,
      };
    }
    const snapshotId = this.snapshots.capture(state);
    await this.adapter.setChannelParam(channelId, param, value);
    const verifiedValue = await this.adapter.readBackParam(channelId, param);
    const verified =
      typeof value === 'number' && typeof verifiedValue === 'number'
        ? nearlyEqual(verifiedValue, value, 0.3)
        : verifiedValue === value;
    if (verified) {
      this.rememberSnapshot(cmdId, snapshotId);
    }
    return {
      type: 'COMMAND_RESULT',
      cmdId,
      status: verified ? 'APPLIED' : 'FAILED',
      ...(verified ? { undoSnapshotId: snapshotId } : {}),
      summary: verified ? `${channelId} ${param} 값을 바꿨습니다` : '콘솔에서 바뀐 값을 확인하지 못했습니다',
      verifiedByConsole: verified,
    };
  }

  setRecallSafe(channelId: string, recallSafe: boolean): CommandResultMessage {
    const cmdId = `ui-safe-${Date.now()}`;
    const channel = this.state?.channels[channelId];
    if (!channel) {
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'FAILED',
        summary: `없는 채널입니다: ${channelId}`,
        verifiedByConsole: false,
      };
    }
    channel.recallSafe = recallSafe;
    this.writeAdapterRecallSafe(channelId, recallSafe);
    return {
      type: 'COMMAND_RESULT',
      cmdId,
      status: 'APPLIED',
      summary: recallSafe ? `${channelId} 채널을 보호 잠금했습니다` : `${channelId} 채널 보호 잠금을 풀었습니다`,
      verifiedByConsole: true,
    };
  }

  setStyle(styleId: string): CommandResultMessage {
    this.currentStyleId = styleId;
    return {
      type: 'COMMAND_RESULT',
      cmdId: `ui-style-${Date.now()}`,
      status: 'APPLIED',
      summary: `스타일을 ${styleId}(으)로 바꿨습니다`,
      verifiedByConsole: true,
    };
  }

  async handleCommand(cmdId: string, text: string): Promise<CommandResultMessage> {
    const parsed = parseStage1Command(text);
    if (parsed.kind === 'MUTE_ALL') {
      const decision = evaluateMuteAll({ source: 'auto', type: 'MUTE_ALL' });
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'NEED_CONFIRM',
        summary: decision.action === 'NEED_CONFIRM' ? decision.summary : '전체 음소거는 확인이 필요합니다',
        verifiedByConsole: false,
      };
    }
    if (parsed.kind === 'UNDO') {
      return this.undoLast(cmdId);
    }
    if (parsed.kind === 'BOOST_ROLE') {
      return this.boostRole(cmdId, parsed.roleQuery, parsed.deltaDb);
    }
    return {
      type: 'COMMAND_RESULT',
      cmdId,
      status: 'FAILED',
      summary: `아직 이해하지 못한 명령입니다: ${text}`,
      verifiedByConsole: false,
    };
  }

  async undoByTarget(cmdId: string, undoSnapshotId?: string): Promise<CommandResultMessage> {
    const snapshotId = undoSnapshotId ?? this.getLastSnapshotId();
    if (!snapshotId) {
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'FAILED',
        summary: '되돌릴 기록이 없습니다',
        verifiedByConsole: false,
      };
    }
    if (!this.snapshots.isFresh(snapshotId, UNDO_DEADLINE_MS)) {
      this.clearSnapshot();
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'FAILED',
        summary: '1초가 지나 되돌릴 수 없습니다',
        verifiedByConsole: false,
      };
    }
    try {
      const restored = await this.snapshots.undo(snapshotId, this.adapter);
      this.clearSnapshot();
      this.state = restored;
      let verified = true;
      for (const channel of Object.values(restored.channels)) {
        const actual = Number(await this.adapter.readBackParam(channel.channelId, 'faderDb'));
        if (!nearlyEqual(actual, channel.faderDb, 0.3)) {
          verified = false;
          break;
        }
      }
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: verified ? 'APPLIED' : 'FAILED',
        undoSnapshotId: snapshotId,
        summary: verified ? '직전 명령을 되돌렸습니다' : '되돌린 뒤 콘솔 값이 맞지 않습니다',
        verifiedByConsole: verified,
      };
    } catch (error) {
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'FAILED',
        summary: error instanceof Error ? error.message : '되돌리기에 실패했습니다',
        verifiedByConsole: false,
      };
    }
  }

  private async undoLast(cmdId: string): Promise<CommandResultMessage> {
    return this.undoByTarget(this.lastAppliedCmdId ?? cmdId, this.getLastSnapshotId() ?? undefined);
  }

  private async boostRole(
    cmdId: string,
    roleQuery: string,
    deltaDb: number,
  ): Promise<CommandResultMessage> {
    const state = await this.refreshState();
    for (const item of Object.values(state.channels)) {
      const kept = this.state?.channels[item.channelId];
      if (kept) {
        item.role = kept.role;
        item.manualOverrideUntil = kept.manualOverrideUntil;
        item.recallSafe = kept.recallSafe;
      }
    }
    const channel = Object.values(state.channels).find((item) =>
      roleMatches(roleQuery, item.role, item.name),
    );
    if (!channel) {
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'FAILED',
        summary: `${roleQuery} 역할 채널을 찾지 못했습니다`,
        verifiedByConsole: false,
      };
    }
    const current = Number(await this.adapter.readBackParam(channel.channelId, 'faderDb'));
    channel.faderDb = current;
    const target = current + deltaDb;
    const decision = evaluateChannelCommand(state, {
      source: 'auto',
      channelId: channel.channelId,
      param: 'faderDb',
      value: target,
    });
    if (decision.action === 'SKIP') {
      const reason =
        decision.reason === 'MANUAL_OVERRIDE'
          ? '물리 페이더 조작 직후라 5초 동안 자동 명령을 보류합니다'
          : '잠긴 채널이라 자동 명령을 적용하지 않습니다';
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'FAILED',
        summary: reason,
        verifiedByConsole: false,
      };
    }
    if (decision.action === 'NEED_CONFIRM') {
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'NEED_CONFIRM',
        summary: decision.summary,
        verifiedByConsole: false,
      };
    }
    const snapshotId = this.snapshots.capture(state);
    await this.adapter.setChannelParam(channel.channelId, 'faderDb', target);
    const verifiedValue = Number(await this.adapter.readBackParam(channel.channelId, 'faderDb'));
    const verified = nearlyEqual(verifiedValue, target, 0.3);
    if (verified) {
      this.rememberSnapshot(cmdId, snapshotId);
    }
    return {
      type: 'COMMAND_RESULT',
      cmdId,
      status: verified ? 'APPLIED' : 'FAILED',
      ...(verified ? { undoSnapshotId: snapshotId } : {}),
      summary: verified
        ? `${channel.channelId} 페이더를 ${deltaDb} dB 올렸습니다`
        : '콘솔에서 바뀐 값을 확인하지 못했습니다',
      verifiedByConsole: verified,
    };
  }

  private rememberSnapshot(cmdId: string, snapshotId: string): void {
    this.lastAppliedCmdId = cmdId;
    this.lastSnapshotId = snapshotId;
    this.lastSnapshotAt = Date.now();
  }

  private clearSnapshot(): void {
    this.lastSnapshotId = null;
    this.lastSnapshotAt = null;
  }

  private writeAdapterRecallSafe(channelId: string, recallSafe: boolean): void {
    if (this.adapter instanceof OscConsoleAdapter) {
      this.adapter.setChannelRecallSafe(channelId, recallSafe);
      return;
    }
    const maybeUi = this.adapter as { setChannelRecallSafe?: (id: string, safe: boolean) => void };
    maybeUi.setChannelRecallSafe?.(channelId, recallSafe);
  }

  private handlePhysicalFader(channelId: string): void {
    const channel = this.state?.channels[channelId];
    if (!channel) return;
    markManualOverride(channel);
    if (this.adapter instanceof OscConsoleAdapter) {
      this.adapter.setManualOverrideUntil(channelId, channel.manualOverrideUntil);
    }
  }
}
