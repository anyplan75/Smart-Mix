/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * shared 패키지의 입구입니다.
 * engine과 ui는 여기서 타입을 가져갑니다.
 */

export type {
  ConsoleKind,
  ConsoleConnectionState,
  ConsoleCapabilities,
  EqBandState,
  CompressorState,
  ChannelSendState,
  GateState,
  ChannelState,
  MasterOutputState,
  BusOutputState,
  ConsoleState,
} from './types/console-model.js';

export type {
  IntercomSenderRole,
  IntercomSender,
  HeartbeatPingMessage,
  HeartbeatPongMessage,
  CommandRequestMessage,
  CommandAckStatus,
  CommandAckMessage,
  CommandResultStatus,
  CommandEngineUsed,
  CommandResultMessage,
  CommandConfirmMessage,
  CommandUndoMessage,
  IntercomMessage,
} from './types/intercom-proto.js';

export { HEARTBEAT_INTERVAL_MS } from './types/intercom-proto.js';

export type {
  RoleLabel,
  EqBandRule,
  CompressorRule,
  StyleRule,
  StyleProfile,
  StyleApplyPreview,
  LiveStyleCard,
} from './types/style-model.js';

export { DEFAULT_ROLE_LABELS, LIVE_STYLE_CARDS, LIVE_ROLE_OPTIONS } from './types/style-model.js';

export type {
  LightHitGroup,
  LightColorSource,
  LightMood,
  MusicPlayState,
  LightPulseMessage,
  LightColorShiftMessage,
  LightBpmSyncMessage,
  LightPresetTriggerMessage,
  MusicStateMessage,
  ManualOverrideMessage,
  LightSyncStateMessage,
  LightMessage,
  LightInboundMessage,
  FreqBandCondition,
  PitchCondition,
  CompositeCondition,
  AudioLightCondition,
  AudioLightRule,
} from './types/light-proto.js';

export { clampUnit } from './types/light-proto.js';

export type {
  IemBusConfig,
  IemBusControl,
  IemControlCapabilities,
  IemControlMethod,
  IemGuideBusInput,
  IemGuideCard,
  IemHiqnetRoute,
} from './types/iem-model.js';
export {
  defaultSiPerformerRoute,
  IEM_NO_CONTROL,
  iemUnsupportedLabels,
  busIndexFromId,
  busIdFromIndex,
  buildIemGuideCards,
  buildIemUrl,
  IEM_GUIDE_PATH,
  isFieldLanHost,
} from './types/iem-model.js';
export {
  SI_BUS_MASTER_OBJECT,
  SI_CHANNEL_GAIN_PID,
  SI_CHANNEL_NAMES_OBJECT,
  SI_MASTER_SENDS_OBJECT,
  SI_PERFORMER_PROFILE,
  siBusMasterLevelPid,
  siBusMasterOnPid,
  siChannelObject,
  siMixSendsObject,
} from './types/hiqnet-map.js';
export type {
  IemPersonalPreset,
  IemPresetApplyTarget,
  IemPresetCaptureInput,
  IemPresetPlan,
  IemPresetSend,
} from './types/iem-preset.js';
export {
  captureIemPreset,
  IEM_PRESET_DEFAULT_NAME,
  IEM_PRESET_LAST_NAME_KEY,
  IEM_PRESET_MAX_PER_BUS,
  IEM_PRESET_STORAGE_PREFIX,
  iemPresetStorageKey,
  normalizeIemPresetName,
  parseIemPresetList,
  planIemPresetApply,
  removeIemPreset,
  upsertIemPreset,
} from './types/iem-preset.js';
