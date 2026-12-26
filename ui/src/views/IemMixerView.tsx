/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 스마트폰 세로 화면용 개인 인이어 믹서입니다.
 * 앱을 설치하지 않고, 받은 주소만 열면 됩니다.
 * 인이어 사용자가 등록돼 있으면 각자 아이디로 로그인하고, 아니면 믹스 비밀번호(PIN)로 들어옵니다.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  captureIemPreset,
  iemUnsupportedLabels,
  newerIemPreset,
  planIemPresetApply,
  queueIemPendingSync,
  upsertIemPreset,
  removeIemPreset,
  IEM_PRESET_LAST_NAME_KEY,
  type IemControlCapabilities,
  type IemPersonalPreset,
} from '@console-ai-hub/shared';
import {
  iemDeviceId,
  readLoginToken,
  readPending,
  readPresets,
  readText,
  writeLoginToken,
  writePending,
  writePresets,
  writeText,
} from '../iemPhoneStore';

interface IemChannel {
  channelId: string;
  name: string;
  role: string;
  levelDb: number;
  muted: boolean;
  meterDb: number;
  mine: boolean;
}

interface IemUser {
  displayName: string;
  loginId: string;
  part: string;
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

interface Denied {
  reason: string;
  adminPinEnabled: boolean;
}

interface IemMessage extends Partial<MixerState> {
  type: string;
  sessionId?: string;
  reason?: string;
  loginMode?: 'user' | 'pin';
  tokenInvalid?: boolean;
  rememberToken?: string;
  user?: IemUser | null;
  adminPinEnabled?: boolean;
  preset?: IemPersonalPreset | null;
  accepted?: boolean;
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
  const deviceId = useMemo(() => iemDeviceId(), []);
  const socketRef = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [needPin, setNeedPin] = useState(true);
  const [loginMode, setLoginMode] = useState<'user' | 'pin'>('pin');
  const [pin, setPin] = useState('');
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [adminPin, setAdminPin] = useState('');
  const [error, setError] = useState('');
  const [denied, setDenied] = useState<Denied | null>(null);
  const [user, setUser] = useState<IemUser | null>(null);
  const [mixer, setMixer] = useState<MixerState | null>(null);
  const [notice, setNotice] = useState('');
  const [presetVersion, setPresetVersion] = useState(0);
  const userRef = useRef<IemUser | null>(null);
  const consoleKeyRef = useRef('');
  const sessionRef = useRef(false);

