/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 엔진 뼈대.
 * 1단계에서는 shared 타입이 여기서 불러와지는지만 확인합니다.
 * 실제 콘솔 제어·AI 분석은 다음 단계에서 서버 쪽에 넣습니다.
 */

import {
  DEFAULT_ROLE_LABELS,
  HEARTBEAT_INTERVAL_MS,
  type ConsoleState,
  type IntercomMessage,
  type StyleProfile,
} from '@console-ai-hub/shared';

/** 엔진이 들고 있을 최소 상태. 아직 기기에 연결하지 않습니다 */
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
