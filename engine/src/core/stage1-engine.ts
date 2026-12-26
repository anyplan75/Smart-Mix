/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 1단계 중앙 엔진.
 * 인터컴 문장을 해석하고, 안전장치와 스냅샷을 거친 뒤
 * 가상 콘솔에 적용하고 다시 읽어 확인합니다.
 */

import type {
  CommandEngineUsed,
  CommandResultMessage,
  ConsoleState,
  IemControlCapabilities,
} from '@console-ai-hub/shared';
import type { BaseConsoleAdapter, ChannelParam, ChannelParamValue } from '../adapters/base-adapter.js';
import { OscConsoleAdapter } from '../adapters/osc-console-adapter.js';
import { roleMatches } from './command-parser.js';
import { CommandRouter } from '../ai/command-router.js';
import type { OfflineCommand } from '../ai/offline-rule.js';
import { nearlyEqual } from './units.js';
import {
  evaluateChannelCommand,
  evaluateMuteAll,
  isManualOverrideActive,
  markManualOverride,
} from './safety-guard.js';
import {
  LlmClient,
  resolveTargetChannels,
  type LlmCommand,
} from '../ai/llm-client.js';
import { SnapshotStore, UNDO_DEADLINE_MS } from './snapshot.js';

/** 확인이 필요한 명령을 기다리는 시간. 15초가 지나면 적용하지 않습니다 */
export const CONFIRM_TTL_MS = 15_000;
import {
  detailEquals,
  type ChannelDetail,
  type DetailValue,
} from './channel-detail.js';
import { StyleEngine, type StyleCard, type StyleDocument } from '../style/style-engine.js';
import {
  FeedbackEngine,
  FEEDBACK_MODE_OFF,
  type AppliedFilter,
  type FeedbackMode,
  type RtaFrame,
} from '../style/feedback.js';

interface DetailAdapter extends BaseConsoleAdapter {
  setChannelDetail(ch: string, detail: ChannelDetail, value: DetailValue): Promise<void>;
  readBackDetail(ch: string, detail: ChannelDetail): Promise<DetailValue>;
}

interface Afs2Adapter extends BaseConsoleAdapter {
  setAfs2Enabled(enabled: boolean): Promise<void>;
  getAfs2Enabled(): Promise<boolean>;
}

export type PermissionMode = 'director' | 'performer';

export interface UiLogEntry {
  id: string;
  timestamp: number;
  text: string;
  cmdId?: string;
  status?: CommandResultMessage['status'] | 'ANALYZING' | 'INFO';
  pendingConfirm?: boolean;
}

export interface Stage1EngineOptions {
  adapter: BaseConsoleAdapter;
  /** 시험처럼 짧게 움직일 때만 넣습니다. 없으면 1500ms입니다 */
  styleRampMs?: number;
  stylesDir?: string;
  /** 시험에서는 모의 인공지능을 넣습니다 */
  llmClient?: LlmClient;
  /** 시험처럼 확인 대기 시간을 줄일 때만 넣습니다. 없으면 15초입니다 */
  confirmTtlMs?: number;
  /** 스타일을 바꿀 때 소리-조명 연동을 켜고 끕니다 */
  lightSync?: AudioLightSyncControl;
}

/** 스타일 전환이 조명 연동을 켜고 끌 때 쓰는 약속 */
export interface AudioLightSyncControl {
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;
  setKillSwitch?(on: boolean): void;
}

interface PendingAction {
  cmdId: string;
  kind: 'param' | 'style' | 'muteAll' | 'boost';
  channelId?: string;
  param?: ChannelParam;
  value?: ChannelParamValue;
  styleId?: string;
  roleQuery?: string;
  deltaDb?: number;
  targetDb?: number;
  /** 이 시각이 지나면 확인해도 적용하지 않습니다 */
  expiresAt: number;
}

export class Stage1Engine {
  private adapter: BaseConsoleAdapter;
  private readonly snapshots = new SnapshotStore();
  private readonly styles: StyleEngine;
  private readonly styleRampMs: number | undefined;
  private readonly llm: LlmClient;
  private readonly router: CommandRouter;
  private feedback: FeedbackEngine | null = null;
  private feedbackBusy = false;
  private lastAppliedCmdId: string | null = null;
  private lastSnapshotId: string | null = null;
  private lastSnapshotAt: number | null = null;
  private state: ConsoleState | null = null;
  private liveLock = false;
  private currentStyleId = 'default';
  private offlinePrep = false;
  private permissionMode: PermissionMode = 'director';
  private connectionTarget = 'MOCK_XR16';
  private connectionHost = '127.0.0.1';
  private readonly pending = new Map<string, PendingAction>();
  private readonly logs: UiLogEntry[] = [];
  private physicalHook: (() => void) | null = null;
  private readonly confirmTtlMs: number;
  private readonly lightSync: AudioLightSyncControl | null;
  /** 콘솔에서 읽은 채널 미터. 페이더로 만들지 않습니다 */
  private meterCache: Record<string, number> = {};
  private meterTimer: ReturnType<typeof setInterval> | null = null;
  private meterBusy = false;

  constructor(options: Stage1EngineOptions) {
    this.adapter = options.adapter;
    this.styles = new StyleEngine(options.stylesDir);
    this.styleRampMs = options.styleRampMs;
    this.llm = options.llmClient ?? new LlmClient();
    this.router = new CommandRouter(this.llm);
    this.confirmTtlMs = options.confirmTtlMs ?? CONFIRM_TTL_MS;
    this.lightSync = options.lightSync ?? null;
  }

  /** 소리-조명 연동이 켜져 있는지 봅니다. 연결이 없으면 꺼진 것으로 봅니다 */
  isAudioLightSyncEnabled(): boolean {
    return this.lightSync?.isEnabled() ?? false;
  }

  /** 확인 대기 목록에 넣고, 유효 시간을 같이 적습니다 */
  private rememberPending(action: Omit<PendingAction, 'expiresAt'>): void {
    this.pending.set(action.cmdId, { ...action, expiresAt: Date.now() + this.confirmTtlMs });
  }

