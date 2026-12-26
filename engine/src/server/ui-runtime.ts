/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 화면에서 고른 콘솔에 맞춰 가상 서버나 실제 연결기를 바꿉니다.
 */

import type { ConsoleKind } from '@console-ai-hub/shared';
import { UiSeriesAdapter } from '../adapters/ui-series.js';
import { X32M32Adapter } from '../adapters/x32-m32.js';
import { Xr16Adapter } from '../adapters/xr16.js';
import type { BaseConsoleAdapter } from '../adapters/base-adapter.js';
import { Stage1Engine } from '../core/stage1-engine.js';
import { MockUi24r, MOCK_UI24R_PORT } from '../simulator/mock-ui24r.js';
import { MockXr16 } from '../simulator/mock-xr16.js';
import { SiPerformerAdapter } from '../adapters/si-performer.js';
import { MOCK_SI_PERFORMER_PORT, MockSiPerformer } from '../simulator/mock-si-performer.js';

export type UiConsoleTarget =
  | 'M32'
  | 'X32'
  | 'XR16'
  | 'UI24R'
  | 'UI12'
  | 'SI_PERFORMER'
  | 'MOCK_XR16'
  | 'MOCK_UI24R'
  | 'MOCK_SI_PERFORMER';

export class UiRuntime {
  engine: Stage1Engine;
  private mockXr16: MockXr16 | null = null;
  private mockUi: MockUi24r | null = null;
  private mockSi: MockSiPerformer | null = null;

  constructor(engine: Stage1Engine) {
    this.engine = engine;
  }

  async startDefault(): Promise<void> {
    this.mockXr16 = new MockXr16();
    await this.mockXr16.start();
    await this.engine.start();
    this.seedRoles();
    this.engine.setConnectionInfo('MOCK_XR16', '127.0.0.1');
  }

  async stop(): Promise<void> {
    await this.engine.stop();
    await this.stopMocks();
  }

  async connectConsole(target: UiConsoleTarget, host: string): Promise<void> {
    const address = host.trim() || '127.0.0.1';
    await this.engine.stop();
    await this.stopMocks();

    if (target === 'MOCK_XR16') {
      this.mockXr16 = new MockXr16();
      await this.mockXr16.start();
    }
    if (target === 'MOCK_UI24R') {
      this.mockUi = new MockUi24r();
      await this.mockUi.start();
    }
    if (target === 'MOCK_SI_PERFORMER') {
      this.mockSi = new MockSiPerformer();
      await this.mockSi.start();
    }

    const adapter = this.makeAdapter(target, address);
    await this.engine.replaceAdapter(adapter);
    this.engine.setOfflinePrep(false);
    this.engine.setConnectionInfo(target, address);
    if (target === 'MOCK_XR16' || target === 'MOCK_UI24R' || target === 'MOCK_SI_PERFORMER') {
      this.seedRoles();
    }
  }

  async enterOfflinePrep(): Promise<void> {
    this.engine.setOfflinePrep(true);
  }

  /** 가상 XR16 스펙트럼을 평평하게 되돌립니다. 다시 넣을 때 급상승을 만들기 위해 씁니다 */
  clearMockFeedback(): boolean {
    if (!this.mockXr16) return false;
    this.mockXr16.clearFeedback();
    return true;
  }

  /** 가상 XR16에 시험용 되울림 봉우리를 넣습니다 */
  injectMockFeedback(freqHz: number, levelDb: number): boolean {
    if (!this.mockXr16) return false;
    this.mockXr16.injectFeedback(freqHz, levelDb);
    return true;
  }

  private makeAdapter(target: UiConsoleTarget, host: string): BaseConsoleAdapter {
    if (target === 'XR16' || target === 'MOCK_XR16') {
      return new Xr16Adapter({ host, timeoutMs: 2500 });
    }
    if (target === 'X32' || target === 'M32') {
      return new X32M32Adapter({ host, kind: target, timeoutMs: 2500 });
    }
    if (target === 'SI_PERFORMER' || target === 'MOCK_SI_PERFORMER') {
      return new SiPerformerAdapter({
        host,
        ...(target === 'MOCK_SI_PERFORMER' ? { port: MOCK_SI_PERFORMER_PORT } : {}),
        timeoutMs: 2500,
      });
    }
    const kind: ConsoleKind = target === 'UI12' ? 'UI12' : 'UI24R';
    const port = target === 'MOCK_UI24R' ? MOCK_UI24R_PORT : 80;
    return new UiSeriesAdapter({ host, port, kind, timeoutMs: 2500 });
  }

  private seedRoles(): void {
    this.engine.assignRole('ch01', '인도자');
    this.engine.assignRole('ch02', '보컬');
    this.engine.assignRole('ch03', '건반');
    this.engine.assignRole('ch04', '설교자');
  }

  private async stopMocks(): Promise<void> {
    if (this.mockXr16) {
      await this.mockXr16.stop();
      this.mockXr16 = null;
    }
    if (this.mockUi) {
      await this.mockUi.stop();
      this.mockUi = null;
    }
    if (this.mockSi) {
      await this.mockSi.stop();
      this.mockSi = null;
    }
  }
}
