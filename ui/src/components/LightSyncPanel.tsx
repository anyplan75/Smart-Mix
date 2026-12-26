/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 현장 화면 상단 툴바의 소리-조명 연동 단추와, [설정] 서랍입니다.
 * 단추는 화면 표시만 바꾸지 않고, 엔진의 실제 상태를 바꿉니다.
 */

import type { UiLightRule } from '../protocol.js';
import type { EngineViewState } from '../useEngineSocket.js';
import { CloseIcon, GearIcon } from './icons.js';
import { ProSlider } from './ProSlider.js';

interface LightProps {
  view: EngineViewState;
  send: (payload: unknown) => void;
}

const MUSIC_LABEL: Record<string, string> = {
  PLAYING: '연주 중',
  TALK_CALM: '멘트',
  OFF: '꺼짐',
};

/** 툴바 오른쪽: LIGHT SYNC [ON/OFF] + BPM·음악 상태 칩 + [설정] */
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
    <div className="flex items-center gap-1.5" data-testid="light-toolbar">
      <span className="label-xs">LIGHT SYNC</span>
      <button
        type="button"
        data-testid="light-sync-switch"
        aria-pressed={light.enabled}
        onClick={onToggle}
        className="hw-btn led-steel min-w-[60px]"
      >
        <span className={`led ${light.enabled ? 'is-ok' : ''}`} />
        {light.enabled ? 'ON' : 'OFF'}
      </button>
      <span data-testid="light-bpm-badge" className="chip is-steel min-w-[64px] justify-center">
        BPM {light.bpm > 0 ? Math.round(light.bpm) : '—'}
      </span>
      <span
        data-testid="light-music-state-badge"
        data-state={light.musicState}
        title={light.musicReason}
        className={`chip ${light.musicState === 'PLAYING' ? 'is-ok' : light.musicState === 'TALK_CALM' ? 'is-on' : ''}`}
      >
        {musicLabel}
      </span>
      <button type="button" data-testid="light-settings-open" onClick={onOpenSettings} className="hw-btn" title="조명 설정">
        <GearIcon />
        설정
      </button>
    </div>
  );
}

/** 오른쪽에서 나오는 서랍: 입력 장치, 킥·건반·후렴 감도, 조명 접속 상태 */
export function LightSettingsDrawer({ view, send, onClose }: LightProps & { onClose: () => void }) {
  const light = view.lightSync;
  const url = light.lightWsUrl || `ws://${window.location.hostname || '127.0.0.1'}:9102`;
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/60" data-testid="light-drawer" onClick={onClose}>
      <aside
        className="flex h-full w-full max-w-sm flex-col border-l border-line bg-panel"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="panel-head h-11">
          <span className="label-xs text-ink">LIGHT SYNC 설정</span>
          <button type="button" data-testid="light-drawer-close" className="hw-btn is-sm" onClick={onClose} aria-label="닫기">
            <CloseIcon />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
          {light.musicReason ? (
            <p className="text-[11px] text-dim" data-testid="light-music-reason">
              상태 · {light.musicReason}
            </p>
          ) : null}

          <label className="flex flex-col gap-1">
            <span className="label-xs">입력 장치</span>
            <select
              data-testid="light-device-select"
              value={light.deviceId}
              onChange={(event) => send({ type: 'UI_SET_LIGHT_DEVICE', deviceId: event.target.value })}
              className="field"
            >
              {light.devices.map((device) => (
                <option key={device.id} value={device.id}>
                  {device.id === 'mock-audio' ? '가상 오디오' : `${device.name} (${device.inputChannels}ch)`}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-col gap-2" data-testid="light-rule-list">
            <span className="label-xs">감도</span>
            {light.rules.map((rule) => (
              <LightRuleRow key={rule.id} rule={rule} send={send} />
            ))}
          </div>

          <div className="flex items-center gap-2 rounded-hw border border-line bg-base px-2.5 py-2" data-testid="light-link-status">
            <span className={`led ${light.lightConnected ? 'is-ok' : ''}`} />
            <div className="min-w-0">
              <p className="text-xs text-ink">LIGHT {light.lightConnected ? `접속 ${light.lightClientCount}` : '대기'}</p>
              <p className="num truncate text-[11px] text-dim" data-testid="light-link-url">
                {url}
              </p>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}

function LightRuleRow({ rule, send }: { rule: UiLightRule; send: (payload: unknown) => void }) {
  const level = Math.max(0, Math.min(1, rule.level));
  return (
    <article className="rounded-hw border border-line bg-card px-2.5 py-2">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">{rule.name}</p>
        <div
          className="led-meter is-horizontal w-20"
          data-testid={`light-rule-${rule.id}-led`}
          data-level={rule.level.toFixed(3)}
        >
          <div className="led-dim" />
          <div className="led-lit" style={{ clipPath: `inset(0 ${((1 - level) * 100).toFixed(1)}% 0 0)` }} />
          <div className="led-gaps" />
        </div>
        <button
          type="button"
          data-testid={`light-rule-${rule.id}-toggle`}
          aria-pressed={rule.enabled}
          onClick={() => send({ type: 'UI_SET_LIGHT_RULE', ruleId: rule.id, enabled: !rule.enabled })}
          className="hw-btn is-sm led-steel min-w-11"
        >
          {rule.enabled ? 'ON' : 'OFF'}
        </button>
      </div>
      <ProSlider
        className="mt-1"
        label="SENS"
        testId={`light-rule-${rule.id}-sensitivity`}
        value={rule.sensitivity}
        onCommit={(sensitivity) => send({ type: 'UI_SET_LIGHT_RULE', ruleId: rule.id, sensitivity })}
        min={0}
        max={1}
        step={0.05}
        resetValue={0.5}
        format={(value) => `${Math.round(value * 100)}%`}
      />
    </article>
  );
}
