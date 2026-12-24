/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 스타일을 복제하거나 새로 만들고,
 * 역할별 음량·EQ·잔향 규칙을 고쳐 엔진에 저장합니다.
 */

import { useEffect, useRef, useState } from 'react';
import type { UiStyleDocument, UiStyleRoleRule } from '../protocol.js';
import type { EngineViewState } from '../useEngineSocket.js';

interface StyleEditorModalProps {
  view: EngineViewState;
  send: (payload: unknown) => void;
  onClose: () => void;
}

export function StyleEditorModal({ view, send, onClose }: StyleEditorModalProps) {
  const [selectedId, setSelectedId] = useState(view.styles[0]?.id ?? 'worship');
  const [draft, setDraft] = useState<UiStyleDocument | null>(view.styleDoc);
  const requestedIdRef = useRef(selectedId);
  const performer = view.permissionMode === 'performer';

  useEffect(() => {
    requestedIdRef.current = selectedId;
    send({ type: 'UI_LOAD_STYLE', styleId: selectedId });
  }, [selectedId, send]);

  useEffect(() => {
    // 늦게 도착한 이전 스타일 문서는 지금 고른 칸을 덮어쓰지 않습니다
    if (view.styleDoc && view.styleDoc.id === selectedId && view.styleDoc.id === requestedIdRef.current) {
      setDraft(structuredClone(view.styleDoc));
    }
  }, [view.styleDoc, selectedId]);

  const updateRule = (index: number, patch: Partial<UiStyleRoleRule>) => {
    if (!draft) return;
    const rules = draft.rules.map((rule, ruleIndex) => (ruleIndex === index ? { ...rule, ...patch } : rule));
    setDraft({ ...draft, rules });
  };

  const save = () => {
    if (!draft || performer) return;
    send({ type: 'UI_SAVE_STYLE', style: draft });
  };

  const clone = () => {
    if (performer) return;
    const newId = `${selectedId}-copy-${Date.now().toString().slice(-4)}`;
    const sourceName = draft?.name ?? view.styles.find((style) => style.id === selectedId)?.name ?? selectedId;
    send({ type: 'UI_CLONE_STYLE', styleId: selectedId, newId, newName: `${sourceName} 복사` });
    setSelectedId(newId);
  };

  const createNew = () => {
    if (performer) return;
    const id = `custom-${Date.now().toString().slice(-6)}`;
    const style: UiStyleDocument = {
      id,
      name: '새 스타일',
      hint: '역할별 규칙을 고쳐 저장하세요',
      rules: [
        {
          roles: ['인도자', 'worship_leader'],
          fader: { mode: 'delta', deltaDb: 1 },
        },
      ],
    };
    send({ type: 'UI_CREATE_STYLE', style });
    setSelectedId(id);
    setDraft(style);
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4">
      <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl bg-[#181B22] p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-cyan-300">스타일 편집</h2>
            <p className="mt-1 text-sm text-slate-400">역할 이름 기준으로 음량·EQ·잔향을 고칩니다.</p>
          </div>
          <button type="button" className="rounded-md bg-slate-700 px-3 text-sm" onClick={onClose}>
            닫기
          </button>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {view.styles.map((style) => (
            <button
              key={style.id}
              type="button"
              data-testid={`style-pick-${style.id}`}
              onClick={() => setSelectedId(style.id)}
              className={`rounded-md px-3 text-sm ${
                selectedId === style.id ? 'bg-cyan-400 text-black' : 'bg-[#0F1115] text-slate-100'
              }`}
            >
              {style.name}
            </button>
          ))}
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={performer}
            data-testid="style-clone"
            className="rounded-md bg-amber-400 px-3 text-sm font-semibold text-black"
            onClick={clone}
          >
            이 스타일 복제
          </button>
          <button
            type="button"
            disabled={performer}
            data-testid="style-create"
            className="rounded-md bg-cyan-400 px-3 text-sm font-semibold text-black"
            onClick={createNew}
          >
            새 스타일 추가
          </button>
        </div>

        {draft ? (
          <div className="mt-4 grid gap-3">
            <label className="grid gap-1 text-sm">
              이름
              <input
                data-testid="style-name"
                className="rounded-md border border-white/10 bg-[#0F1115] px-3"
                value={draft.name}
                disabled={performer}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </label>
            <label className="grid gap-1 text-sm">
              설명
              <input
                className="rounded-md border border-white/10 bg-[#0F1115] px-3"
                value={draft.hint}
                disabled={performer}
                onChange={(event) => setDraft({ ...draft, hint: event.target.value })}
              />
            </label>

            {draft.rules.map((rule, index) => (
              <article key={`${rule.roles.join('-')}-${index}`} className="rounded-lg bg-[#0F1115] p-3">
                <label className="grid gap-1 text-sm">
                  역할 이름 (쉼표로 구분)
                  <input
                    className="rounded-md border border-white/10 bg-[#181B22] px-3"
                    value={rule.roles.join(', ')}
                    disabled={performer}
                    onChange={(event) =>
                      updateRule(index, {
                        roles: event.target.value
                          .split(',')
                          .map((item) => item.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                </label>
                <div className="mt-3 grid gap-3 md:grid-cols-3">
                  <label className="grid gap-1 text-sm">
                    상대 음량 (dB)
                    <input
                      data-testid={`style-fader-${index}`}
                      type="number"
                      step={0.5}
                      className="rounded-md border border-white/10 bg-[#181B22] px-3"
                      value={rule.fader?.deltaDb ?? rule.fader?.offsetDb ?? 0}
                      disabled={performer}
                      onChange={(event) => {
                        const value = Number(event.target.value);
                        const mode = rule.fader?.mode === 'relative' ? 'relative' : 'delta';
                        updateRule(index, {
                          fader:
                            mode === 'relative'
                              ? { ...rule.fader, mode, offsetDb: value }
                              : { mode: 'delta', deltaDb: value },
                        });
                      }}
                    />
                  </label>
                  <label className="grid gap-1 text-sm">
                    EQ 변화 (dB)
                    <input
                      data-testid={`style-eq-${index}`}
                      type="number"
                      step={0.5}
                      className="rounded-md border border-white/10 bg-[#181B22] px-3"
                      value={rule.eq?.[0]?.deltaDb ?? 0}
                      disabled={performer}
                      onChange={(event) => {
                        const deltaDb = Number(event.target.value);
                        const first = rule.eq?.[0] ?? { frequencyHz: 2500, deltaDb: 0, priority: 80 };
                        updateRule(index, { eq: [{ ...first, deltaDb }, ...(rule.eq?.slice(1) ?? [])] });
                      }}
                    />
                  </label>
                  <label className="grid gap-1 text-sm">
                    잔향 센드 (dB)
                    <input
                      data-testid={`style-send-${index}`}
                      type="number"
                      step={0.5}
                      className="rounded-md border border-white/10 bg-[#181B22] px-3"
                      value={rule.sends?.[0]?.deltaDb ?? 0}
                      disabled={performer}
                      onChange={(event) => {
                        const deltaDb = Number(event.target.value);
                        updateRule(index, { sends: [{ busIndex: 0, deltaDb }] });
                      }}
                    />
                  </label>
                </div>
              </article>
            ))}

            <button
              type="button"
              disabled={performer}
              data-testid="style-save"
              className="rounded-md bg-cyan-400 px-4 text-sm font-semibold text-black"
              onClick={save}
            >
              엔진에 저장
            </button>
          </div>
        ) : (
          <p className="mt-4 text-sm text-slate-400">스타일을 불러오는 중입니다.</p>
        )}
      </div>
    </div>
  );
}
