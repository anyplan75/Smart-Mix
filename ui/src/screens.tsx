/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 전문가 세부 화면 자리입니다. 실제 조작은 다음 단계에서 채웁니다.
 */

import type { ConsoleState } from '@console-ai-hub/shared';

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
