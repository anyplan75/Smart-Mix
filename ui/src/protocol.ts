/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 화면과 엔진이 주고받는 메시지 모양입니다.
 */

import type {
  CommandAckMessage,
  CommandResultMessage,
  ConsoleState,
} from '@console-ai-hub/shared';

export const UI_WS_PORT = 9101;
export const RECONNECT_MS = 2000;

export type PermissionMode = 'director' | 'performer';

export interface UiLogEntry {
  id: string;
  timestamp: number;
  text: string;
  cmdId?: string;
  status?: CommandResultMessage['status'] | 'ANALYZING' | 'INFO';
  pendingConfirm?: boolean;
}

export interface UiStyleCard {
  id: string;
  name: string;
  hint: string;
}

export interface UiStateMessage {
  type: 'UI_STATE';
  state: ConsoleState;
  liveLock: boolean;
  lastSnapshotId: string | null;
  currentStyleId: string;
  offlinePrep: boolean;
  permissionMode: PermissionMode;
  connectionTarget: string;
  connectionHost: string;
  styles: UiStyleCard[];
  logs: UiLogEntry[];
  afs2Enabled: boolean;
}

export interface UiMeterMessage {
  type: 'UI_METERS';
  meters: Record<string, number>;
  timestamp: number;
}

export type UiInboundMessage =
  | UiStateMessage
  | UiMeterMessage
  | CommandResultMessage
  | CommandAckMessage;

export function engineSocketUrl(): string {
  const host = window.location.hostname || '127.0.0.1';
  return `ws://${host}:${UI_WS_PORT}`;
}

export function connectionLabel(connection: ConsoleState['connection'] | undefined): string {
  if (connection === 'connected') return '연결됨';
  if (connection === 'connecting') return '연결 중';
  if (connection === 'disconnected') return '연결 끊김';
  if (connection === 'error') return '연결 오류';
  return '없음';
}
