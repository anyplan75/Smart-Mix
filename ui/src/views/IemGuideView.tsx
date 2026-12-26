/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 개인 인이어(P2) 접속 안내 페이지입니다. 주소: /iem-guide
 * 지금 연결된 콘솔의 버스마다 접속 주소와 QR을 카드로 모아 보여 주고, 그대로 인쇄할 수 있습니다.
 */

import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { buildIemGuideCards, isFieldLanHost, type IemGuideCard } from '@console-ai-hub/shared';
import { consoleKindLabel, copyText } from '../protocol.js';
import { useEngineSocket } from '../useEngineSocket.js';

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export function IemGuideView() {
  const { view } = useEngineSocket();
  const [showPin, setShowPin] = useState(false);
  const [enabledOnly, setEnabledOnly] = useState(false);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Smart Mix 개인 인이어 QR 안내';
    return () => {
      document.title = previous;
    };
  }, []);

  const cards = useMemo(
    () => buildIemGuideCards(view.iemBuses, view.consoleState?.channels ?? {}),
    [view.iemBuses, view.consoleState],
  );
  const shown = enabledOnly ? cards.filter((card) => card.enabled) : cards;
  const kindLabel = consoleKindLabel(view.connectionTarget, view.consoleState);
  const lanOk = isFieldLanHost(view.lanHost);

  return (
    <div className="min-h-screen bg-base p-3 text-ink print:bg-white print:p-0 print:text-black" data-testid="iem-guide">
      <header className="panel mx-auto flex max-w-6xl flex-col print:mb-4 print:border-0 print:bg-white">
        <div className="panel-head h-12 print:border-0 print:px-0">
          <div className="min-w-0">
            <h1 className="text-[15px] font-bold print:text-xl print:text-black">개인 인이어(P2) QR</h1>
            <p className="num truncate text-[11px] text-dim print:text-slate-700" data-testid="iem-guide-console">
              {kindLabel} · BUS {cards.length}
              {view.lanHost ? ` · ${view.lanHost}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-1.5 print:hidden">
            <label className="hw-btn cursor-pointer">
              <input type="checkbox" className="hw-check" checked={enabledOnly} onChange={(event) => setEnabledOnly(event.target.checked)} />
              접속 허용된 버스만
            </label>
            <button type="button" data-testid="iem-guide-toggle-pin" aria-pressed={showPin} onClick={() => setShowPin((prev) => !prev)} className="hw-btn">
              {showPin ? 'PIN 숨기기' : 'PIN 보기'}
            </button>
            <button type="button" data-testid="iem-guide-print" onClick={() => window.print()} className="hw-btn is-primary">
              인쇄
            </button>
            <a href="/" className="hw-btn">
              현장 화면
            </a>
          </div>
        </div>
        {!view.connected ? (
          <p className="flex items-center gap-1.5 border-t border-line px-2.5 py-1.5 text-[11px] text-sel print:hidden">
            <span className="led is-warn" /> 엔진 연결 중…
          </p>
        ) : null}
        {view.connected && !lanOk ? (
          <p className="flex items-center gap-1.5 border-t border-line px-2.5 py-1.5 text-[11px] text-meter-clip print:hidden" data-testid="iem-guide-no-lan">
            <span className="led is-alert" /> 내부망 주소 없음 · 엔진 컴퓨터를 공연장 와이파이에 연결
          </p>
        ) : null}
      </header>
      <main className="mx-auto mt-3 grid max-w-6xl gap-3 sm:grid-cols-2 lg:grid-cols-3 print:mt-0 print:grid-cols-2">
        {shown.map((card) => (
          <IemGuideCardView key={card.busId} card={card} showPin={showPin} />
        ))}
        {view.connected && shown.length === 0 ? (
          <p className="text-xs text-faint" data-testid="iem-guide-empty">
            {cards.length === 0 ? '인이어 버스 없음' : '접속 허용된 버스 없음 · 설정 탭에서 접속 허용 ON'}
          </p>
        ) : null}
      </main>
    </div>
  );
}

function IemGuideCardView({ card, showPin }: { card: IemGuideCard; showPin: boolean }) {
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState('');
  const reachable = isFieldLanHost(hostOf(card.url));

  useEffect(() => {
    if (!reachable) {
      setQr('');
      return;
    }
    let cancelled = false;
    void QRCode.toDataURL(card.url, { margin: 1, width: 280, color: { dark: '#0F1115', light: '#FFFFFF' } }).then((url) => {
      if (!cancelled) setQr(url);
    });
    return () => {
      cancelled = true;
    };
  }, [card.url, reachable]);

  const copy = async () => {
    setCopied((await copyText(card.url)) ? '복사됨' : '복사 실패 · 주소를 길게 눌러 복사');
  };

  return (
    <article
      className="panel flex flex-col items-center p-3 text-center break-inside-avoid print:rounded-none print:border-slate-400 print:bg-white print:text-black"
      data-testid={`iem-guide-card-${card.busId}`}
    >
      <div className="flex w-full items-center justify-between gap-2">
        <span className="chip num print:border-slate-400 print:text-black">{card.busId.toUpperCase()}</span>
        {card.enabled ? (
          <span className="chip is-ok num print:text-slate-600">접속 {card.connectedCount}</span>
        ) : (
          <span className="chip is-on print:text-amber-800" data-testid={`iem-guide-off-${card.busId}`}>
            접속 OFF
          </span>
        )}
      </div>
      <h2 className="mt-2 text-[17px] font-bold">{card.label}</h2>
      <p className="text-[11px] text-dim print:text-slate-600">{card.performerName || '연주자 미지정'}</p>
      {card.mixName || card.methodLabel ? (
        <p className="text-[10px] text-faint print:text-slate-500" data-testid={`iem-guide-route-${card.busId}`}>
          {card.mixName ? `MIX ${card.mixName}` : ''}
          {card.mixName && card.methodLabel ? ' · ' : ''}
          {card.methodLabel}
        </p>
      ) : null}
      {card.unsupported.length > 0 ? (
        <p className="text-[10px] font-semibold text-sel print:text-amber-700" data-testid={`iem-guide-unsupported-${card.busId}`}>
          미지원 · {card.unsupported.join(', ')}
        </p>
      ) : null}
      {qr ? (
        <img src={qr} alt={`${card.label} 접속 QR`} className="mt-2.5 h-48 w-48 rounded-hw bg-white p-1.5" data-testid={`iem-guide-qr-${card.busId}`} />
      ) : (
        <div className="mt-2.5 flex h-48 w-48 items-center justify-center rounded-hw border border-line bg-base p-3 text-[11px] text-faint">
          {reachable ? 'QR 생성 중' : '내부망 주소 없음'}
        </div>
      )}
      <p className="num mt-2 break-all text-[10px] text-dim print:text-black" data-testid={`iem-guide-url-${card.busId}`}>
        {card.url}
      </p>
      <p className="mt-1.5 flex items-center gap-2 text-[11px] text-dim print:text-black">
        PIN
        <span className="num text-lg font-bold tracking-[0.3em] text-ink print:text-black" data-testid={`iem-guide-pin-${card.busId}`}>
          {showPin ? card.pinCode : '●'.repeat(card.pinCode.length || 4)}
        </span>
      </p>
      <button type="button" data-testid={`iem-guide-copy-${card.busId}`} onClick={() => void copy()} className="hw-btn is-sm mt-2 print:hidden">
        링크 복사
      </button>
      {copied ? <p className="mt-1 text-[10px] text-dim print:hidden">{copied}</p> : null}
    </article>
  );
}
