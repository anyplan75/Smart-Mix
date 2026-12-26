/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 팀 시간이 되면 메인에 저장된 팀 구성원(개인 로그인 사용자) 인이어 값을 콘솔에 적용합니다.
 * 스마트큐 큐 진행과 같은 순서입니다.
 *   예고(STANDBY) 시작 30초·10초 전 → 시작 시각에 GO(자동 적용이 꺼져 있으면 「대기」 후 관리자 GO)
 *   → 페이드로 부드럽게 바꿈 → 실행 기록. 관리자는 지금 GO, 다음 시간 건너뛰기(SKIP), 적용 중 취소, 되돌리기(UNDO)를 할 수 있음.
 */

import {
  activeIemTeams,
  IEM_STANDBY_LEAD_SECONDS,
  isSlotActive,
  upcomingTeamStarts,
  type IemPersonalPreset,
  type IemPresetSend,
  type IemTeam,
  type IemTeamConfig,
  type IemTeamSlot,
} from '@console-ai-hub/shared';

export interface IemCueBusTarget {
  busId: string;
  userId: string;
  userName: string;
  preset: IemPersonalPreset;
}

export interface IemCueBusPlan {
  busId: string;
  sends: IemPresetSend[];
  masterDb?: number;
}

export interface IemFadeResult {
  appliedBuses: string[];
  failed: string[];
  notes: string[];
  cancelled: boolean;
}

export interface IemCueDeps {
  now(): Date;
  config(): IemTeamConfig;
  targetsFor(team: IemTeam): Promise<{ targets: IemCueBusTarget[]; notes: string[] }>;
  snapshot(busIds: string[]): Promise<IemCueBusPlan[]>;
  fadeTo(plans: IemCueBusPlan[], fadeMs: number, isCancelled: () => boolean, onProgress: (ratio: number) => void): Promise<IemFadeResult>;
  changed(): void;
}

export type IemCueLogKind = 'START' | 'STANDBY' | 'GO' | 'AUTO_GO' | 'WAIT' | 'DONE' | 'SKIP' | 'CANCEL' | 'UNDO' | 'END' | 'ERROR';

export interface IemCueLogEntry {
  at: string;
  kind: IemCueLogKind;
  teamName: string;
  text: string;
}

export interface IemCueStatus {
  autoApply: boolean;
  fadeSec: number;
  activeTeamIds: string[];
  /** 시간은 됐지만 자동 적용이 꺼져 있어 GO를 기다리는 팀 */
  waitingTeamIds: string[];
  running: { teamId: string; teamName: string; startedAt: string; progress: number } | null;
  lastRun: { teamId: string; teamName: string; at: string } | null;
  upcoming: Array<{ teamId: string; teamName: string; slotLabel: string; startsAt: string; skipped: boolean }>;
  log: IemCueLogEntry[];
}

const LOG_LIMIT = 60;

/** 지금 진행 중인 시간대가 시작된 시각 */
function currentOccurrenceStart(slot: IemTeamSlot, now: Date): Date {
  const [h, m] = slot.start.split(':').map(Number);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h ?? 0, m ?? 0, 0, 0);
  if (today.getTime() <= now.getTime()) return today;
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, h ?? 0, m ?? 0, 0, 0);
}

function occurrenceKey(teamId: string, slotId: string, startsAt: Date): string {
  return `${teamId}:${slotId}:${startsAt.toISOString()}`;
}

export class IemCueRunner {
  private previousActive: Set<string> | null = null;
  private waiting = new Set<string>();
  private skipKeys = new Set<string>();
  private standbySent = new Set<string>();
  private running: { teamId: string; teamName: string; startedAt: string; progress: number; cancel: boolean } | null = null;
  private lastRun: { teamId: string; teamName: string; at: string; snapshots: IemCueBusPlan[] } | null = null;
  private log: IemCueLogEntry[] = [];

  constructor(private readonly deps: IemCueDeps) {}

