/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 스마트폰 세로 화면용 개인 인이어 믹서입니다.
 * 앱을 설치하지 않고, 받은 QR 주소를 열고 믹스 비밀번호(4자리 PIN)를 넣으면 됩니다.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  captureIemPreset,
  iemUnsupportedLabels,
  planIemPresetApply,
  upsertIemPreset,
  removeIemPreset,
  IEM_PRESET_LAST_NAME_KEY,
  type IemControlCapabilities,
  type IemPersonalPreset,
} from '@console-ai-hub/shared';
import { readPresets, readText, writePresets, writeText } from '../iemPhoneStore';

interface IemChannel {
  channelId: string;
  name: string;
  role: string;
  levelDb: number;
  muted: boolean;
  meterDb: number;
  mine: boolean;
}

interface MixerState {
  busId: string;
  label: string;
  masterDb: number;
  maxLevelDb: number;
  ownChannelId: string;
  mixName: string;
  consoleKey: string;
  capabilities: IemControlCapabilities;
  controlError: string;
  channels: IemChannel[];
}

interface IemMessage extends Partial<MixerState> {
  type: string;
  sessionId?: string;
  reason?: string;
  appliedSends?: number;
  appliedMaster?: boolean;
  skippedUnsupported?: string[];
  skippedMissing?: string[];
  clampedCount?: number;
  failed?: string[];
}

const FULL_CONTROL: IemControlCapabilities = {
  method: 'NONE',
  methodLabel: '',
  sendLevel: true,
  sendMute: true,
  busMaster: true,
  meters: true,
};

function sessionKey(busId: string): string {
  return `smartmix.iem.${busId}`;
}

function readBusFromPath(): { busId: string; token: string } {
  const parts = window.location.pathname.split('/').filter(Boolean);
  const busId = parts[0] === 'iem' ? parts[1] ?? '' : '';
  const token = new URLSearchParams(window.location.search).get('t') ?? '';
  return { busId, token };
}

function meterWidth(meterDb: number): string {
  const ratio = Math.max(0, Math.min(1, (meterDb + 60) / 60));
  return `${Math.round(ratio * 100)}%`;
}

