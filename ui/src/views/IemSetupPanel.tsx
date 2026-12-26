/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 설정 화면의 개인 인이어(P2) QR 관리 탭입니다.
 */

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  defaultSiPerformerRoute,
  IEM_GUIDE_PATH,
  iemUnsupportedLabels,
  type ChannelState,
  type IemBusControl,
  type IemHiqnetRoute,
} from '@console-ai-hub/shared';
import type { UiIemBus } from '../protocol.js';

interface IemSetupPanelProps {
  buses: UiIemBus[];
  consoleHost: string;
  connectedCount: number;
  channels: ChannelState[];
  performer: boolean;
  send: (payload: unknown) => void;
}

export function IemSetupPanel({ buses, consoleHost, connectedCount, channels, performer, send }: IemSetupPanelProps) {
  const [qrBus, setQrBus] = useState<UiIemBus | null>(null);

  return (
    <section className="rounded-xl bg-[#181B22] p-4" data-testid="iem-setup">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-cyan-300">개인 인이어(P2) QR 관리</h2>
          <p className="mt-1 text-sm text-slate-400">콘솔 버스마다 주소와 비밀번호를 나눠 줍니다.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <a
            href={IEM_GUIDE_PATH}
            data-testid="iem-open-guide"
            className="flex min-h-11 items-center rounded-md bg-cyan-400 px-3 text-sm font-semibold text-black"
          >
            QR 안내 페이지 열기
          </a>
          <p data-testid="iem-connected-count" className="text-sm text-slate-200">
            접속 중인 연주자 {connectedCount}명
          </p>
          <button
            type="button"
            disabled={performer}
            data-testid="iem-kick-all"
            onClick={() => send({ type: 'UI_IEM_KICK_ALL' })}
            className="rounded-md bg-red-500 px-3 py-2 text-sm font-semibold text-white"
          >
            전체 연주자 연결 끊기
          </button>
        </div>
      </div>
      <div className="mt-4 flex flex-col gap-4">
        {buses.map((bus) => (
          <IemBusCard
            key={bus.busId}
            bus={bus}
            consoleHost={consoleHost}
            channels={channels}
            performer={performer}
            send={send}
            onQr={() => setQrBus(bus)}
          />
        ))}
      </div>
      {qrBus ? <IemQrSheet bus={qrBus} onClose={() => setQrBus(null)} /> : null}
    </section>
  );
}