  /** 현장 카드에 보여 줄 스타일 목록. JSON 파일에서 읽습니다 */
  async listStyleCards(): Promise<StyleCard[]> {
    return this.styles.list();
  }

  async loadStyleDocument(styleId: string): Promise<StyleDocument> {
    return this.styles.load(styleId);
  }

  async saveStyleDocument(style: StyleDocument): Promise<StyleDocument> {
    return this.styles.save(style);
  }

  async cloneStyleDocument(styleId: string, newId: string, newName?: string): Promise<StyleDocument> {
    return this.styles.clone(styleId, newId, newName);
  }

  setFeedbackMode(mode: FeedbackMode): CommandResultMessage {
    const engine = this.requireFeedback();
    engine.setMode(mode);
    const labels = ['끄기', '사전 점검', '행사 중 보호'];
    return this.result(`ui-fb-mode-${Date.now()}`, 'APPLIED', `되울림 방지를 ${labels[mode] ?? mode}(으)로 바꿨습니다`, true);
  }

  async undoLastFeedbackFilter(): Promise<CommandResultMessage> {
    const undone = await this.requireFeedback().undoLastFilter();
    if (!undone) {
      return this.result(`ui-fb-undo-${Date.now()}`, 'FAILED', '취소할 필터가 없습니다', false);
    }
    return this.result(
      `ui-fb-undo-${Date.now()}`,
      'APPLIED',
      `방금 잡은 ${Math.round(undone.freqHz)}Hz 필터를 취소했습니다`,
      true,
    );
  }

  async resetLiveFeedbackFilters(): Promise<CommandResultMessage> {
    await this.requireFeedback().resetLiveFilters();
    return this.result(`ui-fb-reset-${Date.now()}`, 'APPLIED', '실시간 필터를 모두 초기화했습니다', true);
  }

  getFeedbackUiState(): {
    mode: FeedbackMode;
    path: 'afs2' | 'eq-notch';
    filters: AppliedFilter[];
  } {
    const engine = this.feedback;
    if (!engine) {
      return { mode: FEEDBACK_MODE_OFF, path: 'eq-notch', filters: [] };
    }
    return {
      mode: engine.getMode(),
      path: engine.getApplyPath(),
      filters: [...engine.getFixedFilters(), ...engine.getLiveFilters()],
    };
  }

  /** 시험과 화면 폴링이 RTA 한 장을 넣을 때 씁니다 */
  async ingestFeedbackFrame(frame: RtaFrame): Promise<AppliedFilter | null> {
    const engine = this.requireFeedback();
    if (this.state) engine.rememberState(this.state);
    return engine.ingest(frame);
  }

  /** 콘솔 RTA를 읽어 되울림 방지 엔진에 넣습니다 */
  async pollFeedback(): Promise<boolean> {
    if (this.feedbackBusy || this.offlinePrep || !this.feedback) return false;
    if (this.feedback.getMode() === FEEDBACK_MODE_OFF) return false;
    const reader = this.adapter as { readRtaSpectrum?: () => Promise<Array<{ freqHz: number; levelDb: number }>> };
    if (typeof reader.readRtaSpectrum !== 'function') return false;
    this.feedbackBusy = true;
    try {
      const bins = await reader.readRtaSpectrum();
      const applied = await this.ingestFeedbackFrame({ timestamp: Date.now(), bins });
      return applied !== null;
    } catch {
      return false;
    } finally {
      this.feedbackBusy = false;
    }
  }

  private requireFeedback(): FeedbackEngine {
    if (!this.feedback) {
      throw new Error('되울림 방지 엔진이 아직 준비되지 않았습니다');
    }
    return this.feedback;
  }

  getAdapter(): BaseConsoleAdapter {
    return this.adapter;
  }

  /** 설정 화면에서 콘솔을 바꿀 때 연결기를 갈아 끼웁니다 */
  async replaceAdapter(adapter: BaseConsoleAdapter): Promise<void> {
    try {
      await this.adapter.disconnect();
    } catch {
      // 이미 끊긴 연결은 무시합니다
    }
    this.adapter = adapter;
    this.state = null;
    await this.start();
  }

  async start(): Promise<void> {
    this.stopMeterPoll();
    await this.styles.ensureReady();
    await this.adapter.connect();
    this.adapter.onPhysicalChange((event) => {
      if (event.param !== 'faderDb') return;
      const channel = this.state?.channels[event.channelId];
      if (channel && typeof event.value === 'number' && Math.abs(channel.faderDb - event.value) < 0.2) {
        return;
      }
      this.handlePhysicalFader(event.channelId);
    });
    this.state = await this.adapter.getFullState();
    this.feedback = new FeedbackEngine({
      capabilities: this.state.capabilities,
      adapter: this.adapter,
    });
    await this.refreshConsoleMeters();
    this.startMeterPoll();
  }

  async stop(): Promise<void> {
    this.stopMeterPoll();
    this.meterCache = {};
    try {
      await this.adapter.disconnect();
    } catch {
      // 연결을 끊는 중의 늦은 응답 오류는 무시합니다
    }
  }

  onPhysicalNotice(callback: () => void): void {
    this.physicalHook = callback;
  }

  /** 시험용: 채널에 역할 표찰을 붙입니다 */
  assignRole(channelId: string, role: string): void {
    if (this.adapter instanceof OscConsoleAdapter) {
      this.adapter.setChannelRole(channelId, role);
    } else {
      const maybeUi = this.adapter as { setChannelRole?: (id: string, nextRole: string) => void };
      maybeUi.setChannelRole?.(channelId, role);
    }
    const channel = this.state?.channels[channelId];
    if (channel) channel.role = role;
  }

  async refreshState(): Promise<ConsoleState> {
    this.state = await this.adapter.getFullState();
    return this.state;
  }

  async readFader(channelId: string): Promise<number> {
    return Number(await this.adapter.readBackParam(channelId, 'faderDb'));
  }

