/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 화면 뼈대.
 * 1단계에서는 shared 타입이 여기서 불러와지는지만 확인합니다.
 * 실제 화면·버튼은 다음 단계에서 만듭니다.
 */

import {
  DEFAULT_ROLE_LABELS,
  type ChannelState,
  type CommandRequestMessage,
  type ConsoleState,
} from '@console-ai-hub/shared';

/** 화면이 나중에 보여 줄 최소 상태. 아직 그리지 않습니다 */
export interface UiSkeletonState {
  console: ConsoleState | null;
  selectedChannel: ChannelState | null;
  pendingCommand: CommandRequestMessage | null;
}

/** 뼈대가 살아 있는지 확인하는 짧은 정보 */
export function getUiSkeletonInfo(): {
  name: string;
  roleCount: number;
} {
  return {
    name: 'console-ai-hub-ui',
    roleCount: DEFAULT_ROLE_LABELS.length,
  };
}
