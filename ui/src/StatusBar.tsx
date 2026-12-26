/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 모든 화면 위에 고정되는 한 줄 상태바입니다. 연결 상태·화면 탭·최근 결과·공연 중 잠금·되돌리기를 보여 줍니다.
 */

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

export function StatusBar({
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
    <header className="z-20 flex h-14 shrink-0 items-center gap-3 border-b border-white/10 bg-[#181B22] px-3">
      <div className="flex shrink-0 items-center gap-2">
        <span
          className={`inline-block h-3 w-3 rounded-full ${connected ? 'bg-emerald-400' : 'bg-red-500'}`}
          title={connected ? '연결됨' : '연결 끊김'}
        />
        <div className="leading-tight">
          <p className="text-sm font-semibold text-cyan-300">{kindLabel}</p>
          <p className="text-xs text-slate-400" data-testid="status-connection">
            {connected ? '엔진 연결됨' : '엔진 연결 끊김'}
            {offlinePrep ? ' · 오프라인 준비' : ''}
            {queuedCount > 0 ? ` · 보낼 변경 ${queuedCount}개` : ''}
          </p>
        </div>
      </div>

      <nav className="flex shrink-0 gap-1.5">
        <TabButton testId="tab-simple" active={tab === 'simple'} onClick={() => onTab('simple')}>
          현장 간편
        </TabButton>
        <TabButton testId="tab-expert" active={tab === 'expert'} onClick={() => onTab('expert')}>
          전문가 세부
        </TabButton>
        <TabButton testId="tab-setup" active={tab === 'setup'} onClick={() => onTab('setup')}>
          기기·역할 설정
        </TabButton>
      </nav>

      <p className="min-w-0 flex-1 truncate text-xs text-slate-400" data-testid="command-source" title={lastSummary}>
        {lastSummary ? `최근 결과: ${lastSummary}` : ''}
        {lastSummary && lastEngineUsed ? ` · ${lastEngineUsed === 'CLOUD_AI' ? '외부 인공지능' : '오프라인 규칙'}` : ''}
      </p>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="live-lock-toggle"
          aria-pressed={liveLock}
          onClick={onToggleLock}
          className={`rounded-md px-3 text-sm font-semibold ${
            liveLock ? 'bg-amber-400 text-black' : 'bg-[#0F1115] text-amber-300'
          }`}
        >
          {liveLock ? '공연 중 잠금 켜짐' : '공연 중 잠금'}
        </button>
        <button
          type="button"
          data-testid="undo-1s"
          onClick={onUndo}
          disabled={!canUndo}
          className={`rounded-md px-3 text-sm font-semibold ${
            canUndo ? 'bg-cyan-400 text-black' : 'bg-slate-700 text-slate-400'
          }`}
        >
          1초 되돌리기
        </button>
      </div>
    </header>
  );
}

function TabButton({
  active,
  onClick,
  children,
  testId,
}: {
  active: boolean;
  onClick: () => void;
  children: string;
  testId: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className={`rounded-md px-3 text-sm ${
        active ? 'bg-cyan-400 font-semibold text-black' : 'bg-[#0F1115] text-slate-200'
      }`}
    >
      {children}
    </button>
  );
}
