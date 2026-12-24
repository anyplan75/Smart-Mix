/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 1단계 중앙 엔진.
 * 인터컴 문장을 해석하고, 안전장치와 스냅샷을 거친 뒤
 * 가상 콘솔에 적용하고 다시 읽어 확인합니다.
 */

import type { CommandResultMessage, ConsoleState } from '@console-ai-hub/shared';
import type { BaseConsoleAdapter } from '../adapters/base-adapter.js';
import { OscConsoleAdapter } from '../adapters/osc-console-adapter.js';
import { parseStage1Command, roleMatches } from './command-parser.js';
import { nearlyEqual } from './units.js';
import {
  evaluateChannelCommand,
  evaluateMuteAll,
  markManualOverride,
} from './safety-guard.js';
import { SnapshotStore } from './snapshot.js';

export interface Stage1EngineOptions {
  adapter: BaseConsoleAdapter;
}

export class Stage1Engine {
  private readonly adapter: BaseConsoleAdapter;
  private readonly snapshots = new SnapshotStore();
  private lastAppliedCmdId: string | null = null;
  private lastSnapshotId: string | null = null;
  private state: ConsoleState | null = null;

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
    const snapshotId = undoSnapshotId ?? this.lastSnapshotId;
    if (!snapshotId) {
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'FAILED',
        summary: '되돌릴 기록이 없습니다',
        verifiedByConsole: false,
      };
    }
    try {
      const restored = await this.snapshots.undo(snapshotId, this.adapter);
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
    return this.undoByTarget(this.lastAppliedCmdId ?? cmdId, this.lastSnapshotId ?? undefined);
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
      this.lastAppliedCmdId = cmdId;
      this.lastSnapshotId = snapshotId;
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

  private handlePhysicalFader(channelId: string): void {
    const channel = this.state?.channels[channelId];
    if (!channel) return;
    markManualOverride(channel);
    if (this.adapter instanceof OscConsoleAdapter) {
      this.adapter.setManualOverrideUntil(channelId, channel.manualOverrideUntil);
    }
  }
}