function timeText(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function applyResultText(message: IemMessage): string {
  const parts = [`센드 ${message.appliedSends ?? 0}개${message.appliedMaster ? ', 마스터' : ''} 적용`];
  if (message.skippedUnsupported?.length) parts.push(`지원 안 돼 건너뜀: ${message.skippedUnsupported.join(', ')}`);
  if (message.skippedMissing?.length) parts.push(`콘솔에 없는 채널 무시: ${message.skippedMissing.join(', ')}`);
  if (message.clampedCount) parts.push(`최대 음량 때문에 ${message.clampedCount}개 낮춤`);
  if (message.failed?.length) parts.push(`실패: ${message.failed.join(', ')}`);
  return parts.join(' · ');
}

export function IemMixerView() {
  const { busId, token } = useMemo(() => readBusFromPath(), []);
  const socketRef = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [needPin, setNeedPin] = useState(true);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [mixer, setMixer] = useState<MixerState | null>(null);
  const [notice, setNotice] = useState('');
  const [presetVersion, setPresetVersion] = useState(0);

  const send = (payload: unknown) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(payload));
  };

  useEffect(() => {
    if (!busId || !token) {
      setError('접속 주소가 올바르지 않습니다');
      return;
    }
    let closed = false;
    let retry: number | undefined;
    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const socket = new WebSocket(`${protocol}://${window.location.host}/iem-ws`);
      socketRef.current = socket;
      const out = (payload: unknown) => socket.send(JSON.stringify(payload));
      let resumeTried = false;
      socket.addEventListener('open', () => {
        setConnected(true);
        out({ type: 'IEM_HELLO', busId, accessToken: token });
      });
      socket.addEventListener('message', (event) => {
        const message = JSON.parse(String(event.data)) as IemMessage;
        if (message.type === 'IEM_NEED_PIN') {
          setNeedPin(true);
          const saved = readText(sessionKey(busId));
          if (saved && !resumeTried) {
            resumeTried = true;
            writeText(sessionKey(busId), null);
            out({ type: 'IEM_RESUME', sessionId: saved });
          }
          return;
        }
        if (message.type === 'IEM_SESSION' && message.sessionId) {
          writeText(sessionKey(busId), message.sessionId);
          setNeedPin(false);
          setError('');
          return;
        }
        if (message.type === 'IEM_STATE') {
          setNeedPin(false);
          setMixer({
            busId: message.busId ?? busId,
            label: message.label ?? '',
            masterDb: message.masterDb ?? 0,
            maxLevelDb: message.maxLevelDb ?? 0,
            ownChannelId: message.ownChannelId ?? '',
            mixName: message.mixName ?? '',
            consoleKey: message.consoleKey ?? '',
            capabilities: message.capabilities ?? FULL_CONTROL,
            controlError: message.controlError ?? '',
            channels: message.channels ?? [],
          });
          setError('');
          return;
        }
        if (message.type === 'IEM_PRESET_RESULT') {
          setNotice(`내 설정으로 바꿨습니다: ${applyResultText(message)}`);
          return;
        }
        if (message.type === 'IEM_REJECT') {
          setError(message.reason ?? '요청이 거절되었습니다');
          return;
        }
        if (message.type === 'IEM_CLOSED') {
          writeText(sessionKey(busId), null);
          setNeedPin(true);
          setMixer(null);
          setError(message.reason ?? '연결이 끝났습니다');
        }
      });
      socket.addEventListener('close', () => {
        setConnected(false);
        if (!closed) retry = window.setTimeout(connect, 1500);
      });
    };
    connect();
    return () => {
      closed = true;
      if (retry) window.clearTimeout(retry);
      socketRef.current?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busId, token]);

  if (!needPin && mixer) {
    const caps = mixer.capabilities;
    const unsupported = iemUnsupportedLabels(caps);
    return (
      <div className="mx-auto flex min-h-screen max-w-md flex-col bg-[#0F1115] text-slate-100">
        <header className="sticky top-0 z-10 border-b border-white/10 bg-[#181B22] px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-lg font-semibold text-cyan-300" data-testid="iem-mix-name">
              {mixer.label}
            </h1>
            <span
              data-testid="iem-connected"
              className={`rounded-full px-2 py-1 text-xs ${connected ? 'bg-emerald-500/20 text-emerald-300' : 'bg-red-500/20 text-red-300'}`}
            >
              {connected ? '연결됨' : '끊김'}
            </span>
          </div>
          {mixer.mixName || caps.methodLabel ? (
            <p className="mt-1 text-xs text-slate-400" data-testid="iem-mix-route">
              {mixer.mixName ? `콘솔 믹스: ${mixer.mixName}` : ''}
              {mixer.mixName && caps.methodLabel ? ' · ' : ''}
              {caps.methodLabel}
            </p>
          ) : null}
          {unsupported.length > 0 ? (
            <p className="mt-1 text-xs text-amber-300" data-testid="iem-unsupported">
              이 콘솔에서는 지원 안 됨: {unsupported.join(', ')}
            </p>
          ) : null}
          {mixer.controlError || error ? (
            <p className="mt-1 text-xs text-red-300" data-testid="iem-error">
              {mixer.controlError || error}
            </p>
          ) : null}
          {caps.busMaster ? (
          <label className="mt-3 flex flex-col gap-1 text-sm">
            마스터 {mixer.masterDb.toFixed(1)} dB
            <input
              type="range"
              min={-90}
              max={mixer.maxLevelDb}
              step={0.5}
              value={mixer.masterDb}
              data-testid="iem-master"
              onChange={(event) => send({ type: 'IEM_SET_MASTER', levelDb: Number(event.target.value) })}
              className="h-8 w-full"
            />
          </label>
          ) : null}
        </header>
        <main className="flex flex-1 flex-col gap-3 p-3">
          <IemPresetBar
            key={`${mixer.consoleKey}:${presetVersion}`}
            mixer={mixer}
            notice={notice}
            onNotice={setNotice}
            onSaved={() => setPresetVersion((value) => value + 1)}
            onApply={(plan) => send({ type: 'IEM_APPLY_PRESET', sends: plan.sends, ...(plan.masterDb !== undefined ? { masterDb: plan.masterDb } : {}) })}
          />
          {mixer.channels.map((channel) => (
            <section
              key={channel.channelId}
              data-testid={`iem-ch-${channel.channelId}`}
              className={`rounded-xl p-3 ${channel.mine ? 'bg-cyan-400/15 ring-2 ring-cyan-300' : 'bg-[#181B22]'}`}
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-semibold">{channel.name}</p>
                  <p className="text-xs text-slate-400">{channel.role || '역할 없음'}</p>
                </div>
                {caps.sendMute ? (
                <button
                  type="button"
                  data-testid={`iem-mute-${channel.channelId}`}
                  onClick={() => send({ type: 'IEM_SET_SEND_MUTE', channelId: channel.channelId, muted: !channel.muted })}
                  className={`min-h-11 rounded-md px-3 text-sm font-semibold ${channel.muted ? 'bg-red-500 text-white' : 'bg-slate-700 text-slate-100'}`}
                >
                  MUTE
                </button>
                ) : null}
              </div>
              {caps.meters ? (
              <div className="mt-2 h-2 overflow-hidden rounded bg-black/40">
                <div className="h-full bg-emerald-400" style={{ width: meterWidth(channel.meterDb) }} />
              </div>
              ) : null}
              {caps.sendLevel ? (
              <label className="mt-2 flex items-center gap-3 text-sm">
                <input
                  type="range"
                  min={-90}
                  max={mixer.maxLevelDb}
                  step={0.5}
                  value={channel.levelDb}
                  data-testid={`iem-send-${channel.channelId}`}
                  onChange={(event) =>
                    send({ type: 'IEM_SET_SEND', channelId: channel.channelId, levelDb: Number(event.target.value) })
                  }
                  className="h-8 flex-1"
                />
                <span className="w-16 text-right">{channel.levelDb.toFixed(1)} dB</span>
              </label>
              ) : null}
            </section>
          ))}
          <button
            type="button"
            data-testid="iem-reset"
            onClick={() => send({ type: 'IEM_RESET' })}
            className="min-h-12 rounded-md bg-slate-700 text-sm font-semibold"
          >
            기본값으로 초기화
          </button>
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0F1115] px-4 text-slate-100">
      <form
        className="w-full max-w-sm rounded-xl bg-[#181B22] p-5"
        onSubmit={(event) => {
          event.preventDefault();
          send({ type: 'IEM_LOGIN', pin });
        }}
      >
        <h1 className="text-lg font-semibold text-cyan-300">개인 인이어</h1>
        <p className="mt-2 text-sm text-slate-400">비밀번호를 넣으면 내 믹스가 열립니다.</p>
        <input
          value={pin}
          onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 6))}
          inputMode="numeric"
          data-testid="iem-pin"
          className="mt-4 min-h-12 w-full rounded-md border border-white/10 bg-[#0F1115] px-3 text-center text-2xl tracking-[0.4em]"
        />
        {error ? <p className="mt-3 text-sm text-red-300">{error}</p> : null}
        <button type="submit" className="mt-4 min-h-12 w-full rounded-md bg-cyan-400 font-semibold text-black">
          들어가기
        </button>
      </form>
    </div>
  );
}

