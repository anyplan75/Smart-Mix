/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 개인 인이어 「팀」. 정해진 시간에 그 팀 구성원(등록한 인이어 사용자)으로 로그인한 사람만 접속하게 합니다.
 * 한 사람이 여러 팀에 들어갈 수 있습니다. 팀이 하나도 없으면 예전처럼 접속 규칙만 봅니다.
 * 시간은 엔진 맥의 현지 시각을 씁니다.
 */

export interface IemTeamSlot {
  slotId: string;
  /** 예: 리허설, 1부 예배 */
  label: string;
  /** 요일. 0 = 일요일 … 6 = 토요일. date가 있으면 쓰지 않음 */
  days: number[];
  /** 특정 날짜만 쓸 때 YYYY-MM-DD */
  date?: string;
  /** HH:MM. 끝이 시작보다 이르면 다음 날 그 시각까지 */
  start: string;
  end: string;
}

export interface IemTeam {
  teamId: string;
  name: string;
  /** 팀 구성원. 인이어 사용자 번호 */
  memberUserIds: string[];
  /** 이 팀이 쓸 수 있는 버스. 비어 있으면 모든 버스 */
  allowedBusIds: string[];
  slots: IemTeamSlot[];
}

export interface IemTeamConfig {
  teams: IemTeam[];
  /** 관리자가 지금 팀을 직접 고른 경우. null이면 시간표대로 */
  manualTeamIds: string[] | null;
  /** 연주자 화면에서 넣으면 그 기기를 잠시 허용하는 관리자 비밀번호. 비어 있으면 쓰지 않음 */
  adminPin: string;
  /** 팀 시간이 되면 저장값을 자동 적용할지. 끄면 「대기」만 보이고 관리자가 GO를 눌러야 함 (스마트큐의 자동 진행 일시정지) */
  autoApply: boolean;
  /** 자동 적용 때 값을 바꾸는 시간(초). 갑자기 크게 바뀌지 않게 합니다 */
  fadeSec: number;
}

export const IEM_TEMP_ALLOW_HOURS = 3;
export const IEM_DEFAULT_FADE_SEC = 3;
export const IEM_MAX_FADE_SEC = 30;
/** 스마트큐와 같이 시작 30초·10초 전에 「곧 적용」을 알립니다 */
export const IEM_STANDBY_LEAD_SECONDS = [30, 10];
export const IEM_WEEKDAY_LABELS = ['일', '월', '화', '수', '목', '금', '토'];

export function emptyIemTeamConfig(): IemTeamConfig {
  return { teams: [], manualTeamIds: null, adminPin: '', autoApply: true, fadeSec: IEM_DEFAULT_FADE_SEC };
}

function minutesOf(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** 현지 날짜 YYYY-MM-DD */
export function localDateText(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function dayMatches(slot: IemTeamSlot, date: Date): boolean {
  if (slot.date) return slot.date === localDateText(date);
  return slot.days.includes(date.getDay());
}

/** 지금 시각이 이 시간대 안인지 봅니다. 자정을 넘기는 시간대도 됩니다 */
export function isSlotActive(slot: IemTeamSlot, now: Date): boolean {
  const start = minutesOf(slot.start);
  const end = minutesOf(slot.end);
  if (start === null || end === null || start === end) return false;
  const minute = now.getHours() * 60 + now.getMinutes();
  if (start < end) return dayMatches(slot, now) && minute >= start && minute < end;
  if (minute >= start && dayMatches(slot, now)) return true;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
  return minute < end && dayMatches(slot, yesterday);
}

export function activeIemTeams(config: IemTeamConfig, now: Date): IemTeam[] {
  if (config.manualTeamIds) {
    const ids = new Set(config.manualTeamIds);
    return config.teams.filter((team) => ids.has(team.teamId));
  }
  return config.teams.filter((team) => team.slots.some((slot) => isSlotActive(slot, now)));
}

export function describeIemSlot(slot: IemTeamSlot): string {
  const when = slot.date
    ? slot.date
    : slot.days.length === 7
      ? '매일'
      : [...slot.days].sort((a, b) => a - b).map((day) => IEM_WEEKDAY_LABELS[day] ?? '?').join('·');
  return `${slot.label ? `${slot.label} · ` : ''}${when} ${slot.start}~${slot.end}`;
}

export interface IemAccessInput {
  /** 로그인한 인이어 사용자. 로그인하지 않았으면 null */
  userId: string | null;
  busId: string;
  /** 관리자가 잠시 허용한 끝 시각(ISO) */
  tempAllowUntil?: string | null;
}

export interface IemAccessDecision {
  allowed: boolean;
  /** open = 팀 없음(예전 방식), team = 지금 팀원, temp = 잠시 허용, denied = 막힘 */
  mode: 'open' | 'team' | 'temp' | 'denied';
  reason: string;
  activeTeamNames: string[];
  /** 어느 팀에라도 들어 있는 사용자인지 */
  registered: boolean;
}

export function decideIemAccess(config: IemTeamConfig, input: IemAccessInput, now: Date): IemAccessDecision {
  const active = activeIemTeams(config, now);
  const activeTeamNames = active.map((team) => team.name);
  if (config.teams.length === 0) {
    return { allowed: true, mode: 'open', reason: '', activeTeamNames, registered: true };
  }
  const userId = input.userId;
  const registered = Boolean(userId) && config.teams.some((team) => team.memberUserIds.includes(userId ?? ''));
  if (input.tempAllowUntil && Date.parse(input.tempAllowUntil) > now.getTime()) {
    return { allowed: true, mode: 'temp', reason: '', activeTeamNames, registered };
  }
  const current = activeTeamNames.length > 0 ? activeTeamNames.join(', ') : '없음';
  if (!userId) {
    return {
      allowed: false,
      mode: 'denied',
      reason: `개인 로그인을 해야 들어올 수 있습니다(현재 팀: ${current})`,
      activeTeamNames,
      registered: false,
    };
  }
  if (!registered) {
    return {
      allowed: false,
      mode: 'denied',
      reason: `어느 팀에도 들어 있지 않은 사용자입니다. 관리자가 메인에서 팀에 넣어야 접속할 수 있습니다(현재 팀: ${current})`,
      activeTeamNames,
      registered: false,
    };
  }
  const mine = active.filter((team) => team.memberUserIds.includes(userId));
  if (mine.some((team) => team.allowedBusIds.length === 0 || team.allowedBusIds.includes(input.busId))) {
    return { allowed: true, mode: 'team', reason: '', activeTeamNames, registered };
  }
  if (mine.length > 0) {
    return {
      allowed: false,
      mode: 'denied',
      reason: `지금 팀(${mine.map((team) => team.name).join(', ')})은 이 믹스를 쓸 수 없습니다`,
      activeTeamNames,
      registered,
    };
  }
  return {
    allowed: false,
    mode: 'denied',
    reason: `지금은 접속할 수 없습니다(현재 팀: ${current})`,
    activeTeamNames,
    registered,
  };
}

function cleanIds(raw: unknown, limit: number): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((item): item is string => typeof item === 'string' && /^[0-9a-z_-]{1,64}$/i.test(item)))].slice(0, limit);
}

