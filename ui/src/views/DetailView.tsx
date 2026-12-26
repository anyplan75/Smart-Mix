/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 전문가 세부 제어 화면입니다.
 * 연결된 콘솔의 채널 수·EQ 밴드 수·버스 수·AFS2 유무에 맞춰
 * 화면이 자동으로 바뀝니다.
 */

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ChannelState, ConsoleState, EqBandState } from '@console-ai-hub/shared';
import type { EngineViewState } from '../useEngineSocket.js';
import { useSliderValue } from '../components/useSliderValue.js';

type DetailKind =
  | { kind: 'eq'; band: number; field: 'frequencyHz' | 'gainDb' | 'q' | 'enabled' }
  | { kind: 'comp'; field: 'enabled' | 'thresholdDb' | 'ratio' }
  | { kind: 'gate'; field: 'enabled' | 'thresholdDb' | 'rangeDb' }
  | { kind: 'send'; busIndex: number; field: 'levelDb' | 'muted' };

type PanelTab = 'input' | 'eq' | 'dynamics' | 'sends';

const BANK_SIZE = 8;
const FADER_MIN = -60;
const FADER_MAX = 10;
const EQ_MIN_HZ = 20;
const EQ_MAX_HZ = 20000;
const EQ_MIN_DB = -15;
const EQ_MAX_DB = 15;
const EQ_MIN_Q = 0.3;
const EQ_MAX_Q = 10;

export interface DetailUiState {
  selectedId: string;
  bankIndex: number;
  panelTab: PanelTab;
}

export const DEFAULT_DETAIL_UI: DetailUiState = { selectedId: 'ch01', bankIndex: 0, panelTab: 'input' };

interface DetailViewProps {
  view: EngineViewState;
  send: (payload: unknown) => void;
  /** 고른 하위 탭·채널·뱅크는 App이 들고 있어서, 실시간 갱신이나 탭 이동 뒤에도 그대로 남습니다 */
  ui: DetailUiState;
  onUi: (patch: Partial<DetailUiState>) => void;
}

const PANEL_TABS: Array<{ id: PanelTab; label: string }> = [
  { id: 'input', label: '입력/필터' },
  { id: 'eq', label: '음색 보정(EQ)' },
  { id: 'dynamics', label: '다이나믹스' },
  { id: 'sends', label: '보조 출력(Sends)' },
];

