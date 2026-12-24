/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 명령을 실행하기 직전 상태를 메모리에 저장하고,
 * undoSnapshotId로 1초 안에 되돌립니다.
 */

import type { ConsoleState } from '@console-ai-hub/shared';
import type { BaseConsoleAdapter } from '../adapters/base-adapter.js';
import type { ChannelDetail, DetailValue } from './channel-detail.js';
import { cloneConsoleState } from './default-state.js';

export const UNDO_DEADLINE_MS = 1000;

interface StoredSnapshot {
  id: string;
  createdAt: number;
  state: ConsoleState;
}

export class SnapshotStore {
  private readonly snapshots = new Map<string, StoredSnapshot>();
  private seq = 0;

  /** 지금 상태를 저장하고 되돌리기 번호를 돌려줍니다 */
  capture(state: ConsoleState): string {
    this.seq += 1;
    const id = `snap-${this.seq}-${Date.now()}`;
    this.snapshots.set(id, {
      id,
      createdAt: Date.now(),
      state: cloneConsoleState(state),
    });
    return id;
  }

  get(id: string): ConsoleState | undefined {
    const stored = this.snapshots.get(id);
    return stored ? cloneConsoleState(stored.state) : undefined;
  }

  /** 저장한 지 제한 시간 안인지 봅니다 */
  isFresh(id: string, maxAgeMs: number): boolean {
    const stored = this.snapshots.get(id);
    if (!stored) return false;
    return Date.now() - stored.createdAt <= maxAgeMs;
  }

  /** 명령이 끝난 시각부터 1초를 다시 셉니다. 스타일처럼 오래 걸리는 작업 뒤에 씁니다 */
  markReady(id: string): void {
    const stored = this.snapshots.get(id);
    if (stored) stored.createdAt = Date.now();
  }

  /**
   * 저장해 둔 페이더·뮤트·게인·HPF·이름과, 가능하면 EQ·센드를 다시 씁니다.
   * 1초 안에 끝나야 합니다.
   */
  async undo(id: string, adapter: BaseConsoleAdapter): Promise<ConsoleState> {
    const stored = this.snapshots.get(id);
    if (!stored) {
      throw new Error(`스냅샷을 찾을 수 없습니다: ${id}`);
    }
    const started = Date.now();
    const state = stored.state;
    const detail = asDetailAdapter(adapter);
    for (const channel of Object.values(state.channels)) {
      await adapter.setChannelParam(channel.channelId, 'faderDb', channel.faderDb);
      await adapter.setChannelParam(channel.channelId, 'mute', channel.mute);
      await adapter.setChannelParam(channel.channelId, 'gainDb', channel.gainDb);
      await adapter.setChannelParam(channel.channelId, 'hpfHz', channel.hpfHz);
      await adapter.setChannelParam(channel.channelId, 'name', channel.name);
      if (detail) {
        for (let band = 0; band < channel.eq.length; band += 1) {
          const eq = channel.eq[band];
          if (!eq) continue;
          await detail.setChannelDetail(channel.channelId, { kind: 'eq', band, field: 'gainDb' }, eq.gainDb);
        }
        for (const send of channel.sends) {
          await detail.setChannelDetail(
            channel.channelId,
            { kind: 'send', busIndex: send.busIndex, field: 'levelDb' },
            send.levelDb,
          );
        }
      }
    }
    const elapsed = Date.now() - started;
    if (elapsed > UNDO_DEADLINE_MS) {
      throw new Error(`되돌리기가 ${UNDO_DEADLINE_MS}ms를 넘겼습니다: ${elapsed}ms`);
    }
    return cloneConsoleState(state);
  }
}

interface DetailAdapter extends BaseConsoleAdapter {
  setChannelDetail(ch: string, detail: ChannelDetail, value: DetailValue): Promise<void>;
}

function asDetailAdapter(adapter: BaseConsoleAdapter): DetailAdapter | null {
  const maybe = adapter as DetailAdapter;
  if (typeof maybe.setChannelDetail === 'function') return maybe;
  return null;
}
