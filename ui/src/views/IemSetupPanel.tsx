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
    <section className="grid gap-2 md:grid-cols-[240px_minmax(0,1fr)]" data-testid="iem-setup">
      <aside className="panel flex min-h-0 flex-col">
        <div className="panel-head">
          <span className="label-xs">AUX · P2</span>
          <span data-testid="iem-connected-count" className="chip num">
            접속 {connectedCount}
          </span>
        </div>
        <ul className="flex flex-col gap-1 p-2" data-testid="iem-bus-list">
          {buses.map((bus) => {
            const active = selected?.busId === bus.busId;
            return (
              <li key={bus.busId}>
                <button
                  type="button"
                  data-testid={`iem-bus-item-${bus.busId}`}
                  aria-pressed={active}
                  onClick={() => setSelectedId(bus.busId)}
                  className="hw-btn is-lg w-full justify-start gap-2 text-left"
                >
                  <span className={`led ${bus.enabled ? 'is-ok' : ''}`} title={bus.enabled ? '접속 허용' : '접속 막힘'} />
                  <span className="num w-10 shrink-0 text-[11px] text-dim">{bus.busId.toUpperCase()}</span>
                  <span className="min-w-0 flex-1 truncate text-[13px]">{bus.label || bus.busId}</span>
                  <span className="num text-[10px] text-faint">{bus.connectedCount}</span>
                </button>
              </li>
            );
          })}
          {buses.length === 0 ? <li className="px-1 text-xs text-faint">인이어 버스 없음</li> : null}
        </ul>
        <div className="mt-auto flex flex-col gap-1.5 border-t border-line p-2">
          <a href={IEM_GUIDE_PATH} data-testid="iem-open-guide" className="hw-btn">
            QR 안내 페이지
          </a>
          <button type="button" data-testid="iem-kick-all" onClick={() => send({ type: 'UI_IEM_KICK_ALL' })} className="hw-btn is-danger">
            전체 연결 끊기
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
        <div className="panel p-3 text-xs text-faint">AUX 선택</div>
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
      setPinWarning('PIN은 숫자 4~6자리 · 이전 값 유지');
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
    <article className="panel flex flex-col" data-testid={`iem-bus-${bus.busId}`}>
      <div className="panel-head h-11">
        <div className="flex min-w-0 items-center gap-2">
          <span className="num text-[11px] font-bold text-faint">{bus.busId.toUpperCase()}</span>
          <h3 className="truncate text-sm font-bold text-ink">{bus.label || '이름 없음'}</h3>
          <span className="chip num">접속 {bus.connectedCount}</span>
          {caps ? <span className="chip">{caps.methodLabel}</span> : null}
          {unsupported.length > 0 ? <span className="chip is-on truncate" title={unsupported.join(', ')}>미지원 {unsupported.length}</span> : null}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={bus.enabled}
          data-testid={`iem-enabled-${bus.busId}`}
          onClick={() => save({ enabled: !bus.enabled })}
          className="hw-btn led-steel min-w-[104px]"
        >
          <span className={`led ${bus.enabled ? 'is-ok' : ''}`} />
          접속 허용 {bus.enabled ? 'ON' : 'OFF'}
        </button>
      </div>

      <div className="grid grid-cols-4 gap-2 p-2.5">
        <label className="flex flex-col gap-1">
          <span className="label-xs">이름</span>
          <input
            value={label.value}
            data-testid={`iem-label-${bus.busId}`}
            placeholder="인도자 P2"
            onChange={(event) => label.change(event.target.value)}
            onBlur={commitLabel}
            onKeyDown={onEnter(commitLabel)}
            className="field"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="label-xs">PIN</span>
          <input
            value={pin.value}
            inputMode="numeric"
            data-testid={`iem-pin-${bus.busId}`}
            onChange={(event) => {
              setPinWarning('');
              pin.change(event.target.value.replace(/\D/g, '').slice(0, 6));
            }}
            onBlur={commitPin}
            onKeyDown={onEnter(commitPin)}
            className="field num tracking-[0.3em]"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="label-xs">내 채널</span>
          <select
            value={bus.ownChannelId}
            data-testid={`iem-own-${bus.busId}`}
            onChange={(event) => save({ ownChannelId: event.target.value })}
            className="field"
          >
            {bus.ownChannelId ? null : <option value="">지정 안 함</option>}
            {channels.map((channel) => (
              <option key={channel.channelId} value={channel.channelId}>
                {channel.name} ({channel.channelId})
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="label-xs">MAX dB</span>
          <input
            value={maxLevel.value}
            inputMode="decimal"
            data-testid={`iem-max-${bus.busId}`}
            onChange={(event) => maxLevel.change(event.target.value)}
            onBlur={commitMaxLevel}
            onKeyDown={onEnter(commitMaxLevel)}
            className="field num"
          />
        </label>
      </div>
      {pinWarning ? (
        <p className="px-2.5 text-[11px] text-sel" data-testid={`iem-pin-warning-${bus.busId}`}>
          {pinWarning}
        </p>
      ) : null}

      <fieldset className="px-2.5 pb-2.5">
        <legend className="label-xs">노출 채널 · 미선택=전체</legend>
        <div className="mt-1.5 grid grid-cols-8 gap-1" data-testid={`iem-visible-${bus.busId}`}>
          {channels.map((channel) => {
            const checked = visible.includes(channel.channelId);
            return (
              <button
                key={channel.channelId}
                type="button"
                aria-pressed={checked}
                data-testid={`iem-visible-${bus.busId}-${channel.channelId}`}
                onClick={() => {
                  const next = checked ? visible.filter((item) => item !== channel.channelId) : [...visible, channel.channelId];
                  save({ visibleChannels: next });
                }}
                className="hw-btn is-sm led-steel min-w-0 truncate px-1"
              >
                {channel.name}
              </button>
            );
          })}
        </div>
      </fieldset>

      <div className="mt-auto flex items-center justify-between gap-2 border-t border-line p-2">
        <button type="button" data-testid={`iem-regen-${bus.busId}`} onClick={() => send({ type: 'UI_IEM_REGEN_TOKEN', busId: bus.busId })} className="hw-btn">
          주소 새로 만들기
        </button>
        <div className="flex gap-1.5">
          <button type="button" data-testid={`iem-save-default-${bus.busId}`} onClick={() => send({ type: 'UI_IEM_SAVE_DEFAULT', busId: bus.busId })} className="hw-btn">
            현재 밸런스 → 기본값
          </button>
          <button type="button" data-testid={`iem-qr-${bus.busId}`} onClick={onQr} className="hw-btn is-primary">
            QR 보기 · 인쇄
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
      <div className="w-full max-w-md rounded-panel bg-white p-5 text-center text-black print:shadow-none">
        <h3 className="text-xl font-semibold">{bus.label}</h3>
        {qr ? <img src={qr} alt={`${bus.label} QR`} className="mx-auto mt-4 h-64 w-64" /> : null}
        <p className="mt-3 break-all text-sm">{bus.url}</p>
        <p className="mt-2 text-2xl font-semibold tracking-[0.3em]" data-testid="iem-qr-pin">
          {bus.pinCode}
        </p>
        {!bus.enabled ? <p className="mt-2 text-sm text-red-600">접속 허용 OFF</p> : null}
        <div className="mt-4 flex justify-center gap-2 print:hidden">
          <button type="button" onClick={() => window.print()} className="rounded-hw border border-slate-400 px-4 py-2 text-sm font-semibold">
            인쇄
          </button>
          <button type="button" data-testid="iem-qr-close" onClick={onClose} className="rounded-hw border border-slate-300 px-4 py-2 text-sm">
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
