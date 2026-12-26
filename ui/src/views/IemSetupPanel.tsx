/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 설정 화면의 개인 인이어(P2) QR 관리 탭입니다.
 */

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { IEM_GUIDE_PATH, type ChannelState } from '@console-ai-hub/shared';
import type { UiIemBus } from '../protocol.js';

interface IemSetupPanelProps {
  buses: UiIemBus[];
  connectedCount: number;
  channels: ChannelState[];
  performer: boolean;
  send: (payload: unknown) => void;
}

export function IemSetupPanel({ buses, connectedCount, channels, performer, send }: IemSetupPanelProps) {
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
  channels,
  performer,
  send,
  onQr,
}: {
  bus: UiIemBus;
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
