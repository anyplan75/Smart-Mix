/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 엔진에 붙고, 끊기면 2초마다 다시 붙습니다.
 * 단추를 누르면 엔진 답을 기다리지 않고 화면부터 바로 바꿉니다(엔진 답이 오면 그 값으로 맞춥니다).
 * 처음 붙을 때만 전체 상태(UI_STATE)를 받고, 그다음은 바뀐 것만(CHANNEL_PATCH) 받습니다.
 * 레벨 미터(UI_METERS)는 React 상태에 넣지 않고 미터 저장소(meterStore)로 바로 보냅니다.
 * 연결이 끊긴 동안 고친 설정(역할 표·스타일·인이어·조명 규칙)은 모아 두었다가 다시 붙으면 보냅니다.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConsoleState } from '@console-ai-hub/shared';
import {
  RECONNECT_MS,
  engineSocketUrl,
  type UiChannelPatchMessage,
  type UiInboundMessage,
  type UiLogEntry,
  type UiMeterMessage,
  type UiStateMessage,
  type UiStyleCard,
  type UiStyleDocument,
  type UiFeedbackFilter,
  type UiLightSyncState,
  type UiIemBus,
} from './protocol.js';
import { applyChannelPatch, mergeFullState, optimisticChannel } from './channelPatch.js';
import { clearMeters, setMeters } from './meterStore.js';

export interface EngineViewState {
  connected: boolean;
  consoleState: ConsoleState | null;
  liveLock: boolean;
  lastSnapshotId: string | null;
  currentStyleId: string;
  offlinePrep: boolean;
  connectionTarget: string;
  connectionHost: string;
  lanHost: string;
  ipadHttpUrl: string;
  intercomWsUrl: string;
  styles: UiStyleCard[];
  logs: UiLogEntry[];
  lastSummary: string;
  lastEngineUsed: 'CLOUD_AI' | 'OFFLINE_RULE' | '';
  afs2Enabled: boolean;
  feedbackMode: 0 | 1 | 2;
  feedbackPath: 'afs2' | 'eq-notch';
  feedbackFilters: UiFeedbackFilter[];
  styleDoc: UiStyleDocument | null;
  /** 한 번 받은 스타일 문서. 연결이 끊겨도 편집 창에서 계속 고칠 수 있습니다 */
  styleDocs: Record<string, UiStyleDocument>;
  /** 연결이 끊긴 동안 모아 둔, 아직 엔진에 못 보낸 설정 변경 수 */
  queuedCount: number;
  lightSync: UiLightSyncState;
  iemBuses: UiIemBus[];
  iemConnectedCount: number;
}

const emptyState: EngineViewState = {
  connected: false,
  consoleState: null,
  liveLock: false,
  lastSnapshotId: null,
  currentStyleId: 'default',
  offlinePrep: true,
  connectionTarget: 'MOCK_XR16',
  connectionHost: '127.0.0.1',
  lanHost: '',
  ipadHttpUrl: '',
  intercomWsUrl: '',
  styles: [],
  logs: [],
  lastSummary: '',
  lastEngineUsed: '',
  afs2Enabled: false,
  feedbackMode: 0,
  feedbackPath: 'eq-notch',
  feedbackFilters: [],
  styleDoc: null,
  styleDocs: {},
  queuedCount: 0,
  lightSync: {
    enabled: false,
    deviceId: 'mock-audio',
    devices: [{ id: 'mock-audio', name: '가상 오디오 테스트', inputChannels: 8 }],
    rules: [],
    lightConnected: false,
    lightClientCount: 0,
    lightWsUrl: '',
    bpm: 0,
    musicState: 'OFF',
    musicReason: '연동이 꺼져 있습니다',
    inputMode: 'multitrack',
  },
  iemBuses: [],
  iemConnectedCount: 0,
};

