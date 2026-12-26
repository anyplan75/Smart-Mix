/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 엔진에 붙고, 끊기면 2초마다 다시 붙습니다.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConsoleState } from '@console-ai-hub/shared';
import {
  RECONNECT_MS,
  engineSocketUrl,
  type PermissionMode,
  type UiInboundMessage,
  type UiLogEntry,
  type UiMeterMessage,
  type UiStateMessage,
  type UiStyleCard,
  type UiStyleDocument,
  type UiFeedbackFilter,
  type UiLightSyncState,
  type UiIemBus,
  type UiIemCue,
  type UiIemDevice,
  type UiIemTeams,
  type UiIemUser,
} from './protocol.js';

export interface EngineViewState {
  connected: boolean;
  consoleState: ConsoleState | null;
  liveLock: boolean;
  lastSnapshotId: string | null;
  currentStyleId: string;
  offlinePrep: boolean;
  permissionMode: PermissionMode;
  connectionTarget: string;
  connectionHost: string;
  lanHost: string;
  ipadHttpUrl: string;
  intercomWsUrl: string;
  styles: UiStyleCard[];
  logs: UiLogEntry[];
  meters: Record<string, number>;
  lastSummary: string;
  lastEngineUsed: 'CLOUD_AI' | 'OFFLINE_RULE' | '';
  afs2Enabled: boolean;
  feedbackMode: 0 | 1 | 2;
  feedbackPath: 'afs2' | 'eq-notch';
  feedbackFilters: UiFeedbackFilter[];
  styleDoc: UiStyleDocument | null;
  lightSync: UiLightSyncState;
  iemBuses: UiIemBus[];
  iemConnectedCount: number;
  iemUsers: UiIemUser[];
  iemDevices: UiIemDevice[];
  iemTeams: UiIemTeams;
  iemCue: UiIemCue | null;
}

const emptyState: EngineViewState = {
  connected: false,
  consoleState: null,
  liveLock: false,
  lastSnapshotId: null,
  currentStyleId: 'default',
  offlinePrep: true,
  permissionMode: 'director',
  connectionTarget: 'MOCK_XR16',
  connectionHost: '127.0.0.1',
  lanHost: '',
  ipadHttpUrl: '',
  intercomWsUrl: '',
  styles: [],
  logs: [],
  meters: {},
  lastSummary: '',
  lastEngineUsed: '',
  afs2Enabled: false,
  feedbackMode: 0,
  feedbackPath: 'eq-notch',
  feedbackFilters: [],
  styleDoc: null,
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
  iemUsers: [],
  iemDevices: [],
  iemTeams: { teams: [], manualTeamIds: null, autoApply: true, fadeSec: 3, adminPinSet: false },
  iemCue: null,
};

export function useEngineSocket(): {
  view: EngineViewState;
  send: (payload: unknown) => void;
} {
  const [view, setView] = useState<EngineViewState>(emptyState);
  const socketRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<number | null>(null);

  const send = useCallback((payload: unknown) => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
    }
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
        setView((prev) => ({ ...prev, connected: true, offlinePrep: false }));
        socket.send(JSON.stringify({ type: 'UI_REQUEST_STATE' }));
      });

      socket.addEventListener('message', (event) => {
        if (socketRef.current !== socket) return;
        const message = JSON.parse(String(event.data)) as UiInboundMessage;
        if (message.type === 'UI_STATE') {
          const stateMsg = message as UiStateMessage;
          setView((prev) => ({
            ...prev,
            connected: true,
            consoleState: stateMsg.state,
            liveLock: stateMsg.liveLock,
            lastSnapshotId: stateMsg.lastSnapshotId,
            currentStyleId: stateMsg.currentStyleId,
            offlinePrep: stateMsg.offlinePrep,
            permissionMode: stateMsg.permissionMode ?? prev.permissionMode,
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
            iemUsers: stateMsg.iemUsers ?? prev.iemUsers,
            iemDevices: stateMsg.iemDevices ?? prev.iemDevices,
            iemTeams: stateMsg.iemTeams ?? prev.iemTeams,
            iemCue: stateMsg.iemCue !== undefined ? stateMsg.iemCue : prev.iemCue,
          }));
          return;
        }
        if (message.type === 'UI_METERS') {
          const meters = (message as UiMeterMessage).meters;
          setView((prev) => ({ ...prev, meters }));
          return;
        }
        if (message.type === 'UI_LIGHT_STATE') {
          setView((prev) => ({ ...prev, lightSync: message.lightSync }));
          return;
        }
        if (message.type === 'UI_STYLE_DOC') {
          setView((prev) => ({ ...prev, styleDoc: message.style }));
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
