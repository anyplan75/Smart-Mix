/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 전문가 세부 제어 화면입니다.
 * 위 45%: 고른 채널의 처리 장치(INPUT·EQ·DYNAMICS·SENDS) / 아래 55%: 8채널 뱅크.
 * 연결된 콘솔의 채널 수·EQ 밴드 수·버스 수·AFS2 유무에 맞춰 화면이 자동으로 바뀝니다.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ChannelState, ConsoleState, EqBandState } from '@console-ai-hub/shared';
import type { EngineViewState } from '../useEngineSocket.js';
import { useSliderValue } from '../components/useSliderValue.js';
import { ProFader } from '../components/ProFader.js';
import { ProSlider } from '../components/ProSlider.js';
import { LedMeter } from '../components/LedMeter.js';
import { channelNumber, roleColor } from '../components/roleColor.js';
import { formatDb, formatHz } from '../components/scale.js';
import { Probe } from '../components/Probe.js';
import { beginGuard, detailKey, endGuard, paramKey } from '../dragGuard.js';
import { sameChannelFields } from '../channelPatch.js';

type DetailKind =
  | { kind: 'eq'; band: number; field: 'frequencyHz' | 'gainDb' | 'q' | 'enabled' }
  | { kind: 'comp'; field: 'enabled' | 'thresholdDb' | 'ratio' }
  | { kind: 'gate'; field: 'enabled' | 'thresholdDb' | 'rangeDb' }
  | { kind: 'send'; busIndex: number; field: 'levelDb' | 'muted' };

type PanelTab = 'input' | 'eq' | 'dynamics' | 'sends';

const BANK_SIZE = 8;
const EQ_MIN_HZ = 20;
const EQ_MAX_HZ = 20000;
const EQ_MIN_DB = -15;
const EQ_MAX_DB = 15;
const EQ_MIN_Q = 0.3;
const EQ_MAX_Q = 10;
const EQ_SEND_EVERY_MS = 40;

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
  { id: 'input', label: 'INPUT' },
  { id: 'eq', label: 'EQ' },
  { id: 'dynamics', label: 'DYNAMICS' },
  { id: 'sends', label: 'SENDS' },
];

