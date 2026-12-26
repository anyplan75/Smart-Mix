/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 모든 콘솔 연결기(어댑터)가 지켜야 하는 공통 약속입니다.
 * 값을 보낸 뒤에는 반드시 콘솔에서 다시 읽어 확인합니다.
 */

import type { ConsoleState, IemControlCapabilities } from '@console-ai-hub/shared';

/** 채널에서 읽고 쓸 수 있는 값 이름 */
export type ChannelParam = 'faderDb' | 'mute' | 'gainDb' | 'hpfHz' | 'name';

export type ChannelParamValue = number | boolean | string;

/** 사람이 콘솔을 직접 만졌을 때 알려 주는 사건 */
export interface PhysicalChangeEvent {
  channelId: string;
  param: ChannelParam;
  value: ChannelParamValue;
  timestamp: number;
}

export type PhysicalChangeCallback = (event: PhysicalChangeEvent) => void;

/**
 * 콘솔 연결기의 공통 인터페이스.
 * XR16, X32, Ui24R 모두 이 메서드를 구현해야 합니다.
 */
export interface BaseConsoleAdapter {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  getFullState(): Promise<ConsoleState>;
  /**
   * 채널 값을 바꿉니다.
   * 구현체는 보낸 뒤 readBackParam으로 실제 값을 다시 읽어 검증해야 합니다.
   */
  setChannelParam(ch: string, param: ChannelParam, value: ChannelParamValue): Promise<void>;
  /** 콘솔에 지금 들어 있는 실제 값을 다시 읽습니다 */
  readBackParam(ch: string, param: ChannelParam): Promise<ChannelParamValue>;
  /** 물리 페이더 조작처럼, 우리가 시키지 않은 변경을 받습니다 */
  onPhysicalChange(callback: PhysicalChangeCallback): void;
  /** 콘솔이 보내 주는 채널 미터(dB). 없으면 빈 값을 돌려줍니다 */
  refreshMeters?(): Promise<Record<string, number>>;
  /** 마지막으로 읽은 채널 미터 */
  getCachedMeters?(): Record<string, number>;
  /**
   * 버스 마스터 페이더를 바꿉니다.
   * 채널 센드는 건드리지 않고, 보낸 뒤 다시 읽어 확인합니다.
   */
  setBusMaster(busIndex: number, faderDb: number): Promise<void>;
  /** 콘솔에 지금 들어 있는 버스 마스터 값(dB)을 다시 읽습니다 */
  readBusMaster(busIndex: number): Promise<number>;
  /** 개인 인이어로 할 수 있는 조작. 없으면 엔진이 메서드가 있는지 보고 정합니다 */
  iemCapabilities?(): IemControlCapabilities;
}

/** 이 콘솔 연결기로는 할 수 없는 조작일 때 씁니다 */
export class UnsupportedControlError extends Error {
  constructor(what: string) {
    super(`이 콘솔에서는 지원 안 됨: ${what}`);
    this.name = 'UnsupportedControlError';
  }
}

export class ReadBackMismatchError extends Error {
  readonly channelId: string;
  readonly param: ChannelParam;
  readonly expected: ChannelParamValue;
  readonly actual: ChannelParamValue;

  constructor(
    channelId: string,
    param: ChannelParam,
    expected: ChannelParamValue,
    actual: ChannelParamValue,
  ) {
    super(
      `재확인 실패: ${channelId} ${param} 기대값=${String(expected)} 실제값=${String(actual)}`,
    );
    this.name = 'ReadBackMismatchError';
    this.channelId = channelId;
    this.param = param;
    this.expected = expected;
    this.actual = actual;
  }
}

/** 숫자·불리언·글자가 같은지 비교합니다. 숫자는 약간의 오차를 허용합니다 */
export function paramValuesMatch(
  expected: ChannelParamValue,
  actual: ChannelParamValue,
  epsilon = 0.25,
): boolean {
  if (typeof expected === 'number' && typeof actual === 'number') {
    return Math.abs(expected - actual) <= epsilon;
  }
  return expected === actual;
}

/**
 * 값을 바꾼 뒤 콘솔에서 다시 읽어 같은지 확인합니다.
 * 어댑터의 setChannelParam 안에서 이 함수를 부릅니다.
 */
export async function verifyReadBack(
  adapter: Pick<BaseConsoleAdapter, 'readBackParam'>,
  ch: string,
  param: ChannelParam,
  expected: ChannelParamValue,
): Promise<ChannelParamValue> {
  const actual = await adapter.readBackParam(ch, param);
  if (!paramValuesMatch(expected, actual)) {
    throw new ReadBackMismatchError(ch, param, expected, actual);
  }
  return actual;
}
