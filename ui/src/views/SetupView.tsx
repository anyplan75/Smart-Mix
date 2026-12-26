/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 설정 화면입니다. 탭 두 개로 나뉩니다.
 * ① 콘솔 및 채널 설정: 위 두 칸(콘솔 연결 / 아이패드 QR·인터컴 주소), 아래 채널 역할 표
 * ② 개인 인이어(P2) QR 관리: 왼쪽 AUX 목록, 오른쪽 고른 AUX 설정
 * 엔진과 잠시 끊겨도 역할 표는 고치고 [설정 저장]을 누를 수 있습니다. 다시 붙으면 저장이 전달됩니다.
 */

import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { IEM_GUIDE_PATH, LIVE_ROLE_OPTIONS, type ChannelState } from '@console-ai-hub/shared';
import { connectionLabel, copyText } from '../protocol.js';
import type { EngineViewState } from '../useEngineSocket.js';
import { IemSetupPanel } from './IemSetupPanel.js';

export type SetupTab = 'main' | 'iem';

const TARGETS = [
  { id: 'M32', name: 'M32' },
  { id: 'X32', name: 'X32' },
  { id: 'XR16', name: 'XR16' },
  { id: 'UI24R', name: 'Ui24R' },
  { id: 'UI12', name: 'Ui12' },
  { id: 'SI_PERFORMER', name: 'Si Performer (HiQnet)' },
  { id: 'MOCK_XR16', name: '가상 XR16' },
  { id: 'MOCK_UI24R', name: '가상 Ui24R' },
  { id: 'MOCK_SI_PERFORMER', name: '가상 Si Performer' },
] as const;

interface SetupRow {
  channelId: string;
  name: string;
  role: string;
  recallSafe: boolean;
}

interface SetupViewProps {
  view: EngineViewState;
  send: (payload: unknown) => void;
  tab: SetupTab;
  onTab: (tab: SetupTab) => void;
}

export function SetupView({ view, send, tab, onTab }: SetupViewProps) {
  const channels = useMemo(() => listChannels(view.consoleState?.channels), [view.consoleState]);
  const safeTab: SetupTab = tab === 'iem' ? 'iem' : 'main';

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-2" data-testid="setup-view">
      <div className="seg self-start" role="tablist">
        <SetupTabButton testId="setup-tab-main" active={safeTab === 'main'} onClick={() => onTab('main')}>
          콘솔 및 채널 설정
        </SetupTabButton>
        <SetupTabButton testId="setup-tab-iem" active={safeTab === 'iem'} onClick={() => onTab('iem')}>
          개인 인이어(P2) QR
        </SetupTabButton>
      </div>
      {safeTab === 'main' ? <DeviceAndRoles view={view} send={send} channels={channels} /> : null}
      {safeTab === 'iem' ? (
        <IemSetupPanel
          buses={view.iemBuses}
          connectedCount={view.iemConnectedCount}
          channels={channels}
          send={send}
        />
      ) : null}
    </div>
  );
}

function SetupTabButton({
  testId,
  active,
  onClick,
  children,
}: {
  testId: string;
  active: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      data-testid={testId}
      onClick={onClick}
      className="hw-btn led-steel px-4"
    >
      {children}
    </button>
  );
}