  getLastSnapshotId(): string | null {
    if (!this.lastSnapshotId || this.lastSnapshotAt === null) return null;
    if (Date.now() - this.lastSnapshotAt > UNDO_DEADLINE_MS) return null;
    return this.lastSnapshotId;
  }

  isLiveLock(): boolean {
    return this.liveLock;
  }

  setLiveLock(enabled: boolean): void {
    this.liveLock = enabled;
  }

  getCurrentStyleId(): string {
    return this.currentStyleId;
  }

  isOfflinePrep(): boolean {
    return this.offlinePrep;
  }

  setOfflinePrep(enabled: boolean): void {
    this.offlinePrep = enabled;
    this.pushLog(enabled ? '오프라인 준비 모드로 바꿨습니다' : '오프라인 준비 모드를 해제했습니다', 'INFO');
  }

  getPermissionMode(): PermissionMode {
    return this.permissionMode;
  }

  setPermissionMode(mode: PermissionMode): void {
    this.permissionMode = mode;
    this.pushLog(
      mode === 'director' ? '감독용 전체 제어로 바꿨습니다' : '연주자용 화면으로 바꿨습니다',
      'INFO',
    );
  }

  getConnectionTarget(): string {
    return this.connectionTarget;
  }

  getConnectionHost(): string {
    return this.connectionHost;
  }

  setConnectionInfo(target: string, host: string): void {
    this.connectionTarget = target;
    this.connectionHost = host;
  }

  getLogs(): UiLogEntry[] {
    return this.logs.map((item) => ({ ...item }));
  }

  /** 화면이 처음 붙을 때 보낼 전체 상태 */
  async getUiState(): Promise<ConsoleState> {
    const previous = this.state;
    const state = await this.refreshState();
    if (previous) {
      for (const item of Object.values(state.channels)) {
        const kept = previous.channels[item.channelId];
        if (kept) {
          item.role = kept.role || item.role;
          item.manualOverrideUntil = kept.manualOverrideUntil;
          item.recallSafe = kept.recallSafe;
        }
      }
    }
    this.state = state;
    return state;
  }

  /** 마지막으로 콘솔에서 읽은 채널 미터입니다. 페이더 값으로 만들지 않습니다 */
  readMeters(): Record<string, number> {
    return { ...this.meterCache };
  }

  /** 연결기의 실제 미터 읽기로 캐시를 바꿉니다 */
  async refreshConsoleMeters(): Promise<Record<string, number>> {
    const reader = this.adapter as {
      refreshMeters?: () => Promise<Record<string, number>>;
      getCachedMeters?: () => Record<string, number>;
    };
    if (!reader.refreshMeters) return this.readMeters();
    try {
      this.meterCache = await reader.refreshMeters();
    } catch {
      if (reader.getCachedMeters) this.meterCache = reader.getCachedMeters();
    }
    return this.readMeters();
  }

  private startMeterPoll(): void {
    this.stopMeterPoll();
    this.meterTimer = setInterval(() => {
      if (this.meterBusy) return;
      this.meterBusy = true;
      void this.refreshConsoleMeters().finally(() => {
        this.meterBusy = false;
      });
    }, 40);
  }

  private stopMeterPoll(): void {
    if (!this.meterTimer) return;
    clearInterval(this.meterTimer);
    this.meterTimer = null;
    this.meterBusy = false;
  }

  async applyUiParam(
    channelId: string,
    param: ChannelParam,
    value: ChannelParamValue,
    options: { confirmed?: boolean; manual?: boolean } = {},
  ): Promise<CommandResultMessage> {
    const cmdId = `ui-${Date.now()}`;
    if (this.permissionMode === 'performer' && param !== 'faderDb') {
      return this.result(cmdId, 'FAILED', '연주자용 화면에서는 이 조작을 할 수 없습니다', false);
    }
    const state = await this.getUiState();
    const channel = state.channels[channelId];
    if (!channel) {
      return this.result(cmdId, 'FAILED', `없는 채널입니다: ${channelId}`, false);
    }
    if (!options.confirmed && this.liveLock && param === 'mute' && value === true) {
      this.rememberPending({ cmdId, kind: 'param', channelId, param, value });
      return this.result(cmdId, 'NEED_CONFIRM', '라이브 잠금 중에는 음소거를 바로 실행하지 않습니다', false, true);
    }
    const decision = evaluateChannelCommand(state, {
      source: options.manual ? 'manual' : 'auto',
      channelId,
      param,
      value,
    });
    if (decision.action === 'SKIP') {
      return this.result(
        cmdId,
        'FAILED',
        decision.reason === 'MANUAL_OVERRIDE'
          ? '물리 페이더 조작 직후라 5초 동안 자동 명령을 보류합니다'
          : '잠긴 채널이라 값을 바꾸지 않습니다',
        false,
      );
    }
    const largeBoost =
      param === 'faderDb' && typeof value === 'number' && value - channel.faderDb >= 6;
    if (
      !options.confirmed &&
      (decision.action === 'NEED_CONFIRM' || (this.liveLock && decision.action === 'ALLOW' && largeBoost))
    ) {
      this.rememberPending({ cmdId, kind: 'param', channelId, param, value });
      return this.result(
        cmdId,
        'NEED_CONFIRM',
        decision.action === 'NEED_CONFIRM' ? decision.summary : '라이브 잠금 중 큰 음량 변경은 확인이 필요합니다',
        false,
        true,
      );
    }
    return this.writeParam(cmdId, state, channelId, param, value);
  }

