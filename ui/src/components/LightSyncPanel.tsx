/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 현장 화면 상단 툴바의 소리-조명 연동 단추와, [세부 설정] 서랍입니다.
 * 단추는 화면 표시만 바꾸지 않고, 엔진의 실제 상태를 바꿉니다.
 */

import type { UiLightRule } from '../protocol.js';
import type { EngineViewState } from '../useEngineSocket.js';
import { useSliderValue } from './useSliderValue.js';

interface LightProps {
  view: EngineViewState;
  send: (payload: unknown) => void;
}

const MUSIC_LABEL: Record<string, string> = {
  PLAYING: '연주 중',
  TALK_CALM: '멘트',
  OFF: '꺼짐',
};

/** 툴바 오른쪽: [조명 연동 켜짐/꺼짐] + BPM·음악 상태 배지 + [세부 설정] */
export function LightToolbar({
  view,
  onToggle,
  onOpenSettings,
}: {
  view: EngineViewState;
  onToggle: () => void;
  onOpenSettings: () => void;
}) {
  const light = view.lightSync;
  const musicLabel = MUSIC_LABEL[light.musicState] ?? light.musicState;
  return (
    <div className="flex items-center gap-2" data-testid="light-toolbar">
      <button
        type="button"
        data-testid="light-sync-switch"
        aria-pressed={light.enabled}
        onClick={onToggle}
        className={`rounded-md px-3 text-sm font-semibold ${
          light.enabled ? 'bg-violet-400 text-black' : 'bg-[#0F1115] text-violet-200 ring-1 ring-violet-400/40'
        }`}
      >
        조명 연동 {light.enabled ? '켜짐' : '꺼짐'}
      </button>
      <span
        data-testid="light-bpm-badge"
        className="rounded-full bg-[#0F1115] px-3 py-1.5 text-xs font-semibold text-cyan-300"
      >
        BPM {light.bpm > 0 ? Math.round(light.bpm) : '—'}
      </span>
      <span
        data-testid="light-music-state-badge"
        data-state={light.musicState}
        title={light.musicReason}
        className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
          light.musicState === 'PLAYING'
            ? 'bg-emerald-500 text-black'
            : light.musicState === 'TALK_CALM'
              ? 'bg-amber-400 text-black'
              : 'bg-slate-600 text-slate-100'
        }`}
      >
        {musicLabel}
      </span>
      <button
        type="button"
        data-testid="light-settings-open"
        onClick={onOpenSettings}
        className="rounded-md bg-[#0F1115] px-3 text-sm text-slate-200 ring-1 ring-white/10"
      >
        세부 설정
      </button>
    </div>
  );
}

/** 오른쪽에서 나오는 서랍: 입력 장치, 킥·건반·후렴 감도, 조명 접속 상태 */
export function LightSettingsDrawer({ view, send, onClose }: LightProps & { onClose: () => void }) {
  const light = view.lightSync;
  const url = light.lightWsUrl || `ws://${window.location.hostname || '127.0.0.1'}:9102`;
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/50" data-testid="light-drawer" onClick={onClose}>
      <aside
        className="flex h-full w-full max-w-md flex-col gap-4 overflow-y-auto bg-[#181B22] p-5"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-violet-300">스마트 라이트 세부 설정</h2>
          <button type="button" data-testid="light-drawer-close" className="rounded-md bg-slate-700 px-3 text-sm" onClick={onClose}>
            닫기
          </button>
        </div>
        <p className="text-sm text-slate-400">
          끄면 비상 차단처럼 조명 송신이 바로 멈춥니다. 설교·영상 스타일로 바꾸면 자동으로 꺼집니다.
        </p>
        {light.musicReason ? (
          <p className="text-sm text-slate-400" data-testid="light-music-reason">
            지금 상태: {light.musicReason}
          </p>
        ) : null}

        <label className="flex flex-col gap-2 text-sm text-slate-300">
          입력 장치
          <select
            data-testid="light-device-select"
            value={light.deviceId}
            onChange={(event) => send({ type: 'UI_SET_LIGHT_DEVICE', deviceId: event.target.value })}
            className="rounded-md border border-white/10 bg-[#0F1115] px-3 text-slate-100"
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
            <LightRuleRow key={rule.id} rule={rule} send={send} />
          ))}
          {light.rules.length === 0 ? <p className="text-sm text-slate-400">감도 규칙을 불러오는 중입니다.</p> : null}
        </div>

        <div className="flex items-center gap-3 rounded-lg bg-[#0F1115] p-3" data-testid="light-link-status">
          <span className={`inline-block h-3.5 w-3.5 rounded-full ${light.lightConnected ? 'bg-emerald-400' : 'bg-slate-500'}`} />
          <div>
            <p className="text-sm text-slate-200">
              스마트 라이트 {light.lightConnected ? `접속됨 (${light.lightClientCount})` : '대기 중'}
            </p>
            <p className="text-sm text-violet-300" data-testid="light-link-url">
              {url}
            </p>
          </div>
        </div>
      </aside>
    </div>
  );
}

function LightRuleRow({ rule, send }: { rule: UiLightRule; send: (payload: unknown) => void }) {
  const slider = useSliderValue(rule.sensitivity, (sensitivity) =>
    send({ type: 'UI_SET_LIGHT_RULE', ruleId: rule.id, sensitivity }),
  );
  return (
    <article className="rounded-lg bg-[#0F1115] p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold text-slate-100">{rule.name}</p>
        <button
          type="button"
          data-testid={`light-rule-${rule.id}-toggle`}
          aria-pressed={rule.enabled}
          onClick={() => send({ type: 'UI_SET_LIGHT_RULE', ruleId: rule.id, enabled: !rule.enabled })}
          className={`rounded-md px-3 text-sm font-semibold ${
            rule.enabled ? 'bg-cyan-400 text-black' : 'bg-slate-700 text-slate-100'
          }`}
        >
          {rule.enabled ? '켜짐' : '꺼짐'}
        </button>
      </div>
      <div
        className="mt-2 h-2 overflow-hidden rounded-full bg-slate-800"
        data-testid={`light-rule-${rule.id}-led`}
        data-level={rule.level.toFixed(3)}
      >
        <div
          className="h-full rounded-full bg-emerald-400 transition-[width] duration-75"
          style={{ width: `${Math.round(Math.max(0, Math.min(1, rule.level)) * 100)}%` }}
        />
      </div>
      <label className="mt-2 flex items-center gap-3 text-sm text-slate-400">
        감도
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          data-testid={`light-rule-${rule.id}-sensitivity`}
          {...slider.inputProps}
          className="flex-1"
        />
        <span className="w-8 text-right">{Math.round(slider.shown * 100)}</span>
      </label>
    </article>
  );
}
