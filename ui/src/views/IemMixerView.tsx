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
import { ProSlider } from '../components/ProSlider';
import { LedMeter } from '../components/LedMeter';
import { roleColor } from '../components/roleColor';
import { formatDb } from '../components/scale';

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
          setNotice(`적용됨 · ${applyResultText(message)}`);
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
    const resetDb = Math.min(0, mixer.maxLevelDb);
    return (
      <div className="mx-auto flex h-dvh max-w-md flex-col overflow-hidden bg-base text-ink">
        <header className="shrink-0 border-b border-line bg-panel px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="num text-[11px] font-bold text-faint">{mixer.busId.toUpperCase()}</span>
              <h1 className="truncate text-[15px] font-bold" data-testid="iem-mix-name">
                {mixer.label}
              </h1>
            </div>
            <span data-testid="iem-connected" className={`chip ${connected ? 'is-ok' : 'is-alert'}`}>
              <span className={`led ${connected ? 'is-ok' : 'is-alert'}`} />
              {connected ? '연결됨' : '끊김'}
            </span>
          </div>
          {mixer.mixName || caps.methodLabel ? (
            <p className="mt-0.5 truncate text-[10px] text-faint" data-testid="iem-mix-route">
              {mixer.mixName ? `MIX ${mixer.mixName}` : ''}
              {mixer.mixName && caps.methodLabel ? ' · ' : ''}
              {caps.methodLabel}
            </p>
          ) : null}
          {unsupported.length > 0 ? (
            <p className="mt-0.5 truncate text-[10px] text-sel" data-testid="iem-unsupported">
              미지원 · {unsupported.join(', ')}
            </p>
          ) : null}
          {mixer.controlError || error ? (
            <p className="mt-0.5 text-[11px] text-meter-clip" data-testid="iem-error">
              {mixer.controlError || error}
            </p>
          ) : null}
          {caps.busMaster ? (
            <ProSlider
              className="mt-1.5"
              label="MASTER"
              testId="iem-master"
              min={-90}
              max={mixer.maxLevelDb}
              step={0.5}
              scale="fader"
              resetValue={resetDb}
              value={mixer.masterDb}
              format={(value) => `${formatDb(value)} dB`}
              onCommit={(levelDb) => send({ type: 'IEM_SET_MASTER', levelDb })}
            />
          ) : null}
        </header>
        <IemPresetBar
          key={`${mixer.consoleKey}:${presetVersion}`}
          mixer={mixer}
          notice={notice}
          onNotice={setNotice}
          onSaved={() => setPresetVersion((value) => value + 1)}
          onApply={(plan) => send({ type: 'IEM_APPLY_PRESET', sends: plan.sends, ...(plan.masterDb !== undefined ? { masterDb: plan.masterDb } : {}) })}
        />
        <main className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-2">
          {mixer.channels.map((channel) => (
            <section
              key={channel.channelId}
              data-testid={`iem-ch-${channel.channelId}`}
              className={`flex shrink-0 items-center gap-2 rounded-hw border bg-card py-1 pl-1.5 pr-1 ${
                channel.mine ? 'border-sel/80 shadow-[0_0_0_1px_rgba(229,160,13,0.25)]' : 'border-line'
              }`}
            >
              <span className="h-8 w-[3px] shrink-0 rounded-full" style={{ background: roleColor(channel.role) }} />
              <div className="w-[76px] shrink-0">
                <p className="truncate text-[13px] font-bold leading-tight">{channel.name}</p>
                <p className="truncate text-[10px] leading-tight text-faint">
                  {channel.mine ? <span className="font-bold text-sel">MY · </span> : null}
                  {channel.role || '—'}
                </p>
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                {caps.sendLevel ? (
                  <ProSlider
                    inline
                    label={`${channel.name} 센드`}
                    testId={`iem-send-${channel.channelId}`}
                    min={-90}
                    max={mixer.maxLevelDb}
                    step={0.5}
                    scale="fader"
                    resetValue={resetDb}
                    value={channel.levelDb}
                    format={formatDb}
                    onCommit={(levelDb) => send({ type: 'IEM_SET_SEND', channelId: channel.channelId, levelDb })}
                  />
                ) : null}
                {caps.meters ? <LedMeter vertical={false} db={channel.meterDb} className="mr-14" /> : null}
              </div>
              {caps.sendMute ? (
                <button
                  type="button"
                  data-testid={`iem-mute-${channel.channelId}`}
                  aria-pressed={channel.muted}
                  onClick={() => send({ type: 'IEM_SET_SEND_MUTE', channelId: channel.channelId, muted: !channel.muted })}
                  className="hw-btn led-red h-9 w-12 shrink-0 px-0 text-[11px]"
                >
                  MUTE
                </button>
              ) : null}
            </section>
          ))}
        </main>
        <footer className="shrink-0 border-t border-line bg-panel p-2">
          <button type="button" data-testid="iem-reset" onClick={() => send({ type: 'IEM_RESET' })} className="hw-btn w-full">
            기본값으로 초기화
          </button>
        </footer>
      </div>
    );
  }

  return (
    <div className="flex h-dvh items-center justify-center bg-base px-4 text-ink">
      <form
        className="panel w-full max-w-xs p-4"
        onSubmit={(event) => {
          event.preventDefault();
          send({ type: 'IEM_LOGIN', pin });
        }}
      >
        <p className="label-xs">PERSONAL IEM</p>
        <h1 className="mt-1 text-[15px] font-bold">개인 인이어 · PIN</h1>
        <input
          value={pin}
          onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          data-testid="iem-pin"
          className="field num mt-3 h-12 text-center text-2xl tracking-[0.5em]"
        />
        {error ? <p className="mt-2 text-xs text-meter-clip">{error}</p> : null}
        <button type="submit" className="hw-btn is-primary is-lg mt-3 w-full">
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
    onNotice(`「${preset.name}」 저장됨`);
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
    <section className="shrink-0 border-b border-line bg-panel px-2 pb-2" data-testid="iem-preset-bar">
      <div className="flex items-center gap-1.5">
        <input
          value={name}
          list="iem-preset-names"
          data-testid="iem-preset-name"
          onChange={(event) => setName(event.target.value.slice(0, 30))}
          placeholder="이름"
          aria-label="저장 이름"
          className="field h-8 min-w-0 flex-1"
        />
        <datalist id="iem-preset-names">
          {list.map((item) => (
            <option key={item.name} value={item.name} />
          ))}
        </datalist>
        <button type="button" data-testid="iem-preset-save" onClick={save} className="hw-btn is-primary">
          내 설정 저장
        </button>
        <button type="button" data-testid="iem-preset-load" disabled={!selected} onClick={() => selected && setConfirming(selected)} className="hw-btn">
          내 설정으로
        </button>
      </div>
      <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-faint">
        <span className="num truncate" data-testid="iem-preset-info">
          {selected ? `${selected.name} · ${timeText(selected.savedAt)}` : '저장값 없음'} · 이 기기
        </span>
        {selected ? (
          <button
            type="button"
            className="shrink-0 underline"
            onClick={() => {
              writePresets(mixer.consoleKey, mixer.busId, removeIemPreset(list, selected.name));
              onNotice(`「${selected.name}」 삭제`);
              onSaved();
            }}
          >
            지우기
          </button>
        ) : null}
      </div>
      {notice ? (
        <p className="mt-0.5 truncate text-[10px] text-meter-ok" data-testid="iem-preset-notice">
          {notice}
        </p>
      ) : null}
      {confirming && plan ? (
        <div className="mt-1.5 rounded-hw border border-sel/60 bg-base p-2 text-xs" data-testid="iem-preset-confirm">
          <p className="font-semibold">{timeText(confirming.savedAt)} 저장값으로 바꿀까요?</p>
          <p className="num mt-0.5 text-[11px] text-dim">
            SEND {plan.sends.length}{plan.masterDb !== undefined ? ` · MASTER ${plan.masterDb.toFixed(1)} dB` : ''}
          </p>
          {plan.skippedUnsupported.length ? <p className="mt-0.5 text-[11px] text-sel">미지원 건너뜀 · {plan.skippedUnsupported.join(', ')}</p> : null}
          {plan.skippedMissing.length ? <p className="mt-0.5 text-[11px] text-sel">없는 채널 무시 · {plan.skippedMissing.join(', ')}</p> : null}
          {plan.clampedCount ? <p className="mt-0.5 text-[11px] text-sel">MAX {mixer.maxLevelDb} dB 제한 · {plan.clampedCount}개 낮춤</p> : null}
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              data-testid="iem-preset-apply"
              onClick={() => {
                onApply(plan);
                setConfirming(null);
              }}
              className="hw-btn is-on"
            >
              바꾸기
            </button>
            <button type="button" onClick={() => setConfirming(null)} className="hw-btn">
              취소
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
