/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 명령이 들어오면 외부 인공지능을 먼저 부르고,
 * 인터넷·열쇠·시간 문제가 있으면 바로 오프라인 규칙으로 넘어갑니다.
 */

import type { ConsoleContextInput, LlmClient } from './llm-client.js';
import { parseOfflineRule, type OfflineCommand } from './offline-rule.js';

export type EngineUsed = 'CLOUD_AI' | 'OFFLINE_RULE';

export type RoutedCommandResult =
  | { ok: true; engineUsed: EngineUsed; commands: OfflineCommand[]; cloudReason?: string }
  | { ok: false; engineUsed: EngineUsed; message: string; cloudReason?: string };

export class CommandRouter {
  constructor(private readonly llm: LlmClient) {}

  /** 1순위 외부 인공지능, 실패하면 2순위 오프라인 규칙 */
  async route(text: string, context: ConsoleContextInput): Promise<RoutedCommandResult> {
    const cloud = await this.llm.analyze(text, context);
    if (cloud.ok) {
      return { ok: true, engineUsed: 'CLOUD_AI', commands: cloud.commands };
    }

    const offline = parseOfflineRule(text);
    if (offline.ok) {
      return {
        ok: true,
        engineUsed: 'OFFLINE_RULE',
        commands: offline.commands,
        cloudReason: cloud.reason,
      };
    }

    return {
      ok: false,
      engineUsed: 'OFFLINE_RULE',
      message: offline.message,
      cloudReason: cloud.reason,
    };
  }
}
