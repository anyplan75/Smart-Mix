/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 엔진 입구.
 * 가상 콘솔, 기기별 연결기, 안전장치를 여기서 내보냅니다.
 * 실제 공연장 콘솔 없이도 시험할 수 있습니다.
 */

import {
  DEFAULT_ROLE_LABELS,
  HEARTBEAT_INTERVAL_MS,
  type ConsoleState,
  type IntercomMessage,
  type StyleProfile,
} from '@console-ai-hub/shared';

export type {
  BaseConsoleAdapter,
  ChannelParam,
  ChannelParamValue,
  PhysicalChangeCallback,
  PhysicalChangeEvent,
} from './adapters/base-adapter.js';
export { ReadBackMismatchError, verifyReadBack } from './adapters/base-adapter.js';
export { Xr16Adapter, XR16_OSC_PORT } from './adapters/xr16.js';
export { X32M32Adapter, X32_OSC_PORT } from './adapters/x32-m32.js';
export { UiSeriesAdapter, UI_SERIES_DEFAULT_PORT } from './adapters/ui-series.js';
export { OscConsoleAdapter, XREMOTE_INTERVAL_MS } from './adapters/osc-console-adapter.js';
export {
  MANUAL_OVERRIDE_MS,
  DANGEROUS_BOOST_DB,
  evaluateChannelCommand,
  evaluateMuteAll,
  filterAutomatableChannels,
  markManualOverride,
  isManualOverrideActive,
} from './core/safety-guard.js';
export { SnapshotStore, UNDO_DEADLINE_MS } from './core/snapshot.js';
export { rampChannelFader, DEFAULT_RAMP_MS } from './core/ramper.js';
export { MockXr16 } from './simulator/mock-xr16.js';
export { MockUi24r, MOCK_UI24R_PORT } from './simulator/mock-ui24r.js';
export { createDefaultConsoleState } from './core/default-state.js';
export { parseStage1Command } from './core/command-parser.js';
export {
  LlmClient,
  LLM_TIMEOUT_MS,
  LLM_MAX_DELTA_DB,
  LLM_SYSTEM_PROMPT,
  buildConsoleContext,
  parseLlmCommands,
  resolveTargetChannels,
} from './ai/llm-client.js';
export type { LlmCommand, LlmAnalyzeResult, ConsoleContextInput } from './ai/llm-client.js';
export { parseOfflineRule } from './ai/offline-rule.js';
export type { OfflineCommand, OfflineParseResult } from './ai/offline-rule.js';
export { CommandRouter } from './ai/command-router.js';
export type { EngineUsed, RoutedCommandResult } from './ai/command-router.js';
export { Stage1Engine } from './core/stage1-engine.js';
export {
  StyleEngine,
  defaultStylesDir,
  defaultStyleDocuments,
  approximateEqRules,
  roleMatchesAny,
  DEFAULT_STYLE_IDS,
} from './style/style-engine.js';
export type { StyleDocument, StyleCard, StylePlan } from './style/style-engine.js';
export {
  FeedbackEngine,
  FEEDBACK_MODE_OFF,
  FEEDBACK_MODE_SOUNDCHECK,
  FEEDBACK_MODE_LIVE_PROTECT,
  DEFAULT_HOLD_MS,
  DEFAULT_MAX_LIVE_CUT_DB,
} from './style/feedback.js';
export type { FeedbackMode, RtaFrame, AppliedFilter } from './style/feedback.js';
export {
  IntercomWsServer,
  INTERCOM_WS_PORT,
  INTERCOM_WAKE_WORDS,
  acceptIntercomCommand,
} from './server/intercom-ws.js';
export { CONFIRM_TTL_MS } from './core/stage1-engine.js';
export { UiWsServer, UI_WS_PORT, METER_INTERVAL_MS } from './server/ui-ws.js';
export { STATIC_HTTP_PORT } from './server/static-host.js';
export {
  LightBridge,
  LIGHT_WS_PORT,
  LIGHT_OSC_PORT,
  LIGHT_SEND_LIMIT_PER_SEC,
} from './server/light-bridge.js';
export {
  LightRuleEngine,
  DEFAULT_LIGHT_RULE_IDS,
  CHORUS_PRESET_COOLDOWN_MS,
  CHORUS_PRESET_HOLD_MS,
} from './audio/light-rule-engine.js';
export { LightSyncLoop, LIGHT_LOOP_INTERVAL_MS, channelNumberFromId } from './audio/light-sync-loop.js';
export { LightSyncRuntime, rolesFromChannels } from './audio/light-sync-runtime.js';
export { UiRuntime } from './server/ui-runtime.js';
export {
  MockAudioDevice,
  MOCK_AUDIO_SAMPLE_RATE,
  MOCK_AUDIO_DEVICE_ID,
  KEYBOARD_SCALE_HZ,
  getLiveMockAudio,
  setMockTalkMode,
} from './simulator/mock-audio.js';
export {
  listAudioDevices,
  openAudioStream,
  createAnalysisWorker,
  bandEnergyDb,
  detectPitchHz,
  followEnvelope,
  analyzeChannel,
  LightRuleEvaluator,
  ANALYSIS_FRAME_SIZE,
  ANALYSIS_SAMPLE_RATE,
} from './audio/multitrack-analyzer.js';
export {
  USB_CAPTURE_FRAMES_PER_BUFFER,
  USB_CAPTURE_SAMPLE_RATE,
} from './audio/usb-capture.js';
export type { AudioChannelStream, AudioDeviceInfo, ChannelAnalysis } from './audio/multitrack-analyzer.js';

/** 엔진이 들고 있을 최소 상태 */
export interface EngineSkeletonState {
  console: ConsoleState | null;
  lastIntercom: IntercomMessage | null;
  style: StyleProfile | null;
}

/** 뼈대가 살아 있는지 확인하는 짧은 정보 */
export function getEngineSkeletonInfo(): {
  name: string;
  heartbeatIntervalMs: number;
  roleCount: number;
} {
  return {
    name: 'console-ai-hub-engine',
    heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
    roleCount: DEFAULT_ROLE_LABELS.length,
  };
}
