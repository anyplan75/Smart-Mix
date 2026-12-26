/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 콘솔 연결과 채널 역할, 화면 권한을 정하는 화면입니다.
 */

import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { IEM_GUIDE_PATH, LIVE_ROLE_OPTIONS, type ChannelState } from '@console-ai-hub/shared';
import { connectionLabel, copyText } from '../protocol.js';
import type { EngineViewState } from '../useEngineSocket.js';
import { IemSetupPanel } from './IemSetupPanel.js';
import { IemPeoplePanel } from './IemPeoplePanel.js';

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
}

export function SetupView({ view, send }: SetupViewProps) {
  const [target, setTarget] = useState(view.connectionTarget);
  const [host, setHost] = useState(view.connectionHost || '127.0.0.1');
  const [rows, setRows] = useState<SetupRow[]>([]);
  const performer = view.permissionMode === 'performer';
  const [setupTab, setSetupTab] = useState<'main' | 'iem' | 'iemPeople'>('main');

  const channels = useMemo(() => listChannels(view.consoleState?.channels), [view.consoleState]);

  useEffect(() => {
    setTarget(view.connectionTarget);
    setHost(view.connectionHost || '127.0.0.1');
  }, [view.connectionTarget, view.connectionHost]);

  useEffect(() => {
    setRows(
      channels.map((channel) => ({
        channelId: channel.channelId,
        name: channel.name,
        role: channel.role === 'other' ? '' : channel.role,
        recallSafe: channel.recallSafe,
      })),
    );
  }, [channels]);

  const updateRow = (channelId: string, patch: Partial<SetupRow>) => {
    setRows((prev) => prev.map((row) => (row.channelId === channelId ? { ...row, ...patch } : row)));
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="setup-tab-main"
          onClick={() => setSetupTab('main')}
          className={`rounded-md px-3 py-2 text-sm ${setupTab === 'main' ? 'bg-cyan-400 font-semibold text-black' : 'bg-[#181B22]'}`}
        >
          기기·역할
        </button>
        <button
          type="button"
          data-testid="setup-tab-iem"
          onClick={() => setSetupTab('iem')}
          className={`rounded-md px-3 py-2 text-sm ${setupTab === 'iem' ? 'bg-cyan-400 font-semibold text-black' : 'bg-[#181B22]'}`}
        >
          개인 인이어(P2) QR 관리
        </button>
        <button
          type="button"
          data-testid="setup-tab-iem-people"
          onClick={() => setSetupTab('iemPeople')}
          className={`rounded-md px-3 py-2 text-sm ${setupTab === 'iemPeople' ? 'bg-cyan-400 font-semibold text-black' : 'bg-[#181B22]'}`}
        >
          인이어 사용자·팀
        </button>
      </div>
      {setupTab === 'iemPeople' ? (
        <IemPeoplePanel
          users={view.iemUsers}
          devices={view.iemDevices}
          teams={view.iemTeams}
          cue={view.iemCue}
          buses={view.iemBuses}
          performer={performer}
          lastSummary={view.lastSummary}
          send={send}
        />
      ) : null}
      {setupTab === 'iem' ? (
        <IemSetupPanel
          buses={view.iemBuses}
          consoleHost={view.connectionHost}
          connectedCount={view.iemConnectedCount}
          channels={channels}
          performer={performer}
          send={send}
        />
      ) : null}
      {setupTab === 'main' ? (
        <>
      <IpadAccessPanel httpUrl={view.ipadHttpUrl} wsUrl={view.intercomWsUrl} />
      <section className="rounded-xl bg-[#181B22] p-4">
        <h2 className="text-lg font-semibold text-cyan-300">콘솔 연결</h2>
        <p className="mt-2 text-sm text-slate-300">
          연결 상태: {connectionLabel(view.consoleState?.connection)}
          {view.offlinePrep ? ' · 오프라인 준비 모드' : ''}
        </p>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">
            기종
            <select
              value={target}
              disabled={performer}
              data-testid="setup-target"
              onChange={(event) => setTarget(event.target.value)}
              className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3"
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
              disabled={performer}
              onChange={(event) => setHost(event.target.value)}
              className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3"
            />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={performer}
            data-testid="setup-connect"
            onClick={() => send({ type: 'UI_CONNECT', target, host })}
            className="rounded-md bg-cyan-400 px-4 text-sm font-semibold text-black"
          >
            연결
          </button>
          <button
            type="button"
            disabled={performer}
            onClick={() => send({ type: 'UI_OFFLINE_PREP' })}
            className="rounded-md bg-amber-400 px-4 text-sm font-semibold text-black"
          >
            오프라인 준비 모드
          </button>
        </div>
      </section>

      <section className="rounded-xl bg-[#181B22] p-4">
        <h2 className="text-lg font-semibold text-amber-300">채널 역할 표</h2>
        <p className="mt-1 text-sm text-slate-400">이름, 역할, 보호 잠금을 고친 뒤 저장하세요.</p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-slate-400">
              <tr>
                <th className="px-2 py-2">채널</th>
                <th className="px-2 py-2">이름</th>
                <th className="px-2 py-2">역할 표찰</th>
                <th className="px-2 py-2">보호 잠금</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.channelId} className="border-t border-white/10">
                  <td className="px-2 py-2">{row.channelId}</td>
                  <td className="px-2 py-2">
                    <input
                      value={row.name}
                      disabled={performer}
                      onChange={(event) => updateRow(row.channelId, { name: event.target.value })}
                      className="min-h-11 w-full rounded-md border border-white/10 bg-[#0F1115] px-2"
                    />
                  </td>
                  <td className="px-2 py-2">
                    <select
                      value={row.role}
                      disabled={performer}
                      onChange={(event) => updateRow(row.channelId, { role: event.target.value })}
                      className="min-h-11 w-full rounded-md border border-white/10 bg-[#0F1115] px-2"
                    >
                      {LIVE_ROLE_OPTIONS.map((role) => (
                        <option key={role || 'none'} value={role}>
                          {role || '없음'}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-2 py-2">
                    <label className="flex min-h-11 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={row.recallSafe}
                        disabled={performer}
                        onChange={(event) => updateRow(row.channelId, { recallSafe: event.target.checked })}
                        className="h-5 w-5"
                      />
                      잠금
                    </label>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button
          type="button"
          disabled={performer}
          onClick={() => send({ type: 'UI_SAVE_SETUP', rows })}
          className="mt-3 rounded-md bg-cyan-400 px-4 text-sm font-semibold text-black"
        >
          설정 저장
        </button>
      </section>

      <section className="rounded-xl bg-[#181B22] p-4">
        <h2 className="text-lg font-semibold text-red-300">화면 권한</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => send({ type: 'UI_SET_PERMISSION', mode: 'director' })}
            className={`rounded-md px-4 text-sm font-semibold ${
              view.permissionMode === 'director' ? 'bg-cyan-400 text-black' : 'bg-[#0F1115] text-slate-200'
            }`}
          >
            감독용 (전체 제어)
          </button>
          <button
            type="button"
            onClick={() => send({ type: 'UI_SET_PERMISSION', mode: 'performer' })}
            className={`rounded-md px-4 text-sm font-semibold ${
              view.permissionMode === 'performer' ? 'bg-amber-400 text-black' : 'bg-[#0F1115] text-slate-200'
            }`}
          >
            연주자용 (지정된 본인 모니터 출력만 조절)
          </button>
        </div>
      </section>
        </>
      ) : null}
    </div>
  );
}

function listChannels(channels: Record<string, ChannelState> | undefined): ChannelState[] {
  if (!channels) return [];
  return Object.values(channels).sort((a, b) => a.channelId.localeCompare(b.channelId));
}

/** 아이패드가 스캔하거나 복사할 현장 주소를 보여 줍니다 */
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
      width: 220,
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
    setCopied((await copyText(value)) ? label : '복사하지 못했습니다');
  };

  return (
    <section className="rounded-xl bg-[#181B22] p-4" data-testid="ipad-access">
      <h2 className="text-lg font-semibold text-cyan-300">아이패드 빠른 접속</h2>
      <p className="mt-1 text-sm text-slate-400">
        같은 와이파이에서 아래 주소를 열거나 QR을 찍으세요. 사파리에서 홈 화면에 추가하면 전체 화면으로 쓸 수 있습니다.
      </p>
      <div className="mt-3 flex flex-col gap-4 md:flex-row md:items-start">
        {qr ? (
          <img src={qr} alt="아이패드 접속 QR" data-testid="ipad-qr" className="h-44 w-44 rounded-md bg-white p-2" />
        ) : (
          <p className="text-sm text-slate-400">주소를 아직 받지 못했습니다.</p>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <AddressRow
            label="화면 주소"
            value={httpUrl}
            testId="ipad-http"
            onCopy={() => void copy('화면 주소', httpUrl)}
          />
          <AddressRow
            label="인터컴 주소"
            value={wsUrl}
            testId="ipad-ws"
            onCopy={() => void copy('인터컴 주소', wsUrl)}
          />
          {copied ? <p className="text-sm text-cyan-300">{copied}를 복사했습니다.</p> : null}
          <a
            href={IEM_GUIDE_PATH}
            data-testid="ipad-open-iem-guide"
            className="flex min-h-11 w-fit items-center rounded-md bg-[#0F1115] px-3 text-sm text-cyan-300"
          >
            개인 인이어(P2) QR 안내 페이지 열기
          </a>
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
    <div>
      <p className="text-sm text-slate-400">{label}</p>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <code data-testid={testId} className="rounded-md bg-[#0F1115] px-3 py-2 text-sm text-slate-100">
          {value || '확인 중'}
        </code>
        <button
          type="button"
          data-testid={`${testId}-copy`}
          onClick={onCopy}
          className="rounded-md bg-cyan-400 px-3 py-2 text-sm font-semibold text-black"
        >
          복사
        </button>
      </div>
    </div>
  );
}
