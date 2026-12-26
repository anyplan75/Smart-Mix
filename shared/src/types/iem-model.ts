/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 개인 인이어(P2) 웹 믹서가 쓰는 버스 설정입니다.
 */

/** 연주자 한 명이 쓰는 인이어 버스 설정 */
export interface IemBusConfig {
  /** 버스 번호. 예: "aux1" */
  busId: string;
  /** 화면에 보이는 믹스 이름 */
  label: string;
  /** 이 버스로 접속을 받을지 */
  enabled: boolean;
  /** 4~6자리 숫자 비밀번호 */
  pinCode: string;
  /** QR 주소에 넣는 접속 열쇠. 다시 만들 수 있습니다 */
  accessToken: string;
  /** 보여 줄 채널. 비어 있으면 전체 채널 */
  visibleChannels: string[];
  /** 연주자가 올릴 수 있는 최대 음량 (dB). 기본 0.0 */
  maxLevelDb: number;
}

/** aux1 은 버스 0번입니다 */
export function busIndexFromId(busId: string): number | null {
  const match = /^aux(\d+)$/.exec(busId);
  if (!match) return null;
  const number = Number(match[1]);
  if (!Number.isInteger(number) || number < 1) return null;
  return number - 1;
}

export function busIdFromIndex(busIndex: number): string {
  return `aux${busIndex + 1}`;
}

/** 독립 안내 페이지 주소. 설정 탭이 아니라 이 주소로 바로 엽니다 */
export const IEM_GUIDE_PATH = '/iem-guide';

/** 연주자 휴대폰이 여는 개인 인이어 주소 */
export function buildIemUrl(lanHost: string, port: number, busId: string, accessToken: string): string {
  return `http://${lanHost}:${port}/iem/${encodeURIComponent(busId)}?t=${encodeURIComponent(accessToken)}`;
}

/** 같은 와이파이의 휴대폰이 들어올 수 있는 주소인지. 루프백·100.x(테일스케일)는 안 됩니다 */
export function isFieldLanHost(host: string): boolean {
  if (host.startsWith('192.168.') || host.startsWith('10.')) return true;
  const parts = host.split('.').map((part) => Number(part));
  return parts.length === 4 && parts[0] === 172 && parts[1] !== undefined && parts[1] >= 16 && parts[1] <= 31;
}

/** 안내 페이지 버스 카드에 필요한 값만 받습니다 */
export interface IemGuideBusInput {
  busId: string;
  label: string;
  enabled: boolean;
  pinCode: string;
  url: string;
  ownChannelId: string;
  connectedCount: number;
}

export interface IemGuideCard {
  busId: string;
  /** 믹스 이름 (예: 인이어 1) */
  label: string;
  /** 내 채널 이름. 채널이 없으면 빈 문자열 */
  performerName: string;
  url: string;
  pinCode: string;
  enabled: boolean;
  connectedCount: number;
}

/** 지금 연결된 콘솔의 버스 목록과 채널 이름으로 안내 카드를 만듭니다 */
export function buildIemGuideCards(
  buses: IemGuideBusInput[],
  channels: Record<string, { name: string } | undefined>,
): IemGuideCard[] {
  return buses
    .filter((bus) => busIndexFromId(bus.busId) !== null)
    .sort((a, b) => (busIndexFromId(a.busId) ?? 0) - (busIndexFromId(b.busId) ?? 0))
    .map((bus) => ({
      busId: bus.busId,
      label: bus.label,
      performerName: channels[bus.ownChannelId]?.name ?? '',
      url: bus.url,
      pinCode: bus.pinCode,
      enabled: bus.enabled,
      connectedCount: bus.connectedCount,
    }));
}
