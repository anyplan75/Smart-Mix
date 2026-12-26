/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 커스텀 페이더·슬라이더의 손가락/마우스 끌기입니다.
 * - 손잡이를 잡으면 그 자리에서 상대적으로 움직이고, 빈 홈을 누르면 그 위치로 바로 갑니다.
 * - Shift를 누른 채 끌면 4배 정밀하게 움직입니다.
 * - 빠르게 두 번 누르면(더블클릭·더블탭) onReset을 부릅니다.
 */

import { useCallback, useRef } from 'react';

const DOUBLE_TAP_MS = 320;
const TAP_SLOP_PX = 4;

interface DragState {
  id: number;
  last: number;
  pos: number;
  len: number;
  travel: number;
}

interface DragOptions {
  vertical: boolean;
  pos: number;
  /** 손잡이 길이(px). 이동 가능 거리 = 홈 길이 - 손잡이 길이 */
  capSize: number;
  onPos: (pos: number) => void;
  onEnd: () => void;
  onReset?: (() => void) | undefined;
}

export function usePointerDrag({ vertical, pos, capSize, onPos, onEnd, onReset }: DragOptions) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const lastTapRef = useRef(0);
  const posRef = useRef(pos);
  posRef.current = pos;

  const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
  const coordOf = useCallback((event: React.PointerEvent) => (vertical ? -event.clientY : event.clientX), [vertical]);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const track = trackRef.current;
      if (!track) return;
      event.preventDefault();
      track.focus({ preventScroll: true });

      if (onReset && performance.now() - lastTapRef.current < DOUBLE_TAP_MS) {
        lastTapRef.current = 0;
        dragRef.current = null;
        onReset();
        return;
      }

      const rect = track.getBoundingClientRect();
      const len = Math.max(1, (vertical ? rect.height : rect.width) - capSize);
      let start = posRef.current;
      if (!(event.target as HTMLElement).closest('[data-cap]')) {
        const along = vertical ? rect.bottom - event.clientY : event.clientX - rect.left;
        start = clamp01((along - capSize / 2) / len);
        onPos(start);
      }
      dragRef.current = { id: event.pointerId, last: coordOf(event), pos: start, len, travel: 0 };
      track.setPointerCapture(event.pointerId);
    },
    [capSize, coordOf, onPos, onReset, vertical],
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.id !== event.pointerId) return;
      const coord = coordOf(event);
      const delta = coord - drag.last;
      drag.last = coord;
      drag.travel += Math.abs(delta);
      drag.pos = clamp01(drag.pos + (delta / drag.len) * (event.shiftKey ? 0.25 : 1));
      onPos(drag.pos);
    },
    [coordOf, onPos],
  );

  const finish = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.id !== event.pointerId) return;
      dragRef.current = null;
      lastTapRef.current = drag.travel <= TAP_SLOP_PX ? performance.now() : 0;
      onEnd();
    },
    [onEnd],
  );

  return {
    trackRef,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
    },
  };
}
