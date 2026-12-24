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
  lanHost?: string;
  ipadHttpUrl?: string;
  intercomWsUrl?: string;
  styles: UiStyleCard[];
  logs: UiLogEntry[];
  afs2Enabled: boolean;
  feedbackMode: 0 | 1 | 2;
  feedbackPath: 'afs2' | 'eq-notch';
  feedbackFilters: UiFeedbackFilter[];
  lightSync?: UiLightSyncState;
  iemBuses?: UiIemBus[];
  iemConnectedCount?: number;
}

export interface UiIemBus {
  busId: string;
  label: string;
  enabled: boolean;
  pinCode: string;
  accessToken: string;
  visibleChannels: string[];
  maxLevelDb: number;
  ownChannelId: string;
  url: string;
  connectedCount: number;
}

export interface UiLightDevice {
  id: string;
  name: string;
  inputChannels: number;
}

export interface UiLightRule {
  id: string;
  name: string;
  enabled: boolean;
  sensitivity: number;
  level: number;
}

export interface UiLightSyncState {
  enabled: boolean;
  deviceId: string;
  devices: UiLightDevice[];
  rules: UiLightRule[];
  lightConnected: boolean;
  lightClientCount: number;
  lightWsUrl: string;
  bpm: number;
  musicState: 'PLAYING' | 'TALK_CALM' | 'OFF';
  musicReason: string;
  inputMode: 'multitrack' | 'stereo-meters';
}

export interface UiLightStateMessage {
  type: 'UI_LIGHT_STATE';
  lightSync: UiLightSyncState;
}

export interface UiFeedbackFilter {
  kind: 'fixed' | 'live';
  path: 'afs2' | 'eq-notch';
  slot: number;
  freqHz: number;
  gainDb: number;
  q: number;
}

export interface UiStyleEqRule {
  frequencyHz: number;
  deltaDb: number;
  q?: number;
  priority: number;
}

export interface UiStyleSendRule {
  busIndex: number;
  deltaDb: number;
}

export interface UiStyleFaderRule {
  mode: 'keep' | 'delta' | 'relative' | 'mute' | 'down' | 'unmute';
  deltaDb?: number;
  relativeToRoles?: string[];
  offsetDb?: number;
  downDb?: number;
}

export interface UiStyleRoleRule {
  roles: string[];
  fader?: UiStyleFaderRule;
  mute?: boolean;
  hpfHz?: number;
  eq?: UiStyleEqRule[];
  sends?: UiStyleSendRule[];
}

export interface UiStyleDocument {
  id: string;
  name: string;
  hint: string;
  rules: UiStyleRoleRule[];
}

export interface UiStyleDocMessage {
  type: 'UI_STYLE_DOC';
  style: UiStyleDocument;
}

export interface UiMeterMessage {
  type: 'UI_METERS';
  meters: Record<string, number>;
  timestamp: number;
}

export type UiInboundMessage =
  | UiStateMessage
  | UiMeterMessage
  | UiStyleDocMessage
  | UiLightStateMessage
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
