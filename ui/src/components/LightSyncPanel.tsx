/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 현장 화면에서 소리-조명 연동을 켜고 끄는 패널입니다.
 * 단추는 화면 표시만 바꾸지 않고, 엔진의 실제 상태를 바꿉니다.
 */

import { useState } from 'react';
import type { EngineViewState } from '../useEngineSocket.js';

interface LightSyncPanelProps {
  view: EngineViewState;
  send: (payload: unknown) => void;
}

const MUSIC_LABEL: Record<string, string> = {
  PLAYING: '연주 중',
  TALK_CALM: '멘트',
  OFF: '꺼짐',
};

export function LightSyncPanel({ view, send }: LightSyncPanelProps) {
  const [open, setOpen] = useState(true);
  const performer = view.permissionMode === 'performer';
  const light = view.lightSync;
  const url = light.lightWsUrl || `ws://${window.location.hostname || '127.0.0.1'}:9102`;
  const musicLabel = MUSIC_LABEL[light.musicState] ?? light.musicState;

  return (
    <section className="rounded-xl bg-[#181B22] p-4" data-testid="light-panel">
      <button
        type="button"
        data-testid="light-panel-toggle"
        className="flex min-h-11 w-full items-center justify-between rounded-md bg-[#0F1115] px-4 text-left text-lg font-semibold text-violet-300"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>스마트 라이트 연동</span>
        <span className="text-sm text-slate-400">{open ? '접기' : '펼치기'}</span>
      </button>
      {open ? (
        <div className="mt-4 flex flex-col gap-4">
          <button
            type="button"
            disabled={performer}
            data-testid="light-sync-switch"
            aria-pressed={light.enabled}
            onClick={() => send({ type: 'UI_SET_LIGHT_SYNC', enabled: !light.enabled })}
            className={`min-h-11 rounded-lg px-4 text-base font-semibold ${
              light.enabled ? 'bg-violet-400 text-black' : 'bg-red-500 text-white'
            }`}
          >
            오디오-조명 연동 {light.enabled ? '켜짐' : '꺼짐'}
          </button>
          <p className="text-sm text-slate-400">
            끄면 비상 차단처럼 조명 송신이 바로 멈춥니다. 설교·영상 스타일에서는 켜도 나가지 않습니다.
          </p>

          <div className="flex flex-wrap gap-2" data-testid="light-status-badges">
            <span
              data-testid="light-bpm-badge"
              className="rounded-full bg-[#0F1115] px-3 py-2 text-sm font-semibold text-cyan-300"
            >
              BPM {light.bpm > 0 ? Math.round(light.bpm) : '—'}
            </span>
            <span
              data-testid="light-music-state-badge"
              data-state={light.musicState}
              className={`rounded-full px-3 py-2 text-sm font-semibold ${
                light.musicState === 'PLAYING'
                  ? 'bg-emerald-500 text-black'
                  : light.musicState === 'TALK_CALM'
                    ? 'bg-amber-400 text-black'
                    : 'bg-slate-600 text-slate-100'
              }`}
            >
              {musicLabel}
            </span>
          </div>
          {light.musicReason ? (
            <p className="text-sm text-slate-400" data-testid="light-music-reason">
              {light.musicReason}
            </p>
          ) : null}

          <label className="flex flex-col gap-2 text-sm text-slate-300">
            입력 장치
            <select
              data-testid="light-device-select"
              disabled={performer}
              value={light.deviceId}
              onChange={(event) => send({ type: 'UI_SET_LIGHT_DEVICE', deviceId: event.target.value })}
              className="min-h-11 rounded-md border border-white/10 bg-[#0F1115] px-3 text-slate-100"
            >
              {light.devices.map((device) => (
                <option key={device.id} value={device.id}>
                  {device.id === 'mock-audio' ? '가상 오디오 테스트' : `${device.name} (${device.inputChannels}채널)`}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-col gap-3" data-testid="light-rule-list">
            {light.rules.map((rule) => (
              <article key={rule.id} className="rounded-lg bg-[#0F1115] p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-slate-100">{rule.name}</p>
                  <button
                    type="button"
                    disabled={performer}
                    data-testid={`light-rule-${rule.id}-toggle`}
                    aria-pressed={rule.enabled}
                    onClick={() =>
                      send({ type: 'UI_SET_LIGHT_RULE', ruleId: rule.id, enabled: !rule.enabled })
                    }
                    className={`min-h-11 rounded-md px-3 text-sm font-semibold ${
                      rule.enabled ? 'bg-cyan-400 text-black' : 'bg-slate-700 text-slate-100'
                    }`}
                  >
                    {rule.enabled ? '켜짐' : '꺼짐'}
                  </button>
                </div>
                <div
                  className="mt-2 h-3 overflow-hidden rounded-full bg-slate-800"
                  data-testid={`light-rule-${rule.id}-led`}
                  data-level={rule.level.toFixed(3)}
                  title={`반응 ${Math.round(rule.level * 100)}%`}
                >
                  <div
                    className="h-full rounded-full bg-emerald-400 transition-[width] duration-75"
                    style={{ width: `${Math.round(Math.max(0, Math.min(1, rule.level)) * 100)}%` }}
                  />
                </div>
                <label className="mt-2 flex min-h-11 items-center gap-3 text-sm text-slate-400">
                  감도
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    disabled={performer}
                    data-testid={`light-rule-${rule.id}-sensitivity`}
                    value={rule.sensitivity}
                    onChange={(event) =>
                      send({
                        type: 'UI_SET_LIGHT_RULE',
                        ruleId: rule.id,
                        sensitivity: Number(event.target.value),
                      })
                    }
                    className="flex-1"
                  />
                  <span>{Math.round(rule.sensitivity * 100)}</span>
                </label>
              </article>
            ))}
          </div>

          <div className="flex items-center gap-3 rounded-lg bg-[#0F1115] p-3" data-testid="light-link-status">
            <span
              className={`inline-block h-3.5 w-3.5 rounded-full ${
                light.lightConnected ? 'bg-emerald-400' : 'bg-slate-500'
              }`}
            />
            <div>
              <p className="text-sm text-slate-200">
                스마트 라이트 {light.lightConnected ? `접속됨 (${light.lightClientCount})` : '대기 중'}
              </p>
              <p className="text-sm text-violet-300" data-testid="light-link-url">
                {url}
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