  status(): IemCueStatus {
    const config = this.deps.config();
    const now = this.deps.now();
    return {
      autoApply: config.autoApply,
      fadeSec: config.fadeSec,
      activeTeamIds: activeIemTeams(config, now).map((team) => team.teamId),
      waitingTeamIds: [...this.waiting],
      running: this.running
        ? {
            teamId: this.running.teamId,
            teamName: this.running.teamName,
            startedAt: this.running.startedAt,
            progress: this.running.progress,
          }
        : null,
      lastRun: this.lastRun ? { teamId: this.lastRun.teamId, teamName: this.lastRun.teamName, at: this.lastRun.at } : null,
      upcoming: upcomingTeamStarts(config, now, 6).map((item) => ({
        teamId: item.teamId,
        teamName: item.teamName,
        slotLabel: item.slotLabel,
        startsAt: item.startsAt.toISOString(),
        skipped: this.skipKeys.has(occurrenceKey(item.teamId, item.slotId, item.startsAt)),
      })),
      log: [...this.log],
    };
  }

  /** 1초마다 부릅니다. 예고와 팀 시작·끝을 봅니다 */
  async tick(): Promise<void> {
    const config = this.deps.config();
    const now = this.deps.now();
    const active = activeIemTeams(config, now);
    const activeIds = new Set(active.map((team) => team.teamId));
    this.checkStandby(config, now);
    if (this.previousActive === null) {
      this.previousActive = activeIds;
      if (active.length > 0) {
        this.push('START', active.map((team) => team.name).join(', '), '엔진을 켤 때 이미 팀 시간이라 자동 적용은 하지 않았습니다');
      }
      return;
    }
    const previous = this.previousActive;
    this.previousActive = activeIds;
    for (const teamId of previous) {
      if (activeIds.has(teamId)) continue;
      this.waiting.delete(teamId);
      const team = config.teams.find((item) => item.teamId === teamId);
      this.push('END', team?.name ?? teamId, '팀 시간이 끝났습니다');
    }
    for (const team of active) {
      if (previous.has(team.teamId)) continue;
      const key = this.startedOccurrenceKey(config, team, now);
      if (key && this.skipKeys.has(key)) {
        this.skipKeys.delete(key);
        this.push('SKIP', team.name, '건너뛰기로 정해 두어 이번 시간은 적용하지 않았습니다');
        continue;
      }
      if (config.autoApply) {
        await this.go(team.teamId, 'AUTO_GO');
      } else {
        this.waiting.add(team.teamId);
        this.push('WAIT', team.name, '팀 시간이 됐습니다. 자동 적용이 꺼져 있어 GO를 눌러야 적용합니다');
      }
    }
  }

  private startedOccurrenceKey(config: IemTeamConfig, team: IemTeam, now: Date): string | null {
    if (config.manualTeamIds) return null;
    const slot = team.slots.find((item) => isSlotActive(item, now));
    return slot ? occurrenceKey(team.teamId, slot.slotId, currentOccurrenceStart(slot, now)) : null;
  }

  private checkStandby(config: IemTeamConfig, now: Date): void {
    if (config.manualTeamIds) return;
    for (const item of upcomingTeamStarts(config, now, 20)) {
      const remain = (item.startsAt.getTime() - now.getTime()) / 1000;
      if (remain > Math.max(...IEM_STANDBY_LEAD_SECONDS) + 1) break;
      const key = occurrenceKey(item.teamId, item.slotId, item.startsAt);
      if (this.skipKeys.has(key)) continue;
      for (const lead of IEM_STANDBY_LEAD_SECONDS) {
        const sentKey = `${key}:${lead}`;
        if (this.standbySent.has(sentKey) || remain > lead || remain <= lead - 3) continue;
        this.standbySent.add(sentKey);
        this.push(
          'STANDBY',
          item.teamName,
          config.autoApply ? `${lead}초 뒤 저장값을 자동 적용합니다` : `${lead}초 뒤 팀 시간입니다(자동 적용 꺼짐)`,
        );
      }
    }
    if (this.standbySent.size > 500) this.standbySent.clear();
  }

