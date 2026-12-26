/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 모든 화면 위에 고정되는 한 줄 상태바입니다. 연결 상태·화면 탭·최근 결과·공연 중 잠금·되돌리기를 보여 줍니다.
 */

import { memo } from 'react';
import { Probe } from './components/Probe.js';

export type ScreenTab = 'simple' | 'expert' | 'setup';

interface StatusBarProps {
  kindLabel: string;
  connected: boolean;
  offlinePrep: boolean;
  queuedCount: number;
  tab: ScreenTab;
  liveLock: boolean;
  canUndo: boolean;
  lastSummary: string;
  lastEngineUsed: 'CLOUD_AI' | 'OFFLINE_RULE' | '';
  onTab: (tab: ScreenTab) => void;
  onToggleLock: () => void;
  onUndo: () => void;
}

const TABS: Array<{ id: ScreenTab; testId: string; code: string; label: string }> = [
  { id: 'simple', testId: 'tab-simple', code: 'LIVE', label: '현장' },
  { id: 'expert', testId: 'tab-expert', code: 'DETAIL', label: '전문가' },
  { id: 'setup', testId: 'tab-setup', code: 'SETUP', label: '설정' },
];

/** 상태바. 자기 값(연결·탭·잠금·최근 결과)이 바뀔 때만 다시 그립니다. 최근 결과 글이 바뀌어도 탭·버튼은 그대로 둡니다 */
export const StatusBar = memo(function StatusBar({
  kindLabel,
  connected,
  offlinePrep,
  queuedCount,
  tab,
  liveLock,
  canUndo,
  lastSummary,
  lastEngineUsed,
  onTab,
  onToggleLock,
  onUndo,
}: StatusBarProps) {
  return (
    <Probe id="status-bar">
      <header className="z-20 flex h-12 shrink-0 items-center gap-3 border-b border-line bg-panel px-3">
        <div className="flex min-w-0 shrink-0 items-center gap-2">
          <span className={`led ${connected ? 'is-ok' : 'is-alert'}`} title={connected ? '연결됨' : '연결 끊김'} />
          <div className="leading-tight">
            <p className="text-[13px] font-semibold text-ink">{kindLabel}</p>
            <p className="num text-[10px] text-dim" data-testid="status-connection">
              {connected ? 'ENGINE OK' : 'ENGINE OFF'}
              {offlinePrep ? ' · 오프라인' : ''}
              {queuedCount > 0 ? ` · 대기 ${queuedCount}` : ''}
            </p>
          </div>
        </div>

        <ScreenTabs tab={tab} onTab={onTab} />

        <p className="min-w-0 flex-1 truncate text-[11px] text-dim" data-testid="command-source" title={lastSummary}>
          {lastSummary ? `▸ ${lastSummary}` : ''}
          {lastSummary && lastEngineUsed ? ` · ${lastEngineUsed === 'CLOUD_AI' ? 'AI' : '규칙'}` : ''}
        </p>

        <LockButtons liveLock={liveLock} canUndo={canUndo} onToggleLock={onToggleLock} onUndo={onUndo} />
      </header>
    </Probe>
  );
});

const ScreenTabs = memo(function ScreenTabs({ tab, onTab }: { tab: ScreenTab; onTab: (tab: ScreenTab) => void }) {
  return (
    <Probe id="status-tabs">
      <nav className="seg shrink-0" role="tablist">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            data-testid={item.testId}
            aria-selected={tab === item.id}
            onClick={() => onTab(item.id)}
            className="hw-btn led-steel min-w-[84px]"
          >
            <span className="text-[9px] tracking-widest opacity-70">{item.code}</span>
            {item.label}
          </button>
        ))}
      </nav>
    </Probe>
  );
});

const LockButtons = memo(function LockButtons({
  liveLock,
  canUndo,
  onToggleLock,
  onUndo,
}: Pick<StatusBarProps, 'liveLock' | 'canUndo' | 'onToggleLock' | 'onUndo'>) {
  return (
    <Probe id="status-buttons">
      <div className="flex shrink-0 items-center gap-1.5">
        <button type="button" data-testid="live-lock-toggle" aria-pressed={liveLock} onClick={onToggleLock} className="hw-btn">
          <span className={`led ${liveLock ? 'is-warn' : ''}`} />
          공연 잠금
        </button>
        <button type="button" data-testid="undo-1s" onClick={onUndo} disabled={!canUndo} className={`hw-btn ${canUndo ? 'is-primary' : ''}`}>
          UNDO 1s
        </button>
      </div>
    </Probe>
  );
});
