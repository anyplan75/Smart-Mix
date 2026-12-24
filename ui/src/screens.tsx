/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 탭을 누르면 보이는 화면 자리입니다. 세부 조작은 다음 단계에서 채웁니다.
 */

import type { ConsoleState } from '@console-ai-hub/shared';

export function SimpleScreen({
  state,
  meters,
}: {
  state: ConsoleState | null;
  meters: Record<string, number>;
}) {
  return (
    <section className="rounded-xl bg-[#181B22] p-4">
      <h2 className="text-lg font-semibold text-cyan-300">현장 간편</h2>
      <p className="mt-2 text-sm text-slate-300">
        공연 중에 자주 쓰는 조작이 들어올 자리입니다. 지금은 뼈대만 있습니다.
      </p>
      <p className="mt-3 text-sm text-slate-400">
        채널 수: {state ? Object.keys(state.channels).length : 0} · 미터 채널:{' '}
        {Object.keys(meters).length}
      </p>
    </section>
  );
}

export function ExpertScreen({ state }: { state: ConsoleState | null }) {
  return (
    <section className="rounded-xl bg-[#181B22] p-4">
      <h2 className="text-lg font-semibold text-amber-300">전문가 세부</h2>
      <p className="mt-2 text-sm text-slate-300">
        EQ, 컴프, 센드처럼 자세한 값이 들어올 자리입니다. 지금은 뼈대만 있습니다.
      </p>
      <p className="mt-3 text-sm text-slate-400">기기: {state?.kind ?? '연결 대기'}</p>
    </section>
  );
}

function connectionLabel(connection: ConsoleState['connection'] | undefined): string {
  if (connection === 'connected') return '연결됨';
  if (connection === 'connecting') return '연결 중';
  if (connection === 'disconnected') return '연결 끊김';
  return '없음';
}

export function SetupScreen({
  state,
  styleId,
}: {
  state: ConsoleState | null;
  styleId: string;
}) {
  return (
    <section className="rounded-xl bg-[#181B22] p-4">
      <h2 className="text-lg font-semibold text-red-300">기기·역할 설정</h2>
      <p className="mt-2 text-sm text-slate-300">
        콘솔 종류와 채널 역할 표찰을 정하는 자리입니다. 지금은 뼈대만 있습니다.
      </p>
      <p className="mt-3 text-sm text-slate-400">
        연결 상태: {connectionLabel(state?.connection)} · 현재 스타일: {styleId}
      </p>
    </section>
  );
}
