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
import { CloseIcon, PlusIcon } from '../components/icons.js';

interface StyleEditorModalProps {
  view: EngineViewState;
  send: (payload: unknown) => void;
  onClose: () => void;
}

export function StyleEditorModal({ view, send, onClose }: StyleEditorModalProps) {
  const [selectedId, setSelectedId] = useState(view.styles[0]?.id ?? 'worship');
  const [draft, setDraft] = useState<UiStyleDocument | null>(view.styleDoc);
  const requestedIdRef = useRef(selectedId);

  useEffect(() => {
    requestedIdRef.current = selectedId;
    // 한 번 받은 문서는 바로 보여 줍니다. 엔진과 끊겨 있어도 고치고 저장(다시 연결되면 전달)할 수 있습니다
    const cached = view.styleDocs[selectedId];
    if (cached) setDraft(structuredClone(cached));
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
    if (!draft) return;
    send({ type: 'UI_SAVE_STYLE', style: draft });
  };

  const clone = () => {
    const newId = `${selectedId}-copy-${Date.now().toString().slice(-4)}`;
    const sourceName = draft?.name ?? view.styles.find((style) => style.id === selectedId)?.name ?? selectedId;
    send({ type: 'UI_CLONE_STYLE', styleId: selectedId, newId, newName: `${sourceName} 복사` });
    setSelectedId(newId);
  };

  const createNew = () => {
    const id = `custom-${Date.now().toString().slice(-6)}`;
    const style: UiStyleDocument = {
      id,
      name: '새 스타일',
      hint: '새 규칙',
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
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4">
      <div className="panel flex max-h-[90vh] w-full max-w-3xl flex-col">
        <div className="panel-head h-11">
          <span className="label-xs text-ink">STYLE EDITOR</span>
          <button type="button" className="hw-btn is-sm" aria-label="닫기" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-b border-line p-2">
          {view.styles.map((style) => (
            <button
              key={style.id}
              type="button"
              data-testid={`style-pick-${style.id}`}
              aria-pressed={selectedId === style.id}
              onClick={() => setSelectedId(style.id)}
              className="hw-btn"
            >
              {style.name}
            </button>
          ))}
          <span className="flex-1" />
          <button type="button" data-testid="style-clone" className="hw-btn" onClick={clone}>
            복제
          </button>
          <button type="button" data-testid="style-create" className="hw-btn" onClick={createNew}>
            <PlusIcon /> 새 스타일
          </button>
        </div>

        {draft ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
            <div className="grid grid-cols-2 gap-2">
              <label className="grid gap-1">
                <span className="label-xs">이름</span>
                <input data-testid="style-name" className="field" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
              </label>
              <label className="grid gap-1">
                <span className="label-xs">태그</span>
                <input className="field" value={draft.hint} onChange={(event) => setDraft({ ...draft, hint: event.target.value })} />
              </label>
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)_88px_88px_88px] gap-x-2 px-1 pt-1">
              <span className="label-xs">역할 (쉼표)</span>
              <span className="label-xs">FADER dB</span>
              <span className="label-xs">EQ dB</span>
              <span className="label-xs">REV dB</span>
            </div>
            {draft.rules.map((rule, index) => (
              <article
                key={`${rule.roles.join('-')}-${index}`}
                className="grid grid-cols-[minmax(0,1fr)_88px_88px_88px] gap-x-2 rounded-hw border border-line bg-card p-1.5"
              >
                <input
                  className="field"
                  value={rule.roles.join(', ')}
                  onChange={(event) =>
                    updateRule(index, {
                      roles: event.target.value
                        .split(',')
                        .map((item) => item.trim())
                        .filter(Boolean),
                    })
                  }
                />
                <input
                  data-testid={`style-fader-${index}`}
                  type="number"
                  step={0.5}
                  className="field num"
                  value={rule.fader?.deltaDb ?? rule.fader?.offsetDb ?? 0}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    const mode = rule.fader?.mode === 'relative' ? 'relative' : 'delta';
                    updateRule(index, {
                      fader: mode === 'relative' ? { ...rule.fader, mode, offsetDb: value } : { mode: 'delta', deltaDb: value },
                    });
                  }}
                />
                <input
                  data-testid={`style-eq-${index}`}
                  type="number"
                  step={0.5}
                  className="field num"
                  value={rule.eq?.[0]?.deltaDb ?? 0}
                  onChange={(event) => {
                    const deltaDb = Number(event.target.value);
                    const first = rule.eq?.[0] ?? { frequencyHz: 2500, deltaDb: 0, priority: 80 };
                    updateRule(index, { eq: [{ ...first, deltaDb }, ...(rule.eq?.slice(1) ?? [])] });
                  }}
                />
                <input
                  data-testid={`style-send-${index}`}
                  type="number"
                  step={0.5}
                  className="field num"
                  value={rule.sends?.[0]?.deltaDb ?? 0}
                  onChange={(event) => {
                    const deltaDb = Number(event.target.value);
                    updateRule(index, { sends: [{ busIndex: 0, deltaDb }] });
                  }}
                />
              </article>
            ))}
          </div>
        ) : (
          <p className="p-3 text-xs text-faint">불러오는 중…</p>
        )}

        <div className="flex justify-end border-t border-line p-2">
          <button type="button" data-testid="style-save" className="hw-btn is-primary min-w-24" onClick={save} disabled={!draft}>
            저장
          </button>
        </div>
      </div>
    </div>
  );
}
