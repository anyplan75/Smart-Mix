/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 스마트 인터컴 양방향 통신 규격 (JSON).
 * 연출·음향·스태프가 글로 명령을 보내고,
 * 허브가 받았는지·적용됐는지·되돌릴 수 있는지를 주고받습니다.
 */

/** 생존 확인 주기. 5초마다 PING을 보내고 PONG을 기다립니다 */
export const HEARTBEAT_INTERVAL_MS = 5000;

/** 명령을 보내는 사람의 역할 */
export type IntercomSenderRole = 'DIRECTOR' | 'AUDIO_ENG' | 'STAFF';

export interface IntercomSender {
  name: string;
  role: IntercomSenderRole;
}

/** 살아 있는지 묻는 신호 */
export interface HeartbeatPingMessage {
  type: 'HEARTBEAT_PING';
  timestamp: number;
}

/** 살아 있다는 응답 */
export interface HeartbeatPongMessage {
  type: 'HEARTBEAT_PONG';
  timestamp: number;
}

/** 사람이 보낸 조작 요청 */
export interface CommandRequestMessage {
  type: 'COMMAND_REQUEST';
  /** 이 명령을 나중에 ACK·결과와 짝짓는 번호 */
  cmdId: string;
  sender: IntercomSender;
  /** 사람이 적은 문장. 예: "설교 마이크 조금 키워" */
  text: string;
  /**
   * 화면의 [보내기]처럼 명령 단추로 보낸 경우 true.
   * true가 아니면 「콘솔아」 또는 「음향」으로 시작해야 명령으로 받습니다.
   */
  isCommandButton?: boolean;
  timestamp: number;
}

/** 요청을 받았다는 1차 응답 */
export type CommandAckStatus = 'ANALYZING' | 'REJECTED_AUTH';

export interface CommandAckMessage {
  type: 'COMMAND_ACK';
  cmdId: string;
  status: CommandAckStatus;
}

/** 분석·적용이 끝난 뒤의 최종 결과 */
export type CommandResultStatus = 'APPLIED' | 'NEED_CONFIRM' | 'FAILED';

/** 명령을 해석한 쪽. 외부 인공지능 또는 오프라인 규칙 */
export type CommandEngineUsed = 'CLOUD_AI' | 'OFFLINE_RULE';

export interface CommandResultMessage {
  type: 'COMMAND_RESULT';
  cmdId: string;
  status: CommandResultStatus;
  /** 되돌리기에 쓰는 스냅샷 번호. 적용됐을 때만 있을 수 있음 */
  undoSnapshotId?: string;
  /** 사람이 읽을 한 줄 요약 */
  summary: string;
  /** 콘솔에서 실제로 값이 바뀐 것을 확인했는지 */
  verifiedByConsole: boolean;
  /** 어떤 해석기가 이 명령을 처리했는지 */
  engineUsed?: CommandEngineUsed;
}

/**
 * 확인이 필요한 명령을 실행합니다.
 * cmdId 또는 undoSnapshotId 중 하나로 대상을 가리킵니다.
 */
export type CommandConfirmMessage = {
  type: 'COMMAND_CONFIRM';
  timestamp: number;
} & (
  | { cmdId: string; undoSnapshotId?: never }
  | { undoSnapshotId: string; cmdId?: never }
);

/**
 * 이미 적용한 명령을 되돌립니다.
 * cmdId 또는 undoSnapshotId 중 하나로 대상을 가리킵니다.
 */
export type CommandUndoMessage = {
  type: 'COMMAND_UNDO';
  timestamp: number;
} & (
  | { cmdId: string; undoSnapshotId?: never }
  | { undoSnapshotId: string; cmdId?: never }
);

/** 인터컴으로 오가는 JSON 메시지 전체 */
export type IntercomMessage =
  | HeartbeatPingMessage
  | HeartbeatPongMessage
  | CommandRequestMessage
  | CommandAckMessage
  | CommandResultMessage
  | CommandConfirmMessage
  | CommandUndoMessage;
