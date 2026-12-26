/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 설정 화면입니다. 탭 두 개로 나뉩니다.
 * ① 기기 및 채널 역할: 위 두 칸(콘솔 연결 / 아이패드 빠른 접속 QR), 아래 채널 역할 표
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
      <div className="flex gap-2" role="tablist">
        <SetupTabButton testId="setup-tab-main" active={safeTab === 'main'} onClick={() => onTab('main')}>
          기기 및 채널 역할
        </SetupTabButton>
        <SetupTabButton testId="setup-tab-iem" active={safeTab === 'iem'} onClick={() => onTab('iem')}>
          개인 인이어(P2) QR 관리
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
      className={`rounded-md px-4 text-sm ${active ? 'bg-cyan-400 font-semibold text-black' : 'bg-[#181B22] text-slate-200'}`}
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
        <section className="rounded-xl bg-[#181B22] p-3" data-testid="setup-connection">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-cyan-300">콘솔 연결</h2>
            <p className="text-xs text-slate-400">
              {connectionLabel(view.consoleState?.connection)}
              {view.offlinePrep || !view.connected ? ' · 오프라인 준비 모드' : ''}
            </p>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-sm">
              기종
              <select
                value={target}
                data-testid="setup-target"
                onChange={(event) => setTarget(event.target.value)}
                className="rounded-md border border-white/10 bg-[#0F1115] px-3"
              >
                {TARGETS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              IP 주소
              <input
                value={host}
                data-testid="setup-host"
                onChange={(event) => setHost(event.target.value)}
                className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3"
              />
            </label>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="setup-connect"
              onClick={() => send({ type: 'UI_CONNECT', target, host })}
              className="rounded-md bg-cyan-400 px-4 text-sm font-semibold text-black"
            >
              연결
            </button>
            <button
              type="button"
              data-testid="setup-offline"
              onClick={() => send({ type: 'UI_OFFLINE_PREP' })}
              className="rounded-md bg-amber-400 px-4 text-sm font-semibold text-black"
            >
              오프라인 준비 모드
            </button>
          </div>
        </section>
        <IpadAccessPanel httpUrl={view.ipadHttpUrl} wsUrl={view.intercomWsUrl} />
      </div>

      <section className="rounded-xl bg-[#181B22] p-3" data-testid="setup-roles">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-amber-300">채널 역할 표</h2>
            <p className="text-xs text-slate-400">이름·역할·보호 잠금을 고친 뒤 [설정 저장]을 누르세요.</p>
          </div>
          <div className="flex items-center gap-2">
            {editCount > 0 ? (
              <span className="text-sm text-amber-300" data-testid="setup-edit-count">
                저장 안 한 채널 {editCount}개
              </span>
            ) : null}
            <button
              type="button"
              data-testid="setup-save"
              onClick={() => send({ type: 'UI_SAVE_SETUP', rows })}
              className="rounded-md bg-cyan-400 px-4 text-sm font-semibold text-black"
            >
              설정 저장
            </button>
          </div>
        </div>
        <div className="mt-2 grid gap-x-4 lg:grid-cols-2">
          {[rows.slice(0, half), rows.slice(half)].map((part, index) => (
            <table key={index} className="setup-table w-full text-left text-sm">
              <thead className="text-xs text-slate-400">
                <tr>
                  <th className="w-12 px-1 py-1">채널</th>
                  <th className="px-1 py-1">이름</th>
                  <th className="px-1 py-1">역할</th>
                  <th className="w-16 px-1 py-1 text-center">보호</th>
                </tr>
              </thead>
              <tbody>
                {part.map((row) => (
                  <tr
                    key={row.channelId}
                    data-testid={`setup-row-${row.channelId}`}
                    className={`border-t border-white/5 ${edits[row.channelId] ? 'bg-amber-400/5' : ''}`}
                  >
                    <td className="px-1 py-0.5 text-xs text-slate-400">{row.channelId.replace(/^ch/, '')}</td>
                    <td className="px-1 py-0.5">
                      <input
                        value={row.name}
                        data-testid={`setup-name-${row.channelId}`}
                        onChange={(event) => updateRow(row.channelId, { name: event.target.value })}
                        className="w-full rounded-md border border-white/10 bg-[#0F1115] px-2"
                      />
                    </td>
                    <td className="px-1 py-0.5">
                      <select
                        value={row.role}
                        data-testid={`setup-role-${row.channelId}`}
                        onChange={(event) => updateRow(row.channelId, { role: event.target.value })}
                        className="w-full rounded-md border border-white/10 bg-[#0F1115] px-2"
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
    setCopied((await copyText(value)) ? `${label}를 복사했습니다` : '복사하지 못했습니다');
  };

  return (
    <section className="flex gap-3 rounded-xl bg-[#181B22] p-3" data-testid="ipad-access">
      {qr ? (
        <img src={qr} alt="아이패드 접속 QR" data-testid="ipad-qr" className="h-28 w-28 shrink-0 rounded-md bg-white p-1" />
      ) : (
        <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-md bg-[#0F1115] text-xs text-slate-500">
          주소 확인 중
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-cyan-300">아이패드 빠른 접속</h2>
          <a href={IEM_GUIDE_PATH} data-testid="ipad-open-iem-guide" className="text-xs text-cyan-300 underline">
            인이어 QR 안내 페이지
          </a>
        </div>
        <AddressRow label="화면" value={httpUrl} testId="ipad-http" onCopy={() => void copy('화면 주소', httpUrl)} />
        <AddressRow label="인터컴" value={wsUrl} testId="ipad-ws" onCopy={() => void copy('인터컴 주소', wsUrl)} />
        <p className="text-xs text-slate-400" data-testid="ipad-copied">
          {copied || '같은 와이파이에서 QR을 찍거나 주소를 여세요.'}
        </p>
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
    <div className="flex items-center gap-2">
      <span className="w-12 shrink-0 text-xs text-slate-400">{label}</span>
      <code data-testid={testId} className="min-w-0 flex-1 truncate rounded-md bg-[#0F1115] px-2 py-1.5 text-xs text-slate-100">
        {value || '확인 중'}
      </code>
      <button
        type="button"
        data-testid={`${testId}-copy`}
        onClick={onCopy}
        className="shrink-0 rounded-md bg-cyan-400 px-3 text-xs font-semibold text-black"
      >
        복사
      </button>
    </div>
  );
}
