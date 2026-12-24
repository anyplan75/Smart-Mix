/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 콘솔 연결과 채널 역할, 화면 권한을 정하는 화면입니다.
 */

import { useEffect, useMemo, useState } from 'react';
import { LIVE_ROLE_OPTIONS, type ChannelState } from '@console-ai-hub/shared';
import { connectionLabel } from '../protocol.js';
import type { EngineViewState } from '../useEngineSocket.js';

const TARGETS = [
  { id: 'M32', name: 'M32' },
  { id: 'X32', name: 'X32' },
  { id: 'XR16', name: 'XR16' },
  { id: 'UI24R', name: 'Ui24R' },
  { id: 'UI12', name: 'Ui12' },
  { id: 'MOCK_XR16', name: '가상 XR16' },
  { id: 'MOCK_UI24R', name: '가상 Ui24R' },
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
    </div>
  );
}

function listChannels(channels: Record<string, ChannelState> | undefined): ChannelState[] {
  if (!channels) return [];
  return Object.values(channels).sort((a, b) => a.channelId.localeCompare(b.channelId));
}
