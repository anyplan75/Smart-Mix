/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 실제 콘솔 USB 없이 다중 트랙 소리를 만듭니다.
 * 1번 채널은 70Hz 킥, 2번은 인도자 목소리, 3번은 드럼 전체 에너지,
 * 4번은 베이스 단선율, 5번은 건반 음계가 130Hz 근처에서 1046Hz 근처까지 올라갔다 내려갑니다.
 */

export const MOCK_AUDIO_SAMPLE_RATE = 48000;
export const MOCK_AUDIO_CHANNELS = 8;
/** 가상 장치를 고를 때 쓰는 이름. 실제 USB 장치가 아니어도 분석을 시험할 수 있습니다 */
export const MOCK_AUDIO_DEVICE_ID = 'mock-audio';

/**
 * 건반이 차례로 내는 음.
 * 색상 정규화 범위(130~1046Hz)의 처음부터 끝까지 올라간 뒤 다시 내려갑니다.
 */
export const KEYBOARD_SCALE_HZ = [
  130.81, 146.83, 164.81, 174.61, 196.0, 220.0, 246.94, 261.63, 293.66, 329.63, 349.23, 392.0, 440.0,
  493.88, 523.25, 587.33, 659.25, 698.46, 783.99, 880.0, 987.77, 1046.5, 987.77, 880.0, 783.99, 698.46,
  659.25, 587.33, 523.25, 493.88, 440.0, 392.0, 349.23, 329.63, 293.66, 261.63, 246.94, 220.0, 196.0,
  174.61, 164.81, 146.83,
];

const KICK_HZ = 70;
const KICK_PERIOD_SEC = 0.5;
const KICK_LENGTH_SEC = 0.12;
/** 한 음이 짧게 이어져, 몇 초 안에 전체 음역을 올라갑니다 */
const NOTE_LENGTH_SEC = 0.12;
const LEADER_HZ = 220;
const DRUM_HZ = 90;
const BASS_HZ = 82.41;

/** 지금 열려 있는 가상 장치. 시험과 멘트 구간 전환에 씁니다 */
let liveMock: MockAudioDevice | null = null;

export function getLiveMockAudio(): MockAudioDevice | null {
  return liveMock;
}

/** 가상 소리를 연주 장면 또는 멘트 장면으로 바꿉니다 */
export function setMockTalkMode(on: boolean): void {
  liveMock?.setTalkMode(on);
}

export class MockAudioDevice {
  readonly sampleRate = MOCK_AUDIO_SAMPLE_RATE;
  readonly channelCount = MOCK_AUDIO_CHANNELS;
  private cursor = 0;
  private talkMode = false;

  constructor() {
    liveMock = this;
  }

  setTalkMode(on: boolean): void {
    this.talkMode = on;
  }

  isTalkMode(): boolean {
    return this.talkMode;
  }

  /** 지금까지 만든 샘플 위치 */
  get position(): number {
    return this.cursor;
  }

  /** 채널마다 frameCount개의 샘플을 만듭니다. 값은 -1~1 */
  read(frameCount: number): Float32Array[] {
    const channels = Array.from({ length: this.channelCount }, () => new Float32Array(frameCount));
    for (let i = 0; i < frameCount; i += 1) {
      const time = (this.cursor + i) / this.sampleRate;
      // 멘트 장면에서는 악기와 드럼을 끄고, 인도자 목소리만 남깁니다
      channels[0]![i] = this.talkMode ? 0 : kickSample(time);
      channels[1]![i] = leaderSample(time);
      channels[2]![i] = this.talkMode ? 0 : drumSample(time);
      channels[3]![i] = this.talkMode ? 0 : bassSample(time);
      channels[4]![i] = this.talkMode ? 0 : keyboardSample(time);
    }
    this.cursor += frameCount;
    return channels;
  }

  reset(): void {
    this.cursor = 0;
    this.talkMode = false;
    if (liveMock === this) liveMock = null;
  }
}

function kickSample(time: number): number {
  const phase = time % KICK_PERIOD_SEC;
  if (phase > KICK_LENGTH_SEC) return 0;
  const decay = Math.exp(-phase * 28);
  return Math.sin(2 * Math.PI * KICK_HZ * time) * decay * 0.9;
}

/** 처음에는 작게 두었다가, 0.4초 뒤부터 후렴처럼 크게 부릅니다 */
function leaderSample(time: number): number {
  const rise = time < 0.4 ? 0.12 : Math.min(0.75, 0.12 + (time - 0.4) * 1.4);
  return Math.sin(2 * Math.PI * LEADER_HZ * time) * rise;
}

/** 드럼 전체가 계속 크게 울리는 소리 */
function drumSample(time: number): number {
  const pulse = 0.55 + 0.25 * Math.sin(2 * Math.PI * 2 * time);
  return Math.sin(2 * Math.PI * DRUM_HZ * time) * pulse;
}

/** 베이스처럼 한 음만 이어지는 단선율 */
function bassSample(time: number): number {
  return Math.sin(2 * Math.PI * BASS_HZ * time) * 0.4;
}

function keyboardSample(time: number): number {
  const index = Math.floor(time / NOTE_LENGTH_SEC) % KEYBOARD_SCALE_HZ.length;
  const hz = KEYBOARD_SCALE_HZ[index] ?? 130.81;
  return Math.sin(2 * Math.PI * hz * time) * 0.45;
}
