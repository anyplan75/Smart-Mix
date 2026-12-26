/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 공연 중 잠금이 켜져 있을 때 위험한 단추(스타일 전환, 되울림 모드, 음소거 등)를 누르면
 * 단추가 먹통이 되지 않고 「전환할까요?」 확인 창을 띄웁니다.
 */

import { useCallback, useState } from 'react';

interface PendingAction {
  what: string;
  run: () => void;
}

/** 잠금이면 확인 창을 띄우고, 아니면 바로 실행합니다. run에는 확인을 받았는지 넘겨 줍니다 */
export function useLockGuard(liveLock: boolean) {
  const [pending, setPending] = useState<PendingAction | null>(null);

  const guard = useCallback(
    (what: string, run: (confirmed: boolean) => void) => {
      if (!liveLock) {
        run(false);
        return;
      }
      setPending({ what, run: () => run(true) });
    },
    [liveLock],
  );

  const modal = pending ? (
    <LockConfirmModal
      what={pending.what}
      onConfirm={() => {
        pending.run();
        setPending(null);
      }}
      onCancel={() => setPending(null)}
    />
  ) : null;

  return { guard, modal };
}

function LockConfirmModal({ what, onConfirm, onCancel }: { what: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" data-testid="lock-confirm">
      <div className="panel w-full max-w-sm border-sel/60 p-4">
        <p className="label-xs flex items-center gap-1.5 text-sel">
          <span className="led is-warn" /> LIVE LOCK
        </p>
        <h3 className="mt-2 text-sm font-semibold text-ink">공연 중 잠금이 켜져 있습니다. 전환할까요?</h3>
        <p className="num mt-1.5 rounded-hw border border-line bg-base px-2 py-1.5 text-xs text-dim" data-testid="lock-confirm-what">
          {what}
        </p>
        <div className="mt-3 flex justify-end gap-2">
          <button type="button" data-testid="lock-confirm-cancel" className="hw-btn min-w-20" onClick={onCancel}>
            취소
          </button>
          <button type="button" data-testid="lock-confirm-ok" className="hw-btn is-on min-w-20" onClick={onConfirm} autoFocus>
            확인
          </button>
        </div>
      </div>
    </div>
  );
}
