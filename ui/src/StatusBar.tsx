/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 모든 화면 위에 고정되는 상태바입니다.
 */

export type ScreenTab = 'simple' | 'expert' | 'setup';

interface StatusBarProps {
  kindLabel: string;
  connected: boolean;
  offlinePrep: boolean;
  tab: ScreenTab;
  liveLock: boolean;
  canUndo: boolean;
  onTab: (tab: ScreenTab) => void;
  onToggleLock: () => void;
  onUndo: () => void;
}

export function StatusBar({
  kindLabel,
  connected,
  offlinePrep,
  tab,
  liveLock,
  canUndo,
  onTab,
  onToggleLock,
  onUndo,
}: StatusBarProps) {
  return (
    <header className="sticky top-0 z-20 border-b border-white/10 bg-[#181B22] px-3 py-2">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-h-11 items-center gap-3">
          <span
            className={`inline-block h-3.5 w-3.5 rounded-full ${connected ? 'bg-emerald-400' : 'bg-red-500'}`}
            title={connected ? '연결됨' : '연결 끊김'}
          />
          <div>
            <p className="text-sm font-semibold text-cyan-300">{kindLabel}</p>
            <p className="text-xs text-slate-400">
              {connected ? '엔진에 연결됨' : '엔진과 연결이 끊김'}
              {offlinePrep ? ' · 오프라인 사전 준비 모드' : ''}
            </p>
          </div>
        </div>

        <nav className="flex flex-wrap gap-2">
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

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleLock}
            className={`rounded-md px-3 text-sm font-semibold ${
              liveLock ? 'bg-amber-400 text-black' : 'bg-[#0F1115] text-amber-300'
            }`}
          >
            {liveLock ? '라이브 잠금 켜짐' : '공연 중 잠금'}
          </button>
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            className={`rounded-md px-3 text-sm font-semibold ${
              canUndo ? 'bg-cyan-400 text-black' : 'bg-slate-700 text-slate-400'
            }`}
          >
            1초 되돌리기
          </button>
        </div>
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
        active ? 'bg-cyan-400 text-black' : 'bg-[#0F1115] text-slate-200'
      }`}
    >
      {children}
    </button>
  );
}
