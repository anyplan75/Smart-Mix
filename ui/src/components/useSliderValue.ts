/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 페이더·슬라이더 공통 동작입니다.
 * 끄는 동안 0.1초마다 엔진에 보내고, 손을 떼면 마지막 값을 한 번 더 보냅니다.
 * 손가락이 아니라 키보드나 프로그램으로 값을 바꿔도 엔진에 전달됩니다.
 * 엔진 값이 따라올 때까지(최대 1.5초) 화면은 내가 움직인 값을 보여 줘서 손잡이가 튀지 않습니다.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

const SEND_EVERY_MS = 100;
const HOLD_AFTER_RELEASE_MS = 1500;

export function useSliderValue(value: number, onCommit: (value: number) => void) {
  const [local, setLocal] = useState<number | null>(null);
  const commitRef = useRef(onCommit);
  const pendingRef = useRef<number | null>(null);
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
    lastSentRef.current = Date.now();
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
      const wait = SEND_EVERY_MS - (Date.now() - lastSentRef.current);
      if (wait <= 0) flush();
      else if (sendTimerRef.current === null) sendTimerRef.current = window.setTimeout(flush, wait);
      scheduleRelease();
    },
    [flush, scheduleRelease],
  );

  const end = useCallback(() => {
    flush();
    scheduleRelease();
  }, [flush, scheduleRelease]);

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

  return {
    shown: local ?? value,
    inputProps: {
      value: local ?? value,
      onChange: (event: { target: { value: string } }) => change(Number(event.target.value)),
      onPointerUp: end,
      onPointerCancel: end,
      onKeyUp: end,
      onBlur: end,
    },
  };
}