interface PresetBarProps {
  mixer: MixerState;
  notice: string;
  onNotice: (text: string) => void;
  onSaved: () => void;
  onApply: (plan: ReturnType<typeof planIemPresetApply>) => void;
}

/** 「내 설정 저장」·「내 설정으로」. 이 기기·이 버스에 이름별로 여러 개 저장합니다 */
function IemPresetBar({ mixer, notice, onNotice, onSaved, onApply }: PresetBarProps) {
  const list = useMemo(() => readPresets(mixer.consoleKey, mixer.busId), [mixer.consoleKey, mixer.busId]);
  const [name, setName] = useState(() => readText(IEM_PRESET_LAST_NAME_KEY));
  const [confirming, setConfirming] = useState<IemPersonalPreset | null>(null);
  const selected = list.find((item) => item.name.toLowerCase() === name.trim().toLowerCase()) ?? list[0];

  const save = () => {
    const preset = captureIemPreset({
      name,
      consoleKey: mixer.consoleKey,
      busId: mixer.busId,
      masterDb: mixer.masterDb,
      capabilities: mixer.capabilities,
      channels: mixer.channels,
    });
    writePresets(mixer.consoleKey, mixer.busId, upsertIemPreset(list, preset));
    writeText(IEM_PRESET_LAST_NAME_KEY, preset.name);
    onNotice(`「${preset.name}」을 이 기기에 저장했습니다`);
    onSaved();
  };

  const plan = confirming
    ? planIemPresetApply(confirming, {
        capabilities: mixer.capabilities,
        channelIds: mixer.channels.map((channel) => channel.channelId),
        maxLevelDb: mixer.maxLevelDb,
      })
    : null;

  return (
    <section className="rounded-xl border border-cyan-300/30 bg-[#11161d] p-3" data-testid="iem-preset-bar">
      <label className="flex items-center gap-2 text-sm">
          이름
          <input
            value={name}
            list="iem-preset-names"
            data-testid="iem-preset-name"
            onChange={(event) => setName(event.target.value.slice(0, 30))}
            placeholder="내 이름(여러 명이 같이 쓸 때)"
            className="min-h-10 flex-1 rounded-md border border-white/10 bg-[#0F1115] px-2"
          />
          <datalist id="iem-preset-names">
            {list.map((item) => (
              <option key={item.name} value={item.name} />
            ))}
          </datalist>
        </label>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <button
          type="button"
          data-testid="iem-preset-save"
          onClick={save}
          className="min-h-12 rounded-md bg-cyan-400 text-sm font-semibold text-black"
        >
          내 설정 저장
        </button>
        <button
          type="button"
          data-testid="iem-preset-load"
          disabled={!selected}
          onClick={() => selected && setConfirming(selected)}
          className="min-h-12 rounded-md bg-slate-700 text-sm font-semibold disabled:opacity-40"
        >
          내 설정으로
        </button>
      </div>
      <p className="mt-2 text-xs text-slate-400" data-testid="iem-preset-info">
        {selected ? `「${selected.name}」 저장: ${timeText(selected.savedAt)}` : '아직 저장한 값이 없습니다'} · 이 기기에만 저장
      </p>
      {selected ? (
        <button
          type="button"
          className="mt-1 text-xs text-slate-500 underline"
          onClick={() => {
            writePresets(mixer.consoleKey, mixer.busId, removeIemPreset(list, selected.name));
            onNotice(`「${selected.name}」 저장값을 지웠습니다`);
            onSaved();
          }}
        >
          「{selected.name}」 지우기
        </button>
      ) : null}
      {notice ? (
        <p className="mt-2 text-xs text-emerald-300" data-testid="iem-preset-notice">
          {notice}
        </p>
      ) : null}
      {confirming && plan ? (
        <div className="mt-3 rounded-md bg-black/40 p-3 text-sm" data-testid="iem-preset-confirm">
          <p className="font-semibold">{timeText(confirming.savedAt)}에 저장한 값으로 바꿀까요?</p>
          <p className="mt-1 text-xs text-slate-300">
            센드 {plan.sends.length}개{plan.masterDb !== undefined ? `, 마스터 ${plan.masterDb.toFixed(1)} dB` : ''}
          </p>
          {plan.skippedUnsupported.length ? (
            <p className="mt-1 text-xs text-amber-300">이 콘솔에서 못 해서 건너뜀: {plan.skippedUnsupported.join(', ')}</p>
          ) : null}
          {plan.skippedMissing.length ? (
            <p className="mt-1 text-xs text-amber-300">지금 믹스에 없는 채널 무시: {plan.skippedMissing.join(', ')}</p>
          ) : null}
          {plan.clampedCount ? (
            <p className="mt-1 text-xs text-amber-300">최대 {mixer.maxLevelDb} dB 제한 때문에 {plan.clampedCount}개를 낮춰서 적용</p>
          ) : null}
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button
              type="button"
              data-testid="iem-preset-apply"
              onClick={() => {
                onApply(plan);
                setConfirming(null);
              }}
              className="min-h-11 rounded-md bg-cyan-400 font-semibold text-black"
            >
              바꾸기
            </button>
            <button type="button" onClick={() => setConfirming(null)} className="min-h-11 rounded-md bg-slate-700">
              취소
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