export function DetailView({ view, send, ui, onUi }: DetailViewProps) {
  const state = view.consoleState;
  const channels = useMemo(() => listChannels(state), [state]);

  const channelCount = state?.capabilities.channelCount ?? 0;
  const bankCount = Math.max(1, Math.ceil(channelCount / BANK_SIZE));
  const safeBank = Math.min(ui.bankIndex, bankCount - 1);
  const bankStart = safeBank * BANK_SIZE;
  const bankChannels = channels.slice(bankStart, bankStart + BANK_SIZE);
  const selected = channels.find((item) => item.channelId === ui.selectedId) ?? channels[0] ?? null;
  const showAfs2 = Boolean(state?.capabilities.hasFeedbackSuppressor);

  if (!state) {
    return (
      <section className="rounded-xl bg-[#181B22] p-4" data-testid="detail-view">
        <h2 className="text-lg font-semibold text-amber-300">전문가 세부</h2>
        <p className="mt-2 text-sm text-slate-300">콘솔 상태를 기다리는 중입니다.</p>
      </section>
    );
  }

  return (
    <div className="detail-view flex h-full min-h-0 flex-col gap-2" data-testid="detail-view">
      <section
        className="flex min-h-0 shrink-0 basis-[45%] flex-col rounded-xl bg-[#181B22] p-3"
        data-testid="detail-selected-panel"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-cyan-300" data-testid="detail-selected-name">
              선택된 채널: {selected ? `${selected.name} (${selected.channelId})` : '없음'}
              {selected ? (
                <span className="ml-2 text-sm font-normal text-slate-400">
                  페이더 {selected.faderDb.toFixed(1)} dB{selected.mute ? ' · 음소거 중' : ''}
                </span>
              ) : null}
            </h2>
            <p className="text-xs text-slate-500" data-testid="detail-device-summary">
              채널 {channelCount}개 · EQ {state.capabilities.eqBandCount}밴드 · 보조 출력 {state.capabilities.busCount}개
              {showAfs2 ? ' · 자동 되울림 억제 있음' : ' · 자동 되울림 억제 없음'}
            </p>
          </div>
          {showAfs2 ? (
            <button
              type="button"
              data-testid="afs2-toggle"
              title="마이크에서 나는 하울링(삐 소리)을 자동으로 줄입니다"
              onClick={() => send({ type: 'UI_SET_AFS2', enabled: !view.afs2Enabled })}
              className={`rounded-md px-3 text-sm font-semibold ${
                view.afs2Enabled ? 'bg-emerald-400 text-black' : 'bg-[#0F1115] text-slate-100'
              }`}
            >
              {view.afs2Enabled ? 'AFS2 켜짐' : 'AFS2 꺼짐'}
            </button>
          ) : null}
        </div>
        <div className="mt-2 flex flex-wrap gap-2" role="tablist">
          {PANEL_TABS.map((item) => (
            <TabChip
              key={item.id}
              testId={`detail-tab-${item.id}`}
              active={ui.panelTab === item.id}
              onClick={() => onUi({ panelTab: item.id })}
            >
              {item.label}
            </TabChip>
          ))}
        </div>
        <div className="mt-2 min-h-0 flex-1 overflow-y-auto pr-1" data-testid="detail-panel-body">
          {selected && ui.panelTab === 'input' ? <InputPanel key={selected.channelId} channel={selected} send={send} /> : null}
          {selected && ui.panelTab === 'eq' ? <EqPanel key={selected.channelId} channel={selected} send={send} /> : null}
          {selected && ui.panelTab === 'dynamics' ? <DynamicsPanel key={selected.channelId} channel={selected} send={send} /> : null}
          {selected && ui.panelTab === 'sends' ? <SendsPanel key={selected.channelId} channel={selected} send={send} /> : null}
        </div>
      </section>

      <section className="flex min-h-0 flex-1 flex-col rounded-xl bg-[#181B22] p-3" data-testid="mixer-bank">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-amber-300">전체 채널 믹서</h2>
          <div className="flex flex-wrap gap-2">
            {Array.from({ length: bankCount }, (_, index) => {
              const from = index * BANK_SIZE + 1;
              const to = Math.min(channelCount, from + BANK_SIZE - 1);
              return (
                <button
                  key={from}
                  type="button"
                  data-testid={`bank-${from}-${to}`}
                  onClick={() => onUi({ bankIndex: index })}
                  className={`rounded-md px-3 text-sm ${
                    safeBank === index ? 'bg-cyan-400 text-black' : 'bg-[#0F1115] text-slate-200'
                  }`}
                >
                  Ch {from}-{to}
                </button>
              );
            })}
          </div>
        </div>
        <div className="mixer-strips mt-2 min-h-0 flex-1">
          {bankChannels.map((channel) => (
            <MixerStrip
              key={channel.channelId}
              channel={channel}
              meter={view.meters[channel.channelId] ?? -90}
              selected={selected?.channelId === channel.channelId}
              onSelect={() => onUi({ selectedId: channel.channelId })}
              onFader={(value) =>
                send({
                  type: 'UI_SET_PARAM',
                  channelId: channel.channelId,
                  param: 'faderDb',
                  value,
                })
              }
              onMute={() =>
                send({
                  type: 'UI_SET_PARAM',
                  channelId: channel.channelId,
                  param: 'mute',
                  value: !channel.mute,
                })
              }
            />
          ))}
        </div>
      </section>
    </div>
  );
}

function InputPanel({
  channel,
  send,
}: {
  channel: ChannelState;
  send: (payload: unknown) => void;
}) {
  return (
    <div className="grid gap-4 md:grid-cols-2" data-testid="panel-input">
      <ValueSlider
        label="입력 증폭(Gain)"
        testId="detail-gain"
        min={-12}
        max={60}
        step={0.5}
        value={channel.gainDb}
        unit="dB"
        onCommit={(value) =>
          send({ type: 'UI_SET_PARAM', channelId: channel.channelId, param: 'gainDb', value })
        }
      />
      <ValueSlider
        label="저역 차단 필터(HPF)"
        testId="detail-hpf"
        min={20}
        max={400}
        step={1}
        value={channel.hpfHz}
        unit="Hz"
        onCommit={(value) =>
          send({ type: 'UI_SET_PARAM', channelId: channel.channelId, param: 'hpfHz', value })
        }
      />
    </div>
  );
}

