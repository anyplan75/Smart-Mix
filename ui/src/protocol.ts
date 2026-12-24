/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 화면과 엔진이 주고받는 메시지 모양입니다.
 */

import type { CommandResultMessage, ConsoleState } from '@console-ai-hub/shared';

export const UI_WS_PORT = 9101;
export const RECONNECT_MS = 2000;

export interface UiStateMessage {
  type: 'UI_STATE';
  state: ConsoleState;
  liveLock: boolean;
  lastSnapshotId: string | null;
  currentStyleId: string;
  offlinePrep: boolean;
}

export interface UiMeterMessage {
  type: 'UI_METERS';
  meters: Record<string, number>;
  timestamp: number;
}

export type UiInboundMessage = UiStateMessage | UiMeterMessage | CommandResultMessage;

export function engineSocketUrl(): string {
  const host = window.location.hostname || '127.0.0.1';
  return `ws://${host}:${UI_WS_PORT}`;
}
