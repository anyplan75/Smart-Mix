/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 공연 중에 쓰는 현장 간편 화면입니다.
 * 가로 화면은 세 칸, 세로 화면은 위아래로 쌓입니다.
 */

import { useMemo, useState } from 'react';
import type { ChannelState, ConsoleState } from '@console-ai-hub/shared';
import type { EngineViewState } from '../useEngineSocket.js';
import { StyleEditorModal } from './StyleEditorModal.js';
import { LightSyncPanel } from '../components/LightSyncPanel.js';

interface LiveViewProps {
  view: EngineViewState;
  send: (payload: unknown) => void;
}

export function LiveView({ view, send }: LiveViewProps) {
  const [pendingStyleId, setPendingStyleId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const performer = view.permissionMode === 'performer';
  const roleChannels = useMemo(() => pickRoleChannels(view.consoleState), [view.consoleState]);

  const requestStyle = (styleId: string) => {
    if (performer) return;
    if (view.liveLock) {
      setPendingStyleId(styleId);
      return;
    }
    send({ type: 'UI_SET_STYLE', styleId });
  };

  const confirmStyle = () => {
    if (!pendingStyleId) return;
    send({ type: 'UI_SET_STYLE', styleId: pendingStyleId, confirmed: true });
    setPendingStyleId(null);
  };

  const sendIntercom = () => {
    const text = draft.trim();
    if (!text || performer) return;
    send({ type: 'UI_INTERCOM', cmdId: `ui-talk-${Date.now()}`, text });
    setDraft('');
  };

  return (
    <div className="flex flex-col gap-4">
      <section className="rounded-xl bg-[#181B22] p-4" data-testid="feedback-bar">
        <h2 className="text-lg font-semibold text-red-300">자동 되울림 방지</h2>
        <p className="mt-1 text-sm text-slate-400">
          {view.feedbackPath === 'afs2' ? '이 기기는 내장 AFS2 필터를 씁니다.' : '이 기기는 주파수 분석 후 노치를 겁니다.'}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {(
            [
              { mode: 0, label: '끄기' },
              { mode: 1, label: '사전 점검' },
              { mode: 2, label: '행사 중 보호' },
            ] as const
          ).map((item) => (
            <button
              key={item.mode}
              type="button"
              disabled={performer}
              data-testid={`feedback-mode-${item.mode}`}
              onClick={() => send({ type: 'UI_SET_FEEDBACK_MODE', mode: item.mode })}
              className={`rounded-md px-4 text-sm font-semibold ${
                view.feedbackMode === item.mode ? 'bg-cyan-400 text-black' : 'bg-[#0F1115] text-slate-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-2" data-testid="feedback-badges">
          {view.feedbackFilters.length === 0 ? (
            <span className="text-sm text-slate-400">지금 걸린 필터가 없습니다.</span>
          ) : (
            view.feedbackFilters.map((filter) => (
              <span
                key={`${filter.kind}-${filter.slot}-${filter.freqHz}`}
                className={`rounded-full px-3 py-2 text-sm ${
                  filter.kind === 'fixed' ? 'bg-amber-400 text-black' : 'bg-red-500 text-white'
                }`}
              >
                {filter.kind === 'fixed' ? '고정' : '실시간'} {formatHz(filter.freqHz)} {filter.gainDb}dB
              </span>
            ))
          )}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={performer}
            data-testid="feedback-undo"
            className="rounded-md bg-amber-400 px-4 text-sm font-semibold text-black"
            onClick={() => send({ type: 'UI_UNDO_FILTER' })}
          >
            방금 잡은 필터 취소
          </button>
          <button
            type="button"
            disabled={performer}
            data-testid="feedback-reset-live"
            className="rounded-md bg-slate-700 px-4 text-sm"
            onClick={() => send({ type: 'UI_RESET_LIVE_FILTERS' })}
          >
            실시간 필터 초기화
          </button>
          {view.connectionTarget === 'MOCK_XR16' ? (
            <button
              type="button"
              disabled={performer}
              data-testid="feedback-inject"
              className="rounded-md bg-[#0F1115] px-4 text-sm text-slate-100"
              onClick={() => send({ type: 'UI_INJECT_FEEDBACK', freqHz: 2500, levelDb: -8 })}
            >
              가상 콘솔에 되울림 넣기
            </button>
          ) : null}
        </div>
      </section>

      <LightSyncPanel view={view} send={send} />

    <div className="live-grid">
      <section className="rounded-xl bg-[#181B22] p-4">
        <h2 className="text-lg font-semibold text-cyan-300">스타일</h2>
        <p className="mt-1 text-sm text-slate-400">누르면 역할에 맞춰 소리가 천천히 바뀝니다.</p>
        <button
          type="button"
          disabled={performer}
          data-testid="style-editor-open"
          className="mt-3 rounded-md bg-[#0F1115] px-3 text-sm text-cyan-300"
          onClick={() => setEditorOpen(true)}
        >
          스타일 편집
        </button>
        <div className="mt-3 grid gap-3">
          {(view.styles.length > 0 ? view.styles : []).map((style) => (
            <button
              key={style.id}
              type="button"
              disabled={performer}
              onClick={() => requestStyle(style.id)}
              className={`rounded-lg px-4 py-3 text-left ${
                view.currentStyleId === style.id ? 'bg-cyan-400 text-black' : 'bg-[#0F1115] text-slate-100'
              }`}
            >
              <span className="block text-base font-semibold">{style.name}</span>
              <span className="mt-1 block text-sm opacity-80">{style.hint}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="rounded-xl bg-[#181B22] p-4">
        <h2 className="text-lg font-semibold text-amber-300">역할 페이더</h2>
        <p className="mt-1 text-sm text-slate-400">역할이 정해진 채널만 보여 줍니다.</p>
        {performer ? (
          <p className="mt-3 text-sm text-amber-300">연주자용 화면입니다. 여기서는 보기만 합니다.</p>
        ) : null}
        <div className="mt-4 flex gap-3 overflow-x-auto pb-2">
          {roleChannels.map((channel) => (
            <RoleFader
              key={channel.channelId}
              channel={channel}
              meter={view.meters[channel.channelId] ?? -90}
              disabled={performer}
              onFader={(value) =>
                send({ type: 'UI_SET_PARAM', channelId: channel.channelId, param: 'faderDb', value })
              }
              onMute={() =>
                send({
                  type: 'UI_SET_PARAM',
                  channelId: channel.channelId,
                  param: 'mute',
                  value: !channel.mute,
                })
              }
            />
          ))}
        </div>
        {roleChannels.length === 0 ? (
          <p className="mt-3 text-sm text-slate-400">역할이 있는 채널이 없습니다. 설정 화면에서 역할을 정해 주세요.</p>
        ) : null}
      </section>

      <section className="rounded-xl bg-[#181B22] p-4">
        <h2 className="text-lg font-semibold text-red-300">스마트 인터컴</h2>
        <p className="mt-1 text-sm text-slate-400">
          [보내기]는 명령 단추입니다. 인터컴 대화는 「콘솔아」 또는 「음향」으로 시작해야 명령이 됩니다.
        </p>
        <div className="mt-3 flex gap-2">
          <input
            value={draft}
            disabled={performer}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') sendIntercom();
            }}
            placeholder="예: 인도자 2데시벨 올려"
            className="min-h-11 flex-1 rounded-md border border-white/10 bg-[#0F1115] px-3 text-sm"
          />
          <button
            type="button"
            disabled={performer}
            onClick={sendIntercom}
            className="rounded-md bg-cyan-400 px-4 text-sm font-semibold text-black"
          >
            보내기
          </button>
        </div>
        <ol className="mt-4 flex max-h-80 flex-col gap-2 overflow-y-auto">
          {view.logs.map((item) => (
            <li key={item.id} className="rounded-md bg-[#0F1115] p-3 text-sm">
              <p className="text-xs text-slate-500">{formatTime(item.timestamp)}</p>
              <p className="mt-1 text-slate-200">{item.text}</p>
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
        </ol>
      </section>

      {editorOpen ? <StyleEditorModal view={view} send={send} onClose={() => setEditorOpen(false)} /> : null}

      {pendingStyleId ? (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-[#181B22] p-5">
            <h3 className="text-lg font-semibold text-amber-300">공연 중 잠금 확인</h3>
            <p className="mt-2 text-sm text-slate-300">
              지금은 공연 중 잠금이 켜져 있습니다. 스타일을 바꾸면 여러 페이더가 움직입니다. 정말 바꿀까요?
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-md bg-slate-700 px-4 text-sm"
                onClick={() => setPendingStyleId(null)}
              >
                취소
              </button>
              <button
                type="button"
                className="rounded-md bg-amber-400 px-4 text-sm font-semibold text-black"
                onClick={confirmStyle}
              >
                전환하기
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
    </div>
  );
}

function RoleFader({
  channel,
  meter,
  disabled,
  onFader,
  onMute,
}: {
  channel: ChannelState;
  meter: number;
  disabled: boolean;
  onFader: (value: number) => void;
  onMute: () => void;
}) {
  const [local, setLocal] = useState<number | null>(null);
  const value = local ?? channel.faderDb;
  const override =
    channel.manualOverrideUntil !== null && channel.manualOverrideUntil > Date.now();

  return (
    <article
      className={`flex w-24 shrink-0 flex-col items-center rounded-lg bg-[#0F1115] p-2 ${
        override ? 'manual-blink' : 'border border-white/10'
      }`}
    >
      <p className="text-sm font-semibold text-cyan-300">{channel.role || '역할 없음'}</p>
      <p className="text-xs text-slate-400">{channel.name}</p>
      {channel.recallSafe ? <p className="mt-1 text-xs text-amber-300">🔒 보호 잠금</p> : null}
      {override ? <p className="mt-1 text-xs text-amber-300">수동 조작 중</p> : null}
      <p className="mt-2 text-xs text-slate-400">{meter.toFixed(1)} dB</p>
      <input
        className="fader touch-lock mt-2"
        data-testid={`live-fader-${channel.channelId}`}
        type="range"
        min={-60}
        max={10}
        step={0.5}
        value={value}
        disabled={disabled}
        onChange={(event) => setLocal(Number(event.target.value))}
        onPointerUp={() => {
          if (local === null) return;
          onFader(local);
          setLocal(null);
        }}
        onPointerCancel={() => setLocal(null)}
      />
      <p className="mt-2 text-sm" data-testid={`live-fader-db-${channel.channelId}`}>
        {value.toFixed(1)} dB
      </p>
      <button
        type="button"
        disabled={disabled}
        data-testid={`live-mute-${channel.channelId}`}
        onClick={onMute}
        className={`mt-2 w-full rounded-md text-sm font-semibold ${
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
  return Object.values(state.channels).filter((channel) => channel.role && channel.role !== 'other');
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
