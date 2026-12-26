/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 페이더·슬라이더 공통 동작입니다.
 * 끄는 동안 40ms마다 엔진에 보내고(초당 25회), 손을 떼면 마지막 값을 한 번 더 보냅니다.
 * 화면은 누르는 순간 바로 바뀌고(낙관적 갱신), 엔진 값이 따라올 때까지(최대 1.5초) 내가 움직인 값을 보여 줍니다.
 * guardKey를 주면 끄는 동안 엔진의 옛 값을 무시하고, 엔진이 되돌리라고 하면 바로 원래 값으로 돌아갑니다.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { endGuard, onRollback, updateGuard } from '../dragGuard.js';

export const SEND_EVERY_MS = 40;
const HOLD_AFTER_RELEASE_MS = 1500;

export function useSliderValue(value: number, onCommit: (value: number) => void, guardKey?: string) {
  const [local, setLocal] = useState<number | null>(null);
  const commitRef = useRef(onCommit);
  const pendingRef = useRef<number | null>(null);
  const lastValueRef = useRef<number | null>(null);
  const lastSentRef = useRef(0);
  const sendTimerRef = useRef<number | null>(null);
  const releaseTimerRef = useRef<number | null>(null);
  commitRef.current = onCommit;

  const flush = useCallback(() => {
    if (sendTimerRef.current !== null) {
      window.clearTimeout(sendTimerRef.current);
      sendTimerRef.current = null;
    }
    const next = pendingRef.current;
    if (next === null) return;
    pendingRef.current = null;
    lastSentRef.current = performance.now();
    commitRef.current(next);
  }, []);

  const scheduleRelease = useCallback(() => {
    if (releaseTimerRef.current !== null) window.clearTimeout(releaseTimerRef.current);
    releaseTimerRef.current = window.setTimeout(() => {
      releaseTimerRef.current = null;
      setLocal(null);
    }, HOLD_AFTER_RELEASE_MS);
  }, []);

  const change = useCallback(
    (next: number) => {
      setLocal(next);
      pendingRef.current = next;
      lastValueRef.current = next;
      if (guardKey) updateGuard(guardKey, next);
      const wait = SEND_EVERY_MS - (performance.now() - lastSentRef.current);
      if (wait <= 0) flush();
      else if (sendTimerRef.current === null) sendTimerRef.current = window.setTimeout(flush, wait);
      scheduleRelease();
    },
    [flush, guardKey, scheduleRelease],
  );

  const end = useCallback(() => {
    flush();
    if (guardKey) endGuard(guardKey, lastValueRef.current);
    scheduleRelease();
  }, [flush, guardKey, scheduleRelease]);

  // 엔진이 「다시 읽기 실패」로 원래 값을 보내면, 끄던 값을 버리고 엔진 값을 따릅니다
  useEffect(() => {
    if (!guardKey) return;
    return onRollback(guardKey, () => {
      if (sendTimerRef.current !== null) window.clearTimeout(sendTimerRef.current);
      sendTimerRef.current = null;
      pendingRef.current = null;
      setLocal(null);
    });
  }, [guardKey]);

  // 엔진 값이 내가 놓은 값에 도착하면 바로 엔진 값을 따릅니다
  useEffect(() => {
    if (local !== null && pendingRef.current === null && Math.abs(value - local) < 0.01) setLocal(null);
  }, [value, local]);

  useEffect(
    () => () => {
      if (sendTimerRef.current !== null) window.clearTimeout(sendTimerRef.current);
      if (releaseTimerRef.current !== null) window.clearTimeout(releaseTimerRef.current);
    },
    [],
  );

  return { shown: local ?? value, change, end };
}
