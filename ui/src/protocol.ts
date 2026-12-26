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
  IemBusControl,
  IemPersonalPreset,
  IemTeam,
  IemControlCapabilities,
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
  iemUsers?: UiIemUser[];
  iemDevices?: UiIemDevice[];
  iemTeams?: UiIemTeams;
  iemCue?: UiIemCue | null;
}

/** 메인에 등록한 인이어 사용자. 비밀번호는 오지 않습니다 */
export interface UiIemUser {
  userId: string;
  loginId: string;
  displayName: string;
  part: string;
  createdAt: string;
  tempAllowUntil: string | null;
  rememberedDevices: number;
  presets: IemPersonalPreset[];
  teamNames: string[];
  connectedBusId: string | null;
}

export interface UiIemDevice {
  deviceId: string;
  name: string;
  firstSeenAt: string;
  lastSeenAt: string;
  lastIp: string;
  mac: string | null;
  macRandomized: boolean;
  lastBusId: string;
  userAgent: string;
  connectedBusId: string | null;
  lastUserName: string;
}

export interface UiIemTeams {
  teams: IemTeam[];
  manualTeamIds: string[] | null;
  autoApply: boolean;
  fadeSec: number;
  adminPinSet: boolean;
}

export interface UiIemCue {
  autoApply: boolean;
  fadeSec: number;
  activeTeamIds: string[];
  waitingTeamIds: string[];
  running: { teamId: string; teamName: string; startedAt: string; progress: number } | null;
  lastRun: { teamId: string; teamName: string; at: string } | null;
  upcoming: Array<{ teamId: string; teamName: string; slotLabel: string; startsAt: string; skipped: boolean }>;
  log: Array<{ at: string; kind: string; teamName: string; text: string }>;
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
  control?: IemBusControl;
  capabilities?: IemControlCapabilities;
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

/** 상단 상태바와 인이어 안내 페이지에 쓰는 콘솔 이름 */
export function consoleKindLabel(connectionTarget: string, state: ConsoleState | null): string {
  if (!state) return '콘솔 대기';
  if (connectionTarget === 'MOCK_XR16') return '가상 XR16';
  if (connectionTarget === 'MOCK_UI24R') return '가상 Ui24R';
  if (connectionTarget === 'MOCK_SI_PERFORMER') return '가상 Si Performer';
  if (state.kind === 'SI_PERFORMER') return 'Si Performer';
  return state.kind;
}

/** 내부망 http 주소에서는 navigator.clipboard가 없을 수 있어 예전 방식으로 한 번 더 시도합니다 */
export async function copyText(value: string): Promise<boolean> {
  if (!value) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // 아래 예전 방식으로 넘어갑니다
  }
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(area);
  return ok;
}

export function connectionLabel(connection: ConsoleState['connection'] | undefined): string {
  if (connection === 'connected') return '연결됨';
  if (connection === 'connecting') return '연결 중';
  if (connection === 'disconnected') return '연결 끊김';
  if (connection === 'error') return '연결 오류';
  return '없음';
}