  /** 전문가 세부 화면의 EQ·컴프·게이트·센드를 적용하고 다시 읽습니다 */
  async applyUiDetail(
    channelId: string,
    detail: ChannelDetail,
    value: DetailValue,
  ): Promise<CommandResultMessage> {
    const cmdId = `ui-detail-${Date.now()}`;
    if (this.permissionMode === 'performer') {
      return this.result(cmdId, 'FAILED', '연주자용 화면에서는 이 조작을 할 수 없습니다', false);
    }
    const adapter = this.detailAdapter();
    if (!adapter) {
      return this.result(cmdId, 'FAILED', '이 연결기는 세부 값을 다루지 못합니다', false);
    }
    const state = await this.getUiState();
    const channel = state.channels[channelId];
    if (!channel) {
      return this.result(cmdId, 'FAILED', `없는 채널입니다: ${channelId}`, false);
    }
    try {
      const snapshotId = this.snapshots.capture(state);
      await adapter.setChannelDetail(channelId, detail, value);
      const verifiedValue = await adapter.readBackDetail(channelId, detail);
      const verified = detailEquals(value, verifiedValue);
      if (verified) this.rememberSnapshot(cmdId, snapshotId);
      await this.getUiState();
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: verified ? 'APPLIED' : 'FAILED',
        ...(verified ? { undoSnapshotId: snapshotId } : {}),
        summary: verified
          ? `${channelId} 세부 값을 바꿨고 콘솔에서 확인했습니다`
          : '콘솔에서 바뀐 세부 값을 확인하지 못했습니다',
        verifiedByConsole: verified,
      };
    } catch (error) {
      return this.result(
        cmdId,
        'FAILED',
        error instanceof Error ? error.message : '세부 값을 바꾸지 못했습니다',
        false,
      );
    }
  }

  /**
   * 개인 인이어 화면이 자기 버스 센드만 바꿉니다.
   * 연주자용 화면 권한과는 따로 두고, 바꾼 뒤 콘솔에서 다시 읽습니다.
   */
  async applyIemSend(
    channelId: string,
    busIndex: number,
    field: 'levelDb' | 'muted',
    value: number | boolean,
  ): Promise<boolean> {
    const adapter = this.detailAdapter();
    if (!adapter) return false;
    const detail: ChannelDetail = { kind: 'send', busIndex, field };
    await adapter.setChannelDetail(channelId, detail, value);
    const verifiedValue = await adapter.readBackDetail(channelId, detail);
    await this.getUiState();
    return detailEquals(value, verifiedValue);
  }

  async readIemSend(
    channelId: string,
    busIndex: number,
    field: 'levelDb' | 'muted',
  ): Promise<number | boolean | null> {
    const adapter = this.detailAdapter();
    if (!adapter) return null;
    try {
      return await adapter.readBackDetail(channelId, { kind: 'send', busIndex, field });
    } catch {
      return null;
    }
  }

  /** 개인 인이어 마스터는 그 버스 마스터만 바꿉니다. 채널 센드는 그대로 둡니다 */
  async applyIemBusMaster(busIndex: number, faderDb: number): Promise<boolean> {
    if (typeof this.adapter.setBusMaster !== 'function' || typeof this.adapter.readBusMaster !== 'function') {
      return false;
    }
    await this.adapter.setBusMaster(busIndex, faderDb);
    const actual = await this.adapter.readBusMaster(busIndex);
    await this.getUiState();
    return Math.abs(actual - faderDb) <= 0.4;
  }

  /** 지금 연결된 콘솔로 개인 인이어에서 할 수 있는 조작 */
  getIemCapabilities(): IemControlCapabilities {
    if (typeof this.adapter.iemCapabilities === 'function') return this.adapter.iemCapabilities();
    const detail = this.detailAdapter() !== null;
    return {
      method: 'NONE',
      methodLabel: this.connectionTarget || '연결된 콘솔',
      sendLevel: detail,
      sendMute: detail,
      busMaster: typeof this.adapter.setBusMaster === 'function' && typeof this.adapter.readBusMaster === 'function',
      meters: typeof this.adapter.refreshMeters === 'function',
    };
  }

  async readIemBusMaster(busIndex: number): Promise<number | null> {
    if (typeof this.adapter.readBusMaster !== 'function') return null;
    try {
      return await this.adapter.readBusMaster(busIndex);
    } catch {
      return null;
    }
  }

  async getAfs2Enabled(): Promise<boolean> {
    const adapter = this.afs2Adapter();
    if (!adapter) return false;
    try {
      return await adapter.getAfs2Enabled();
    } catch {
      return false;
    }
  }

  async setAfs2Enabled(enabled: boolean): Promise<CommandResultMessage> {
    const cmdId = `ui-afs2-${Date.now()}`;
    if (this.permissionMode === 'performer') {
      return this.result(cmdId, 'FAILED', '연주자용 화면에서는 이 조작을 할 수 없습니다', false);
    }
    const adapter = this.afs2Adapter();
    if (!adapter) {
      return this.result(cmdId, 'FAILED', '이 기기에는 자동 되울림 억제(AFS2)가 없습니다', false);
    }
    try {
      await adapter.setAfs2Enabled(enabled);
      const actual = await adapter.getAfs2Enabled();
      const verified = actual === enabled;
      return this.result(
        cmdId,
        verified ? 'APPLIED' : 'FAILED',
        verified
          ? enabled
            ? '자동 되울림 억제를 켰고 콘솔에서 확인했습니다'
            : '자동 되울림 억제를 껐고 콘솔에서 확인했습니다'
          : '자동 되울림 억제 값을 콘솔에서 확인하지 못했습니다',
        verified,
      );
    } catch (error) {
      return this.result(
        cmdId,
        'FAILED',
        error instanceof Error ? error.message : '자동 되울림 억제를 바꾸지 못했습니다',
        false,
      );
    }
  }

  setRecallSafe(channelId: string, recallSafe: boolean): CommandResultMessage {
    const cmdId = `ui-safe-${Date.now()}`;
    const channel = this.state?.channels[channelId];
    if (!channel) {
      return this.result(cmdId, 'FAILED', `없는 채널입니다: ${channelId}`, false);
    }
    channel.recallSafe = recallSafe;
    this.writeAdapterRecallSafe(channelId, recallSafe);
    return this.result(
      cmdId,
      'APPLIED',
      recallSafe ? `${channelId} 채널을 보호 잠금했습니다` : `${channelId} 채널 보호 잠금을 풀었습니다`,
      true,
    );
  }

  setStyle(styleId: string): CommandResultMessage {
    this.currentStyleId = styleId;
    return this.result(`ui-style-${Date.now()}`, 'APPLIED', `스타일을 ${styleId}(으)로 바꿨습니다`, true);
  }

  /** 스타일 카드: 잠금이면 확인을 받고, 아니면 역할 규칙으로 천천히 적용합니다 */
  async applyStyle(styleId: string, confirmed = false): Promise<CommandResultMessage> {
    const cmdId = `ui-style-${Date.now()}`;
    let card;
    try {
      card = await this.styles.load(styleId);
    } catch {
      return this.result(cmdId, 'FAILED', `없는 스타일입니다: ${styleId}`, false);
    }
    if (this.permissionMode === 'performer') {
      return this.result(cmdId, 'FAILED', '연주자용 화면에서는 스타일을 바꿀 수 없습니다', false);
    }
    if (this.liveLock && !confirmed) {
      this.rememberPending({ cmdId, kind: 'style', styleId });
      return this.result(cmdId, 'NEED_CONFIRM', `${card.name} 스타일로 바꾸려면 확인이 필요합니다`, false, true);
    }
    const state = await this.getUiState();
    const snapshotId = this.snapshots.capture(state);
    try {
      // 설교·영상으로 바꾸는 순간부터 조명이 따라가지 않게, 페이더가 움직이기 전에 끕니다
      if (!card.enableAudioLightSync) this.lightSync?.setEnabled(false);
      const applied = await this.styles.apply(this.adapter, state, card, {
        ...(this.styleRampMs !== undefined ? { durationMs: this.styleRampMs } : {}),
      });
      this.currentStyleId = styleId;
      this.snapshots.markReady(snapshotId);
      this.rememberSnapshot(cmdId, snapshotId);
      // 설교·영상으로 바뀌는 순간 연동을 꺼서, 설교자 목소리에 조명이 반응하지 않게 합니다
      this.lightSync?.setEnabled(card.enableAudioLightSync);
      this.pushLog(`${card.name} 스타일로 바꿨습니다. 움직인 채널 ${applied.changed}개`, 'APPLIED', cmdId);
      await this.getUiState();
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: 'APPLIED',
        undoSnapshotId: snapshotId,
        summary: `${card.name} 스타일로 바꿨습니다`,
        verifiedByConsole: true,
      };
    } catch (error) {
      return this.result(
        cmdId,
        'FAILED',
        error instanceof Error ? error.message : '스타일을 적용하지 못했습니다',
        false,
      );
    }
  }

  async saveChannelSetup(
    rows: Array<{ channelId: string; name: string; role: string; recallSafe: boolean }>,
  ): Promise<CommandResultMessage> {
    const cmdId = `ui-setup-${Date.now()}`;
    if (this.permissionMode === 'performer') {
      return this.result(cmdId, 'FAILED', '연주자용 화면에서는 역할 표를 저장할 수 없습니다', false);
    }
    for (const row of rows) {
      const channel = this.state?.channels[row.channelId];
      if (!channel) continue;
      if (row.name !== channel.name) {
        await this.adapter.setChannelParam(row.channelId, 'name', row.name);
        const verified = String(await this.adapter.readBackParam(row.channelId, 'name'));
        if (verified !== row.name) {
          return this.result(cmdId, 'FAILED', `${row.channelId} 이름을 콘솔에서 확인하지 못했습니다`, false);
        }
        channel.name = row.name;
      }
      this.assignRole(row.channelId, row.role);
      this.setRecallSafe(row.channelId, row.recallSafe);
    }
    this.pushLog('채널 이름·역할·보호 잠금을 저장했습니다', 'APPLIED', cmdId);
    return this.result(cmdId, 'APPLIED', '채널 설정을 저장했습니다', true);
  }

  async handleCommand(cmdId: string, text: string): Promise<CommandResultMessage> {
    this.pushLog(`명령 접수: ${text}`, 'ANALYZING', cmdId);
    const state = this.state ?? (await this.refreshState());
    const routed = await this.router.route(text, {
      kind: state.kind,
      currentStyleId: this.currentStyleId,
      state,
    });
    if (!routed.ok) {
      const failed = this.withEngine(this.result(cmdId, 'FAILED', routed.message, false), routed.engineUsed);
      this.pushLog(failed.summary, 'FAILED', cmdId);
      return failed;
    }
    const applied = await this.applyRoutedCommands(cmdId, routed.commands);
    const stamped = this.withEngine(applied, routed.engineUsed);
    if (stamped.status !== 'NEED_CONFIRM') {
      this.pushLog(stamped.summary, stamped.status, cmdId);
    }
    return stamped;
  }

  /** 해석 결과를 기존 안전장치 경로로 넘깁니다 */
  private async applyRoutedCommands(cmdId: string, commands: OfflineCommand[]): Promise<CommandResultMessage> {
    if (commands.length === 1 && commands[0]?.action === 'MUTE_ALL') {
      const decision = evaluateMuteAll({ source: 'auto', type: 'MUTE_ALL' });
      this.rememberPending({ cmdId, kind: 'muteAll' });
      return this.result(
        cmdId,
        'NEED_CONFIRM',
        decision.action === 'NEED_CONFIRM' ? decision.summary : '전체 음소거는 확인이 필요합니다',
        false,
        true,
      );
    }
    if (commands.length === 1 && commands[0]?.action === 'UNDO_FILTER') {
      return this.undoLastFeedbackFilterForCommand(cmdId);
    }
    const llmCommands = commands.filter((command): command is LlmCommand => {
      return command.action !== 'MUTE_ALL' && command.action !== 'UNDO_FILTER';
    });
    if (llmCommands.length !== commands.length) {
      return this.result(cmdId, 'FAILED', '한꺼번에 처리할 수 없는 명령이 섞여 있습니다', false);
    }
    return this.applyLlmCommands(cmdId, llmCommands);
  }

  private async undoLastFeedbackFilterForCommand(cmdId: string): Promise<CommandResultMessage> {
    const undone = await this.requireFeedback().undoLastFilter();
    if (!undone) {
      return this.result(cmdId, 'FAILED', '취소할 필터가 없습니다', false);
    }
    return this.result(cmdId, 'APPLIED', `방금 잡은 ${Math.round(undone.freqHz)}Hz 필터를 취소했습니다`, true);
  }

  private withEngine(result: CommandResultMessage, engineUsed: CommandEngineUsed): CommandResultMessage {
    const label = engineUsed === 'CLOUD_AI' ? '외부 인공지능' : '오프라인 규칙';
    return {
      ...result,
      engineUsed,
      summary: `${result.summary} · 처리: ${label} (${engineUsed})`,
    };
  }

  /** 검증된 인공지능 명령을 안전장치를 거쳐 적용합니다 */
  private async applyLlmCommands(cmdId: string, commands: LlmCommand[]): Promise<CommandResultMessage> {
    const state = await this.getUiState();
    for (const command of commands) {
      if (command.action === 'APPLY_STYLE' && this.liveLock) {
        return this.applyStyle(command.styleId, false);
      }
      if (command.action === 'FADER_DELTA' || command.action === 'MUTE' || command.action === 'EQ_ADJUST' || command.action === 'FX_SEND_DELTA') {
        const channelIds = resolveTargetChannels(state, command);
        if (channelIds.length === 0) {
          return this.result(cmdId, 'FAILED', '지시하신 역할이나 채널을 찾지 못했습니다', false);
        }
        for (const channelId of channelIds) {
          const channel = state.channels[channelId];
          if (!channel) continue;
          if (channel.recallSafe || isManualOverrideActive(channel)) {
            continue;
          }
          if (command.action === 'FADER_DELTA') {
            const decision = evaluateChannelCommand(state, {
              source: 'auto',
              channelId,
              param: 'faderDb',
              value: channel.faderDb + command.deltaDb,
            });
            if (decision.action === 'NEED_CONFIRM') {
              this.rememberPending({
                cmdId,
                kind: 'boost',
                channelId,
                targetDb: channel.faderDb + command.deltaDb,
                deltaDb: command.deltaDb,
              });
              return this.result(cmdId, 'NEED_CONFIRM', decision.summary, false, true);
            }
          }
          if (command.action === 'MUTE' && command.muted && this.liveLock) {
            this.rememberPending({ cmdId, kind: 'param', channelId, param: 'mute', value: true });
            return this.result(cmdId, 'NEED_CONFIRM', '라이브 잠금 중에는 음소거를 바로 실행하지 않습니다', false, true);
          }
        }
      }
    }

    if (commands.length === 1 && commands[0]?.action === 'UNDO') {
      return this.undoLast(cmdId);
    }

    const snapshotId = this.snapshots.capture(state);
    let changed = 0;
    let skipped = 0;
    try {
      for (const command of commands) {
        if (command.action === 'UNDO') {
          return this.undoLast(cmdId);
        }
        if (command.action === 'APPLY_STYLE') {
          return this.applyStyle(command.styleId, !this.liveLock);
        }
        if (command.action === 'FEEDBACK_MODE') {
          const modeResult = this.setFeedbackMode(command.mode);
          changed += 1;
          if (modeResult.status !== 'APPLIED') {
            return this.result(cmdId, 'FAILED', modeResult.summary, false);
          }
          continue;
        }
        const channelIds = resolveTargetChannels(state, command);
        for (const channelId of channelIds) {
          const channel = state.channels[channelId];
          if (!channel || channel.recallSafe || isManualOverrideActive(channel)) {
            skipped += 1;
            continue;
          }
          if (command.action === 'FADER_DELTA') {
            const written = await this.writeParam(cmdId, state, channelId, 'faderDb', channel.faderDb + command.deltaDb);
            if (written.status !== 'APPLIED') return written;
            channel.faderDb += command.deltaDb;
            changed += 1;
          } else if (command.action === 'MUTE') {
            const written = await this.writeParam(cmdId, state, channelId, 'mute', command.muted);
            if (written.status !== 'APPLIED') return written;
            changed += 1;
          } else if (command.action === 'EQ_ADJUST') {
            const ok = await this.applyNearestEq(channelId, channel.eq, command.freqHz, command.gainDeltaDb, command.q);
            if (!ok) return this.result(cmdId, 'FAILED', `${channelId} EQ를 콘솔에서 확인하지 못했습니다`, false);
            changed += 1;
          } else if (command.action === 'FX_SEND_DELTA') {
            const send = channel.sends.find((item) => item.busIndex === command.busIndex);
            if (!send) return this.result(cmdId, 'FAILED', `${channelId} 센드를 찾지 못했습니다`, false);
            const next = Math.max(-90, Math.min(10, send.levelDb + command.deltaDb));
            const ok = await this.applyDetailValue(channelId, { kind: 'send', busIndex: command.busIndex, field: 'levelDb' }, next);
            if (!ok) return this.result(cmdId, 'FAILED', `${channelId} 센드를 콘솔에서 확인하지 못했습니다`, false);
            send.levelDb = next;
            changed += 1;
          }
        }
      }
    } catch (error) {
      return this.result(cmdId, 'FAILED', error instanceof Error ? error.message : '인공지능 명령을 적용하지 못했습니다', false);
    }

    if (changed === 0) {
      return this.result(
        cmdId,
        'FAILED',
        skipped > 0 ? '잠긴 채널이거나 방금 만진 채널이라 바꾸지 않았습니다' : '적용할 명령이 없습니다',
        false,
      );
    }
    this.snapshots.markReady(snapshotId);
    this.rememberSnapshot(cmdId, snapshotId);
    await this.getUiState();
    return {
      type: 'COMMAND_RESULT',
      cmdId,
      status: 'APPLIED',
      undoSnapshotId: snapshotId,
      summary: `인공지능 명령 ${changed}개를 적용하고 콘솔에서 확인했습니다`,
      verifiedByConsole: true,
    };
  }

  private async applyNearestEq(
    channelId: string,
    bands: Array<{ frequencyHz: number; gainDb: number; q: number }>,
    freqHz: number,
    gainDeltaDb: number,
    q: number,
  ): Promise<boolean> {
    if (bands.length === 0) return false;
    let band = 0;
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < bands.length; i += 1) {
      const distance = Math.abs((bands[i]?.frequencyHz ?? 0) - freqHz);
      if (distance < best) {
        best = distance;
        band = i;
      }
    }
    const current = bands[band];
    if (!current) return false;
    const nextGain = Math.max(-15, Math.min(15, current.gainDb + gainDeltaDb));
    const gainOk = await this.applyDetailValue(channelId, { kind: 'eq', band, field: 'gainDb' }, nextGain);
    const qOk = await this.applyDetailValue(channelId, { kind: 'eq', band, field: 'q' }, q);
    if (gainOk) current.gainDb = nextGain;
    if (qOk) current.q = q;
    return gainOk && qOk;
  }

  private async applyDetailValue(channelId: string, detail: ChannelDetail, value: DetailValue): Promise<boolean> {
    const adapter = this.detailAdapter();
    if (!adapter) return false;
    await adapter.setChannelDetail(channelId, detail, value);
    const verified = await adapter.readBackDetail(channelId, detail);
    return detailEquals(value, verified);
  }

  async confirmPending(cmdId: string): Promise<CommandResultMessage> {
    const pending = this.pending.get(cmdId);
    if (!pending) {
      return this.result(cmdId, 'FAILED', '확인할 명령이 없습니다', false);
    }
    if (Date.now() > pending.expiresAt) {
      this.pending.delete(cmdId);
      this.markLogConfirmed(cmdId);
      const expired = this.result(cmdId, 'FAILED', '확인 시간이 15초를 지나 적용하지 않았습니다', false);
      this.pushLog(expired.summary, 'FAILED', cmdId);
      return expired;
    }
    this.pending.delete(cmdId);
    this.markLogConfirmed(cmdId);
    if (pending.kind === 'style' && pending.styleId) {
      return this.applyStyle(pending.styleId, true);
    }
    if (pending.kind === 'param' && pending.channelId && pending.param !== undefined && pending.value !== undefined) {
      return this.applyUiParam(pending.channelId, pending.param, pending.value, {
        confirmed: true,
        manual: true,
      });
    }
    if (pending.kind === 'muteAll') {
      return this.applyMuteAll(cmdId);
    }
    if (pending.kind === 'boost' && pending.channelId && pending.targetDb !== undefined) {
      const state = await this.getUiState();
      return this.writeParam(cmdId, state, pending.channelId, 'faderDb', pending.targetDb);
    }
    return this.result(cmdId, 'FAILED', '확인할 명령을 실행하지 못했습니다', false);
  }

  cancelPending(cmdId: string): CommandResultMessage {
    this.pending.delete(cmdId);
    this.markLogConfirmed(cmdId);
    const result = this.result(cmdId, 'FAILED', '확인이 필요한 명령을 취소했습니다', false);
    this.pushLog(result.summary, 'FAILED', cmdId);
    return result;
  }

  async undoByTarget(cmdId: string, undoSnapshotId?: string): Promise<CommandResultMessage> {
    const snapshotId = undoSnapshotId ?? this.getLastSnapshotId();
    if (!snapshotId) {
      return this.result(cmdId, 'FAILED', '되돌릴 기록이 없습니다', false);
    }
    if (!this.snapshots.isFresh(snapshotId, UNDO_DEADLINE_MS)) {
      this.clearSnapshot();
      return this.result(cmdId, 'FAILED', '1초가 지나 되돌릴 수 없습니다', false);
    }
    try {
      const restored = await this.snapshots.undo(snapshotId, this.adapter);
      this.clearSnapshot();
      this.state = restored;
      let verified = true;
      for (const channel of Object.values(restored.channels)) {
        const actual = Number(await this.adapter.readBackParam(channel.channelId, 'faderDb'));
        if (!nearlyEqual(actual, channel.faderDb, 0.3)) {
          verified = false;
          break;
        }
      }
      return {
        type: 'COMMAND_RESULT',
        cmdId,
        status: verified ? 'APPLIED' : 'FAILED',
        undoSnapshotId: snapshotId,
        summary: verified ? '직전 명령을 되돌렸습니다' : '되돌린 뒤 콘솔 값이 맞지 않습니다',
        verifiedByConsole: verified,
      };
    } catch (error) {
      return this.result(cmdId, 'FAILED', error instanceof Error ? error.message : '되돌리기에 실패했습니다', false);
    }
  }

  private async undoLast(cmdId: string): Promise<CommandResultMessage> {
    return this.undoByTarget(this.lastAppliedCmdId ?? cmdId, this.getLastSnapshotId() ?? undefined);
  }

  private async boostRole(
    cmdId: string,
    roleQuery: string,
    deltaDb: number,
  ): Promise<CommandResultMessage> {
    const state = await this.refreshState();
    for (const item of Object.values(state.channels)) {
      const kept = this.state?.channels[item.channelId];
      if (kept) {
        item.role = kept.role;
        item.manualOverrideUntil = kept.manualOverrideUntil;
        item.recallSafe = kept.recallSafe;
      }
    }
    const channel = Object.values(state.channels).find((item) =>
      roleMatches(roleQuery, item.role, item.name),
    );
    if (!channel) {
      return this.result(cmdId, 'FAILED', `${roleQuery} 역할 채널을 찾지 못했습니다`, false);
    }
    const current = Number(await this.adapter.readBackParam(channel.channelId, 'faderDb'));
    channel.faderDb = current;
    const target = current + deltaDb;
    const decision = evaluateChannelCommand(state, {
      source: 'auto',
      channelId: channel.channelId,
      param: 'faderDb',
      value: target,
    });
    if (decision.action === 'SKIP') {
      const reason =
        decision.reason === 'MANUAL_OVERRIDE'
          ? '물리 페이더 조작 직후라 5초 동안 자동 명령을 보류합니다'
          : '잠긴 채널이라 자동 명령을 적용하지 않습니다';
      return this.result(cmdId, 'FAILED', reason, false);
    }
    if (decision.action === 'NEED_CONFIRM') {
      this.rememberPending({
        cmdId,
        kind: 'boost',
        channelId: channel.channelId,
        targetDb: target,
        roleQuery,
        deltaDb,
      });
      return this.result(cmdId, 'NEED_CONFIRM', decision.summary, false, true);
    }
    const written = await this.writeParam(cmdId, state, channel.channelId, 'faderDb', target);
    if (written.status === 'APPLIED') {
      written.summary = `${channel.channelId} 페이더를 ${deltaDb} dB 올렸습니다`;
    }
    return written;
  }

  private async writeParam(
    cmdId: string,
    state: ConsoleState,
    channelId: string,
    param: ChannelParam,
    value: ChannelParamValue,
  ): Promise<CommandResultMessage> {
    const snapshotId = this.snapshots.capture(state);
    await this.adapter.setChannelParam(channelId, param, value);
    const verifiedValue = await this.adapter.readBackParam(channelId, param);
    const verified =
      typeof value === 'number' && typeof verifiedValue === 'number'
        ? nearlyEqual(verifiedValue, value, 0.3)
        : verifiedValue === value;
    if (verified) {
      this.rememberSnapshot(cmdId, snapshotId);
    }
    return {
      type: 'COMMAND_RESULT',
      cmdId,
      status: verified ? 'APPLIED' : 'FAILED',
      ...(verified ? { undoSnapshotId: snapshotId } : {}),
      summary: verified ? `${channelId} ${param} 값을 바꿨고 콘솔에서 확인했습니다` : '콘솔에서 바뀐 값을 확인하지 못했습니다',
      verifiedByConsole: verified,
    };
  }

  private async applyMuteAll(cmdId: string): Promise<CommandResultMessage> {
    const state = await this.getUiState();
    const snapshotId = this.snapshots.capture(state);
    for (const channel of Object.values(state.channels)) {
      if (channel.recallSafe) continue;
      await this.adapter.setChannelParam(channel.channelId, 'mute', true);
      const verified = Boolean(await this.adapter.readBackParam(channel.channelId, 'mute'));
      if (!verified) {
        return this.result(cmdId, 'FAILED', `${channel.channelId} 음소거를 콘솔에서 확인하지 못했습니다`, false);
      }
    }
    this.rememberSnapshot(cmdId, snapshotId);
    const result = {
      type: 'COMMAND_RESULT' as const,
      cmdId,
      status: 'APPLIED' as const,
      undoSnapshotId: snapshotId,
      summary: '전체 음소거를 실행하고 콘솔에서 확인했습니다',
      verifiedByConsole: true,
    };
    this.pushLog(result.summary, 'APPLIED', cmdId);
    return result;
  }

  private rememberSnapshot(cmdId: string, snapshotId: string): void {
    this.snapshots.markReady(snapshotId);
    this.lastAppliedCmdId = cmdId;
    this.lastSnapshotId = snapshotId;
    this.lastSnapshotAt = Date.now();
  }

  private clearSnapshot(): void {
    this.lastSnapshotId = null;
    this.lastSnapshotAt = null;
  }

  private detailAdapter(): DetailAdapter | null {
    const adapter = this.adapter as DetailAdapter;
    if (typeof adapter.setChannelDetail === 'function' && typeof adapter.readBackDetail === 'function') {
      return adapter;
    }
    return null;
  }

  private afs2Adapter(): Afs2Adapter | null {
    const adapter = this.adapter as Afs2Adapter;
    if (typeof adapter.setAfs2Enabled === 'function' && typeof adapter.getAfs2Enabled === 'function') {
      return adapter;
    }
    return null;
  }

  private writeAdapterRecallSafe(channelId: string, recallSafe: boolean): void {
    if (this.adapter instanceof OscConsoleAdapter) {
      this.adapter.setChannelRecallSafe(channelId, recallSafe);
      return;
    }
    const maybeUi = this.adapter as { setChannelRecallSafe?: (id: string, safe: boolean) => void };
    maybeUi.setChannelRecallSafe?.(channelId, recallSafe);
  }

  private handlePhysicalFader(channelId: string): void {
    const channel = this.state?.channels[channelId];
    if (!channel) return;
    markManualOverride(channel);
    if (this.adapter instanceof OscConsoleAdapter) {
      this.adapter.setManualOverrideUntil(channelId, channel.manualOverrideUntil);
    }
    this.physicalHook?.();
  }

  private result(
    cmdId: string,
    status: CommandResultMessage['status'],
    summary: string,
    verifiedByConsole: boolean,
    pendingConfirm = false,
  ): CommandResultMessage {
    if (pendingConfirm) {
      this.pushLog(summary, 'NEED_CONFIRM', cmdId, true);
    }
    return { type: 'COMMAND_RESULT', cmdId, status, summary, verifiedByConsole };
  }

  private pushLog(
    text: string,
    status: UiLogEntry['status'],
    cmdId?: string,
    pendingConfirm = false,
  ): void {
    const entry: UiLogEntry = {
      id: `log-${Date.now()}-${this.logs.length}`,
      timestamp: Date.now(),
      text,
    };
    if (status) entry.status = status;
    if (cmdId) entry.cmdId = cmdId;
    if (pendingConfirm) entry.pendingConfirm = true;
    this.logs.push(entry);
    if (this.logs.length > 80) this.logs.shift();
  }

  private markLogConfirmed(cmdId: string): void {
    for (const item of this.logs) {
      if (item.cmdId === cmdId) item.pendingConfirm = false;
    }
  }
}