  /** 지금 적용합니다. 관리자 GO와 시간표 자동 적용이 같이 씁니다 */
  async go(teamId: string, kind: 'GO' | 'AUTO_GO' = 'GO'): Promise<void> {
    const config = this.deps.config();
    const team = config.teams.find((item) => item.teamId === teamId);
    if (!team) throw new Error('없는 팀입니다');
    if (this.running) {
      this.push('ERROR', team.name, `「${this.running.teamName}」 적용이 진행 중이라 기다려 주세요`);
      return;
    }
    this.waiting.delete(teamId);
    const { targets, notes } = await this.deps.targetsFor(team);
    if (targets.length === 0) {
      this.push(kind, team.name, `적용할 저장값이 없습니다${notes.length ? ` (${notes.join(' / ')})` : ''}`);
      return;
    }
    const plans: IemCueBusPlan[] = targets.map((target) => ({
      busId: target.busId,
      sends: target.preset.sends,
      ...(target.preset.masterDb !== undefined ? { masterDb: target.preset.masterDb } : {}),
    }));
    const snapshots = await this.deps.snapshot(plans.map((plan) => plan.busId));
    const startedAt = this.deps.now().toISOString();
    this.running = { teamId, teamName: team.name, startedAt, progress: 0, cancel: false };
    this.push(
      kind,
      team.name,
      `${targets.map((target) => `${target.busId}←${target.userName}`).join(', ')} 적용 시작 (페이드 ${config.fadeSec}초)${notes.length ? ` · ${notes.join(' / ')}` : ''}`,
    );
    const running = this.running;
    try {
      const result = await this.deps.fadeTo(plans, config.fadeSec * 1000, () => running.cancel, (ratio) => {
        running.progress = ratio;
        this.deps.changed();
      });
      if (result.cancelled) {
        await this.deps.fadeTo(snapshots, 1000, () => false, () => undefined);
        this.push('CANCEL', team.name, '적용을 취소하고 적용 전 값으로 돌렸습니다');
      } else {
        this.lastRun = { teamId, teamName: team.name, at: this.deps.now().toISOString(), snapshots };
        const extra = [...result.notes, ...(result.failed.length ? [`실패: ${result.failed.join(', ')}`] : [])];
        this.push('DONE', team.name, `적용 끝: ${result.appliedBuses.join(', ') || '없음'}${extra.length ? ` · ${extra.join(' / ')}` : ''}`);
      }
    } catch (error) {
      this.push('ERROR', team.name, error instanceof Error ? error.message : '적용하지 못했습니다');
    } finally {
      this.running = null;
      this.deps.changed();
    }
  }

  /** 팀 설정을 고쳤을 때 부릅니다. 고친 것 때문에 지금 팀이 된 것은 「시작」으로 치지 않아 콘솔을 바꾸지 않습니다 */
  resync(): void {
    const config = this.deps.config();
    this.previousActive = new Set(activeIemTeams(config, this.deps.now()).map((team) => team.teamId));
    for (const teamId of [...this.waiting]) {
      if (!this.previousActive.has(teamId)) this.waiting.delete(teamId);
    }
  }

  cancel(): boolean {
    if (!this.running) return false;
    this.running.cancel = true;
    return true;
  }

  /** 다음 시간 한 번을 건너뜁니다. 이미 「대기」 중이면 그 대기를 지웁니다 */
  skipNext(teamId: string): void {
    const config = this.deps.config();
    const team = config.teams.find((item) => item.teamId === teamId);
    if (!team) throw new Error('없는 팀입니다');
    if (this.waiting.delete(teamId)) {
      this.push('SKIP', team.name, '대기 중이던 적용을 건너뛰었습니다');
      return;
    }
    const next = upcomingTeamStarts(config, this.deps.now(), 50).find((item) => item.teamId === teamId);
    if (!next) throw new Error('다음 시간이 없습니다');
    this.skipKeys.add(occurrenceKey(next.teamId, next.slotId, next.startsAt));
    this.push('SKIP', team.name, `${next.slotLabel} 한 번은 적용하지 않습니다`);
  }

  async undo(): Promise<void> {
    if (this.running) throw new Error('적용 중에는 되돌릴 수 없습니다. 먼저 취소하세요');
    const last = this.lastRun;
    if (!last) throw new Error('되돌릴 적용이 없습니다');
    this.lastRun = null;
    const result = await this.deps.fadeTo(last.snapshots, this.deps.config().fadeSec * 1000, () => false, () => undefined);
    this.push('UNDO', last.teamName, `적용 전 값으로 되돌렸습니다: ${result.appliedBuses.join(', ') || '없음'}`);
  }

  private push(kind: IemCueLogKind, teamName: string, text: string): void {
    this.log = [{ at: this.deps.now().toISOString(), kind, teamName, text }, ...this.log].slice(0, LOG_LIMIT);
    this.deps.changed();
  }
}
