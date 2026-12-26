/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 레벨 미터 전용 저장소입니다. 초당 25회 오는 미터 값은 React 상태에 넣지 않습니다.
 * 값이 오면 다음 화면 그림(requestAnimationFrame) 때 한 번만, 바뀐 미터 칸의 DOM만 직접 고칩니다.
 * 그래서 미터가 움직여도 단추·탭·페이더·EQ 그래프는 다시 그려지지 않습니다.
 * 키: 채널 미터는 채널 번호("ch01", dB), 조명 감도 막대는 "light:<규칙>"(0~1).
 */

type MeterListener = (value: number) => void;

const values = new Map<string, number>();
const listeners = new Map<string, Set<MeterListener>>();
const dirty = new Set<string>();
let frame: number | null = null;

function flush(): void {
  frame = null;
  for (const key of dirty) {
    const value = values.get(key);
    const set = listeners.get(key);
    if (value === undefined || !set) continue;
    for (const listener of set) listener(value);
  }
  dirty.clear();
}

/** 엔진이 보낸 미터 값(바뀐 것만)을 넣습니다 */
export function setMeters(next: Record<string, number>): void {
  for (const [key, value] of Object.entries(next)) {
    if (values.get(key) === value) continue;
    values.set(key, value);
    if (listeners.has(key)) dirty.add(key);
  }
  if (dirty.size > 0 && frame === null) frame = window.requestAnimationFrame(flush);
}

export function getMeter(key: string, fallback: number): number {
  return values.get(key) ?? fallback;
}

/** 미터 칸 하나가 자기 값만 듣습니다. 돌려준 함수를 부르면 그만 듣습니다 */
export function subscribeMeter(key: string, listener: MeterListener): () => void {
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(key);
  };
}

/** 엔진과 다시 연결되면 옛 값을 비워 미터가 바닥에서 다시 시작하게 합니다 */
export function clearMeters(): void {
  const keys = [...values.keys()];
  values.clear();
  for (const key of keys) {
    const set = listeners.get(key);
    if (set) for (const listener of set) listener(Number.NEGATIVE_INFINITY);
  }
}