const dbText = (value: number) => `${formatDb(value)} dB`;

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
      <section className="panel p-3" data-testid="detail-view">
        <span className="label-xs">DETAIL</span>
        <p className="mt-1 text-xs text-faint">콘솔 대기 중…</p>
      </section>
    );
  }

  return (
    <div className="detail-view flex h-full min-h-0 flex-col gap-2" data-testid="detail-view">
      <section className="panel flex min-h-0 shrink-0 basis-[45%] flex-col" data-testid="detail-selected-panel">
        <div className="panel-head h-10">
          <div className="flex min-w-0 items-center gap-2">
            <span className="scribble h-5 w-1" style={{ background: roleColor(selected?.role) }} />
            <h2 className="flex min-w-0 items-baseline gap-2 truncate" data-testid="detail-selected-name">
              <span className="num text-[11px] font-bold text-faint">{selected ? `CH${channelNumber(selected.channelId)}` : '—'}</span>
              <span className="truncate text-sm font-bold text-ink">{selected ? `${selected.name} (${selected.channelId})` : '없음'}</span>
            </h2>
            {selected ? (
              <>
                {selected.role ? <span className="chip">{selected.role}</span> : null}
                <span className="chip num">FDR {formatDb(selected.faderDb)}</span>
                {selected.mute ? <span className="chip is-alert">MUTE</span> : null}
              </>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="num text-[10px] text-faint" data-testid="detail-device-summary">
              {channelCount}CH · EQ{state.capabilities.eqBandCount} · BUS{state.capabilities.busCount}
              {showAfs2 ? ' · AFS2' : ''}
            </span>
            {showAfs2 ? (
              <button
                type="button"
                data-testid="afs2-toggle"
                aria-pressed={view.afs2Enabled}
                onClick={() => send({ type: 'UI_SET_AFS2', enabled: !view.afs2Enabled })}
                className="hw-btn is-sm led-steel"
              >
                <span className={`led ${view.afs2Enabled ? 'is-ok' : ''}`} />
                AFS2
              </button>
            ) : null}
          </div>
        </div>
        <PanelTabs tab={ui.panelTab} onUi={onUi} />
        <div className="min-h-0 flex-1 overflow-y-auto p-2" data-testid="detail-panel-body">
          {selected && ui.panelTab === 'input' ? <InputPanel key={selected.channelId} channel={selected} send={send} /> : null}
          {selected && ui.panelTab === 'eq' ? <EqPanel key={selected.channelId} channel={selected} send={send} /> : null}
          {selected && ui.panelTab === 'dynamics' ? <DynamicsPanel key={selected.channelId} channel={selected} send={send} /> : null}
          {selected && ui.panelTab === 'sends' ? <SendsPanel key={selected.channelId} channel={selected} send={send} /> : null}
        </div>
      </section>

      <section className="panel flex min-h-0 flex-1 flex-col" data-testid="mixer-bank">
        <div className="panel-head">
          <span className="label-xs">CHANNEL BANK</span>
          <div className="seg">
            {Array.from({ length: bankCount }, (_, index) => {
              const from = index * BANK_SIZE + 1;
              const to = Math.min(channelCount, from + BANK_SIZE - 1);
              return (
                <button
                  key={from}
                  type="button"
                  data-testid={`bank-${from}-${to}`}
                  aria-pressed={safeBank === index}
                  onClick={() => onUi({ bankIndex: index })}
                  className="hw-btn led-steel num min-w-14"
                >
                  {from}-{to}
                </button>
              );
            })}
          </div>
        </div>
        <div className="mixer-strips min-h-0 flex-1 p-2">
          {bankChannels.map((channel) => (
            <MixerStrip
              key={channel.channelId}
              channel={channel}
              selected={selected?.channelId === channel.channelId}
              send={send}
              onUi={onUi}
            />
          ))}
        </div>
      </section>
    </div>
  );
}

/** 처리 장치 하위 탭. 고른 탭이 바뀔 때만 다시 그립니다 */
const PanelTabs = memo(function PanelTabs({ tab, onUi }: { tab: PanelTab; onUi: (patch: Partial<DetailUiState>) => void }) {
  return (
    <Probe id="detail-tabs">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-2 py-1.5">
        <div className="seg" role="tablist">
          {PANEL_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              data-testid={`detail-tab-${item.id}`}
              onClick={() => onUi({ panelTab: item.id })}
              className="hw-btn led-steel min-w-[76px]"
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </Probe>
  );
});

const InputPanel = memo(function InputPanel({ channel, send }: { channel: ChannelState; send: (payload: unknown) => void }) {
  return (
    <div className="grid max-w-3xl grid-cols-2 gap-x-6 gap-y-3 p-1" data-testid="panel-input">
      <ProSlider
        label="GAIN"
        testId="detail-gain"
        min={-12}
        max={60}
        step={0.5}
        resetValue={0}
        value={channel.gainDb}
        format={(value) => `${value > 0 ? '+' : ''}${value.toFixed(1)} dB`}
        guardKey={paramKey(channel.channelId, 'gainDb')}
        onCommit={(value) => send({ type: 'UI_SET_PARAM', channelId: channel.channelId, param: 'gainDb', value })}
      />
      <ProSlider
        label="HPF"
        testId="detail-hpf"
        min={20}
        max={400}
        step={1}
        scale="log"
        resetValue={80}
        value={channel.hpfHz}
        format={(value) => `${Math.round(value)} Hz`}
        guardKey={paramKey(channel.channelId, 'hpfHz')}
        onCommit={(value) => send({ type: 'UI_SET_PARAM', channelId: channel.channelId, param: 'hpfHz', value })}
      />
    </div>
  );
});

const FREQ_LABELS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const FREQ_MINOR = [30, 40, 60, 70, 80, 90, 300, 400, 600, 700, 800, 900, 3000, 4000, 6000, 7000, 8000, 9000];
const GAIN_LINES = [-15, -12, -9, -6, -3, 0, 3, 6, 9, 12, 15];
const GAIN_LABELS = [12, 6, 0, -6, -12];

/** EQ 그래프. 고른 채널의 EQ 값이 바뀔 때만 다시 그립니다(미터·다른 채널 페이더와 무관) */
const EqPanel = memo(function EqPanel({ channel, send }: { channel: ChannelState; send: (payload: unknown) => void }) {
  const [localEq, setLocalEq] = useState<EqBandState[] | null>(null);
  const [activeBand, setActiveBand] = useState<number | null>(null);
  const bands = localEq ?? channel.eq;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragBand = useRef<number | null>(null);
  const lastSentAt = useRef(0);
  useEffect(() => {
    if (dragBand.current === null) setLocalEq(null);
  }, [channel.eq]);
  const [size, setSize] = useState({ width: 800, height: 220 });
  const plot = plotArea(size);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const update = () => {
      const rect = svg.getBoundingClientRect();
      setSize({ width: Math.max(240, Math.round(rect.width)), height: Math.max(120, Math.round(rect.height)) });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);

  const bandKeys = (bandIndex: number) => [
    detailKey(channel.channelId, { kind: 'eq', band: bandIndex, field: 'frequencyHz' }),
    detailKey(channel.channelId, { kind: 'eq', band: bandIndex, field: 'gainDb' }),
  ] as const;

  /** 노드를 끄는 동안 40ms마다, 손을 떼면 한 번 더 주파수·게인을 보냅니다 */
  const commitBand = (bandIndex: number, next: EqBandState) => {
    lastSentAt.current = performance.now();
    sendDetail(send, channel.channelId, { kind: 'eq', band: bandIndex, field: 'frequencyHz' }, next.frequencyHz);
    sendDetail(send, channel.channelId, { kind: 'eq', band: bandIndex, field: 'gainDb' }, next.gainDb);
  };

  const pointerInPlot = (event: ReactPointerEvent<SVGSVGElement> | React.WheelEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const onPointer = (event: ReactPointerEvent<SVGSVGElement>) => {
    const point = pointerInPlot(event);
    if (!point) return;
    if (event.type === 'pointerdown') {
      const picked = nearestBand(bands, point.x, point.y, plot);
      dragBand.current = picked;
      setActiveBand(picked);
      event.currentTarget.setPointerCapture(event.pointerId);
      const band = bands[picked];
      const [freqKey, gainKey] = bandKeys(picked);
      if (band) {
        beginGuard(freqKey, band.frequencyHz);
        beginGuard(gainKey, band.gainDb);
      }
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
    const index = dragBand.current;
    const changed = nextBands[index];
    if (event.type === 'pointerup' || event.type === 'pointercancel') {
      dragBand.current = null;
      const [freqKey, gainKey] = bandKeys(index);
      if (changed) {
        commitBand(index, changed);
        endGuard(freqKey, changed.frequencyHz);
        endGuard(gainKey, changed.gainDb);
      }
      window.setTimeout(() => setLocalEq(null), 1500);
    } else if (event.type === 'pointermove' && changed && performance.now() - lastSentAt.current >= EQ_SEND_EVERY_MS) {
      commitBand(index, changed);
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

  const curve = eqCurvePath(bands, plot);
  const zeroY = dbToY(0, plot);
  const plotRight = plot.left + plot.width;
  const plotBottom = plot.top + plot.height;

  return (
    <Probe id="eq-graph">
      <div className="flex h-full min-h-[150px] gap-2" data-testid="panel-eq">
        <div className="min-w-0 flex-1 overflow-hidden rounded-hw border border-line bg-scope">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${size.width} ${size.height}`}
            preserveAspectRatio="none"
            className="eq-graph touch-lock"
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
            {FREQ_MINOR.map((hz) => {
              const x = hzToX(hz, plot);
              return <line key={`fm-${hz}`} x1={x} y1={plot.top} x2={x} y2={plotBottom} stroke="#161b24" strokeWidth="1" />;
            })}
            {GAIN_LINES.map((db) => {
              const y = dbToY(db, plot);
              return <line key={`gl-${db}`} x1={plot.left} y1={y} x2={plotRight} y2={y} stroke={db === 0 ? '#3a4252' : '#1a202b'} strokeWidth="1" />;
            })}
            {FREQ_LABELS.map((hz) => {
              const x = hzToX(hz, plot);
              const major = hz === 100 || hz === 1000 || hz === 10000;
              return (
                <g key={`f-${hz}`}>
                  <line x1={x} y1={plot.top} x2={x} y2={plotBottom} stroke={major ? '#283041' : '#1d2330'} strokeWidth="1" />
                  <text x={x} y={plotBottom + 13} textAnchor="middle" fill="#64748b" fontSize="9" className="num">
                    {hz >= 1000 ? `${hz / 1000}k` : hz}
                  </text>
                </g>
              );
            })}
            {GAIN_LABELS.map((db) => (
              <text key={`gt-${db}`} x={plot.left - 5} y={dbToY(db, plot) + 3} textAnchor="end" fill={db === 0 ? '#cbd5e1' : '#64748b'} fontSize="9" className="num">
                {db > 0 ? `+${db}` : db}
              </text>
            ))}
            <path d={`${curve} L ${plotRight},${zeroY} L ${plot.left},${zeroY} Z`} fill="rgba(56,189,248,0.10)" stroke="none" />
            <path d={curve} fill="none" stroke="#38bdf8" strokeWidth="1.75" style={{ filter: 'drop-shadow(0 0 3px rgba(56,189,248,0.55))' }} />
            {bands.map((band, index) => {
              const cx = hzToX(band.frequencyHz, plot);
              const cy = dbToY(band.gainDb, plot);
              const active = activeBand === index;
              const color = band.enabled ? '#e5a00d' : '#64748b';
              return (
                <g key={index} data-testid={`eq-node-${index + 1}`}>
                  <circle cx={cx} cy={cy} r="20" fill="transparent" />
                  <circle cx={cx} cy={cy} r="9" fill={active ? color : '#10141b'} stroke={color} strokeWidth="1.5" />
                  <text x={cx} y={cy + 3.5} textAnchor="middle" fill={active ? '#0b0d10' : color} fontSize="10" fontWeight="700">
                    {index + 1}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
        <div className="flex w-[260px] shrink-0 flex-col gap-1 overflow-y-auto">
          {bands.map((band, index) => (
            <div
              key={index}
              className={`flex items-center gap-2 rounded-hw border bg-card px-2 py-0.5 ${activeBand === index ? 'border-sel/70' : 'border-line'}`}
              onPointerDown={() => setActiveBand(index)}
            >
              <span className={`num w-3 text-[11px] font-bold ${band.enabled ? 'text-sel' : 'text-faint'}`}>{index + 1}</span>
              <div className="num w-[52px] shrink-0 text-[10px] leading-[13px] text-ink">
                <p>{formatHz(band.frequencyHz)}Hz</p>
                <p className="text-dim">
                  {band.gainDb > 0 ? '+' : ''}
                  {band.gainDb.toFixed(1)}dB
                </p>
              </div>
              <span className="label-xs">Q</span>
              <ProSlider
                className="min-w-0 flex-1"
                label="Q"
                testId={`eq-q-${index + 1}`}
                inline
                min={EQ_MIN_Q}
                max={EQ_MAX_Q}
                step={0.1}
                scale="log"
                value={band.q}
                format={(value) => value.toFixed(1)}
                guardKey={detailKey(channel.channelId, { kind: 'eq', band: index, field: 'q' })}
                onCommit={(value) => sendDetail(send, channel.channelId, { kind: 'eq', band: index, field: 'q' }, value)}
              />
            </div>
          ))}
        </div>
      </div>
    </Probe>
  );
}, sameEqInput);

function sameEqInput(
  prev: { channel: ChannelState; send: (payload: unknown) => void },
  next: { channel: ChannelState; send: (payload: unknown) => void },
): boolean {
  return prev.send === next.send && prev.channel.channelId === next.channel.channelId && prev.channel.eq === next.channel.eq;
}

const DynamicsPanel = memo(function DynamicsPanel({ channel, send }: { channel: ChannelState; send: (payload: unknown) => void }) {
  const gate = channel.gate ?? { enabled: false, thresholdDb: -40, rangeDb: 20 };
  return (
    <div className="grid grid-cols-2 gap-2" data-testid="panel-dynamics">
      <div className="rounded-hw border border-line bg-card">
        <div className="panel-head">
          <span className="label-xs">COMPRESSOR</span>
          <button
            type="button"
            data-testid="comp-toggle"
            aria-pressed={channel.compressor.enabled}
            onClick={() => sendDetail(send, channel.channelId, { kind: 'comp', field: 'enabled' }, !channel.compressor.enabled)}
            className="hw-btn is-sm led-steel min-w-12"
          >
            {channel.compressor.enabled ? 'ON' : 'OFF'}
          </button>
        </div>
        <div className="grid gap-2 p-2.5">
          <ProSlider
            label="THRESHOLD"
            testId="comp-threshold"
            min={-60}
            max={0}
            step={0.5}
            value={channel.compressor.thresholdDb}
            format={dbText}
            guardKey={detailKey(channel.channelId, { kind: 'comp', field: 'thresholdDb' })}
            onCommit={(value) => sendDetail(send, channel.channelId, { kind: 'comp', field: 'thresholdDb' }, value)}
          />
          <ProSlider
            label="RATIO"
            testId="comp-ratio"
            min={1}
            max={20}
            step={0.1}
            scale="log"
            value={channel.compressor.ratio}
            format={(value) => `${value.toFixed(1)}:1`}
            guardKey={detailKey(channel.channelId, { kind: 'comp', field: 'ratio' })}
            onCommit={(value) => sendDetail(send, channel.channelId, { kind: 'comp', field: 'ratio' }, value)}
          />
        </div>
      </div>
      <div className="rounded-hw border border-line bg-card">
        <div className="panel-head">
          <span className="label-xs">GATE</span>
          <button
            type="button"
            data-testid="gate-toggle"
            aria-pressed={gate.enabled}
            onClick={() => sendDetail(send, channel.channelId, { kind: 'gate', field: 'enabled' }, !gate.enabled)}
            className="hw-btn is-sm led-steel min-w-12"
          >
            {gate.enabled ? 'ON' : 'OFF'}
          </button>
        </div>
        <div className="grid gap-2 p-2.5">
          <ProSlider
            label="THRESHOLD"
            testId="gate-threshold"
            min={-80}
            max={0}
            step={0.5}
            value={gate.thresholdDb}
            format={dbText}
            guardKey={detailKey(channel.channelId, { kind: 'gate', field: 'thresholdDb' })}
            onCommit={(value) => sendDetail(send, channel.channelId, { kind: 'gate', field: 'thresholdDb' }, value)}
          />
          <ProSlider
            label="RANGE"
            testId="gate-range"
            min={0}
            max={60}
            step={0.5}
            value={gate.rangeDb}
            format={dbText}
            guardKey={detailKey(channel.channelId, { kind: 'gate', field: 'rangeDb' })}
            onCommit={(value) => sendDetail(send, channel.channelId, { kind: 'gate', field: 'rangeDb' }, value)}
          />
        </div>
      </div>
    </div>
  );
});

const SendsPanel = memo(function SendsPanel({ channel, send }: { channel: ChannelState; send: (payload: unknown) => void }) {
  return (
    <div className="grid grid-cols-3 gap-x-4 gap-y-2 p-1" data-testid="panel-sends">
      {channel.sends.map((item) => {
        const isFx = item.busIndex >= Math.max(0, channel.sends.length - 2);
        const name = isFx ? `FX ${item.busIndex + 1}` : `AUX ${item.busIndex + 1}`;
        return (
          <ProSlider
            key={item.busIndex}
            label={name}
            testId={`send-${item.busIndex}`}
            min={-90}
            max={10}
            step={0.5}
            scale="fader"
            resetValue={0}
            value={item.levelDb}
            format={dbText}
            guardKey={detailKey(channel.channelId, { kind: 'send', busIndex: item.busIndex, field: 'levelDb' })}
            onCommit={(value) => sendDetail(send, channel.channelId, { kind: 'send', busIndex: item.busIndex, field: 'levelDb' }, value)}
          />
        );
      })}
      {channel.sends.length === 0 ? <p className="text-xs text-faint">SEND 없음</p> : null}
    </div>
  );
});

/** 뱅크 채널 스트립. 자기 채널 값·선택 여부가 바뀔 때만 다시 그립니다. 미터는 스스로 움직입니다 */
const MixerStrip = memo(function MixerStrip({
  channel,
  selected,
  send,
  onUi,
}: {
  channel: ChannelState;
  selected: boolean;
  send: (payload: unknown) => void;
  onUi: (patch: Partial<DetailUiState>) => void;
}) {
  const channelId = channel.channelId;
  const onFader = useCallback(
    (value: number) => send({ type: 'UI_SET_PARAM', channelId, param: 'faderDb', value }),
    [channelId, send],
  );
  const slider = useSliderValue(channel.faderDb, onFader, paramKey(channelId, 'faderDb'));

  return (
    <Probe id={`bank-strip-${channelId}`}>
      <article data-testid={`strip-${channelId}`} className={`strip min-w-0 ${selected ? 'is-selected' : ''}`}>
        <div className="px-1.5 pt-1.5">
          <div className="flex items-baseline justify-between gap-1">
            <span className="num text-[10px] font-bold text-faint">{channelNumber(channelId)}</span>
            <span className="min-w-0 truncate text-[12px] font-bold text-ink">{channel.name}</span>
          </div>
          <div className="scribble mt-1" style={{ background: roleColor(channel.role) }} />
        </div>
        <div className="flex min-h-0 flex-1 justify-center gap-1 px-1 py-1.5">
          <LedMeter meterKey={channelId} testId={`meter-${channelId}`} />
          <ProFader
            value={slider.shown}
            onChange={slider.change}
            onEnd={slider.end}
            label={`${channel.name} 페이더`}
            testId={`detail-fader-${channelId}`}
          />
        </div>
        <div className="flex flex-col gap-1 px-1.5 pb-1.5">
          <p className="num rounded-[3px] border border-line bg-base py-0.5 text-center text-[11px] text-ink" data-testid={`detail-fader-db-${channelId}`}>
            {formatDb(slider.shown)}
          </p>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              data-testid={`detail-mute-${channelId}`}
              aria-pressed={channel.mute}
              onClick={() => send({ type: 'UI_SET_PARAM', channelId, param: 'mute', value: !channel.mute })}
              className="hw-btn is-sm led-red px-0"
            >
              MUTE
            </button>
            <button
              type="button"
              data-testid={`detail-sel-${channelId}`}
              aria-pressed={selected}
              onClick={() => onUi({ selectedId: channelId })}
              className="hw-btn is-sm px-0"
            >
              SEL
            </button>
          </div>
        </div>
      </article>
    </Probe>
  );
}, sameMixerStrip);

/** 뱅크 띠는 이름·역할·페이더·음소거만 보여 주므로, EQ·센드 같은 다른 값이 바뀌어도 다시 그리지 않습니다 */
function sameMixerStrip(
  a: { channel: ChannelState; selected: boolean; send: unknown; onUi: unknown },
  b: { channel: ChannelState; selected: boolean; send: unknown; onUi: unknown },
): boolean {
  return (
    a.selected === b.selected &&
    a.send === b.send &&
    a.onUi === b.onUi &&
    sameChannelFields(a.channel, b.channel, ['channelId', 'name', 'role', 'faderDb', 'mute'])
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
  const left = 28;
  const top = 12;
  const right = 12;
  const bottom = 20;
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
