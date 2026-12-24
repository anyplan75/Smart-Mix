/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 */

import { DEFAULT_ROLE_LABELS } from '@console-ai-hub/shared';

export function getUiSkeletonInfo(): {
  name: string;
  roleCount: number;
} {
  return {
    name: 'console-ai-hub-ui',
    roleCount: DEFAULT_ROLE_LABELS.length,
  };
}
