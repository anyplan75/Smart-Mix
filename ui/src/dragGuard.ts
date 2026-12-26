/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 끄는 중인 값 보호막입니다. 키는 "ch01:faderDb", "ch01:send:0:levelDb"처럼 채널·값 이름입니다.
 * - 끄는 동안에는 엔진이 보내는 그 값의 옛 숫자를 무시해 손잡이가 뒤로 튀지 않습니다.
 * - 손을 뗀 뒤에는 엔진 값이 마지막으로 보낸 값에 도착하거나 1.5초가 지나면 보호를 풉니다.
 * - 엔진이 「다시 읽기 실패」로 원래 값을 강제로 보내면(forced) 보호를 풀고 원래 값으로 되돌립니다.
 */

const RELEASE_HOLD_MS = 1500;

interface Guard {
  dragging: boolean;
  target: number | null;
  releaseAt: number;
}

const guards = new Map<string, Guard>();
const rollbackListeners = new Map<string, Set<() => void>>();

export function beginGuard(key: string, value: number): void {
  guards.set(key, { dragging: true, target: value, releaseAt: 0 });
}

export function updateGuard(key: string, value: number): void {
  const guard = guards.get(key);
  if (guard) guard.target = value;
  else beginGuard(key, value);
}

export function endGuard(key: string, finalValue: number | null): void {
  const guard = guards.get(key);
  if (!guard) return;
  guard.dragging = false;
  if (finalValue !== null) guard.target = finalValue;
  guard.releaseAt = Date.now() + RELEASE_HOLD_MS;
}

/** 엔진에서 온 값을 받아도 되는지. 받으면 true */
export function acceptIncoming(key: string, value: unknown): boolean {
  const guard = guards.get(key);
  if (!guard) return true;
  if (guard.dragging) return false;
  if (typeof value === 'number' && guard.target !== null && Math.abs(value - guard.target) < 0.01) {
    guards.delete(key);
    return true;
  }
  if (Date.now() >= guard.releaseAt) {
    guards.delete(key);
    return true;
  }
  return false;
}

export function isGuarded(key: string): boolean {
  return guards.has(key);
}

/** 엔진이 원래 값으로 되돌리라고 했을 때 부릅니다. 그 값을 끄던 슬라이더도 손을 놓습니다 */
export function rollbackGuard(key: string): void {
  guards.delete(key);
  const set = rollbackListeners.get(key);
  if (set) for (const listener of set) listener();
}

/** 한 채널의 모든 값 보호를 풀고, 그 채널 슬라이더들이 엔진 값으로 돌아가게 합니다 */
export function rollbackChannel(channelId: string): void {
  const prefix = `${channelId}:`;
  for (const key of [...guards.keys()]) if (key.startsWith(prefix)) guards.delete(key);
  for (const [key, set] of rollbackListeners) {
    if (!key.startsWith(prefix)) continue;
    for (const listener of set) listener();
  }
}

export function hasGuards(): boolean {
  return guards.size > 0;
}

export function onRollback(key: string, listener: () => void): () => void {
  let set = rollbackListeners.get(key);
  if (!set) {
    set = new Set();
    rollbackListeners.set(key, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) rollbackListeners.delete(key);
  };
}

/** 키를 만드는 공통 규칙 */
export function paramKey(channelId: string, param: string): string {
  return `${channelId}:${param}`;
}

export function detailKey(channelId: string, detail: { kind: string; band?: number; busIndex?: number; field: string }): string {
  const index = detail.kind === 'eq' ? `:${detail.band}` : detail.kind === 'send' ? `:${detail.busIndex}` : '';
  return `${channelId}:${detail.kind}${index}:${detail.field}`;
}
