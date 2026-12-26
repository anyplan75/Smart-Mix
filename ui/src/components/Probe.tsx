/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 성능 측정용 React Profiler 감싸개입니다.
 * 측정용 빌드(vite build --mode profile)에서만 다시 그린 횟수·시간을 window.__smxProfile에 모읍니다.
 * 보통 빌드에서는 React가 Profiler를 아무 일도 안 하는 껍데기로 만듭니다.
 */

import { Profiler, type ProfilerOnRenderCallback, type ReactNode } from 'react';

interface ProbeStat {
  commits: number;
  mounts: number;
  totalMs: number;
  maxMs: number;
}

declare global {
  interface Window {
    __smxProfile?: Record<string, ProbeStat>;
  }
}

const record: ProfilerOnRenderCallback = (id, phase, actualDuration) => {
  const book = (window.__smxProfile ??= {});
  const stat = (book[id] ??= { commits: 0, mounts: 0, totalMs: 0, maxMs: 0 });
  if (phase === 'mount') stat.mounts += 1;
  else stat.commits += 1;
  stat.totalMs += actualDuration;
  stat.maxMs = Math.max(stat.maxMs, actualDuration);
};

export function Probe({ id, children }: { id: string; children: ReactNode }) {
  return (
    <Profiler id={id} onRender={record}>
      {children}
    </Profiler>
  );
}
