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
  type UiInboundMessage,
  type UiMeterMessage,
  type UiStateMessage,
} from './protocol.js';

export interface EngineViewState {
  connected: boolean;
  consoleState: ConsoleState | null;
  liveLock: boolean;
  lastSnapshotId: string | null;
  currentStyleId: string;
  offlinePrep: boolean;
  meters: Record<string, number>;
  lastSummary: string;
}

const emptyState: EngineViewState = {
  connected: false,
  consoleState: null,
  liveLock: false,
  lastSnapshotId: null,
  currentStyleId: 'default',
  offlinePrep: true,
  meters: {},
  lastSummary: '',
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
        // 예전에 닫힌 소켓의 소식은 무시합니다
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
          }));
          return;
        }
        if (message.type === 'UI_METERS') {
          const meters = (message as UiMeterMessage).meters;
          setView((prev) => ({ ...prev, meters }));
          return;
        }
        if (message.type === 'COMMAND_RESULT') {
          setView((prev) => ({ ...prev, lastSummary: message.summary }));
        }
      });

      socket.addEventListener('close', () => {
        // 새 소켓이 이미 붙어 있으면, 옛 소켓이 닫혀도 상태를 지우지 않습니다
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