function IemBusCard({
  bus,
  consoleHost,
  channels,
  performer,
  send,
  onQr,
}: {
  bus: UiIemBus;
  consoleHost: string;
  channels: ChannelState[];
  performer: boolean;
  send: (payload: unknown) => void;
  onQr: () => void;
}) {
  const [label, setLabel] = useState(bus.label);
  const [pin, setPin] = useState(bus.pinCode);
  const [maxLevel, setMaxLevel] = useState(String(bus.maxLevelDb));
  const [ownChannelId, setOwnChannelId] = useState(bus.ownChannelId);
  const [visible, setVisible] = useState<string[]>(bus.visibleChannels);

  useEffect(() => {
    setLabel(bus.label);
    setPin(bus.pinCode);
    setMaxLevel(String(bus.maxLevelDb));
    setOwnChannelId(bus.ownChannelId);
    setVisible(bus.visibleChannels);
  }, [bus]);

  const save = (patch: Record<string, unknown>) => {
    send({ type: 'UI_IEM_SAVE', bus: { busId: bus.busId, ...patch } });
  };

  return (
    <article className="rounded-lg border border-white/10 p-3" data-testid={`iem-bus-${bus.busId}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-slate-100">{bus.busId}</p>
        <p className="text-xs text-slate-400">접속 {bus.connectedCount}명</p>
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          이름
          <input
            value={label}
            disabled={performer}
            onChange={(event) => setLabel(event.target.value)}
            onBlur={() => save({ label })}
            className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3"
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={bus.enabled}
            disabled={performer}
            data-testid={`iem-enabled-${bus.busId}`}
            onChange={(event) => save({ enabled: event.target.checked })}
          />
          접속 허용
        </label>
        <label className="flex flex-col gap-1 text-sm">
          비밀번호
          <input
            value={pin}
            disabled={performer}
            data-testid={`iem-pin-${bus.busId}`}
            onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 6))}
            onBlur={() => save({ pinCode: pin })}
            className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          최대 음량 (dB)
          <input
            value={maxLevel}
            disabled={performer}
            onChange={(event) => setMaxLevel(event.target.value)}
            onBlur={() => save({ maxLevelDb: Number(maxLevel) })}
            className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          내 채널
          <select
            value={ownChannelId}
            disabled={performer}
            onChange={(event) => {
              setOwnChannelId(event.target.value);
              save({ ownChannelId: event.target.value });
            }}
            className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3"
          >
            {channels.map((channel) => (
              <option key={channel.channelId} value={channel.channelId}>
                {channel.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className="mt-3">
        <legend className="text-sm text-slate-300">노출 채널 (비우면 전체)</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {channels.map((channel) => {
            const checked = visible.includes(channel.channelId);
            return (
              <label key={channel.channelId} className="flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={performer}
                  onChange={(event) => {
                    const next = event.target.checked
                      ? [...visible, channel.channelId]
                      : visible.filter((item) => item !== channel.channelId);
                    setVisible(next);
                    save({ visibleChannels: next });
                  }}
                />
                {channel.name}
              </label>
            );
          })}
        </div>
      </fieldset>
      <IemControlFields bus={bus} consoleHost={consoleHost} performer={performer} send={send} />
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          data-testid={`iem-qr-${bus.busId}`}
          onClick={onQr}
          className="rounded-md bg-cyan-400 px-3 py-2 text-sm font-semibold text-black"
        >
          QR 보기/인쇄
        </button>
        <button
          type="button"
          disabled={performer}
          onClick={() => send({ type: 'UI_IEM_REGEN_TOKEN', busId: bus.busId })}
          className="rounded-md bg-slate-700 px-3 py-2 text-sm"
        >
          주소 다시 만들기
        </button>
        <button
          type="button"
          disabled={performer}
          onClick={() => send({ type: 'UI_IEM_SAVE_DEFAULT', busId: bus.busId })}
          className="rounded-md bg-slate-700 px-3 py-2 text-sm"
        >
          현재 밸런스를 기본값으로 저장
        </button>
      </div>
    </article>
  );
}

const HIQNET_FIELDS: Array<{ key: keyof IemHiqnetRoute; label: string; numeric: boolean }> = [
  { key: 'host', label: '콘솔 IP', numeric: false },
  { key: 'port', label: '포트', numeric: true },
  { key: 'node', label: 'HiQnet 노드 주소 (0 = 자동)', numeric: true },
  { key: 'sendObject', label: '센드 객체 주소 (VD.객체.객체.객체)', numeric: false },
  { key: 'sendOnPidBase', label: '1번 채널 센드 켜짐 PID (0 = 안 씀)', numeric: true },
  { key: 'sendLevelPidBase', label: '1번 채널 센드 음량 PID (0 = 안 씀)', numeric: true },
  { key: 'masterObject', label: '버스 마스터 객체 주소 (비우면 안 씀)', numeric: false },
  { key: 'masterLevelPid', label: '버스 마스터 음량 PID', numeric: true },
];

/** 버스마다 콘솔의 실제 믹스 이름과 제어 주소를 적어 둡니다. QR로 들어온 연주자는 이 값대로 조절합니다 */
function IemControlFields({
  bus,
  consoleHost,
  performer,
  send,
}: {
  bus: UiIemBus;
  consoleHost: string;
  performer: boolean;
  send: (payload: unknown) => void;
}) {
  const busIndex = Math.max(0, Number(bus.busId.replace(/\D/g, '')) - 1);
  const fallbackHost = consoleHost && consoleHost !== '127.0.0.1' ? consoleHost : '';
  const initial = (): IemBusControl => ({
    mixName: bus.control?.mixName ?? '',
    route: bus.control?.route ?? 'console',
    hiqnet: bus.control?.hiqnet ?? defaultSiPerformerRoute(busIndex, fallbackHost),
  });
  const [draft, setDraft] = useState<IemBusControl>(initial);

  useEffect(() => {
    setDraft(initial());
  }, [bus.control]);

  const hiqnet = draft.hiqnet ?? defaultSiPerformerRoute(busIndex, fallbackHost);
  const setField = (key: keyof IemHiqnetRoute, raw: string, numeric: boolean) => {
    setDraft((prev) => ({
      ...prev,
      hiqnet: { ...hiqnet, [key]: numeric ? Number(raw.replace(/\D/g, '') || 0) : raw },
    }));
  };
  const caps = bus.capabilities;
  const unsupported = caps ? iemUnsupportedLabels(caps) : [];

  return (
    <fieldset className="mt-3 rounded-md border border-white/10 p-3" data-testid={`iem-control-${bus.busId}`}>
      <legend className="px-1 text-sm text-slate-300">실제 믹스 이름·제어 주소</legend>
      {caps ? (
        <p className="text-xs text-slate-400" data-testid={`iem-caps-${bus.busId}`}>
          조절 방식: {caps.methodLabel}
          {unsupported.length > 0 ? ` · 이 콘솔에서는 지원 안 됨: ${unsupported.join(', ')}` : ' · 모든 인이어 조작 가능'}
        </p>
      ) : null}
      <div className="mt-2 grid gap-3 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          콘솔에 적힌 믹스 이름
          <input
            value={draft.mixName}
            disabled={performer}
            placeholder="예: MIX 3"
            data-testid={`iem-mixname-${bus.busId}`}
            onChange={(event) => setDraft((prev) => ({ ...prev, mixName: event.target.value }))}
            className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          조절 방식
          <select
            value={draft.route}
            disabled={performer}
            data-testid={`iem-route-${bus.busId}`}
            onChange={(event) =>
              setDraft((prev) => ({ ...prev, route: event.target.value === 'hiqnet' ? 'hiqnet' : 'console' }))
            }
            className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3"
          >
            <option value="console">연결된 콘솔로 (자동)</option>
            <option value="hiqnet">HiQnet 주소 직접 입력 (Si Performer 등)</option>
          </select>
        </label>
        {draft.route === 'hiqnet'
          ? HIQNET_FIELDS.map((field) => (
              <label key={field.key} className="flex flex-col gap-1 text-sm">
                {field.label}
                <input
                  value={String(hiqnet[field.key] ?? '')}
                  disabled={performer}
                  inputMode={field.numeric ? 'numeric' : 'text'}
                  data-testid={`iem-hiqnet-${field.key}-${bus.busId}`}
                  onChange={(event) => setField(field.key, event.target.value, field.numeric)}
                  className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3 font-mono"
                />
              </label>
            ))
          : null}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {draft.route === 'hiqnet' ? (
          <button
            type="button"
            disabled={performer}
            onClick={() =>
              setDraft((prev) => ({ ...prev, hiqnet: defaultSiPerformerRoute(busIndex, hiqnet.host || fallbackHost, hiqnet.node) }))
            }
            className="rounded-md bg-slate-700 px-3 py-2 text-sm"
          >
            Si Performer 기본 주소 채우기
          </button>
        ) : null}
        <button
          type="button"
          disabled={performer}
          data-testid={`iem-control-save-${bus.busId}`}
          onClick={() =>
            send({
              type: 'UI_IEM_SAVE',
              bus: {
                busId: bus.busId,
                control:
                  draft.route === 'hiqnet'
                    ? { mixName: draft.mixName, route: 'hiqnet', hiqnet }
                    : { mixName: draft.mixName, route: 'console' },
              },
            })
          }
          className="rounded-md bg-cyan-400 px-3 py-2 text-sm font-semibold text-black"
        >
          제어 주소 저장
        </button>
      </div>
      {draft.route === 'hiqnet' ? (
        <p className="mt-2 text-xs text-slate-400">
          기본 주소는 Si 시리즈 해독 자료 기준입니다. 실제 Si Performer 3에서는 아직 확인하지 않았으니, 콘솔에서 값이 안 바뀌면 PID를 고쳐 주세요.
        </p>
      ) : null}
    </fieldset>
  );
}

function IemQrSheet({ bus, onClose }: { bus: UiIemBus; onClose: () => void }) {
  const [qr, setQr] = useState('');

  useEffect(() => {
    void QRCode.toDataURL(bus.url, { margin: 1, width: 360, color: { dark: '#0F1115', light: '#F8FAFC' } }).then(setQr);
  }, [bus.url]);

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/70 p-4" data-testid="iem-qr-sheet">
      <div className="w-full max-w-md rounded-xl bg-white p-5 text-center text-black print:shadow-none">
        <h3 className="text-xl font-semibold">{bus.label}</h3>
        {qr ? <img src={qr} alt={`${bus.label} QR`} className="mx-auto mt-4 h-64 w-64" /> : null}
        <p className="mt-3 break-all text-sm">{bus.url}</p>
        <p className="mt-2 text-2xl font-semibold tracking-[0.3em]" data-testid="iem-qr-pin">
          {bus.pinCode}
        </p>
        <div className="mt-4 flex justify-center gap-2 print:hidden">
          <button type="button" onClick={() => window.print()} className="rounded-md bg-cyan-500 px-4 py-2 font-semibold">
            인쇄
          </button>
          <button type="button" onClick={onClose} className="rounded-md bg-slate-200 px-4 py-2">
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
