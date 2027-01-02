/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 화면과 엔진이 주고받는 메시지 모양입니다.
 */

import type {
  ChannelState,
  CommandAckMessage,
  CommandResultMessage,
  ConsoleState,
  IemBusControl,
  IemControlCapabilities,
} from '@console-ai-hub/shared';

export const UI_WS_PORT = 43221;
export const RECONNECT_MS = 2000;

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

/**
 * 가벼운 미터 메시지. 지난번과 달라진 채널(0.5 dB 단위)과 조명 감도 막대(0~1)만 담습니다.
 * full이 true면 처음 보내는 전체 값입니다.
 */
export interface UiMeterMessage {
  type: 'UI_METERS';
  meters: Record<string, number>;
  light?: Record<string, number>;
  full?: boolean;
}

/** 최초 접속 뒤에는 바뀐 채널·값만 보내는 차분 패치입니다 */
export interface UiChannelPatchMessage {
  type: 'CHANNEL_PATCH';
  /** 채널마다 바뀐 값만 */
  channels?: Record<string, Partial<ChannelState>>;
  removedChannels?: string[];
  /** 콘솔 상태에서 채널 말고 바뀐 칸(연결·마스터·버스 등) */
  console?: Partial<Omit<ConsoleState, 'channels'>>;
  /** 화면 상태에서 바뀐 칸(잠금·스타일·기록·인이어 등) */
  fields?: Partial<Omit<UiStateMessage, 'type' | 'state'>>;
  /** 엔진이 다시 읽기에 실패해 원래 값으로 되돌려야 하는 채널. 끄는 중 보호막을 무시합니다 */
  forced?: string[];
}

export type UiInboundMessage =
  | UiStateMessage
  | UiChannelPatchMessage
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