export function useEngineSocket(): {
  view: EngineViewState;
  send: (payload: unknown) => void;
} {
  const [view, setView] = useState<EngineViewState>(emptyState);
  const socketRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<number | null>(null);
  const queueRef = useRef<QueuedMessage[]>([]);

  const send = useCallback((payload: unknown) => {
    setView((prev) => applyOptimistic(prev, payload));
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
      return;
    }
    const key = queueKey(payload);
    if (key) {
      queueRef.current = [...queueRef.current.filter((item) => item.key !== key), { key, payload }];
      const count = queueRef.current.length;
      setView((prev) => ({
        ...prev,
        queuedCount: count,
        lastSummary: `엔진과 연결이 끊겨 변경 ${count}개를 모아 두었습니다. 다시 연결되면 보냅니다`,
      }));
      return;
    }
    if (isReadOnlyRequest(payload)) return;
    setView((prev) => ({ ...prev, lastSummary: '엔진과 연결이 끊겨 이 조작은 보내지 못했습니다' }));
  }, []);

  useEffect(() => {
    let stopped = false;

    const clearReconnect = () => {
      if (reconnectRef.current !== null) {
        window.clearTimeout(reconnectRef.current);
        reconnectRef.current = null;
      }
    };

    const connect = () => {
      if (stopped) return;
      const socket = new WebSocket(engineSocketUrl());
      socketRef.current = socket;

      socket.addEventListener('open', () => {
        if (socketRef.current !== socket) return;
        const queued = queueRef.current;
        queueRef.current = [];
        for (const item of queued) socket.send(JSON.stringify(item.payload));
        setView((prev) => ({
          ...prev,
          connected: true,
          offlinePrep: false,
          queuedCount: 0,
          ...(queued.length > 0 ? { lastSummary: `모아 둔 변경 ${queued.length}개를 엔진에 보냈습니다` } : {}),
        }));
        // 전체 상태는 엔진이 접속하자마자 한 번 보냅니다. 따로 달라고 하지 않습니다
      });

      socket.addEventListener('message', (event) => {
        if (socketRef.current !== socket) return;
        const message = JSON.parse(String(event.data)) as UiInboundMessage;
        if (message.type === 'UI_STATE') {
          const stateMsg = message as UiStateMessage;
          setView((prev) => ({
            ...prev,
            connected: true,
            consoleState: mergeFullState(prev.consoleState, stateMsg.state),
            liveLock: stateMsg.liveLock,
            lastSnapshotId: stateMsg.lastSnapshotId,
            currentStyleId: stateMsg.currentStyleId,
            offlinePrep: stateMsg.offlinePrep,
            connectionTarget: stateMsg.connectionTarget ?? prev.connectionTarget,
            connectionHost: stateMsg.connectionHost ?? prev.connectionHost,
            lanHost: stateMsg.lanHost ?? prev.lanHost,
            ipadHttpUrl: stateMsg.ipadHttpUrl ?? prev.ipadHttpUrl,
            intercomWsUrl: stateMsg.intercomWsUrl ?? prev.intercomWsUrl,
            styles: stateMsg.styles ?? prev.styles,
            logs: stateMsg.logs ?? prev.logs,
            afs2Enabled: Boolean(stateMsg.afs2Enabled),
            feedbackMode: stateMsg.feedbackMode ?? prev.feedbackMode,
            feedbackPath: stateMsg.feedbackPath ?? prev.feedbackPath,
            feedbackFilters: stateMsg.feedbackFilters ?? prev.feedbackFilters,
            lightSync: stateMsg.lightSync ?? prev.lightSync,
            iemBuses: stateMsg.iemBuses ?? prev.iemBuses,
            iemConnectedCount: stateMsg.iemConnectedCount ?? prev.iemConnectedCount,
          }));
          return;
        }
        if (message.type === 'CHANNEL_PATCH') {
          const patch = message as UiChannelPatchMessage;
          setView((prev) => {
            const consoleState = applyChannelPatch(prev.consoleState, patch);
            return { ...prev, ...(patch.fields ?? {}), consoleState };
          });
          return;
        }
        if (message.type === 'UI_METERS') {
          const meterMessage = message as UiMeterMessage;
          if (meterMessage.full) clearMeters();
          setMeters(meterMessage.meters);
          if (meterMessage.light) {
            const light: Record<string, number> = {};
            for (const [ruleId, level] of Object.entries(meterMessage.light)) light[`light:${ruleId}`] = level;
            setMeters(light);
          }
          return;
        }
        if (message.type === 'UI_LIGHT_STATE') {
          setView((prev) => ({ ...prev, lightSync: message.lightSync }));
          return;
        }
        if (message.type === 'UI_STYLE_DOC') {
          setView((prev) => ({
            ...prev,
            styleDoc: message.style,
            styleDocs: { ...prev.styleDocs, [message.style.id]: message.style },
          }));
          return;
        }
        if (message.type === 'COMMAND_RESULT') {
          setView((prev) => ({
            ...prev,
            lastSummary: message.summary,
            lastEngineUsed: message.engineUsed ?? prev.lastEngineUsed,
          }));
          return;
        }
        if (message.type === 'COMMAND_ACK') {
          setView((prev) => ({
            ...prev,
            lastSummary: message.status === 'ANALYZING' ? '명령을 받았습니다' : '권한이 없어 명령을 거절했습니다',
          }));
        }
      });

      socket.addEventListener('close', () => {
        if (socketRef.current !== socket) return;
        socketRef.current = null;
        setView((prev) => ({ ...prev, connected: false, offlinePrep: true }));
        if (!stopped) {
          clearReconnect();
          reconnectRef.current = window.setTimeout(connect, RECONNECT_MS);
        }
      });

      socket.addEventListener('error', () => {
        socket.close();
      });
    };

    connect();
    return () => {
      stopped = true;
      clearReconnect();
      const current = socketRef.current;
      socketRef.current = null;
      current?.close();
    };
  }, []);

  return { view, send };
}

