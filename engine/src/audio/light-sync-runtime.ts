/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 화면과 현장 엔진이 같이 쓰는 소리-조명 연동 손잡이입니다.
 * 켜기/끄기, 입력 장치, 규칙 감도와 반응 정도를 여기서 바꿉니다.
 */

import { listAudioDevices, type AudioDeviceInfo } from './multitrack-analyzer.js';
import { LightRuleEngine, type LightChannelRole, type LightRuleUiState } from './light-rule-engine.js';
import { LightSyncLoop, channelNumberFromId } from './light-sync-loop.js';
import { LightBridge, LIGHT_WS_PORT } from '../server/light-bridge.js';
import { detectLanHost } from '../server/lan-host.js';
import { MOCK_AUDIO_DEVICE_ID } from '../simulator/mock-audio.js';
import type { AudioLightSyncControl } from '../core/stage1-engine.js';
import type { LightInputMode } from './multitrack-analyzer.js';
import type { MusicPlayState } from '@console-ai-hub/shared';

export interface LightDeviceOption {
  id: string;
  name: string;
  inputChannels: number;
}

export interface LightUiSnapshot {
  enabled: boolean;
  deviceId: string;
  devices: LightDeviceOption[];
  rules: LightRuleUiState[];
  lightConnected: boolean;
  lightClientCount: number;
  lightWsUrl: string;
  bpm: number;
  musicState: MusicPlayState;
  musicReason: string;
  inputMode: LightInputMode;
}

export interface LightSyncRuntimeOptions {
  host?: string;
  wsPort?: number;
  oscPort?: number;
  readRoles?: () => Promise<LightChannelRole[]> | LightChannelRole[];
  readConsoleKind?: () => Promise<string> | string;
  readMeters?: () => Record<string, number>;
}

/**
 * 규칙 엔진, 전송기, 분석 루프를 한곳에서 다룹니다.
 * 화면 스위치는 실제 송신 상태를 바꿉니다.
 */
export class LightSyncRuntime {
  readonly rules: LightRuleEngine;
  readonly bridge: LightBridge;
  readonly loop: LightSyncLoop;
  private devices: LightDeviceOption[] = [mockDevice()];
  private styleAllowsSync = false;
  private userStopped = false;

  constructor(options: LightSyncRuntimeOptions = {}) {
    this.rules = new LightRuleEngine();
    this.bridge = new LightBridge({
      host: options.host ?? '0.0.0.0',
      wsPort: options.wsPort ?? LIGHT_WS_PORT,
      ...(options.oscPort !== undefined ? { oscPort: options.oscPort } : {}),
    });
    this.loop = new LightSyncLoop({
      rules: this.rules,
      bridge: this.bridge,
      ...(options.readRoles ? { readRoles: options.readRoles } : {}),
      ...(options.readConsoleKind ? { readConsoleKind: options.readConsoleKind } : {}),
      ...(options.readMeters ? { readMeters: options.readMeters } : {}),
    });
  }

  /** 스타일 엔진이 연동을 켜고 끌 때 쓰는 연결 */
  asControl(): AudioLightSyncControl {
    return {
      setEnabled: (enabled: boolean) => this.applyStyleEnabled(enabled),
      isEnabled: () => this.isEnabled(),
      setKillSwitch: (on: boolean) => this.setKillSwitch(on),
    };
  }

  isEnabled(): boolean {
    return (
      this.bridge.isEnabled() &&
      this.rules.isEnabled() &&
      !this.userStopped &&
      !this.rules.isKillSwitchOn()
    );
  }

  async start(): Promise<void> {
    await this.bridge.start();
    await this.loop.start();
    await this.refreshDevices();
  }

  async stop(): Promise<void> {
    await this.loop.stop();
    await this.bridge.stop();
  }

  /** 화면 스위치. 끄면 비상 차단처럼 바로 송신을 멈춥니다 */
  setUserEnabled(enabled: boolean): void {
    this.userStopped = !enabled;
    // 사람이 직접 켜면 스타일 허용 여부와 관계없이 켭니다. 다음 스타일 전환 때 다시 스타일을 따릅니다
    if (enabled) this.styleAllowsSync = true;
    this.applyEffectiveEnabled();
  }

  /** 스타일이 연동을 허용하는지 기억하고, 사용자가 끄지 않았으면 같이 켭니다 */
  applyStyleEnabled(enabled: boolean): void {
    this.styleAllowsSync = enabled;
    if (!enabled) this.userStopped = false;
    this.applyEffectiveEnabled();
  }

  setKillSwitch(on: boolean): void {
    this.rules.setKillSwitch(on);
    this.bridge.setKillSwitch(on);
    if (on) this.applyEffectiveEnabled();
  }

  async setDevice(deviceId: string): Promise<string> {
    return this.loop.setDevice(deviceId);
  }

  setRuleEnabled(ruleId: string, enabled: boolean): void {
    this.rules.setRuleEnabled(ruleId, enabled);
  }

  setSensitivity(ruleId: string, value: number): void {
    this.rules.setSensitivity(ruleId, value);
  }

  async refreshDevices(): Promise<void> {
    try {
      const listed = await listAudioDevices();
      this.devices = [mockDevice(), ...listed.map(toOption)];
    } catch {
      this.devices = [mockDevice()];
    }
  }

  getUiSnapshot(): LightUiSnapshot {
    const lanHost = detectLanHost();
    return {
      enabled: this.isEnabled(),
      deviceId: this.loop.getDeviceId(),
      devices: this.devices,
      rules: this.rules.getRuleUiState(),
      lightConnected: this.bridge.getClientCount() > 0,
      lightClientCount: this.bridge.getClientCount(),
      lightWsUrl: `ws://${lanHost}:${this.bridge.getWsPort()}`,
      bpm: this.rules.getBpm(),
      musicState: this.rules.getMusicState(),
      musicReason: this.rules.getMusicReason(),
      inputMode: this.loop.getInputMode(),
    };
  }

  private applyEffectiveEnabled(): void {
    const on = this.styleAllowsSync && !this.userStopped && !this.rules.isKillSwitchOn();
    this.rules.setEnabled(on);
    this.bridge.setEnabled(on);
  }
}

export function rolesFromChannels(
  channels: Array<{ channelId: string; role: string }>,
): LightChannelRole[] {
  return channels
    .map((channel) => ({
      channel: channelNumberFromId(channel.channelId),
      role: channel.role,
    }))
    .filter((item) => item.channel > 0);
}

function mockDevice(): LightDeviceOption {
  return { id: MOCK_AUDIO_DEVICE_ID, name: '가상 오디오 테스트', inputChannels: 8 };
}

function toOption(device: AudioDeviceInfo): LightDeviceOption {
  return {
    id: device.id,
    name: device.name,
    inputChannels: device.inputChannels,
  };
}