/** 화면이나 파일에서 받은 팀 설정을 검사합니다 */
export function normalizeIemTeamConfig(raw: unknown): IemTeamConfig {
  if (!raw || typeof raw !== 'object') return emptyIemTeamConfig();
  const data = raw as Record<string, unknown>;
  const teams: IemTeam[] = [];
  for (const entry of Array.isArray(data.teams) ? data.teams.slice(0, 50) : []) {
    if (!entry || typeof entry !== 'object') continue;
    const team = entry as Record<string, unknown>;
    const teamId = typeof team.teamId === 'string' && /^[0-9a-z_-]{1,40}$/i.test(team.teamId) ? team.teamId : '';
    if (!teamId) continue;
    const slots: IemTeamSlot[] = [];
    for (const rawSlot of Array.isArray(team.slots) ? team.slots.slice(0, 30) : []) {
      if (!rawSlot || typeof rawSlot !== 'object') continue;
      const slot = rawSlot as Record<string, unknown>;
      const start = String(slot.start ?? '');
      const end = String(slot.end ?? '');
      if (minutesOf(start) === null || minutesOf(end) === null) continue;
      const date = typeof slot.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(slot.date) ? slot.date : undefined;
      const days = Array.isArray(slot.days)
        ? [...new Set(slot.days.map(Number).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))]
        : [];
      if (!date && days.length === 0) continue;
      slots.push({
        slotId: typeof slot.slotId === 'string' && slot.slotId ? slot.slotId.slice(0, 40) : `slot${slots.length + 1}`,
        label: String(slot.label ?? '').trim().slice(0, 30),
        days,
        ...(date ? { date } : {}),
        start,
        end,
      });
    }
    teams.push({
      teamId,
      name: String(team.name ?? '').trim().slice(0, 30) || '이름 없는 팀',
      memberUserIds: cleanIds(team.memberUserIds, 200),
      allowedBusIds: cleanIds(team.allowedBusIds, 64),
      slots,
    });
  }
  const known = new Set(teams.map((team) => team.teamId));
  const manual = Array.isArray(data.manualTeamIds) ? cleanIds(data.manualTeamIds, 50).filter((id) => known.has(id)) : null;
  const adminPin = typeof data.adminPin === 'string' && /^\d{4,8}$/.test(data.adminPin) ? data.adminPin : '';
  const fade = Number(data.fadeSec);
  return {
    teams,
    manualTeamIds: manual,
    adminPin,
    autoApply: data.autoApply !== false,
    fadeSec: Number.isFinite(fade) ? Math.max(0, Math.min(IEM_MAX_FADE_SEC, fade)) : IEM_DEFAULT_FADE_SEC,
  };
}

/** 다음에 시작하는 시간대 시각. 7일 안에서 1분 단위로 찾습니다 */
export function nextSlotStart(slot: IemTeamSlot, now: Date): Date | null {
  const start = minutesOf(slot.start);
  if (start === null) return null;
  for (let offset = 0; offset <= 7; offset += 1) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, Math.floor(start / 60), start % 60, 0, 0);
    if (day.getTime() <= now.getTime()) continue;
    if (dayMatches(slot, day)) return day;
  }
  return null;
}

export interface IemUpcomingStart {
  teamId: string;
  teamName: string;
  slotId: string;
  slotLabel: string;
  startsAt: Date;
}

/** 가장 가까운 팀 시작 시각들 */
export function upcomingTeamStarts(config: IemTeamConfig, now: Date, limit = 5): IemUpcomingStart[] {
  const list: IemUpcomingStart[] = [];
  for (const team of config.teams) {
    for (const slot of team.slots) {
      const startsAt = nextSlotStart(slot, now);
      if (startsAt) list.push({ teamId: team.teamId, teamName: team.name, slotId: slot.slotId, slotLabel: describeIemSlot(slot), startsAt });
    }
  }
  return list.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()).slice(0, limit);
}