  const send = (payload: unknown) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(payload));
  };

  /** 메인 연결이 살아 있으면 이 믹스의 대기 중인 저장값을 올립니다 */
  const flushPending = () => {
    const owner = userRef.current;
    const consoleKey = consoleKeyRef.current;
    if (!owner || !consoleKey || !sessionRef.current) return;
    for (const preset of readPending(owner.loginId)) {
      if (preset.busId === busId && preset.consoleKey === consoleKey) send({ type: 'IEM_SYNC_PRESET', preset });
    }
  };

  const dropPending = (consoleKey: string) => {
    const owner = userRef.current;
    if (!owner) return;
    writePending(
      owner.loginId,
      readPending(owner.loginId).filter((item) => !(item.busId === busId && item.consoleKey === consoleKey)),
    );
    setPresetVersion((value) => value + 1);
  };

  /** 메인에서 받은 값이 폰 값보다 최근이면 폰에도 저장합니다 */
  const takeMainPreset = (preset: IemPersonalPreset) => {
    const owner = userRef.current;
    if (!owner) return false;
    const local = readPresets(preset.consoleKey, preset.busId, owner.loginId)[0];
    if (newerIemPreset(local, preset) !== preset || local?.savedAt === preset.savedAt) return false;
    writePresets(preset.consoleKey, preset.busId, owner.loginId, [{ ...preset, name: owner.displayName }]);
    setPresetVersion((value) => value + 1);
    return true;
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
        out({ type: 'IEM_HELLO', busId, accessToken: token, deviceId });
      });
      socket.addEventListener('message', (event) => {
        const message = JSON.parse(String(event.data)) as IemMessage;
        if (message.type === 'IEM_NEED_PIN') {
          const mode = message.loginMode ?? 'pin';
          setLoginMode(mode);
          setNeedPin(true);
          setDenied(null);
          sessionRef.current = false;
          const saved = readText(sessionKey(busId));
          if (saved && !resumeTried) {
            resumeTried = true;
            writeText(sessionKey(busId), null);
            out({ type: 'IEM_RESUME', sessionId: saved });
            return;
          }
          if (message.tokenInvalid) writeLoginToken(null);
          const loginToken = readLoginToken();
          if (mode === 'user' && loginToken && !message.tokenInvalid) out({ type: 'IEM_TOKEN_LOGIN', token: loginToken });
          return;
        }
        if (message.type === 'IEM_SESSION' && message.sessionId) {
          writeText(sessionKey(busId), message.sessionId);
          if (message.rememberToken) writeLoginToken(message.rememberToken);
          userRef.current = message.user ?? null;
          setUser(message.user ?? null);
          sessionRef.current = true;
          setNeedPin(false);
          setDenied(null);
          setError('');
          setPassword('');
          return;
        }
        if (message.type === 'IEM_DENIED') {
          setDenied({ reason: message.reason ?? '지금은 접속할 수 없습니다', adminPinEnabled: Boolean(message.adminPinEnabled) });
          setNeedPin(true);
          setMixer(null);
          return;
        }
        if (message.type === 'IEM_STATE') {
          consoleKeyRef.current = message.consoleKey ?? '';
          setNeedPin(false);
          if (message.user !== undefined) {
            userRef.current = message.user;
            setUser(message.user);
          }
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
        if (message.type === 'IEM_MAIN_PRESET') {
          consoleKeyRef.current = message.consoleKey ?? consoleKeyRef.current;
          if (message.preset && takeMainPreset(message.preset)) {
            const from = message.preset.source === 'main' ? '메인에서 고친' : '메인에 올려 둔';
            setNotice(`${from} 내 설정(${timeText(message.preset.savedAt)})을 받았습니다`);
          }
          flushPending();
          return;
        }
        if (message.type === 'IEM_SYNC_RESULT') {
          dropPending(consoleKeyRef.current);
          if (message.accepted) setNotice('폰과 메인에 함께 저장했습니다');
          else if (message.preset) {
            takeMainPreset(message.preset);
            setNotice(message.reason ?? '메인 값이 더 최근이라 메인 값을 받았습니다');
          } else setNotice(message.reason ?? '메인에 올리지 못했습니다');
          return;
        }
        if (message.type === 'IEM_PRESET_RESULT') {
          setNotice(`내 설정으로 바꿨습니다: ${applyResultText(message)}`);
          return;
        }
        if (message.type === 'IEM_LOGGED_OUT') {
          writeText(sessionKey(busId), null);
          writeLoginToken(null);
          userRef.current = null;
          sessionRef.current = false;
          setUser(null);
          setMixer(null);
          setNotice('');
          return;
        }
        if (message.type === 'IEM_REJECT') {
          setError(message.reason ?? '요청이 거절되었습니다');
          return;
        }
        if (message.type === 'IEM_CLOSED') {
          writeText(sessionKey(busId), null);
          sessionRef.current = false;
          setNeedPin(true);
          setMixer(null);
          setError(message.reason ?? '연결이 끝났습니다');
        }
      });
      socket.addEventListener('close', () => {
        setConnected(false);
        sessionRef.current = false;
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
  }, [busId, token, deviceId]);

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
          {user ? (
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-300" data-testid="iem-user">
              <span>
                {user.displayName}
                {user.part ? ` · ${user.part}` : ''} 로그인
              </span>
              <button
                type="button"
                data-testid="iem-logout"
                onClick={() => send({ type: 'IEM_LOGOUT' })}
                className="rounded border border-white/15 px-2 py-1"
              >
                로그아웃
              </button>
            </div>
          ) : null}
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
            key={`${mixer.consoleKey}:${user?.loginId ?? ''}:${presetVersion}`}
            mixer={mixer}
            user={user}
            connected={connected}
            notice={notice}
            onNotice={setNotice}
            onSaved={(preset) => {
              setPresetVersion((value) => value + 1);
              if (!user) return;
              writePending(user.loginId, queueIemPendingSync(readPending(user.loginId), preset));
              flushPending();
            }}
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

  if (denied) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0F1115] px-4 text-slate-100">
        <form
          className="w-full max-w-sm rounded-xl bg-[#181B22] p-5"
          data-testid="iem-denied"
          onSubmit={(event) => {
            event.preventDefault();
            send({ type: 'IEM_ADMIN_PIN', pin: adminPin });
            setAdminPin('');
          }}
        >
          <h1 className="text-lg font-semibold text-amber-300">지금은 접속할 수 없습니다</h1>
          <p className="mt-2 text-sm text-slate-300" data-testid="iem-denied-reason">
            {denied.reason}
          </p>
          {denied.adminPinEnabled ? (
            <>
              <p className="mt-4 text-xs text-slate-400">관리자가 옆에 있으면 관리자 비밀번호로 잠시(3시간) 들어올 수 있습니다.</p>
              <input
                value={adminPin}
                onChange={(event) => setAdminPin(event.target.value.replace(/\D/g, '').slice(0, 8))}
                inputMode="numeric"
                type="password"
                placeholder="관리자 비밀번호"
                data-testid="iem-admin-pin"
                className="mt-2 min-h-12 w-full rounded-md border border-white/10 bg-[#0F1115] px-3 text-center text-xl"
              />
              <button type="submit" className="mt-3 min-h-12 w-full rounded-md bg-amber-400 font-semibold text-black">
                관리자 허용으로 들어가기
              </button>
            </>
          ) : null}
          {loginMode === 'user' ? (
            <button
              type="button"
              onClick={() => send({ type: 'IEM_LOGOUT' })}
              className="mt-3 min-h-11 w-full rounded-md border border-white/15 text-sm"
            >
              다른 사람으로 로그인
            </button>
          ) : null}
          {error ? <p className="mt-3 text-sm text-red-300">{error}</p> : null}
        </form>
      </div>
    );
  }

  if (loginMode === 'user') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0F1115] px-4 text-slate-100">
        <form
          className="w-full max-w-sm rounded-xl bg-[#181B22] p-5"
          data-testid="iem-user-login"
          onSubmit={(event) => {
            event.preventDefault();
            send({ type: 'IEM_USER_LOGIN', loginId, password, remember });
          }}
        >
          <h1 className="text-lg font-semibold text-cyan-300">개인 인이어 로그인</h1>
          <p className="mt-2 text-sm text-slate-400">내 아이디로 들어오면 내 설정이 저장·동기화됩니다.</p>
          <input
            value={loginId}
            onChange={(event) => setLoginId(event.target.value.trim().toLowerCase())}
            autoCapitalize="none"
            autoComplete="username"
            placeholder="아이디"
            data-testid="iem-login-id"
            className="mt-4 min-h-12 w-full rounded-md border border-white/10 bg-[#0F1115] px-3"
          />
          <input
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            type="password"
            autoComplete="current-password"
            placeholder="비밀번호 또는 개인 PIN"
            data-testid="iem-login-password"
            className="mt-2 min-h-12 w-full rounded-md border border-white/10 bg-[#0F1115] px-3"
          />
          <label className="mt-3 flex items-center gap-2 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={remember}
              data-testid="iem-login-remember"
              onChange={(event) => setRemember(event.target.checked)}
            />
            이 기기 로그인 유지
          </label>
          <p className="mt-1 text-xs text-slate-500">여러 사람이 같이 쓰는 패드면 끄세요. 로그아웃하면 이 기기의 유지도 풀립니다.</p>
          {error ? <p className="mt-3 text-sm text-red-300">{error}</p> : null}
          <button type="submit" className="mt-4 min-h-12 w-full rounded-md bg-cyan-400 font-semibold text-black">
            로그인
          </button>
        </form>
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
  user: IemUser | null;
  connected: boolean;
  notice: string;
  onNotice: (text: string) => void;
  onSaved: (preset: IemPersonalPreset) => void;
  onApply: (plan: ReturnType<typeof planIemPresetApply>) => void;
}

