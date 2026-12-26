/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 스마트폰 세로 화면용 개인 인이어 믹서입니다.
 * 앱을 설치하지 않고, 받은 주소만 열면 됩니다.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { iemUnsupportedLabels, type IemControlCapabilities } from '@console-ai-hub/shared';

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
  capabilities: IemControlCapabilities;
  controlError: string;
  channels: IemChannel[];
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

export function IemMixerView() {
  const { busId, token } = useMemo(() => readBusFromPath(), []);
  const socketRef = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [needPin, setNeedPin] = useState(true);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [mixer, setMixer] = useState<MixerState | null>(null);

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
      socket.addEventListener('open', () => {
        setConnected(true);
        socket.send(JSON.stringify({ type: 'IEM_HELLO', busId, accessToken: token }));
        const saved = window.localStorage.getItem(sessionKey(busId));
        if (saved) socket.send(JSON.stringify({ type: 'IEM_RESUME', sessionId: saved }));
      });
      socket.addEventListener('message', (event) => {
        const message = JSON.parse(String(event.data)) as {
          type: string;
          sessionId?: string;
          reason?: string;
          label?: string;
        } & Partial<MixerState>;
        if (message.type === 'IEM_NEED_PIN') {
          setNeedPin(true);
          return;
        }
        if (message.type === 'IEM_SESSION' && message.sessionId) {
          window.localStorage.setItem(sessionKey(busId), message.sessionId);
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
            capabilities: message.capabilities ?? FULL_CONTROL,
            controlError: message.controlError ?? '',
            channels: message.channels ?? [],
          });
          setError('');
          return;
        }
        if (message.type === 'IEM_REJECT') {
          setError(message.reason ?? '요청이 거절되었습니다');
          return;
        }
        if (message.type === 'IEM_CLOSED') {
          window.localStorage.removeItem(sessionKey(busId));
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