function EqPanel({
  channel,
  send,
}: {
  channel: ChannelState;
  send: (payload: unknown) => void;
}) {
  const [localEq, setLocalEq] = useState<EqBandState[] | null>(null);
  const bands = localEq ?? channel.eq;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragBand = useRef<number | null>(null);
  useEffect(() => {
    if (dragBand.current === null) setLocalEq(null);
  }, [channel.eq]);
  const [size, setSize] = useState({ width: 800, height: 280 });
  const plot = plotArea(size);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const update = () => {
      const rect = svg.getBoundingClientRect();
      setSize({
        width: Math.max(320, Math.round(rect.width)),
        height: Math.max(240, Math.round(rect.height)),
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);

  const commitBand = (bandIndex: number, next: EqBandState) => {
    sendDetail(send, channel.channelId, { kind: 'eq', band: bandIndex, field: 'frequencyHz' }, next.frequencyHz);
    sendDetail(send, channel.channelId, { kind: 'eq', band: bandIndex, field: 'gainDb' }, next.gainDb);
    sendDetail(send, channel.channelId, { kind: 'eq', band: bandIndex, field: 'q' }, next.q);
  };

  const pointerInPlot = (event: ReactPointerEvent<SVGSVGElement> | React.WheelEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  };

  const onPointer = (event: ReactPointerEvent<SVGSVGElement>) => {
    const point = pointerInPlot(event);
    if (!point) return;
    if (event.type === 'pointerdown') {
      dragBand.current = nearestBand(bands, point.x, point.y, plot);
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (dragBand.current === null) return;
    const nextBands = bands.map((band, index) =>
      index === dragBand.current
        ? {
            ...band,
            frequencyHz: clamp(xToHz(point.x, plot), EQ_MIN_HZ, EQ_MAX_HZ),
            gainDb: clamp(yToDb(point.y, plot), EQ_MIN_DB, EQ_MAX_DB),
          }
        : band,
    );
    setLocalEq(nextBands);
    if (event.type === 'pointerup' || event.type === 'pointercancel') {
      const index = dragBand.current;
      dragBand.current = null;
      const changed = nextBands[index];
      if (changed) commitBand(index, changed);
      window.setTimeout(() => setLocalEq(null), 1500);
    }
  };

  const onWheel = (event: React.WheelEvent<SVGSVGElement>) => {
    event.preventDefault();
    const point = pointerInPlot(event);
    if (!point) return;
    const index = nearestBand(bands, point.x, point.y, plot);
    const current = bands[index];
    if (!current) return;
    const nextQ = clamp(current.q + (event.deltaY > 0 ? -0.2 : 0.2), EQ_MIN_Q, EQ_MAX_Q);
    sendDetail(send, channel.channelId, { kind: 'eq', band: index, field: 'q' }, nextQ);
  };

  const freqTicks = [20, 100, 1000, 10000, 20000];
  const gainTicks = [15, 0, -15];

  return (
    <div data-testid="panel-eq">
      <p className="text-sm text-slate-400">
        점을 좌우로 끌면 주파수, 위아래로 끌면 증폭이 바뀝니다. 폭(Q)은 휠이나 아래 막대로 바꿉니다.
      </p>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${size.width} ${size.height}`}
        className="eq-graph touch-lock mt-3 w-full rounded-lg bg-[#0F1115]"
        data-testid="eq-graph"
        onPointerDown={onPointer}
        onPointerMove={(event) => {
          if (dragBand.current === null) return;
          onPointer(event);
        }}
        onPointerUp={onPointer}
        onPointerCancel={onPointer}
        onWheel={onWheel}
      >
        {gainTicks.map((db) => {
          const y = dbToY(db, plot);
          return (
            <g key={`g-${db}`}>
              <line x1={plot.left} y1={y} x2={plot.left + plot.width} y2={y} stroke="#334155" strokeWidth="1" />
              <text x={plot.left - 8} y={y + 4} textAnchor="end" fill="#94a3b8" fontSize="12">
                {db > 0 ? `+${db}` : db} dB
              </text>
            </g>
          );
        })}
        {freqTicks.map((hz) => {
          const x = hzToX(hz, plot);
          return (
            <g key={`f-${hz}`}>
              <line x1={x} y1={plot.top} x2={x} y2={plot.top + plot.height} stroke="#1e293b" strokeWidth="1" />
              <text x={x} y={plot.top + plot.height + 20} textAnchor="middle" fill="#94a3b8" fontSize="12">
                {hz >= 1000 ? `${hz / 1000}k` : hz}
              </text>
            </g>
          );
        })}
        <text x={8} y={14} fill="#64748b" fontSize="12">
          증폭
        </text>
        <text x={size.width - 8} y={size.height - 6} textAnchor="end" fill="#64748b" fontSize="12">
          주파수
        </text>
        <path d={eqCurvePath(bands, plot)} fill="none" stroke="#22d3ee" strokeWidth="3" />
        {bands.map((band, index) => {
          const cx = hzToX(band.frequencyHz, plot);
          const cy = dbToY(band.gainDb, plot);
          return (
            <g key={index}>
              <circle cx={cx} cy={cy} r="22" fill="transparent" />
              <circle
                cx={cx}
                cy={cy}
                r="11"
                fill={band.enabled ? '#fbbf24' : '#64748b'}
                stroke="#0f1115"
                strokeWidth="2"
              />
              <text x={cx} y={cy - 16} textAnchor="middle" fill="#fde68a" fontSize="12">
                {index + 1}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="mt-3 grid gap-3">
        {bands.map((band, index) => (
          <div key={index} className="grid gap-2 rounded-lg bg-[#0F1115] p-3 md:grid-cols-3">
            <p className="text-sm text-slate-300">
              밴드 {index + 1}: {Math.round(band.frequencyHz)} Hz · {band.gainDb.toFixed(1)} dB · Q{' '}
              {band.q.toFixed(1)}
            </p>
            <ValueSlider
              label="폭(Q)"
              min={EQ_MIN_Q}
              max={EQ_MAX_Q}
              step={0.1}
              value={band.q}
              unit=""
              onCommit={(value) =>
                sendDetail(send, channel.channelId, { kind: 'eq', band: index, field: 'q' }, value)
              }
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function DynamicsPanel({
  channel,
  send,
}: {
  channel: ChannelState;
  send: (payload: unknown) => void;
}) {
  const gate = channel.gate ?? { enabled: false, thresholdDb: -40, rangeDb: 20 };
  return (
    <div className="grid gap-4 md:grid-cols-2" data-testid="panel-dynamics">
      <div className="rounded-lg bg-[#0F1115] p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold text-cyan-300">압축기(컴프레서)</h3>
          <button
            type="button"
            data-testid="comp-toggle"
            onClick={() =>
              sendDetail(send, channel.channelId, { kind: 'comp', field: 'enabled' }, !channel.compressor.enabled)
            }
            className={`min-h-11 rounded-md px-3 text-sm ${
              channel.compressor.enabled ? 'bg-emerald-400 text-black' : 'bg-slate-700 text-slate-100'
            }`}
          >
            {channel.compressor.enabled ? '켜짐' : '꺼짐'}
          </button>
        </div>
        <ValueSlider
          label="기준점"
          testId="comp-threshold"
          min={-60}
          max={0}
          step={0.5}
          value={channel.compressor.thresholdDb}
          unit="dB"
          onCommit={(value) =>
            sendDetail(send, channel.channelId, { kind: 'comp', field: 'thresholdDb' }, value)
          }
        />
        <ValueSlider
          label="비율"
          testId="comp-ratio"
          min={1}
          max={20}
          step={0.1}
          value={channel.compressor.ratio}
          unit=":1"
          onCommit={(value) =>
            sendDetail(send, channel.channelId, { kind: 'comp', field: 'ratio' }, value)
          }
        />
      </div>
      <div className="rounded-lg bg-[#0F1115] p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold text-amber-300">게이트</h3>
          <button
            type="button"
            data-testid="gate-toggle"
            onClick={() =>
              sendDetail(send, channel.channelId, { kind: 'gate', field: 'enabled' }, !gate.enabled)
            }
            className={`min-h-11 rounded-md px-3 text-sm ${
              gate.enabled ? 'bg-emerald-400 text-black' : 'bg-slate-700 text-slate-100'
            }`}
          >
            {gate.enabled ? '켜짐' : '꺼짐'}
          </button>
        </div>
        <ValueSlider
          label="기준점"
          testId="gate-threshold"
          min={-80}
          max={0}
          step={0.5}
          value={gate.thresholdDb}
          unit="dB"
          onCommit={(value) =>
            sendDetail(send, channel.channelId, { kind: 'gate', field: 'thresholdDb' }, value)
          }
        />
        <ValueSlider
          label="줄이는 양"
          testId="gate-range"
          min={0}
          max={60}
          step={0.5}
          value={gate.rangeDb}
          unit="dB"
          onCommit={(value) =>
            sendDetail(send, channel.channelId, { kind: 'gate', field: 'rangeDb' }, value)
          }
        />
      </div>
    </div>
  );
}

function SendsPanel({
  channel,
  send,
}: {
  channel: ChannelState;
  send: (payload: unknown) => void;
}) {
  return (
    <div className="grid gap-3 md:grid-cols-2" data-testid="panel-sends">
      {channel.sends.map((item) => {
        const isFx = item.busIndex >= Math.max(0, channel.sends.length - 2);
        const name = isFx ? `이펙터(FX) ${item.busIndex + 1}` : `모니터(Aux) ${item.busIndex + 1}`;
        return (
          <ValueSlider
            key={item.busIndex}
            label={name}
            testId={`send-${item.busIndex}`}
            min={-90}
            max={10}
            step={0.5}
            value={item.levelDb}
            unit="dB"
            onCommit={(value) =>
              sendDetail(send, channel.channelId, { kind: 'send', busIndex: item.busIndex, field: 'levelDb' }, value)
            }
          />
        );
      })}
      {channel.sends.length === 0 ? (
        <p className="text-sm text-slate-400">이 기기에는 보조 출력이 없습니다.</p>
      ) : null}
    </div>
  );
}

function MixerStrip({
  channel,
  meter,
  selected,
  onSelect,
  onFader,
  onMute,
}: {
  channel: ChannelState;
  meter: number;
  selected: boolean;
  onSelect: () => void;
  onFader: (value: number) => void;
  onMute: () => void;
}) {
  const slider = useSliderValue(channel.faderDb, onFader);
  const meterHeight = Math.max(4, Math.min(100, ((meter + 60) / 70) * 100));

  return (
    <article
      data-testid={`strip-${channel.channelId}`}
      className={`flex min-h-0 min-w-0 flex-col items-center rounded-lg bg-[#0F1115] p-1.5 ${
        selected ? 'border-2 border-cyan-400' : 'border border-white/10'
      }`}
    >
      <p className="w-full truncate text-center text-xs font-semibold text-cyan-300">{channel.name}</p>
      <div className="mt-1 flex min-h-0 flex-1 items-stretch gap-1">
        <div className="relative w-3 overflow-hidden rounded bg-slate-800" data-testid={`meter-${channel.channelId}`}>
          <div
            className="absolute bottom-0 w-full bg-emerald-400"
            style={{ height: `${meterHeight}%` }}
          />
        </div>
        <input
          className="fader fader-fill touch-lock"
          data-testid={`detail-fader-${channel.channelId}`}
          type="range"
          min={FADER_MIN}
          max={FADER_MAX}
          step={0.5}
          {...slider.inputProps}
        />
      </div>
      <p className="mt-1 text-xs" data-testid={`detail-fader-db-${channel.channelId}`}>
        {slider.shown.toFixed(1)} dB
      </p>
      <button
        type="button"
        data-testid={`detail-mute-${channel.channelId}`}
        onClick={onMute}
        className={`mt-1 w-full rounded-md text-xs font-semibold ${
          channel.mute ? 'bg-red-500 text-white' : 'bg-slate-700 text-slate-100'
        }`}
      >
        {channel.mute ? '음소거 중' : 'MUTE'}
      </button>
      <button
        type="button"
        data-testid={`detail-sel-${channel.channelId}`}
        onClick={onSelect}
        className={`mt-1 w-full rounded-md text-xs font-semibold ${
          selected ? 'bg-cyan-400 text-black' : 'bg-slate-700 text-slate-100'
        }`}
      >
        SEL
      </button>
    </article>
  );
}

function ValueSlider({
  label,
  testId,
  min,
  max,
  step,
  value,
  unit,
  onCommit,
}: {
  label: string;
  testId?: string;
  min: number;
  max: number;
  step: number;
  value: number;
  unit: string;
  onCommit: (value: number) => void;
}) {
  const slider = useSliderValue(value, onCommit);
  const shown = slider.shown;
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span>
        {label}: {shown.toFixed(step < 1 ? 1 : 0)}
        {unit ? ` ${unit}` : ''}
      </span>
      <input
        className="touch-lock w-full"
        data-testid={testId}
        type="range"
        min={min}
        max={max}
        step={step}
        {...slider.inputProps}
      />
    </label>
  );
}

function TabChip({
  active,
  onClick,
  children,
  testId,
}: {
  active: boolean;
  onClick: () => void;
  children: string;
  testId: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      data-testid={testId}
      onClick={onClick}
      className={`rounded-md px-3 text-sm ${
        active ? 'bg-cyan-400 text-black' : 'bg-[#0F1115] text-slate-200'
      }`}
    >
      {children}
    </button>
  );
}

function sendDetail(
  send: (payload: unknown) => void,
  channelId: string,
  detail: DetailKind,
  value: number | boolean,
): void {
  send({ type: 'UI_SET_DETAIL', channelId, detail, value });
}

function listChannels(state: ConsoleState | null): ChannelState[] {
  if (!state) return [];
  return Object.values(state.channels)
    .sort((a, b) => a.channelId.localeCompare(b.channelId))
    .slice(0, state.capabilities.channelCount);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

interface EqPlotArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

function plotArea(size: { width: number; height: number }): EqPlotArea {
  const left = 52;
  const top = 22;
  const right = 18;
  const bottom = 34;
  return {
    left,
    top,
    width: Math.max(40, size.width - left - right),
    height: Math.max(40, size.height - top - bottom),
  };
}

function hzToX(hz: number, plot: EqPlotArea): number {
  const min = Math.log10(EQ_MIN_HZ);
  const max = Math.log10(EQ_MAX_HZ);
  const ratio = (Math.log10(clamp(hz, EQ_MIN_HZ, EQ_MAX_HZ)) - min) / (max - min);
  return plot.left + ratio * plot.width;
}

function xToHz(x: number, plot: EqPlotArea): number {
  const min = Math.log10(EQ_MIN_HZ);
  const max = Math.log10(EQ_MAX_HZ);
  const ratio = clamp((x - plot.left) / plot.width, 0, 1);
  return 10 ** (min + ratio * (max - min));
}

function dbToY(db: number, plot: EqPlotArea): number {
  const ratio = (EQ_MAX_DB - clamp(db, EQ_MIN_DB, EQ_MAX_DB)) / (EQ_MAX_DB - EQ_MIN_DB);
  return plot.top + ratio * plot.height;
}

function yToDb(y: number, plot: EqPlotArea): number {
  const ratio = clamp((y - plot.top) / plot.height, 0, 1);
  return EQ_MAX_DB - ratio * (EQ_MAX_DB - EQ_MIN_DB);
}

function nearestBand(bands: EqBandState[], x: number, y: number, plot: EqPlotArea): number {
  let best = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  bands.forEach((band, index) => {
    const dx = hzToX(band.frequencyHz, plot) - x;
    const dy = dbToY(band.gainDb, plot) - y;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = index;
    }
  });
  return best;
}

/** 각 밴드의 종 모양을 더해 대략적인 주파수 응답 곡선을 그립니다 */
function eqCurvePath(bands: EqBandState[], plot: EqPlotArea): string {
  const points: string[] = [];
  const steps = Math.max(40, Math.round(plot.width / 4));
  for (let i = 0; i <= steps; i += 1) {
    const x = plot.left + (plot.width * i) / steps;
    const hz = xToHz(x, plot);
    let db = 0;
    for (const band of bands) {
      if (!band.enabled) continue;
      const width = Math.max(0.08, 0.45 / Math.max(0.3, band.q));
      const dist = Math.log10(hz) - Math.log10(Math.max(1, band.frequencyHz));
      db += band.gainDb * Math.exp(-(dist * dist) / (2 * width * width));
    }
    points.push(`${x},${dbToY(db, plot)}`);
  }
  return `M ${points.join(' L ')}`;
}
