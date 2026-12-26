/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 공연 중에 쓰는 현장 화면입니다. 한 화면 안에서 스크롤 없이 씁니다.
 * - 위: 44px 한 줄 바 (FEEDBACK 모드·필터 배지 / LIGHT SYNC·BPM·음악 상태·설정)
 * - 아래: 세 칸 고정 (STYLES 220px / ROLE FADERS 남은 폭 / INTERCOM & AI 300px)
 * 공연 중 잠금이 켜져 있으면 위험한 단추는 확인 창을 띄운 뒤 실행합니다.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChannelState, ConsoleState } from '@console-ai-hub/shared';
import type { EngineViewState } from '../useEngineSocket.js';
import type { UiLogEntry, UiStyleCard } from '../protocol.js';
import { Probe } from '../components/Probe.js';
import { paramKey } from '../dragGuard.js';
import { sameChannelFields } from '../channelPatch.js';
import { StyleEditorModal } from './StyleEditorModal.js';
import { LightSettingsDrawer, LightToolbar } from '../components/LightSyncPanel.js';
import { useLockGuard } from '../components/LockGuard.js';
import { useSliderValue } from '../components/useSliderValue.js';
import { ProFader } from '../components/ProFader.js';
import { LedMeter } from '../components/LedMeter.js';
import { CloseIcon, LockIcon, PlusIcon } from '../components/icons.js';
import { channelNumber, roleColor } from '../components/roleColor.js';
import { formatDb, formatHz } from '../components/scale.js';

interface LiveViewProps {
  view: EngineViewState;
  send: (payload: unknown) => void;
}

const FEEDBACK_MODES = [
  { mode: 0, label: 'OFF' },
  { mode: 1, label: '점검' },
  { mode: 2, label: '보호' },
] as const;

/** 기본 스타일의 짧은 태그. 직접 만든 스타일은 저장된 설명을 씁니다 */
const STYLE_TAGS: Record<string, string> = {
  worship: '보컬 전면 · 악기 정리',
  sermon: '말씀 선명 · 악기 OFF',
  prayer: '인도·건반 · 잔향 +',
  video: '재생 ON · 무대 MIC OFF',
};

const STATUS_TAG: Record<string, { text: string; tone: string }> = {
  APPLIED: { text: '실행', tone: 'text-meter-ok border-meter-ok' },
  NEED_CONFIRM: { text: '확인 필요', tone: 'text-sel border-sel' },
  FAILED: { text: '실패', tone: 'text-meter-clip border-alert' },
  ANALYZING: { text: '해석 중', tone: 'text-steel border-steel' },
  INFO: { text: '알림', tone: 'text-dim border-line-hi' },
};

