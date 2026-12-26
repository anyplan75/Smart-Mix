/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 표준 음향 제어 모델.
 * 특정 믹서(X32, UI24R 등)의 내부 이름에 묶이지 않고,
 * 채널·버스·EQ·컴프를 같은 모양으로 다루기 위한 공통 타입입니다.
 */

/** 이 허브가 다룰 수 있는 콘솔 기기 종류 */
export type ConsoleKind = 'X32' | 'M32' | 'XR16' | 'UI24R' | 'UI12' | 'SI_PERFORMER';

/** 콘솔과의 연결 상태 */
export type ConsoleConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error';

/**
 * 기기가 가진 능력.
 * 채널이 몇 개인지, 피드백 억제기가 있는지처럼
 * "이 믹서가 무엇을 할 수 있는지"를 숫자와 예/아니오로 적습니다.
 */
export interface ConsoleCapabilities {
  /** 입력 채널 수 */
  channelCount: number;
  /** 버스(보조 출력) 수 */
  busCount: number;
  /** 채널당 EQ 밴드 수 */
  eqBandCount: number;
  /** 내장 피드백 억제기(AFS2 등)가 있는지. 화면이 쓰는 이름입니다 */
  hasFeedbackSuppressor: boolean;
  /** 내장 자동 되울림 억제기가 있는지. hasFeedbackSuppressor 와 같은 뜻입니다 */
  hasBuiltInAfs: boolean;
}

/** EQ 한 밴드의 현재 값 */
export interface EqBandState {
  /** 중심 주파수 (Hz) */
  frequencyHz: number;
  /** 올리거나 내린 양 (dB) */
  gainDb: number;
  /** 폭 (Q). 클수록 좁게 깎거나 올립니다 */
  q: number;
  /** 이 밴드가 켜져 있는지 */
  enabled: boolean;
}

/** 컴프레서(큰 소리를 눌러 주는 장치) 상태 */
export interface CompressorState {
  enabled: boolean;
  /** 이 크기보다 큰 소리부터 누르기 시작 (dB) */
  thresholdDb: number;
  /** 누르는 비율. 예: 4이면 4:1 */
  ratio: number;
  attackMs: number;
  releaseMs: number;
  /** 누른 뒤 다시 올려 주는 양 (dB) */
  makeupGainDb: number;
}

/** 채널에서 버스로 보내는 양 */
export interface ChannelSendState {
  /** 대상 버스 번호. 0부터 시작 */
  busIndex: number;
  levelDb: number;
  muted: boolean;
}

/** 게이트(작은 소리를 잘라 주는 장치) 상태 */
export interface GateState {
  enabled: boolean;
  /** 이 크기보다 작은 소리를 줄이기 시작 (dB) */
  thresholdDb: number;
  /** 줄이는 양 (dB) */
  rangeDb: number;
}

/**
 * 채널 하나의 현재 상태.
 * AI가 값을 바꾸기 전에 "지금 믹서가 이렇게 되어 있다"를 담습니다.
 */
export interface ChannelState {
  /** 채널을 구분하는 번호. 예: "ch01" */
  channelId: string;
  /** 믹서에 적힌 이름 */
  name: string;
  /** 역할 표찰. 예: "설교", "인도자". 스타일 규칙과 연결됩니다 */
  role: string;
  /**
   * 채널 보호 잠금.
   * true이면 장면(씬)을 불러와도 이 채널 값은 유지합니다.
   */
  recallSafe: boolean;
  /**
   * 사람이 페이더를 직접 만진 뒤,
   * AI가 다시 건드려도 되는 시각 (밀리초, Unix time).
   * 이 시각 전에는 물리 조작이 우선입니다. 없으면 null.
   */
  manualOverrideUntil: number | null;
  /** 페이더 위치 (dB). 0이 유니티(원래 크기) */
  faderDb: number;
  mute: boolean;
  /** 프리앰프 게인 (dB) */
  gainDb: number;
  /** 저역 통과 차단 주파수 (Hz). 이보다 낮은 소리를 줄입니다 */
  hpfHz: number;
  eq: EqBandState[];
  compressor: CompressorState;
  gate: GateState;
  sends: ChannelSendState[];
}

/** 마스터(전체 출력) 상태 */
export interface MasterOutputState {
  faderDb: number;
  mute: boolean;
}

/** 버스(보조 출력) 하나의 마스터 상태. 채널 센드와는 따로 움직입니다 */
export interface BusOutputState {
  /** 버스 번호. 0부터 시작 */
  busIndex: number;
  faderDb: number;
  mute: boolean;
}

/**
 * 콘솔 전체의 현재 상태.
 * 기기 종류, 연결 여부, 모든 채널, 마스터, 버스 마스터를 한곳에 모읍니다.
 */
export interface ConsoleState {
  kind: ConsoleKind;
  connection: ConsoleConnectionState;
  /** 이 기기의 능력. 채널 수 등을 여기서 확인합니다 */
  capabilities: ConsoleCapabilities;
  /** 채널 번호 → 채널 상태 */
  channels: Record<string, ChannelState>;
  master: MasterOutputState;
  /** 버스 마스터. 채널에서 버스로 보내는 센드 값과는 별개입니다 */
  buses: BusOutputState[];
}
