/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 원격 제어 화면의 기본 뼈대입니다.
 */

import { useEffect, useMemo, useState } from 'react';
import { IEM_GUIDE_PATH } from '@console-ai-hub/shared';
import { consoleKindLabel } from './protocol.js';
import { StatusBar, type ScreenTab } from './StatusBar.js';
import { useEngineSocket } from './useEngineSocket.js';
import { DetailView } from './views/DetailView.js';
import { LiveView } from './views/LiveView.js';
import { SetupView } from './views/SetupView.js';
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
  const [tab, setTab] = useState<ScreenTab>('simple');
  const [undoAlive, setUndoAlive] = useState(false);

  const kindLabel = useMemo(
    () => consoleKindLabel(view.connectionTarget, view.consoleState),
    [view.consoleState, view.connectionTarget],
  );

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
    <div className="min-h-screen bg-[#0F1115] text-slate-100">
      <StatusBar
        kindLabel={kindLabel}
        connected={view.connected}
        offlinePrep={view.offlinePrep || !view.connected}
        tab={tab}
        liveLock={view.liveLock}
        canUndo={undoAlive && Boolean(view.lastSnapshotId)}
        onTab={setTab}
        onToggleLock={() => send({ type: 'UI_SET_LIVE_LOCK', enabled: !view.liveLock })}
        onUndo={() => {
          if (!view.lastSnapshotId) return;
          send({
            type: 'COMMAND_UNDO',
            timestamp: Date.now(),
            undoSnapshotId: view.lastSnapshotId,
          });
        }}
      />
      <main className="mx-auto flex max-w-7xl flex-col gap-4 p-4">
        {tab === 'simple' ? <LiveView view={view} send={send} /> : null}
        {tab === 'expert' ? <DetailView view={view} send={send} /> : null}
        {tab === 'setup' ? <SetupView view={view} send={send} /> : null}
        {view.lastSummary ? (
          <p className="text-sm text-slate-400" data-testid="command-source">
            최근 결과: {view.lastSummary}
            {view.lastEngineUsed
              ? ` · 처리 엔진: ${view.lastEngineUsed === 'CLOUD_AI' ? '외부 인공지능' : '오프라인 규칙'} (${view.lastEngineUsed})`
              : ''}
          </p>
        ) : null}
      </main>
    </div>
  );
}
