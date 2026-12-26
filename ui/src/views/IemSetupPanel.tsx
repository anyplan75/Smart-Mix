/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 설정 화면의 개인 인이어(P2) QR 관리 탭입니다.
 * 왼쪽은 AUX 목록, 오른쪽은 고른 AUX의 설정입니다(마스터-디테일).
 * 실제 믹스 자동 제어 주소(HiQnet 등)는 화면에서 숨겼습니다. 이미 저장된 값은 엔진에 그대로 남고 계속 쓰입니다.
 */

import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { IEM_GUIDE_PATH, iemUnsupportedLabels, type ChannelState } from '@console-ai-hub/shared';
import type { UiIemBus } from '../protocol.js';

interface IemSetupPanelProps {
  buses: UiIemBus[];
  connectedCount: number;
  channels: ChannelState[];
  send: (payload: unknown) => void;
}

export function IemSetupPanel({ buses, connectedCount, channels, send }: IemSetupPanelProps) {
  const [selectedId, setSelectedId] = useState<string>('');
  const [qrBus, setQrBus] = useState<UiIemBus | null>(null);
  const selected = buses.find((bus) => bus.busId === selectedId) ?? buses[0] ?? null;

  return (
    <section className="grid gap-2 md:grid-cols-[minmax(220px,1fr)_minmax(0,3fr)]" data-testid="iem-setup">
      <aside className="flex flex-col gap-2 rounded-xl bg-[#181B22] p-3">
        <div>
          <h2 className="text-base font-semibold text-cyan-300">개인 인이어(P2)</h2>
          <p data-testid="iem-connected-count" className="text-xs text-slate-400">
            접속 중인 연주자 {connectedCount}명
          </p>
        </div>
        <ul className="flex flex-col gap-1.5" data-testid="iem-bus-list">
          {buses.map((bus) => {
            const active = selected?.busId === bus.busId;
            return (
              <li key={bus.busId}>
                <button
                  type="button"
                  data-testid={`iem-bus-item-${bus.busId}`}
                  aria-pressed={active}
                  onClick={() => setSelectedId(bus.busId)}
                  className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left ${
                    active ? 'bg-cyan-400 text-black' : 'bg-[#0F1115] text-slate-100'
                  }`}
                >
                  <span
                    className={`h-2.5 w-2.5 shrink-0 rounded-full ${bus.enabled ? 'bg-emerald-400' : 'bg-slate-500'}`}
                    title={bus.enabled ? '접속 허용' : '접속 막힘'}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{bus.label || bus.busId}</span>
                    <span className={`block text-xs ${active ? 'text-black/70' : 'text-slate-400'}`}>
                      {bus.busId.toUpperCase()} · {bus.enabled ? '허용' : '막힘'} · 접속 {bus.connectedCount}명
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
          {buses.length === 0 ? <li className="text-sm text-slate-400">이 콘솔에는 인이어 버스가 없습니다.</li> : null}
        </ul>
        <div className="mt-auto flex flex-col gap-2 pt-2">
          <a
            href={IEM_GUIDE_PATH}
            data-testid="iem-open-guide"
            className="flex min-h-11 items-center justify-center rounded-md bg-[#0F1115] px-3 text-sm text-cyan-300 ring-1 ring-cyan-400/30"
          >
            QR 안내 페이지 열기
          </a>
          <button
            type="button"
            data-testid="iem-kick-all"
            onClick={() => send({ type: 'UI_IEM_KICK_ALL' })}
            className="rounded-md bg-red-500/90 px-3 text-sm font-semibold text-white"
          >
            전체 연주자 연결 끊기
          </button>
        </div>
      </aside>
      {selected ? (
        <IemBusDetail
          key={selected.busId}
          bus={selected}
          channels={channels}
          send={send}
          onQr={() => setQrBus(selected)}
        />
      ) : (
        <div className="rounded-xl bg-[#181B22] p-4 text-sm text-slate-400">AUX를 고르세요.</div>
      )}
      {qrBus ? <IemQrSheet bus={buses.find((bus) => bus.busId === qrBus.busId) ?? qrBus} onClose={() => setQrBus(null)} /> : null}
    </section>
  );
}

/** 입력 중에는 엔진 갱신이 와도 덮어쓰지 않고, 저장(포커스 해제·Enter)하면 다시 엔진 값을 따릅니다 */
function useDraft(server: string) {
  const [value, setValue] = useState(server);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setValue(server);
  }, [server]);
  return {
    value,
    change: (next: string) => {
      editing.current = true;
      setValue(next);
    },
    finish: () => {
      editing.current = false;
    },
    reset: () => {
      editing.current = false;
      setValue(server);
    },
  };
}

function IemBusDetail({
  bus,
  channels,
  send,
  onQr,
}: {
  bus: UiIemBus;
  channels: ChannelState[];
  send: (payload: unknown) => void;
  onQr: () => void;
}) {
  const label = useDraft(bus.label);
  const pin = useDraft(bus.pinCode);
  const maxLevel = useDraft(String(bus.maxLevelDb));
  const [pinWarning, setPinWarning] = useState('');
  const caps = bus.capabilities;
  const unsupported = caps ? iemUnsupportedLabels(caps) : [];

  const save = (patch: Record<string, unknown>) => {
    send({ type: 'UI_IEM_SAVE', bus: { busId: bus.busId, ...patch } });
  };

  const commitLabel = () => {
    label.finish();
    const next = label.value.trim();
    if (next && next !== bus.label) save({ label: next });
    else label.reset();
  };
  const commitPin = () => {
    pin.finish();
    if (pin.value === bus.pinCode) return;
    if (!/^\d{4,6}$/.test(pin.value)) {
      setPinWarning('비밀번호는 숫자 4자리(최대 6자리)로 넣어 주세요. 이전 값으로 되돌렸습니다.');
      pin.reset();
      return;
    }
    setPinWarning('');
    save({ pinCode: pin.value });
  };
  const commitMaxLevel = () => {
    maxLevel.finish();
    const value = Number(maxLevel.value);
    if (!Number.isFinite(value) || value === bus.maxLevelDb) {
      maxLevel.reset();
      return;
    }
    save({ maxLevelDb: Math.max(-60, Math.min(10, value)) });
  };
  const onEnter = (commit: () => void) => (event: { key: string }) => {
    if (event.key === 'Enter') commit();
  };

  const visible = bus.visibleChannels;

  return (
    <article className="flex flex-col gap-3 rounded-xl bg-[#181B22] p-4" data-testid={`iem-bus-${bus.busId}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-slate-100">
            {bus.busId.toUpperCase()} · {bus.label || '이름 없음'}
          </h3>
          <p className="text-xs text-slate-400">
            접속 {bus.connectedCount}명
            {caps ? ` · 조절 방식: ${caps.methodLabel}` : ''}
            {unsupported.length > 0 ? ` · 이 콘솔에서 안 되는 조작: ${unsupported.join(', ')}` : ''}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={bus.enabled}
          data-testid={`iem-enabled-${bus.busId}`}
          onClick={() => save({ enabled: !bus.enabled })}
          className={`flex items-center gap-3 rounded-full px-4 text-sm font-semibold ${
            bus.enabled ? 'bg-emerald-400 text-black' : 'bg-slate-700 text-slate-100'
          }`}
        >
          <span
            className={`relative inline-block h-6 w-11 rounded-full transition-colors ${bus.enabled ? 'bg-black/30' : 'bg-black/40'}`}
          >
            <span
              className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${bus.enabled ? 'left-[22px]' : 'left-0.5'}`}
            />
          </span>
          접속 허용 {bus.enabled ? '켜짐' : '꺼짐'}
        </button>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          이름
          <input
            value={label.value}
            data-testid={`iem-label-${bus.busId}`}
            placeholder="예: 인도자 P2"
            onChange={(event) => label.change(event.target.value)}
            onBlur={commitLabel}
            onKeyDown={onEnter(commitLabel)}
            className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          4자리 비밀번호
          <input
            value={pin.value}
            inputMode="numeric"
            data-testid={`iem-pin-${bus.busId}`}
            onChange={(event) => pin.change(event.target.value.replace(/\D/g, '').slice(0, 6))}
            onBlur={commitPin}
            onKeyDown={onEnter(commitPin)}
            className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3 font-mono tracking-widest"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          내 채널 지정
          <select
            value={bus.ownChannelId}
            data-testid={`iem-own-${bus.busId}`}
            onChange={(event) => save({ ownChannelId: event.target.value })}
            className="rounded-md border border-white/10 bg-[#0F1115] px-3"
          >
            {bus.ownChannelId ? null : <option value="">지정 안 함</option>}
            {channels.map((channel) => (
              <option key={channel.channelId} value={channel.channelId}>
                {channel.name} ({channel.channelId})
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          최대 음량 제한 (dB)
          <input
            value={maxLevel.value}
            inputMode="decimal"
            data-testid={`iem-max-${bus.busId}`}
            onChange={(event) => maxLevel.change(event.target.value)}
            onBlur={commitMaxLevel}
            onKeyDown={onEnter(commitMaxLevel)}
            className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3"
          />
        </label>
      </div>
      {pinWarning ? (
        <p className="text-sm text-amber-300" data-testid={`iem-pin-warning-${bus.busId}`}>
          {pinWarning}
        </p>
      ) : null}

      <fieldset>
        <legend className="text-sm text-slate-300">노출 채널 선택 (아무것도 안 고르면 전체)</legend>
        <div className="mt-2 flex flex-wrap gap-1.5" data-testid={`iem-visible-${bus.busId}`}>
          {channels.map((channel) => {
            const checked = visible.includes(channel.channelId);
            return (
              <button
                key={channel.channelId}
                type="button"
                aria-pressed={checked}
                data-testid={`iem-visible-${bus.busId}-${channel.channelId}`}
                onClick={() => {
                  const next = checked
                    ? visible.filter((item) => item !== channel.channelId)
                    : [...visible, channel.channelId];
                  save({ visibleChannels: next });
                }}
                className={`rounded-full px-3 text-xs ${
                  checked ? 'bg-cyan-400 font-semibold text-black' : 'bg-[#0F1115] text-slate-300 ring-1 ring-white/10'
                }`}
              >
                {channel.name}
              </button>
            );
          })}
        </div>
      </fieldset>

      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3">
        <button
          type="button"
          data-testid={`iem-regen-${bus.busId}`}
          onClick={() => send({ type: 'UI_IEM_REGEN_TOKEN', busId: bus.busId })}
          className="rounded-md bg-slate-700 px-3 text-sm"
        >
          주소 다시 만들기
        </button>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid={`iem-qr-${bus.busId}`}
            onClick={onQr}
            className="rounded-md bg-cyan-400 px-4 text-sm font-semibold text-black"
          >
            QR 코드 바로 보기/인쇄
          </button>
          <button
            type="button"
            data-testid={`iem-save-default-${bus.busId}`}
            onClick={() => send({ type: 'UI_IEM_SAVE_DEFAULT', busId: bus.busId })}
            className="rounded-md bg-amber-400 px-4 text-sm font-semibold text-black"
          >
            현재 밸런스를 기본값으로 저장
          </button>
        </div>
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
        {!bus.enabled ? <p className="mt-2 text-sm text-red-600">지금은 [접속 허용]이 꺼져 있어 들어올 수 없습니다.</p> : null}
        <div className="mt-4 flex justify-center gap-2 print:hidden">
          <button type="button" onClick={() => window.print()} className="rounded-md bg-cyan-500 px-4 py-2 font-semibold">
            인쇄
          </button>
          <button type="button" data-testid="iem-qr-close" onClick={onClose} className="rounded-md bg-slate-200 px-4 py-2">
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