/** 「내 설정 저장」·「내 설정으로」. 로그인했으면 내 값 하나, 아니면 이 기기에 이름별로 여러 개 */
function IemPresetBar({ mixer, user, connected, notice, onNotice, onSaved, onApply }: PresetBarProps) {
  const owner = user?.loginId ?? '';
  const list = useMemo(() => readPresets(mixer.consoleKey, mixer.busId, owner), [mixer.consoleKey, mixer.busId, owner]);
  const [name, setName] = useState(() => (user ? user.displayName : readText(IEM_PRESET_LAST_NAME_KEY)));
  const [confirming, setConfirming] = useState<IemPersonalPreset | null>(null);
  const pending = user ? readPending(user.loginId).some((item) => item.busId === mixer.busId && item.consoleKey === mixer.consoleKey) : false;
  const selected = user ? list[0] : list.find((item) => item.name.toLowerCase() === name.trim().toLowerCase()) ?? list[0];

  const save = () => {
    const preset: IemPersonalPreset = {
      ...captureIemPreset({
        name: user ? user.displayName : name,
        consoleKey: mixer.consoleKey,
        busId: mixer.busId,
        masterDb: mixer.masterDb,
        capabilities: mixer.capabilities,
        channels: mixer.channels,
      }),
      source: 'phone',
    };
    writePresets(mixer.consoleKey, mixer.busId, owner, user ? [preset] : upsertIemPreset(list, preset));
    if (!user) writeText(IEM_PRESET_LAST_NAME_KEY, preset.name);
    onNotice(
      user
        ? connected
          ? '폰에 저장했습니다. 메인에 올리는 중…'
          : '폰에 저장했습니다. 메인과 다시 연결되면 올립니다'
        : `「${preset.name}」을 이 기기에 저장했습니다`,
    );
    onSaved(preset);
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
      {!user ? (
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
      ) : null}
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
        {selected
          ? `${user ? '내 설정' : `「${selected.name}」`} 저장: ${timeText(selected.savedAt)}${selected.source === 'main' ? ' (메인에서 고침)' : ''}`
          : '아직 저장한 값이 없습니다'}
        {user ? (pending ? ' · 메인 올리기 대기 중' : selected ? ' · 메인과 같음' : '') : ' · 이 기기에만 저장'}
      </p>
      {!user && selected ? (
        <button
          type="button"
          className="mt-1 text-xs text-slate-500 underline"
          onClick={() => {
            writePresets(mixer.consoleKey, mixer.busId, owner, removeIemPreset(list, selected.name));
            onNotice(`「${selected.name}」 저장값을 지웠습니다`);
            onSaved(selected);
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
