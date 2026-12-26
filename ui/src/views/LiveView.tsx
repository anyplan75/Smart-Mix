/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 공연 중에 쓰는 현장 간편 화면입니다. 한 화면 안에서 스크롤 없이 씁니다.
 * - 위: 한 줄 툴바 (자동 되울림 모드·잡힌 필터 배지 / 조명 연동·BPM·음악 상태·세부 설정)
 * - 아래: 세 칸 고정 (스타일 카드 약 22% / 역할 페이더 약 50% / 인터컴·AI 지시 약 28%)
 * 공연 중 잠금이 켜져 있으면 위험한 단추는 확인 창을 띄운 뒤 실행합니다.
 */

import { useMemo, useState } from 'react';
import type { ChannelState, ConsoleState } from '@console-ai-hub/shared';
import type { EngineViewState } from '../useEngineSocket.js';
import { StyleEditorModal } from './StyleEditorModal.js';
import { LightSettingsDrawer, LightToolbar } from '../components/LightSyncPanel.js';
import { useLockGuard } from '../components/LockGuard.js';
import { useSliderValue } from '../components/useSliderValue.js';

interface LiveViewProps {
  view: EngineViewState;
  send: (payload: unknown) => void;
}

const FEEDBACK_MODES = [
  { mode: 0, label: '끄기' },
  { mode: 1, label: '사전 점검' },
  { mode: 2, label: '행사 중 보호' },
] as const;