function DeviceAndRoles({
  view,
  send,
  channels,
}: {
  view: EngineViewState;
  send: (payload: unknown) => void;
  channels: ChannelState[];
}) {
  const [target, setTarget] = useState(view.connectionTarget);
  const [host, setHost] = useState(view.connectionHost || '127.0.0.1');
  const [edits, setEdits] = useState<Record<string, Partial<SetupRow>>>({});

  useEffect(() => {
    setTarget(view.connectionTarget);
    setHost(view.connectionHost || '127.0.0.1');
  }, [view.connectionTarget, view.connectionHost]);

  const baseRows = useMemo(
    () =>
      channels.map((channel) => ({
        channelId: channel.channelId,
        name: channel.name,
        role: channel.role === 'other' ? '' : channel.role,
        recallSafe: channel.recallSafe,
      })),
    [channels],
  );
  // 고친 칸은 엔진 값이 같아질 때까지 남겨서, 실시간 갱신이 와도 입력이 지워지지 않게 합니다
  const rows = useMemo(() => baseRows.map((row) => ({ ...row, ...edits[row.channelId] })), [baseRows, edits]);

  useEffect(() => {
    setEdits((prev) => {
      let changed = false;
      const next: Record<string, Partial<SetupRow>> = {};
      for (const [channelId, patch] of Object.entries(prev)) {
        const base = baseRows.find((row) => row.channelId === channelId);
        const left = Object.fromEntries(
          Object.entries(patch).filter(([key, value]) => !base || base[key as keyof SetupRow] !== value),
        ) as Partial<SetupRow>;
        if (Object.keys(left).length !== Object.keys(patch).length) changed = true;
        if (Object.keys(left).length > 0) next[channelId] = left;
      }
      return changed ? next : prev;
    });
  }, [baseRows]);

  const updateRow = (channelId: string, patch: Partial<SetupRow>) => {
    setEdits((prev) => ({ ...prev, [channelId]: { ...prev[channelId], ...patch } }));
  };
  const editCount = Object.keys(edits).length;
  const half = Math.ceil(rows.length / 2);

  return (
    <>
      <div className="grid gap-2 lg:grid-cols-2">
        <section className="panel flex flex-col" data-testid="setup-connection">
          <div className="panel-head">
            <span className="label-xs">CONSOLE</span>
            <span className="flex items-center gap-1.5 text-[11px] text-dim">
              <span className={`led ${view.consoleState?.connection === 'connected' ? 'is-ok' : view.consoleState?.connection === 'error' ? 'is-alert' : ''}`} />
              {connectionLabel(view.consoleState?.connection)}
              {view.offlinePrep || !view.connected ? ' · 오프라인' : ''}
            </span>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2 p-2.5">
            <label className="flex flex-col gap-1">
              <span className="label-xs">기종</span>
              <select value={target} data-testid="setup-target" onChange={(event) => setTarget(event.target.value)} className="field">
                {TARGETS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="label-xs">IP</span>
              <input value={host} data-testid="setup-host" onChange={(event) => setHost(event.target.value)} className="field num" />
            </label>
            <div className="flex gap-1.5">
              <button type="button" data-testid="setup-connect" onClick={() => send({ type: 'UI_CONNECT', target, host })} className="hw-btn is-primary">
                연결
              </button>
              <button type="button" data-testid="setup-offline" onClick={() => send({ type: 'UI_OFFLINE_PREP' })} className="hw-btn">
                오프라인
              </button>
            </div>
          </div>
        </section>
        <IpadAccessPanel httpUrl={view.ipadHttpUrl} wsUrl={view.intercomWsUrl} />
      </div>

      <section className="panel" data-testid="setup-roles">
        <div className="panel-head h-10">
          <span className="label-xs">CHANNEL ROLES</span>
          <div className="flex items-center gap-2">
            {editCount > 0 ? (
              <span className="chip is-on" data-testid="setup-edit-count">
                미저장 {editCount}
              </span>
            ) : null}
            <button type="button" data-testid="setup-save" onClick={() => send({ type: 'UI_SAVE_SETUP', rows })} className="hw-btn is-primary">
              저장
            </button>
          </div>
        </div>
        <div className="grid gap-x-4 p-2 lg:grid-cols-2">
          {[rows.slice(0, half), rows.slice(half)].map((part, index) => (
            <table key={index} className="setup-table w-full text-left text-sm">
              <thead>
                <tr>
                  <th className="label-xs w-10 px-1 py-1">CH</th>
                  <th className="label-xs px-1 py-1">이름</th>
                  <th className="label-xs px-1 py-1">역할</th>
                  <th className="label-xs w-14 px-1 py-1 text-center">SAFE</th>
                </tr>
              </thead>
              <tbody>
                {part.map((row) => (
                  <tr
                    key={row.channelId}
                    data-testid={`setup-row-${row.channelId}`}
                    className={`border-t border-line/60 ${edits[row.channelId] ? 'bg-sel/5' : ''}`}
                  >
                    <td className="num px-1 py-0.5 text-[11px] text-faint">{row.channelId.replace(/^ch/, '')}</td>
                    <td className="px-1 py-0.5">
                      <input
                        value={row.name}
                        data-testid={`setup-name-${row.channelId}`}
                        onChange={(event) => updateRow(row.channelId, { name: event.target.value })}
                        className="field h-7"
                      />
                    </td>
                    <td className="px-1 py-0.5">
                      <select
                        value={row.role}
                        data-testid={`setup-role-${row.channelId}`}
                        onChange={(event) => updateRow(row.channelId, { role: event.target.value })}
                        className="field h-7"
                      >
                        {LIVE_ROLE_OPTIONS.map((role) => (
                          <option key={role || 'none'} value={role}>
                            {role || '없음'}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-1 py-0.5 text-center">
                      <input
                        type="checkbox"
                        className="hw-check align-middle"
                        aria-label={`${row.channelId} 보호 잠금`}
                        checked={row.recallSafe}
                        data-testid={`setup-safe-${row.channelId}`}
                        onChange={(event) => updateRow(row.channelId, { recallSafe: event.target.checked })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
      </section>
    </>
  );
}

function listChannels(channels: Record<string, ChannelState> | undefined): ChannelState[] {
  if (!channels) return [];
  return Object.values(channels).sort((a, b) => a.channelId.localeCompare(b.channelId));
}

/** 아이패드가 스캔하거나 복사할 현장 주소를 작게 보여 줍니다 */
function IpadAccessPanel({ httpUrl, wsUrl }: { httpUrl: string; wsUrl: string }) {
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState('');

  useEffect(() => {
    if (!httpUrl) {
      setQr('');
      return;
    }
    let cancelled = false;
    void QRCode.toDataURL(httpUrl, {
      margin: 1,
      width: 240,
      color: { dark: '#0F1115', light: '#F8FAFC' },
    }).then((url) => {
      if (!cancelled) setQr(url);
    });
    return () => {
      cancelled = true;
    };
  }, [httpUrl]);

  const copy = async (label: string, value: string) => {
    if (!value) return;
    setCopied((await copyText(value)) ? `${label} 복사됨` : '복사 실패');
  };

  return (
    <section className="panel flex flex-col" data-testid="ipad-access">
      <div className="panel-head">
        <span className="label-xs">IPAD · INTERCOM</span>
        <a href={IEM_GUIDE_PATH} data-testid="ipad-open-iem-guide" className="hw-btn is-sm">
          인이어 QR 안내
        </a>
      </div>
      <div className="flex gap-2.5 p-2.5">
        {qr ? (
          <img src={qr} alt="아이패드 접속 QR" data-testid="ipad-qr" className="h-[76px] w-[76px] shrink-0 rounded-hw bg-white p-1" />
        ) : (
          <div className="flex h-[76px] w-[76px] shrink-0 items-center justify-center rounded-hw border border-line bg-base text-[10px] text-faint">
            확인 중
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-1">
          <AddressRow label="화면" value={httpUrl} testId="ipad-http" onCopy={() => void copy('화면 주소', httpUrl)} />
          <AddressRow label="인터컴" value={wsUrl} testId="ipad-ws" onCopy={() => void copy('인터컴 주소', wsUrl)} />
          <p className="h-3.5 text-[10px] text-dim" data-testid="ipad-copied">
            {copied}
          </p>
        </div>
      </div>
    </section>
  );
}

function AddressRow({
  label,
  value,
  testId,
  onCopy,
}: {
  label: string;
  value: string;
  testId: string;
  onCopy: () => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="label-xs w-10 shrink-0">{label}</span>
      <code data-testid={testId} className="num min-w-0 flex-1 truncate rounded-hw border border-line bg-base px-2 py-1 text-[11px] text-ink">
        {value || '확인 중'}
      </code>
      <button type="button" data-testid={`${testId}-copy`} onClick={onCopy} className="hw-btn is-sm shrink-0">
        복사
      </button>
    </div>
  );
}
