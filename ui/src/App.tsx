/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 원격 제어 화면의 기본 뼈대입니다.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { IEM_GUIDE_PATH } from '@console-ai-hub/shared';
import { consoleKindLabel } from './protocol.js';
import { StatusBar, type ScreenTab } from './StatusBar.js';
import { useEngineSocket } from './useEngineSocket.js';
import { DEFAULT_DETAIL_UI, DetailView, type DetailUiState } from './views/DetailView.js';
import { LiveView } from './views/LiveView.js';
import { SetupView, type SetupTab } from './views/SetupView.js';
import { IemGuideView } from './views/IemGuideView.js';
import { IemMixerView } from './views/IemMixerView.js';

export function App() {
  if (window.location.pathname.startsWith('/iem/')) {
    return <IemMixerView />;
  }
  if (window.location.pathname.replace(/\/+$/, '') === IEM_GUIDE_PATH) {
    return <IemGuideView />;
  }
  return <DirectorApp />;
}

function DirectorApp() {
  const { view, send } = useEngineSocket();
  const [tab, setTab] = useStoredState<ScreenTab>('smx.tab', 'simple');
  const [detailUi, setDetailUi] = useStoredState<DetailUiState>('smx.detail', DEFAULT_DETAIL_UI);
  const [setupTab, setSetupTab] = useStoredState<SetupTab>('smx.setupTab', 'main');
  const [undoAlive, setUndoAlive] = useState(false);
  const patchDetailUi = useCallback(
    (patch: Partial<DetailUiState>) => setDetailUi((prev) => ({ ...prev, ...patch })),
    [setDetailUi],
  );

  const kindLabel = useMemo(
    () => consoleKindLabel(view.connectionTarget, view.consoleState),
    [view.consoleState, view.connectionTarget],
  );

  const liveLock = view.liveLock;
  const lastSnapshotId = view.lastSnapshotId;
  const toggleLock = useCallback(() => send({ type: 'UI_SET_LIVE_LOCK', enabled: !liveLock }), [liveLock, send]);
  const undo = useCallback(() => {
    if (!lastSnapshotId) return;
    send({ type: 'COMMAND_UNDO', timestamp: Date.now(), undoSnapshotId: lastSnapshotId });
  }, [lastSnapshotId, send]);

  // 되돌리기는 직전 스냅샷이 생긴 뒤 1초 동안만 켭니다
  useEffect(() => {
    if (!view.lastSnapshotId) {
      setUndoAlive(false);
      return;
    }
    setUndoAlive(true);
    const timer = window.setTimeout(() => setUndoAlive(false), 1000);
    return () => window.clearTimeout(timer);
  }, [view.lastSnapshotId]);

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-base text-ink">
      <StatusBar
        kindLabel={kindLabel}
        connected={view.connected}
        offlinePrep={view.offlinePrep || !view.connected}
        queuedCount={view.queuedCount}
        tab={tab}
        liveLock={view.liveLock}
        canUndo={undoAlive && Boolean(view.lastSnapshotId)}
        lastSummary={view.lastSummary}
        lastEngineUsed={view.lastEngineUsed}
        onTab={setTab}
        onToggleLock={toggleLock}
        onUndo={undo}
      />
      <main className={`min-h-0 flex-1 p-2 ${tab === 'setup' ? 'overflow-y-auto' : 'overflow-hidden'}`}>
        {tab === 'simple' ? <LiveView view={view} send={send} /> : null}
        {tab === 'expert' ? <DetailView view={view} send={send} ui={detailUi} onUi={patchDetailUi} /> : null}
        {tab === 'setup' ? <SetupView view={view} send={send} tab={setupTab} onTab={setSetupTab} /> : null}
      </main>
    </div>
  );
}

/** 탭·선택 채널처럼 화면을 다시 그려도 남아야 하는 값입니다. 새로고침해도 이 창 안에서는 유지됩니다 */
function useStoredState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = window.sessionStorage.getItem(key);
      if (!saved) return initial;
      const parsed = JSON.parse(saved) as T;
      return initial !== null && typeof initial === 'object' ? { ...initial, ...parsed } : parsed;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      window.sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      // 저장소를 못 쓰는 브라우저에서는 이 창이 열려 있는 동안만 기억합니다
    }
  }, [key, value]);
  return [value, setValue] as const;
}