export function LiveView({ view, send }: LiveViewProps) {
  const [draft, setDraft] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [lightOpen, setLightOpen] = useState(false);
  const { guard, modal } = useLockGuard(view.liveLock);
  const roleChannels = useMemo(() => pickRoleChannels(view.consoleState), [view.consoleState]);

  const requestStyle = (styleId: string, name: string) => {
    guard(`스타일을 「${name}」(으)로 바꾸면 여러 페이더가 천천히 움직입니다.`, (confirmed) =>
      send({ type: 'UI_SET_STYLE', styleId, ...(confirmed ? { confirmed: true } : {}) }),
    );
  };

  const requestFeedbackMode = (mode: 0 | 1 | 2, label: string) => {
    if (view.feedbackMode === mode) return;
    guard(`자동 되울림 방지를 「${label}」(으)로 바꿉니다.`, () => send({ type: 'UI_SET_FEEDBACK_MODE', mode }));
  };

  const toggleLight = () => {
    const next = !view.lightSync.enabled;
    guard(`오디오-조명 연동을 ${next ? '켭니다' : '끕니다'}.`, () => send({ type: 'UI_SET_LIGHT_SYNC', enabled: next }));
  };

  const sendIntercom = () => {
    const text = draft.trim();
    if (!text) return;
    send({ type: 'UI_INTERCOM', cmdId: `ui-talk-${Date.now()}`, text });
    setDraft('');
  };

  const fixedCount = view.feedbackFilters.filter((filter) => filter.kind === 'fixed').length;
  const liveCount = view.feedbackFilters.length - fixedCount;

  return (
    <div className="flex h-full min-h-0 flex-col gap-2" data-testid="live-view">
      <div
        className="flex h-14 shrink-0 items-center justify-between gap-3 overflow-x-auto rounded-xl bg-[#181B22] px-3"
        data-testid="feedback-bar"
      >
        <div className="flex items-center gap-2">
          <span className="whitespace-nowrap text-sm font-semibold text-red-300">자동 되울림</span>
          <div className="flex overflow-hidden rounded-md ring-1 ring-white/10" role="group">
            {FEEDBACK_MODES.map((item) => (
              <button
                key={item.mode}
                type="button"
                data-testid={`feedback-mode-${item.mode}`}
                aria-pressed={view.feedbackMode === item.mode}
                onClick={() => requestFeedbackMode(item.mode, item.label)}
                className={`whitespace-nowrap px-3 text-sm font-semibold ${
                  view.feedbackMode === item.mode ? 'bg-cyan-400 text-black' : 'bg-[#0F1115] text-slate-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            data-testid="feedback-filter-count"
            onClick={() => setFiltersOpen(true)}
            className={`whitespace-nowrap rounded-full px-3 text-sm font-semibold ${
              view.feedbackFilters.length > 0 ? 'bg-red-500 text-white' : 'bg-[#0F1115] text-slate-300 ring-1 ring-white/10'
            }`}
          >
            잡힌 필터 {view.feedbackFilters.length}개
          </button>
        </div>
        <LightToolbar view={view} onToggle={toggleLight} onOpenSettings={() => setLightOpen(true)} />
      </div>

      <div className="live-grid min-h-0 flex-1">
        <section className="flex min-h-0 flex-col rounded-xl bg-[#181B22] p-3" data-testid="live-styles">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="whitespace-nowrap text-base font-semibold text-cyan-300">지능형 스타일</h2>
            <button
              type="button"
              data-testid="style-editor-open"
              className="whitespace-nowrap rounded-md bg-[#0F1115] px-2.5 text-sm text-cyan-300 ring-1 ring-cyan-400/30"
              onClick={() => setEditorOpen(true)}
            >
              + 스타일 편집
            </button>
          </div>
          <div className="mt-3 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
            {view.styles.map((style) => (
              <button
                key={style.id}
                type="button"
                data-testid={`style-card-${style.id}`}
                aria-pressed={view.currentStyleId === style.id}
                onClick={() => requestStyle(style.id, style.name)}
                className={`rounded-lg px-3 py-2.5 text-left ${
                  view.currentStyleId === style.id ? 'bg-cyan-400 text-black' : 'bg-[#0F1115] text-slate-100'
                }`}
              >
                <span className="block text-base font-semibold">{style.name}</span>
                <span className="mt-0.5 block truncate text-xs opacity-80">{style.hint}</span>
              </button>
            ))}
            {view.styles.length === 0 ? <p className="text-sm text-slate-400">스타일을 불러오는 중입니다.</p> : null}
          </div>
        </section>

        <section className="flex min-h-0 flex-col rounded-xl bg-[#181B22] p-3" data-testid="live-faders">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-amber-300">역할 페이더</h2>
            <p className="text-xs text-slate-400">역할이 정해진 채널만 보여 줍니다</p>
          </div>
          {roleChannels.length === 0 ? (
            <p className="mt-3 text-sm text-slate-400">역할이 있는 채널이 없습니다. [기기·역할 설정]에서 역할을 정해 주세요.</p>
          ) : (
            <div className="mt-2 flex min-h-0 flex-1 gap-2 overflow-x-auto">
              {roleChannels.map((channel) => (
                <RoleFader
                  key={channel.channelId}
                  channel={channel}
                  meter={view.meters[channel.channelId] ?? -90}
                  onFader={(value) => send({ type: 'UI_SET_PARAM', channelId: channel.channelId, param: 'faderDb', value })}
                  onMute={() => {
                    const next = !channel.mute;
                    guard(`${channel.role || channel.name} 채널을 ${next ? '음소거합니다' : '음소거 해제합니다'}.`, (confirmed) =>
                      send({
                        type: 'UI_SET_PARAM',
                        channelId: channel.channelId,
                        param: 'mute',
                        value: next,
                        ...(confirmed ? { confirmed: true } : {}),
                      }),
                    );
                  }}
                />
              ))}
            </div>
          )}
        </section>

        <section className="flex min-h-0 flex-col rounded-xl bg-[#181B22] p-3" data-testid="live-intercom">
          <h2 className="text-base font-semibold text-red-300">스마트 인터컴 · AI 지시</h2>
          <p className="mt-0.5 text-xs text-slate-400">[실행]은 바로 명령입니다. 인터컴 대화는 「콘솔아」·「음향」으로 시작해야 명령이 됩니다.</p>
          <div className="mt-2 flex gap-2">
            <input
              value={draft}
              data-testid="intercom-input"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') sendIntercom();
              }}
              placeholder="예: 인도자 2데시벨 올려"
              className="min-h-11 min-w-0 flex-1 rounded-md border border-white/10 bg-[#0F1115] px-3 text-sm"
            />
            <button
              type="button"
              data-testid="intercom-send"
              onClick={sendIntercom}
              className="rounded-md bg-cyan-400 px-4 text-sm font-semibold text-black"
            >
              실행
            </button>
          </div>
          <ol className="mt-2 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto" data-testid="intercom-log">
            {view.logs.map((item) => (
              <li
                key={item.id}
                className={`rounded-md bg-[#0F1115] p-2 text-sm ${item.pendingConfirm ? 'ring-1 ring-amber-400/60' : ''}`}
              >
                <p className="text-xs text-slate-500">
                  {formatTime(item.timestamp)}
                  {item.status ? ` · ${STATUS_LABEL[item.status] ?? item.status}` : ''}
                </p>
                <p className="mt-0.5 text-slate-200">{item.text}</p>
                {item.pendingConfirm && item.cmdId ? (
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      className="rounded-md bg-amber-400 px-3 text-sm font-semibold text-black"
                      onClick={() => send({ type: 'UI_CONFIRM', cmdId: item.cmdId })}
                    >
                      승인 실행
                    </button>
                    <button
                      type="button"
                      className="rounded-md bg-slate-700 px-3 text-sm"
                      onClick={() => send({ type: 'UI_CANCEL', cmdId: item.cmdId })}
                    >
                      취소
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
            {view.logs.length === 0 ? <li className="text-sm text-slate-500">아직 기록이 없습니다.</li> : null}
          </ol>
        </section>
      </div>

      {filtersOpen ? (
        <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/50 p-4 pt-20" onClick={() => setFiltersOpen(false)}>
          <div
            className="w-full max-w-lg rounded-xl bg-[#181B22] p-4"
            data-testid="feedback-filter-popover"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-red-300">잡힌 되울림 필터</h3>
              <button type="button" className="rounded-md bg-slate-700 px-3 text-sm" onClick={() => setFiltersOpen(false)}>
                닫기
              </button>
            </div>
            <p className="mt-1 text-sm text-slate-400">
              {view.feedbackPath === 'afs2' ? '이 기기는 내장 AFS2 필터를 씁니다.' : '이 기기는 주파수 분석 후 노치를 겁니다.'} 고정 {fixedCount}개 ·
              실시간 {liveCount}개
            </p>
            <div className="mt-3 flex flex-wrap gap-2" data-testid="feedback-badges">
              {view.feedbackFilters.length === 0 ? (
                <span className="text-sm text-slate-400">지금 걸린 필터가 없습니다.</span>
              ) : (
                view.feedbackFilters.map((filter) => (
                  <span
                    key={`${filter.kind}-${filter.slot}-${filter.freqHz}`}
                    className={`rounded-full px-3 py-1.5 text-sm ${
                      filter.kind === 'fixed' ? 'bg-amber-400 text-black' : 'bg-red-500 text-white'
                    }`}
                  >
                    {filter.kind === 'fixed' ? '고정' : '실시간'} {formatHz(filter.freqHz)} {filter.gainDb}dB
                  </span>
                ))
              )}
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="feedback-undo"
                className="rounded-md bg-amber-400 px-4 text-sm font-semibold text-black"
                onClick={() => send({ type: 'UI_UNDO_FILTER' })}
              >
                방금 잡은 필터 취소
              </button>
              <button
                type="button"
                data-testid="feedback-reset-live"
                className="rounded-md bg-slate-700 px-4 text-sm"
                onClick={() => guard('실시간으로 잡은 되울림 필터를 모두 지웁니다.', () => send({ type: 'UI_RESET_LIVE_FILTERS' }))}
              >
                실시간 필터 초기화
              </button>
              {view.connectionTarget === 'MOCK_XR16' ? (
                <button
                  type="button"
                  data-testid="feedback-inject"
                  className="rounded-md bg-[#0F1115] px-4 text-sm text-slate-100 ring-1 ring-white/10"
                  onClick={() => send({ type: 'UI_INJECT_FEEDBACK', freqHz: 2500, levelDb: -8 })}
                >
                  가상 콘솔에 되울림 넣기
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {lightOpen ? <LightSettingsDrawer view={view} send={send} onClose={() => setLightOpen(false)} /> : null}
      {editorOpen ? <StyleEditorModal view={view} send={send} onClose={() => setEditorOpen(false)} /> : null}
      {modal}
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  APPLIED: '실행됨',
  NEED_CONFIRM: '재확인 필요',
  FAILED: '실패',
  ANALYZING: '해석 중',
  INFO: '알림',
};

function RoleFader({
  channel,
  meter,
  onFader,
  onMute,
}: {
  channel: ChannelState;
  meter: number;
  onFader: (value: number) => void;
  onMute: () => void;
}) {
  const slider = useSliderValue(channel.faderDb, onFader);
  const override = channel.manualOverrideUntil !== null && channel.manualOverrideUntil > Date.now();
  const meterHeight = Math.max(2, Math.min(100, ((meter + 60) / 70) * 100));

  return (
    <article
      data-testid={`live-strip-${channel.channelId}`}
      className={`flex h-full w-20 shrink-0 flex-col items-center rounded-lg bg-[#0F1115] p-1.5 xl:w-24 xl:p-2 ${
        override ? 'manual-blink' : 'border border-white/10'
      }`}
    >
      <p className="w-full truncate text-center text-sm font-semibold text-cyan-300">{channel.role || '역할 없음'}</p>
      <p className="w-full truncate text-center text-xs text-slate-400">{channel.name}</p>
      <div className="flex h-5 items-center">
        {channel.recallSafe ? (
          <span className="rounded bg-amber-400/20 px-1.5 text-xs text-amber-300" data-testid={`live-safe-${channel.channelId}`}>
            🔒 보호
          </span>
        ) : override ? (
          <span className="text-xs text-amber-300">수동 조작 중</span>
        ) : null}
      </div>
      <div className="mt-1 flex min-h-0 flex-1 items-stretch gap-1">
        <div className="relative w-3 overflow-hidden rounded bg-slate-800" data-testid={`live-meter-${channel.channelId}`}>
          <div className="absolute bottom-0 w-full bg-emerald-400" style={{ height: `${meterHeight}%` }} />
        </div>
        <input
          className="fader fader-fill touch-lock"
          data-testid={`live-fader-${channel.channelId}`}
          type="range"
          min={-60}
          max={10}
          step={0.5}
          {...slider.inputProps}
        />
      </div>
      <p className="mt-1 text-sm" data-testid={`live-fader-db-${channel.channelId}`}>
        {slider.shown.toFixed(1)} dB
      </p>
      <button
        type="button"
        data-testid={`live-mute-${channel.channelId}`}
        aria-pressed={channel.mute}
        onClick={onMute}
        className={`mt-1 w-full rounded-md text-sm font-semibold ${
          channel.mute ? 'bg-red-500 text-white' : 'bg-slate-700 text-slate-100'
        }`}
      >
        {channel.mute ? '음소거 중' : '음소거'}
      </button>
    </article>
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

function formatHz(freqHz: number): string {
  if (freqHz >= 1000) {
    const khz = freqHz / 1000;
    return `${Number.isInteger(khz) ? khz.toFixed(0) : khz.toFixed(1)}kHz`;
  }
  return `${Math.round(freqHz)}Hz`;
}