interface QueuedMessage {
  key: string;
  payload: unknown;
}

/**
 * 연결이 끊긴 동안 모아 둘 설정 변경입니다. 같은 대상의 변경은 마지막 것만 남깁니다.
 * 페이더·음소거·스타일 전환처럼 공연 소리를 바로 바꾸는 조작은 늦게 보내면 위험해서 모으지 않습니다.
 */
function queueKey(payload: unknown): string | null {
  const message = payload as { type?: string; [key: string]: unknown };
  switch (message?.type) {
    case 'UI_SAVE_SETUP':
      return 'setup';
    case 'UI_SET_ROLE':
      return `role:${String(message.channelId)}`;
    case 'UI_SAVE_STYLE':
    case 'UI_CREATE_STYLE':
      return `style:${String((message.style as { id?: string } | undefined)?.id)}`;
    case 'UI_CLONE_STYLE':
      return `clone:${String(message.newId)}`;
    case 'UI_IEM_SAVE': {
      const bus = message.bus as Record<string, unknown> | undefined;
      const fields = Object.keys(bus ?? {}).filter((key) => key !== 'busId').sort().join(',');
      return `iem:${String(bus?.busId)}:${fields}`;
    }
    case 'UI_SET_LIGHT_RULE':
      return `light-rule:${String(message.ruleId)}:${message.enabled !== undefined ? 'on' : 'sens'}`;
    case 'UI_SET_LIGHT_DEVICE':
      return 'light-device';
    case 'UI_SET_RECALL_SAFE':
      return `safe:${String(message.channelId)}`;
    default:
      return null;
  }
}

function isReadOnlyRequest(payload: unknown): boolean {
  const type = (payload as { type?: string } | null)?.type ?? '';
  return type === 'UI_LOAD_STYLE' || type === 'UI_REQUEST_STATE' || type === 'UI_REQUEST_LIGHT_DEVICES';
}

/** 엔진 답을 기다리지 않고 화면에 먼저 보여 줄 값입니다. 엔진 상태가 오면 그 값으로 다시 맞춥니다 */
function applyOptimistic(prev: EngineViewState, payload: unknown): EngineViewState {
  const message = payload as { type?: string; [key: string]: unknown };
  switch (message?.type) {
    case 'UI_SET_FEEDBACK_MODE': {
      const mode = Number(message.mode);
      return mode === 0 || mode === 1 || mode === 2 ? { ...prev, feedbackMode: mode } : prev;
    }
    case 'UI_SET_LIVE_LOCK':
      return { ...prev, liveLock: Boolean(message.enabled) };
    case 'UI_SET_LIGHT_SYNC':
      return { ...prev, lightSync: { ...prev.lightSync, enabled: Boolean(message.enabled) } };
    case 'UI_SET_LIGHT_DEVICE':
      return { ...prev, lightSync: { ...prev.lightSync, deviceId: String(message.deviceId) } };
    case 'UI_SET_LIGHT_RULE':
      return {
        ...prev,
        lightSync: {
          ...prev.lightSync,
          rules: prev.lightSync.rules.map((rule) =>
            rule.id === message.ruleId
              ? {
                  ...rule,
                  ...(typeof message.enabled === 'boolean' ? { enabled: message.enabled } : {}),
                  ...(typeof message.sensitivity === 'number' ? { sensitivity: message.sensitivity } : {}),
                }
              : rule,
          ),
        },
      };
    case 'UI_SET_STYLE':
      return { ...prev, currentStyleId: String(message.styleId) };
    case 'UI_SET_PARAM':
    case 'UI_SET_DETAIL':
    case 'UI_SET_RECALL_SAFE': {
      const consoleState = optimisticChannel(prev.consoleState, message);
      return consoleState ? { ...prev, consoleState } : prev;
    }
    case 'UI_SET_AFS2':
      return { ...prev, afs2Enabled: Boolean(message.enabled) };
    case 'UI_IEM_SAVE': {
      const patch = (message.bus ?? {}) as Partial<UiIemBus> & { busId?: string };
      return {
        ...prev,
        iemBuses: prev.iemBuses.map((bus) => (bus.busId === patch.busId ? { ...bus, ...patch } : bus)),
      };
    }
    case 'UI_SAVE_STYLE':
    case 'UI_CREATE_STYLE': {
      const style = message.style as UiStyleDocument | undefined;
      if (!style?.id) return prev;
      const card = { id: style.id, name: style.name, hint: style.hint };
      const known = prev.styles.some((item) => item.id === style.id);
      return {
        ...prev,
        styleDocs: { ...prev.styleDocs, [style.id]: style },
        styles: known ? prev.styles.map((item) => (item.id === style.id ? card : item)) : [...prev.styles, card],
      };
    }
    default:
      return prev;
  }
}
