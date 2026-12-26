/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 개인 인이어(P2) 웹 믹서가 쓰는 버스 설정입니다.
 */

import {
  SI_BUS_MASTER_OBJECT,
  SI_PERFORMER_PROFILE,
  siBusMasterLevelPid,
  siMixSendsObject,
} from './hiqnet-map.js';

/** 인이어를 조절하는 방식 */
export type IemControlMethod = 'OSC' | 'UI_WS' | 'HIQNET' | 'NONE';

/** 이 콘솔(또는 이 버스 경로)에서 인이어로 할 수 있는 조작 */
export interface IemControlCapabilities {
  method: IemControlMethod;
  /** 화면에 보이는 방식 이름. 예: "HiQnet (TCP 3804)" */
  methodLabel: string;
  /** 채널 → 내 버스 센드 음량 */
  sendLevel: boolean;
  /** 채널 → 내 버스 센드 켜기·끄기 */
  sendMute: boolean;
  /** 내 버스 마스터 페이더 */
  busMaster: boolean;
  /** 채널 미터 */
  meters: boolean;
}

export const IEM_NO_CONTROL: IemControlCapabilities = {
  method: 'NONE',
  methodLabel: '제어 안 됨',
  sendLevel: false,
  sendMute: false,
  busMaster: false,
  meters: false,
};

/** 안 되는 조작 이름 목록. 안내 페이지와 연주자 화면이 같이 씁니다 */
export function iemUnsupportedLabels(caps: IemControlCapabilities): string[] {
  const labels: string[] = [];
  if (!caps.sendLevel) labels.push('채널 음량');
  if (!caps.sendMute) labels.push('채널 켜기·끄기');
  if (!caps.busMaster) labels.push('내 마스터');
  if (!caps.meters) labels.push('미터');
  return labels;
}

/** HiQnet으로 버스 하나를 조절할 때 필요한 주소 */
export interface IemHiqnetRoute {
  /** 콘솔 IP */
  host: string;
  /** 보통 3804 */
  port: number;
  /** 콘솔 HiQnet 노드 주소. 0이면 연결할 때 콘솔 답에서 배웁니다 */
  node: number;
  /** 이 믹스의 센드 객체 (VD.객체.객체.객체). Si Mix 1 = 1.0.0.4 */
  sendObject: string;
  /** 1번 채널 센드 켜짐 PID. 채널 N은 시작값 + (N-1) */
  sendOnPidBase: number;
  /** 1번 채널 센드 음량 PID */
  sendLevelPidBase: number;
  /** 버스 마스터 객체. Si = 1.0.0.1 */
  masterObject: string;
  /** 버스 마스터 음량 PID. 0이면 마스터를 쓰지 않습니다 */
  masterLevelPid: number;
}

export interface IemBusControl {
  /** 콘솔에 실제로 적힌 믹스 이름. 예: "MIX 3" */
  mixName: string;
  /** console = 지금 연결된 콘솔 연결기로 조절, hiqnet = 아래 주소로 직접 조절 */
  route: 'console' | 'hiqnet';
  hiqnet?: IemHiqnetRoute;
}

/** Si Performer 기본 주소표로 버스 하나의 HiQnet 경로를 채웁니다 */
export function defaultSiPerformerRoute(busIndex: number, host: string, node = 0): IemHiqnetRoute {
  const mixNumber = busIndex + 1;
  return {
    host,
    port: 3804,
    node,
    sendObject: siMixSendsObject(mixNumber),
    sendOnPidBase: 1,
    sendLevelPidBase: SI_PERFORMER_PROFILE.sendInputCount + 1,
    masterObject: SI_BUS_MASTER_OBJECT,
    masterLevelPid: siBusMasterLevelPid(mixNumber),
  };
}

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
  /** 실제 믹스 이름과 제어 경로. 없으면 연결된 콘솔로 조절합니다 */
  control?: IemBusControl;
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
  control?: IemBusControl;
  capabilities?: IemControlCapabilities;
}

export interface IemGuideCard {
  busId: string;
  /** 믹스 이름 (예: 인이어 1) */
  label: string;
  /** 콘솔에 적힌 실제 믹스 이름. 입력하지 않았으면 빈 문자열 */
  mixName: string;
  /** 조절 방식 이름 */
  methodLabel: string;
  /** 이 콘솔에서 안 되는 조작 */
  unsupported: string[];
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
      mixName: bus.control?.mixName ?? '',
      methodLabel: bus.capabilities?.methodLabel ?? '',
      unsupported: bus.capabilities ? iemUnsupportedLabels(bus.capabilities) : [],
      performerName: channels[bus.ownChannelId]?.name ?? '',
      url: bus.url,
      pinCode: bus.pinCode,
      enabled: bus.enabled,
      connectedCount: bus.connectedCount,
    }));
}