export function LiveView({ view, send }: LiveViewProps) {
  const [draft, setDraft] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [lightOpen, setLightOpen] = useState(false);
  const logRef = useRef<HTMLOListElement | null>(null);
  const { guard, modal } = useLockGuard(view.liveLock);
  const roleChannels = useMemo(() => pickRoleChannels(view.consoleState), [view.consoleState]);

  useEffect(() => {
    const list = logRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [view.logs]);

  const requestStyle = useCallback(
    (styleId: string, name: string) => {
      guard(`STYLE → ${name}`, (confirmed) => send({ type: 'UI_SET_STYLE', styleId, ...(confirmed ? { confirmed: true } : {}) }));
    },
    [guard, send],
  );

  const requestFeedbackMode = (mode: 0 | 1 | 2, label: string) => {
    if (view.feedbackMode === mode) return;
    guard(`FEEDBACK → ${label}`, () => send({ type: 'UI_SET_FEEDBACK_MODE', mode }));
  };

  const lightEnabled = view.lightSync.enabled;
  const toggleLight = useCallback(() => {
    const next = !lightEnabled;
    guard(`LIGHT SYNC → ${next ? 'ON' : 'OFF'}`, () => send({ type: 'UI_SET_LIGHT_SYNC', enabled: next }));
  }, [guard, lightEnabled, send]);
  const openLight = useCallback(() => setLightOpen(true), []);

  const sendIntercom = () => {
    const text = draft.trim();
    if (!text) return;
    send({ type: 'UI_INTERCOM', cmdId: `ui-talk-${Date.now()}`, text });
    setDraft('');
  };

  const fixedCount = view.feedbackFilters.filter((filter) => filter.kind === 'fixed').length;
  const liveCount = view.feedbackFilters.length - fixedCount;
  const filterCount = view.feedbackFilters.length;

  return (
    <div className="flex h-full min-h-0 flex-col gap-2" data-testid="live-view">
      <div className="relative z-30 flex h-11 shrink-0 items-center justify-between gap-3 panel px-2" data-testid="feedback-bar">
        <div className="flex items-center gap-1.5">
          <span className="label-xs">FEEDBACK</span>
          <div className="seg" role="group">
            {FEEDBACK_MODES.map((item) => (
              <button
                key={item.mode}
                type="button"
                data-testid={`feedback-mode-${item.mode}`}
                aria-pressed={view.feedbackMode === item.mode}
                onClick={() => requestFeedbackMode(item.mode, item.label)}
                className={`hw-btn min-w-12 ${item.mode === 2 ? '' : 'led-steel'}`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            data-testid="feedback-filter-count"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((open) => !open)}
            className={`chip h-8 cursor-pointer ${filterCount > 0 ? 'is-alert' : ''}`}
          >
            <span className={`led ${filterCount > 0 ? 'is-alert' : ''}`} />
            FILTER <span className="num">{filterCount}</span>
          </button>

          {filtersOpen ? (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setFiltersOpen(false)} />
              <div className="panel absolute left-2 top-[calc(100%+4px)] z-40 w-[400px] shadow-2xl shadow-black/60" data-testid="feedback-filter-popover">
                <div className="panel-head">
                  <span className="label-xs text-ink">FEEDBACK FILTERS</span>
                  <div className="flex items-center gap-1">
                    <span className="chip">{view.feedbackPath === 'afs2' ? 'AFS2' : 'NOTCH'}</span>
                    <span className="chip num">고정 {fixedCount}</span>
                    <span className="chip num">실시간 {liveCount}</span>
                    <button type="button" className="hw-btn is-sm" aria-label="닫기" onClick={() => setFiltersOpen(false)}>
                      <CloseIcon />
                    </button>
                  </div>
                </div>
                <div className="flex min-h-10 flex-wrap gap-1 p-2" data-testid="feedback-badges">
                  {filterCount === 0 ? (
                    <span className="text-[11px] text-faint">필터 없음</span>
                  ) : (
                    view.feedbackFilters.map((filter) => (
                      <span key={`${filter.kind}-${filter.slot}-${filter.freqHz}`} className={`chip num ${filter.kind === 'fixed' ? 'is-on' : 'is-alert'}`}>
                        {filter.kind === 'fixed' ? 'FIX' : 'LIVE'} {formatHz(filter.freqHz)}Hz {filter.gainDb}dB
                      </span>
                    ))
                  )}
                </div>
                <div className="flex gap-1.5 border-t border-line p-2">
                  <button type="button" data-testid="feedback-undo" className="hw-btn" onClick={() => send({ type: 'UI_UNDO_FILTER' })}>
                    직전 취소
                  </button>
                  <button
                    type="button"
                    data-testid="feedback-reset-live"
                    className="hw-btn is-danger"
                    onClick={() => guard('FEEDBACK → 실시간 필터 초기화', () => send({ type: 'UI_RESET_LIVE_FILTERS' }))}
                  >
                    실시간 초기화
                  </button>
                  {view.connectionTarget === 'MOCK_XR16' ? (
                    <button
                      type="button"
                      data-testid="feedback-inject"
                      className="hw-btn ml-auto"
                      onClick={() => send({ type: 'UI_INJECT_FEEDBACK', freqHz: 2500, levelDb: -8 })}
                    >
                      가상 테스트
                    </button>
                  ) : null}
                </div>
              </div>
            </>
          ) : null}
        </div>
        <LightToolbar light={view.lightSync} onToggle={toggleLight} onOpenSettings={openLight} />
      </div>

      <div className="live-grid min-h-0 flex-1">
        <section className="panel flex min-h-0 flex-col" data-testid="live-styles">
          <div className="panel-head">
            <span className="label-xs">STYLES</span>
            <button type="button" data-testid="style-editor-open" className="hw-btn is-sm" onClick={() => setEditorOpen(true)}>
              <PlusIcon /> 편집
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-2">
            {view.styles.map((style) => (
              <StyleButton key={style.id} style={style} active={view.currentStyleId === style.id} onPick={requestStyle} />
            ))}
          </div>
        </section>

        <section className="panel flex min-h-0 flex-col" data-testid="live-faders">
          <div className="panel-head">
            <span className="label-xs">ROLE FADERS</span>
            <span className="chip num">{roleChannels.length} CH</span>
          </div>
          {roleChannels.length === 0 ? (
            <p className="p-3 text-xs text-faint">역할 지정 채널 없음 · 설정 탭</p>
          ) : (
            <div className="flex min-h-0 flex-1 gap-1.5 overflow-x-auto p-2">
              {roleChannels.map((channel) => (
                <RoleFader key={channel.channelId} channel={channel} send={send} guard={guard} />
              ))}
            </div>
          )}
        </section>

        <section className="panel flex min-h-0 flex-col" data-testid="live-intercom">
          <div className="panel-head">
            <span className="label-xs">INTERCOM &amp; AI</span>
            <span className="text-[10px] text-faint">「콘솔아」·「음향」</span>
          </div>
          <ol ref={logRef} className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto bg-scope py-1 text-[12px]" data-testid="intercom-log">
            {view.logs.map((item) => (
              <LogItem key={item.id} item={item} send={send} />
            ))}
            {view.logs.length === 0 ? <li className="px-2 py-1 text-[11px] text-faint">— 기록 없음</li> : null}
          </ol>
          <div className="flex shrink-0 gap-1.5 border-t border-line p-2">
            <input
              value={draft}
              data-testid="intercom-input"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') sendIntercom();
              }}
              placeholder="인도자 2dB 올려"
              className="field h-8 flex-1"
            />
            <button type="button" data-testid="intercom-send" onClick={sendIntercom} className="hw-btn is-primary">
              실행
            </button>
          </div>
        </section>
      </div>

      {lightOpen ? <LightSettingsDrawer view={view} send={send} onClose={() => setLightOpen(false)} /> : null}
      {editorOpen ? <StyleEditorModal view={view} send={send} onClose={() => setEditorOpen(false)} /> : null}
      {modal}
    </div>
  );
}

type Guard = (what: string, run: (confirmed: boolean) => void) => void;

/** 스타일 장면 단추. 이름·태그·선택 여부가 바뀔 때만 다시 그립니다 */
const StyleButton = memo(function StyleButton({
  style,
  active,
  onPick,
}: {
  style: UiStyleCard;
  active: boolean;
  onPick: (styleId: string, name: string) => void;
}) {
  return (
    <Probe id="style-button">
      <button
        type="button"
        data-testid={`style-card-${style.id}`}
        aria-pressed={active}
        onClick={() => onPick(style.id, style.name)}
        className="hw-btn is-lg relative w-full justify-start gap-2 overflow-hidden pl-3.5 text-left"
      >
        <span className={`absolute inset-y-1.5 left-1 w-[3px] rounded-full ${active ? 'bg-sel shadow-[0_0_6px_rgba(229,160,13,0.8)]' : 'bg-line'}`} />
        <span className="shrink-0 text-[13px] font-bold">{style.name}</span>
        <span className="min-w-0 truncate text-[11px] font-medium text-dim">{STYLE_TAGS[style.id] ?? style.hint}</span>
      </button>
    </Probe>
  );
});

/** 인터컴 기록 한 줄. 그 기록이 바뀔 때만 다시 그립니다 */
const LogItem = memo(function LogItem({ item, send }: { item: UiLogEntry; send: (payload: unknown) => void }) {
  const tag = item.status ? STATUS_TAG[item.status] : undefined;
  return (
    <Probe id="log-item">
      <li className={`px-2 py-1 ${item.pendingConfirm ? 'border-l-2 border-sel bg-sel/5' : 'border-l-2 border-transparent'}`}>
        <div className="flex items-center gap-1.5">
          <span className="num text-[10px] text-faint">{formatTime(item.timestamp)}</span>
          {tag ? <span className={`rounded-[3px] border px-1 text-[9px] font-semibold leading-[14px] ${tag.tone}`}>{tag.text}</span> : null}
        </div>
        <p className="mt-0.5 break-words leading-snug text-ink/90">{item.text}</p>
        {item.pendingConfirm && item.cmdId ? (
          <div className="mt-1 flex gap-1">
            <button type="button" className="hw-btn is-sm is-on" onClick={() => send({ type: 'UI_CONFIRM', cmdId: item.cmdId })}>
              승인
            </button>
            <button type="button" className="hw-btn is-sm" onClick={() => send({ type: 'UI_CANCEL', cmdId: item.cmdId })}>
              취소
            </button>
          </div>
        ) : null}
      </li>
    </Probe>
  );
});

/** 역할 채널 스트립. 자기 채널 값이 바뀔 때만 다시 그립니다. 미터는 스스로 움직입니다 */
const RoleFader = memo(function RoleFader({
  channel,
  send,
  guard,
}: {
  channel: ChannelState;
  send: (payload: unknown) => void;
  guard: Guard;
}) {
  const channelId = channel.channelId;
  const onFader = useCallback(
    (value: number) => send({ type: 'UI_SET_PARAM', channelId, param: 'faderDb', value }),
    [channelId, send],
  );
  const slider = useSliderValue(channel.faderDb, onFader, paramKey(channelId, 'faderDb'));
  const override = channel.manualOverrideUntil !== null && channel.manualOverrideUntil > Date.now();
  const onMute = () => {
    const next = !channel.mute;
    guard(`CH${channelNumber(channelId)} ${channel.role || channel.name} → MUTE ${next ? 'ON' : 'OFF'}`, (confirmed) =>
      send({ type: 'UI_SET_PARAM', channelId, param: 'mute', value: next, ...(confirmed ? { confirmed: true } : {}) }),
    );
  };

  return (
    <Probe id={`live-strip-${channelId}`}>
      <article data-testid={`live-strip-${channelId}`} className={`strip w-[84px] shrink-0 ${override ? 'manual-blink' : ''}`}>
        <div className="px-1.5 pt-1.5">
          <div className="flex h-4 items-center justify-between">
            <span className="num text-[10px] font-semibold text-faint">CH{channelNumber(channelId)}</span>
            {channel.recallSafe ? (
              <span className="flex items-center gap-0.5 text-[9px] font-bold text-sel" data-testid={`live-safe-${channelId}`} title="보호 잠금">
                <LockIcon /> SAFE
              </span>
            ) : override ? (
              <span className="text-[9px] font-bold text-sel">MANUAL</span>
            ) : null}
          </div>
          <p className="truncate text-[13px] font-bold leading-tight text-ink">{channel.role || '—'}</p>
          <p className="truncate text-[10px] leading-tight text-faint">{channel.name}</p>
          <div className="scribble mt-1" style={{ background: roleColor(channel.role) }} />
        </div>
        <div className="flex min-h-0 flex-1 justify-center gap-1 px-1 py-2">
          <LedMeter meterKey={channelId} testId={`live-meter-${channelId}`} />
          <ProFader
            value={slider.shown}
            onChange={slider.change}
            onEnd={slider.end}
            label={`${channel.role || channel.name} 페이더`}
            testId={`live-fader-${channelId}`}
          />
        </div>
        <div className="flex flex-col gap-1 px-1.5 pb-1.5">
          <p className="num rounded-[3px] border border-line bg-base py-0.5 text-center text-[11px] text-ink" data-testid={`live-fader-db-${channelId}`}>
            {formatDb(slider.shown)}
          </p>
          <button type="button" data-testid={`live-mute-${channelId}`} aria-pressed={channel.mute} onClick={onMute} className="hw-btn led-red w-full">
            MUTE
          </button>
        </div>
      </article>
    </Probe>
  );
}, sameRoleFader);

/** 현장 띠가 보여 주는 값(이름·역할·페이더·음소거·보호·수동 표시)이 그대로면 다시 그리지 않습니다 */
function sameRoleFader(
  a: { channel: ChannelState; send: unknown; guard: unknown },
  b: { channel: ChannelState; send: unknown; guard: unknown },
): boolean {
  return (
    a.send === b.send &&
    a.guard === b.guard &&
    sameChannelFields(a.channel, b.channel, ['channelId', 'name', 'role', 'faderDb', 'mute', 'recallSafe', 'manualOverrideUntil'])
  );
}

function pickRoleChannels(state: ConsoleState | null): ChannelState[] {
  if (!state) return [];
  return Object.values(state.channels)
    .filter((channel) => channel.role && channel.role !== 'other')
    .sort((a, b) => a.channelId.localeCompare(b.channelId));
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('ko-KR', { hour12: false });
}
