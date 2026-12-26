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
  const performer = view.permissionMode === 'performer';

  useEffect(() => {
    const previous = document.title;
    document.title = 'Smart Mix 개인 인이어 QR 안내';
    return () => {
      document.title = previous;
    };
  }, []);

  useEffect(() => {
    if (performer) setShowPin(false);
  }, [performer]);

  const cards = useMemo(
    () => buildIemGuideCards(view.iemBuses, view.consoleState?.channels ?? {}),
    [view.iemBuses, view.consoleState],
  );
  const shown = enabledOnly ? cards.filter((card) => card.enabled) : cards;
  const kindLabel = consoleKindLabel(view.connectionTarget, view.consoleState);
  const lanOk = isFieldLanHost(view.lanHost);

  return (
    <div className="min-h-screen bg-[#0F1115] p-4 text-slate-100 print:bg-white print:p-0 print:text-black" data-testid="iem-guide">
      <header className="mx-auto flex max-w-6xl flex-col gap-3 print:mb-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-cyan-300 print:text-black">개인 인이어(P2) 접속 안내</h1>
            <p className="mt-1 text-sm text-slate-300 print:text-slate-700" data-testid="iem-guide-console">
              연결된 콘솔: {kindLabel} · 인이어 버스 {cards.length}개
              {view.lanHost ? ` · 엔진 주소 ${view.lanHost}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 print:hidden">
            <button
              type="button"
              data-testid="iem-guide-print"
              onClick={() => window.print()}
              className="rounded-md bg-cyan-400 px-4 text-sm font-semibold text-black"
            >
              인쇄하기
            </button>
            <button
              type="button"
              data-testid="iem-guide-toggle-pin"
              disabled={performer}
              onClick={() => setShowPin((prev) => !prev)}
              className="rounded-md bg-slate-700 px-4 text-sm disabled:opacity-50"
            >
              {showPin ? '비밀번호 숨기기' : '비밀번호 보기'}
            </button>
            <label className="flex items-center gap-2 rounded-md bg-[#181B22] px-3 text-sm">
              <input
                type="checkbox"
                checked={enabledOnly}
                onChange={(event) => setEnabledOnly(event.target.checked)}
              />
              접속 허용된 버스만
            </label>
            <a href="/" className="flex min-h-11 items-center rounded-md bg-[#181B22] px-4 text-sm">
              현장 화면으로
            </a>
          </div>
        </div>
        {!view.connected ? (
          <p className="rounded-md bg-amber-400/15 p-3 text-sm text-amber-200 print:hidden">
            엔진에 연결하는 중입니다. 잠시 기다려 주세요.
          </p>
        ) : null}
        {view.connected && !lanOk ? (
          <p className="rounded-md bg-red-500/15 p-3 text-sm text-red-200 print:hidden" data-testid="iem-guide-no-lan">
            같은 와이파이에서 들어올 내부망 주소를 찾지 못했습니다. 엔진 컴퓨터를 공연장 와이파이(192.168.x.x 등)에 연결한 뒤 다시 여세요.
          </p>
        ) : null}
        {performer ? (
          <p className="text-sm text-slate-400 print:hidden">연주자용 화면에서는 비밀번호를 볼 수 없습니다.</p>
        ) : null}
        <p className="text-sm text-slate-400 print:text-slate-700">
          휴대폰을 같은 와이파이에 연결하고 QR을 찍은 뒤, 받은 비밀번호를 넣으면 자기 인이어만 조절할 수 있습니다.
        </p>
      </header>
      <main className="mx-auto mt-4 grid max-w-6xl gap-4 sm:grid-cols-2 lg:grid-cols-3 print:mt-0 print:grid-cols-2">
        {shown.map((card) => (
          <IemGuideCardView key={card.busId} card={card} showPin={showPin && !performer} />
        ))}
        {view.connected && shown.length === 0 ? (
          <p className="text-sm text-slate-400" data-testid="iem-guide-empty">
            {cards.length === 0 ? '이 콘솔에는 인이어 버스가 없습니다.' : '접속 허용된 버스가 없습니다. 설정 화면에서 [접속 허용]을 켜세요.'}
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
    setCopied((await copyText(card.url)) ? '링크를 복사했습니다' : '복사하지 못했습니다. 주소를 길게 눌러 복사하세요');
  };

  return (
    <article
      className="flex flex-col items-center rounded-xl bg-white p-4 text-center text-black break-inside-avoid print:border print:border-slate-400"
      data-testid={`iem-guide-card-${card.busId}`}
    >
      <div className="flex w-full items-start justify-between gap-2">
        <span className="rounded bg-slate-200 px-2 py-0.5 text-xs font-semibold">{card.busId.toUpperCase()}</span>
        {card.enabled ? (
          <span className="text-xs text-slate-500">접속 {card.connectedCount}명</span>
        ) : (
          <span className="rounded bg-amber-200 px-2 py-0.5 text-xs font-semibold text-amber-900" data-testid={`iem-guide-off-${card.busId}`}>
            접속 꺼짐
          </span>
        )}
      </div>
      <h2 className="mt-2 text-xl font-semibold">{card.label}</h2>
      <p className="text-sm text-slate-600">연주자: {card.performerName || '지정 안 됨'}</p>
      {card.mixName || card.methodLabel ? (
        <p className="text-xs text-slate-500" data-testid={`iem-guide-route-${card.busId}`}>
          {card.mixName ? `콘솔 믹스: ${card.mixName}` : ''}
          {card.mixName && card.methodLabel ? ' · ' : ''}
          {card.methodLabel}
        </p>
      ) : null}
      {card.unsupported.length > 0 ? (
        <p className="text-xs font-semibold text-amber-700" data-testid={`iem-guide-unsupported-${card.busId}`}>
          이 콘솔에서는 지원 안 됨: {card.unsupported.join(', ')}
        </p>
      ) : null}
      {qr ? (
        <img src={qr} alt={`${card.label} 접속 QR`} className="mt-3 h-56 w-56" data-testid={`iem-guide-qr-${card.busId}`} />
      ) : (
        <div className="mt-3 flex h-56 w-56 items-center justify-center rounded-md bg-slate-100 p-3 text-sm text-slate-500">
          {reachable ? 'QR 만드는 중' : '내부망 주소가 없어 QR을 만들지 않았습니다'}
        </div>
      )}
      <p className="mt-3 break-all font-mono text-xs" data-testid={`iem-guide-url-${card.busId}`}>
        {card.url}
      </p>
      <p className="mt-2 text-sm">
        비밀번호{' '}
        <span className="text-lg font-semibold tracking-[0.3em]" data-testid={`iem-guide-pin-${card.busId}`}>
          {showPin ? card.pinCode : '●'.repeat(card.pinCode.length || 4)}
        </span>
      </p>
      {!card.enabled ? (
        <p className="mt-1 text-xs text-amber-800">설정 화면에서 [접속 허용]을 켜야 들어올 수 있습니다.</p>
      ) : null}
      <button
        type="button"
        data-testid={`iem-guide-copy-${card.busId}`}
        onClick={() => void copy()}
        className="mt-3 rounded-md bg-cyan-500 px-4 text-sm font-semibold text-black print:hidden"
      >
        링크 복사
      </button>
      {copied ? <p className="mt-1 text-xs text-slate-600 print:hidden">{copied}</p> : null}
    </article>
  );
}
