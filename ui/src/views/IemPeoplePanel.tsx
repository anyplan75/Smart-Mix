/**
 * Copyright (c) 2026 anyplan. All Rights Reserved.
 * Proprietary and confidential.
 *
 * 메인(감독) 화면의 개인 인이어 사람·팀 관리.
 *   인이어 사용자: 이름·아이디·비밀번호(또는 개인 PIN)·파트, 각자 저장값(폰·메인 출처와 시각)
 *   팀: 팀명 + 구성원(등록한 사용자 중 선택, 여러 팀 중복 가능) + 시간대 + 쓸 수 있는 버스
 *   팀 자동 적용: 스마트큐처럼 예고 → GO(페이드) → 기록, 관리자 GO·건너뛰기·취소·되돌리기
 *   연결 기기: 참고용 기록(이름, IP, MAC, 마지막 사용자)
 */

import { useEffect, useMemo, useState } from 'react';
import { describeIemSlot, IEM_WEEKDAY_LABELS, type IemPersonalPreset, type IemTeam, type IemTeamSlot } from '@console-ai-hub/shared';
import type { UiIemBus, UiIemCue, UiIemDevice, UiIemTeams, UiIemUser } from '../protocol.js';

interface IemPeoplePanelProps {
  users: UiIemUser[];
  devices: UiIemDevice[];
  teams: UiIemTeams;
  cue: UiIemCue | null;
  buses: UiIemBus[];
  performer: boolean;
  lastSummary: string;
  send: (payload: unknown) => void;
}

const field = 'min-h-10 rounded-md border border-white/10 bg-[#0F1115] px-2 text-sm';
const smallButton = 'rounded-md bg-slate-700 px-2 py-1 text-xs disabled:opacity-40';

function timeText(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function IemPeoplePanel({ users, devices, teams, cue, buses, performer, lastSummary, send }: IemPeoplePanelProps) {
  const admin = (action: string, extra: Record<string, unknown> = {}) => send({ type: 'UI_IEM_ADMIN', action, ...extra });
  return (
    <div className="flex flex-col gap-4" data-testid="iem-people">
      {lastSummary ? (
        <p className="rounded-md bg-black/30 px-3 py-2 text-sm text-slate-200" data-testid="iem-admin-summary">
          {lastSummary}
        </p>
      ) : null}
      <IemUsersSection users={users} buses={buses} performer={performer} admin={admin} />
      <IemTeamsSection users={users} teams={teams} buses={buses} performer={performer} admin={admin} />
      <IemCueSection cue={cue} teams={teams} performer={performer} admin={admin} />
      <IemDevicesSection devices={devices} performer={performer} admin={admin} />
    </div>
  );
}

type Admin = (action: string, extra?: Record<string, unknown>) => void;

function IemUsersSection({ users, buses, performer, admin }: { users: UiIemUser[]; buses: UiIemBus[]; performer: boolean; admin: Admin }) {
  const [displayName, setDisplayName] = useState('');
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [part, setPart] = useState('');
  return (
    <section className="rounded-xl bg-[#181B22] p-4" data-testid="iem-users">
      <h2 className="text-lg font-semibold text-cyan-300">인이어 사용자</h2>
      <p className="mt-1 text-sm text-slate-400">
        한 명이라도 등록하면 연주자 화면이 「개인 로그인」으로 바뀝니다. 각자 로그인하면 같은 폰·패드를 써도 각자 값이 저장됩니다.
        비밀번호는 해시로만 저장하고 다시 보여 주지 않습니다.
      </p>
      <form
        className="mt-3 grid gap-2 sm:grid-cols-5"
        onSubmit={(event) => {
          event.preventDefault();
          admin('saveUser', { displayName, loginId, password, part });
          setPassword('');
          setDisplayName('');
          setLoginId('');
          setPart('');
        }}
      >
        <input className={field} placeholder="이름" value={displayName} data-testid="iem-user-new-name" onChange={(e) => setDisplayName(e.target.value)} />
        <input
          className={field}
          placeholder="아이디(영문 소문자)"
          value={loginId}
          autoCapitalize="none"
          data-testid="iem-user-new-login"
          onChange={(e) => setLoginId(e.target.value.trim().toLowerCase())}
        />
        <input
          className={field}
          type="password"
          placeholder="비밀번호 또는 개인 PIN(4자 이상)"
          value={password}
          autoComplete="new-password"
          data-testid="iem-user-new-password"
          onChange={(e) => setPassword(e.target.value)}
        />
        <input className={field} placeholder="담당 파트(예: 보컬)" value={part} data-testid="iem-user-new-part" onChange={(e) => setPart(e.target.value)} />
        <button type="submit" disabled={performer} data-testid="iem-user-add" className="min-h-10 rounded-md bg-cyan-400 text-sm font-semibold text-black disabled:opacity-40">
          사용자 등록
        </button>
      </form>
      <div className="mt-4 flex flex-col gap-3">
        {users.length === 0 ? <p className="text-sm text-slate-500">등록한 사용자가 없습니다. 지금은 믹스 비밀번호(PIN)로 들어옵니다.</p> : null}
        {users.map((user) => (
          <IemUserCard key={user.userId} user={user} buses={buses} performer={performer} admin={admin} />
        ))}
      </div>
    </section>
  );
}

function IemUserCard({ user, buses, performer, admin }: { user: UiIemUser; buses: UiIemBus[]; performer: boolean; admin: Admin }) {
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState(user.displayName);
  const [loginId, setLoginId] = useState(user.loginId);
  const [part, setPart] = useState(user.part);
  const [newPassword, setNewPassword] = useState('');
  const [saveBus, setSaveBus] = useState(buses[0]?.busId ?? '');
  useEffect(() => {
    setDisplayName(user.displayName);
    setLoginId(user.loginId);
    setPart(user.part);
  }, [user]);
  const allowed = user.tempAllowUntil && Date.parse(user.tempAllowUntil) > Date.now();
  return (
    <article className="rounded-lg border border-white/10 p-3" data-testid={`iem-user-${user.loginId}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-semibold">
            {user.displayName}
            {user.part ? <span className="ml-2 text-xs text-slate-400">{user.part}</span> : null}
            <span className="ml-2 text-xs text-slate-500">@{user.loginId}</span>
          </p>
          <p className="text-xs text-slate-400">
            팀: {user.teamNames.length ? user.teamNames.join(', ') : '없음'}
            {user.connectedBusId ? ` · 지금 ${user.connectedBusId} 접속 중` : ''}
            {user.rememberedDevices ? ` · 로그인 유지 기기 ${user.rememberedDevices}대` : ''}
            {allowed ? ` · 임시 허용 ${timeText(user.tempAllowUntil)}까지` : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          <button type="button" className={smallButton} disabled={performer} onClick={() => setEditing((value) => !value)}>
            {editing ? '닫기' : '수정'}
          </button>
          <button
            type="button"
            className={smallButton}
            disabled={performer}
            onClick={() => admin('tempAllowUser', { userId: user.userId, hours: allowed ? 0 : 3 })}
          >
            {allowed ? '임시 허용 거두기' : '3시간 임시 허용'}
          </button>
          <button
            type="button"
            className={`${smallButton} bg-red-500/80`}
            disabled={performer}
            onClick={() => {
              if (window.confirm(`${user.displayName} 사용자를 지울까요? 저장값과 팀 소속도 함께 지워집니다.`)) {
                admin('removeUser', { userId: user.userId });
              }
            }}
          >
            삭제
          </button>
        </div>
      </div>
      {editing ? (
        <div className="mt-2 grid gap-2 sm:grid-cols-4">
          <input className={field} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          <input className={field} value={loginId} onChange={(e) => setLoginId(e.target.value.trim().toLowerCase())} />
          <input className={field} value={part} placeholder="담당 파트" onChange={(e) => setPart(e.target.value)} />
          <button
            type="button"
            className="min-h-10 rounded-md bg-cyan-400 text-sm font-semibold text-black"
            onClick={() => admin('saveUser', { userId: user.userId, displayName, loginId, part })}
          >
            저장
          </button>
          <input
            className={field}
            type="password"
            autoComplete="new-password"
            placeholder="새 비밀번호(재설정)"
            value={newPassword}
            data-testid={`iem-user-reset-${user.loginId}`}
            onChange={(e) => setNewPassword(e.target.value)}
          />
          <button
            type="button"
            className="min-h-10 rounded-md bg-amber-400 text-sm font-semibold text-black"
            onClick={() => {
              admin('resetPassword', { userId: user.userId, password: newPassword });
              setNewPassword('');
            }}
          >
            비밀번호 재설정
          </button>
          <p className="text-xs text-slate-500 sm:col-span-2">재설정하면 그 사람의 「로그인 유지」가 모두 풀리고, 접속 중이면 끊깁니다.</p>
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        <select className={field} value={saveBus} onChange={(e) => setSaveBus(e.target.value)}>
          {buses.map((bus) => (
            <option key={bus.busId} value={bus.busId}>
              {bus.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={smallButton}
          disabled={performer || !saveBus}
          onClick={() => admin('saveUserPreset', { userId: user.userId, busId: saveBus })}
        >
          지금 콘솔 값을 이 사람 값으로 저장
        </button>
      </div>
      {user.presets.length ? (
        <ul className="mt-2 flex flex-col gap-2">
          {user.presets.map((preset) => (
            <IemPresetRow key={`${preset.consoleKey}:${preset.busId}`} user={user} preset={preset} buses={buses} performer={performer} admin={admin} />
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-slate-500">저장값 없음. 연주자가 폰에서 「내 설정 저장」을 누르면 여기에 올라옵니다.</p>
      )}
    </article>
  );
}

function IemPresetRow({
  user,
  preset,
  buses,
  performer,
  admin,
}: {
  user: UiIemUser;
  preset: IemPersonalPreset;
  buses: UiIemBus[];
  performer: boolean;
  admin: Admin;
}) {
  const [editing, setEditing] = useState(false);
  const [masterDb, setMasterDb] = useState(preset.masterDb !== undefined ? String(preset.masterDb) : '');
  const [sends, setSends] = useState(preset.sends);
  useEffect(() => {
    setMasterDb(preset.masterDb !== undefined ? String(preset.masterDb) : '');
    setSends(preset.sends);
  }, [preset]);
  const bus = buses.find((item) => item.busId === preset.busId);
  const key = { userId: user.userId, consoleKey: preset.consoleKey, busId: preset.busId };
  return (
    <li className="rounded-md bg-black/25 p-2 text-xs" data-testid={`iem-preset-${user.loginId}-${preset.busId}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <b>{bus?.label ?? preset.busId}</b> · 콘솔 {preset.consoleKey} · 센드 {preset.sends.length}개
          {preset.masterDb !== undefined ? ` · 마스터 ${preset.masterDb} dB` : ''}
          <span className="ml-2 rounded bg-slate-700 px-1" data-testid="iem-preset-source">
            {preset.source === 'main' ? '메인' : '폰'} {timeText(preset.savedAt)}
          </span>
        </span>
        <span className="flex gap-1">
          <button type="button" className={smallButton} disabled={performer} onClick={() => setEditing((value) => !value)}>
            {editing ? '닫기' : '값 고치기'}
          </button>
          <button type="button" className={`${smallButton} bg-cyan-600`} disabled={performer} onClick={() => admin('applyUserPreset', key)}>
            이 버스에 적용
          </button>
          <button type="button" className={smallButton} disabled={performer} onClick={() => admin('removeUserPreset', key)}>
            지우기
          </button>
        </span>
      </div>
      {editing ? (
        <div className="mt-2 flex flex-col gap-1">
          {preset.masterDb !== undefined ? (
            <label className="flex items-center gap-2">
              마스터 dB
              <input className={`${field} w-24`} inputMode="decimal" value={masterDb} onChange={(e) => setMasterDb(e.target.value)} />
            </label>
          ) : null}
          {sends.map((send, index) => (
            <label key={send.channelId} className="flex items-center gap-2">
              <span className="w-16">{send.channelId}</span>
              {send.levelDb !== undefined ? (
                <input
                  className={`${field} w-24`}
                  inputMode="decimal"
                  value={String(send.levelDb)}
                  onChange={(e) =>
                    setSends((prev) => prev.map((item, i) => (i === index ? { ...item, levelDb: Number(e.target.value) || 0 } : item)))
                  }
                />
              ) : null}
              {send.muted !== undefined ? (
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={send.muted}
                    onChange={(e) => setSends((prev) => prev.map((item, i) => (i === index ? { ...item, muted: e.target.checked } : item)))}
                  />
                  끔
                </label>
              ) : null}
            </label>
          ))}
          <button
            type="button"
            className="mt-1 min-h-9 rounded-md bg-cyan-400 font-semibold text-black"
            onClick={() =>
              admin('updateUserPreset', {
                ...key,
                sends,
                ...(masterDb !== '' && Number.isFinite(Number(masterDb)) ? { masterDb: Number(masterDb) } : {}),
              })
            }
          >
            고친 값 저장(그 사람 폰에도 내려 감)
          </button>
        </div>
      ) : null}
    </li>
  );
}

function newSlot(): IemTeamSlot {
  return { slotId: `s${Date.now().toString(36)}`, label: '', days: [0], start: '10:00', end: '12:00' };
}

function IemTeamsSection({
  users,
  teams,
  buses,
  performer,
  admin,
}: {
  users: UiIemUser[];
  teams: UiIemTeams;
  buses: UiIemBus[];
  performer: boolean;
  admin: Admin;
}) {
  const [draft, setDraft] = useState<IemTeam[]>(teams.teams);
  const [autoApply, setAutoApply] = useState(teams.autoApply);
  const [fadeSec, setFadeSec] = useState(String(teams.fadeSec));
  const [adminPin, setAdminPin] = useState('');
  useEffect(() => {
    setDraft(teams.teams);
    setAutoApply(teams.autoApply);
    setFadeSec(String(teams.fadeSec));
  }, [teams]);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(teams.teams), [draft, teams.teams]);
  const updateTeam = (teamId: string, patch: Partial<IemTeam>) =>
    setDraft((prev) => prev.map((team) => (team.teamId === teamId ? { ...team, ...patch } : team)));
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((item) => item !== id) : [...list, id]);
  const save = (extra: Record<string, unknown> = {}) =>
    admin('saveTeams', {
      config: { teams: draft, manualTeamIds: teams.manualTeamIds, autoApply, fadeSec: Number(fadeSec) || 3, adminPin, ...extra },
    });

  return (
    <section className="rounded-xl bg-[#181B22] p-4" data-testid="iem-teams">
      <h2 className="text-lg font-semibold text-cyan-300">팀</h2>
      <p className="mt-1 text-sm text-slate-400">
        팀이 하나라도 있으면, 지금 시간(엔진 맥 시각)에 해당하는 팀 구성원으로 로그인한 사람만 들어옵니다. 시간대가 바뀌면 팀이 아닌 사람은 끊깁니다.
        팀이 없으면 예전처럼 동작합니다.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={autoApply} data-testid="iem-team-autoapply" onChange={(e) => setAutoApply(e.target.checked)} />
          팀 시간이 되면 저장값 자동 적용
        </label>
        <label className="flex items-center gap-2">
          페이드(초)
          <input className={`${field} w-16`} inputMode="numeric" value={fadeSec} onChange={(e) => setFadeSec(e.target.value.replace(/\D/g, ''))} />
        </label>
        <label className="flex items-center gap-2">
          관리자 비밀번호
          <input
            className={`${field} w-32`}
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            placeholder={teams.adminPinSet ? '정해져 있음' : '없음(숫자 4~8)'}
            value={adminPin}
            data-testid="iem-team-admin-pin"
            onChange={(e) => setAdminPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
          />
        </label>
        {teams.adminPinSet ? (
          <button type="button" className={smallButton} disabled={performer} onClick={() => save({ clearAdminPin: true })}>
            관리자 비밀번호 지우기
          </button>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-slate-500">관리자 비밀번호는 개인 로그인과 따로입니다. 팀 시간이 아닐 때 연주자 화면에서 넣으면 그 사람을 3시간 들여보냅니다.</p>
      <div className="mt-4 flex flex-col gap-3">
        {draft.map((team) => (
          <article key={team.teamId} className="rounded-lg border border-white/10 p-3" data-testid={`iem-team-${team.teamId}`}>
            <div className="flex flex-wrap items-center gap-2">
              <input className={`${field} flex-1`} value={team.name} placeholder="팀 이름" onChange={(e) => updateTeam(team.teamId, { name: e.target.value })} />
              <button
                type="button"
                className={`${smallButton} bg-red-500/80`}
                onClick={() => setDraft((prev) => prev.filter((item) => item.teamId !== team.teamId))}
              >
                팀 지우기
              </button>
            </div>
            <p className="mt-2 text-xs text-slate-400">구성원(여러 팀에 중복 가능)</p>
            <div className="mt-1 flex flex-wrap gap-2 text-sm">
              {users.length === 0 ? <span className="text-xs text-slate-500">먼저 인이어 사용자를 등록하세요</span> : null}
              {users.map((user) => (
                <label key={user.userId} className="flex items-center gap-1 rounded bg-black/30 px-2 py-1">
                  <input
                    type="checkbox"
                    checked={team.memberUserIds.includes(user.userId)}
                    onChange={() => updateTeam(team.teamId, { memberUserIds: toggle(team.memberUserIds, user.userId) })}
                  />
                  {user.displayName}
                  {user.part ? <span className="text-xs text-slate-500">({user.part})</span> : null}
                </label>
              ))}
            </div>
            <p className="mt-2 text-xs text-slate-400">쓸 수 있는 믹스(하나도 안 고르면 모두)</p>
            <div className="mt-1 flex flex-wrap gap-2 text-sm">
              {buses.map((bus) => (
                <label key={bus.busId} className="flex items-center gap-1 rounded bg-black/30 px-2 py-1">
                  <input
                    type="checkbox"
                    checked={team.allowedBusIds.includes(bus.busId)}
                    onChange={() => updateTeam(team.teamId, { allowedBusIds: toggle(team.allowedBusIds, bus.busId) })}
                  />
                  {bus.label}
                </label>
              ))}
            </div>
            <p className="mt-2 text-xs text-slate-400">시간대</p>
            {team.slots.map((slot) => (
              <SlotEditor
                key={slot.slotId}
                slot={slot}
                onChange={(next) => updateTeam(team.teamId, { slots: team.slots.map((item) => (item.slotId === slot.slotId ? next : item)) })}
                onRemove={() => updateTeam(team.teamId, { slots: team.slots.filter((item) => item.slotId !== slot.slotId) })}
              />
            ))}
            <button type="button" className={`${smallButton} mt-2`} onClick={() => updateTeam(team.teamId, { slots: [...team.slots, newSlot()] })}>
              시간대 추가
            </button>
          </article>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="min-h-10 rounded-md bg-slate-700 px-3 text-sm"
          data-testid="iem-team-add"
          onClick={() =>
            setDraft((prev) => [
              ...prev,
              { teamId: `t${Date.now().toString(36)}`, name: `팀 ${prev.length + 1}`, memberUserIds: [], allowedBusIds: [], slots: [newSlot()] },
            ])
          }
        >
          팀 만들기
        </button>
        <button
          type="button"
          disabled={performer}
          data-testid="iem-team-save"
          className="min-h-10 rounded-md bg-cyan-400 px-3 text-sm font-semibold text-black disabled:opacity-40"
          onClick={() => {
            save();
            setAdminPin('');
          }}
        >
          팀 설정 저장{dirty ? ' (바뀐 내용 있음)' : ''}
        </button>
      </div>
      <div className="mt-4 rounded-lg bg-black/25 p-3 text-sm" data-testid="iem-team-manual">
        <p className="font-semibold">지금 팀 직접 바꾸기</p>
        <p className="text-xs text-slate-400">
          {teams.manualTeamIds
            ? `직접 정한 팀: ${teams.teams.filter((team) => teams.manualTeamIds?.includes(team.teamId)).map((team) => team.name).join(', ') || '없음(모두 막힘)'}`
            : '시간표대로 정합니다'}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {teams.teams.map((team) => (
            <button
              key={team.teamId}
              type="button"
              disabled={performer}
              className={smallButton}
              onClick={() => admin('setManualTeams', { teamIds: [team.teamId] })}
            >
              「{team.name}」로
            </button>
          ))}
          <button type="button" disabled={performer || !teams.manualTeamIds} className={smallButton} onClick={() => admin('setManualTeams', { teamIds: null })}>
            시간표대로
          </button>
        </div>
      </div>
    </section>
  );
}

function SlotEditor({ slot, onChange, onRemove }: { slot: IemTeamSlot; onChange: (slot: IemTeamSlot) => void; onRemove: () => void }) {
  const byDate = Boolean(slot.date);
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2 rounded bg-black/20 p-2 text-xs">
      <input className={`${field} w-24`} placeholder="이름(리허설)" value={slot.label} onChange={(e) => onChange({ ...slot, label: e.target.value })} />
      <select
        className={field}
        value={byDate ? 'date' : 'days'}
        onChange={(e) => {
          if (e.target.value === 'date') onChange({ ...slot, date: new Date().toISOString().slice(0, 10) });
          else {
            const { date: _date, ...rest } = slot;
            onChange({ ...rest, days: rest.days.length ? rest.days : [0] });
          }
        }}
      >
        <option value="days">요일마다</option>
        <option value="date">날짜 하루</option>
      </select>
      {byDate ? (
        <input className={field} type="date" value={slot.date} onChange={(e) => onChange({ ...slot, date: e.target.value })} />
      ) : (
        <span className="flex gap-1">
          {IEM_WEEKDAY_LABELS.map((label, day) => (
            <label key={label} className="flex items-center gap-0.5">
              <input
                type="checkbox"
                checked={slot.days.includes(day)}
                onChange={() =>
                  onChange({ ...slot, days: slot.days.includes(day) ? slot.days.filter((item) => item !== day) : [...slot.days, day] })
                }
              />
              {label}
            </label>
          ))}
        </span>
      )}
      <input className={field} type="time" value={slot.start} onChange={(e) => onChange({ ...slot, start: e.target.value })} />
      ~
      <input className={field} type="time" value={slot.end} onChange={(e) => onChange({ ...slot, end: e.target.value })} />
      <span className="text-slate-500">{describeIemSlot(slot)}</span>
      <button type="button" className={smallButton} onClick={onRemove}>
        빼기
      </button>
    </div>
  );
}

function IemCueSection({ cue, teams, performer, admin }: { cue: UiIemCue | null; teams: UiIemTeams; performer: boolean; admin: Admin }) {
  if (!cue) return null;
  const nameOf = (teamId: string) => teams.teams.find((team) => team.teamId === teamId)?.name ?? teamId;
  return (
    <section className="rounded-xl bg-[#181B22] p-4" data-testid="iem-cue">
      <h2 className="text-lg font-semibold text-cyan-300">팀 시간 자동 적용</h2>
      <p className="mt-1 text-sm text-slate-400">
        스마트큐처럼 30초·10초 전에 예고하고, 시작 시각에 팀 구성원 저장값(폰에서 올린 값 포함)을 {cue.fadeSec}초 동안 부드럽게 바꿉니다. 최대 음량 제한은 그대로 지킵니다.
        {cue.autoApply ? '' : ' 지금은 자동 적용이 꺼져 있어 GO를 눌러야 적용합니다.'}
      </p>
      <p className="mt-2 text-sm">
        지금 팀: <b data-testid="iem-cue-active">{cue.activeTeamIds.length ? cue.activeTeamIds.map(nameOf).join(', ') : '없음'}</b>
        {cue.lastRun ? <span className="ml-2 text-xs text-slate-400">마지막 적용: {cue.lastRun.teamName} {timeText(cue.lastRun.at)}</span> : null}
      </p>
      {cue.running ? (
        <div className="mt-2 flex items-center gap-2 text-sm" data-testid="iem-cue-running">
          <span>
            「{cue.running.teamName}」 적용 중 {Math.round(cue.running.progress * 100)}%
          </span>
          <button type="button" disabled={performer} className={`${smallButton} bg-red-500/80`} onClick={() => admin('cueCancel')}>
            취소(이전 값으로)
          </button>
        </div>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {teams.teams.map((team) => (
          <button
            key={team.teamId}
            type="button"
            disabled={performer || Boolean(cue.running)}
            className={`${smallButton} ${cue.waitingTeamIds.includes(team.teamId) ? 'bg-amber-500 text-black' : ''}`}
            onClick={() => admin('cueGo', { teamId: team.teamId })}
          >
            GO 「{team.name}」{cue.waitingTeamIds.includes(team.teamId) ? ' (대기 중)' : ''}
          </button>
        ))}
        <button type="button" disabled={performer || !cue.lastRun || Boolean(cue.running)} className={smallButton} onClick={() => admin('cueUndo')}>
          마지막 적용 되돌리기
        </button>
      </div>
      {cue.upcoming.length ? (
        <ul className="mt-3 flex flex-col gap-1 text-xs" data-testid="iem-cue-upcoming">
          {cue.upcoming.map((item) => (
            <li key={`${item.teamId}:${item.startsAt}`} className="flex items-center justify-between gap-2 rounded bg-black/25 px-2 py-1">
              <span className={item.skipped ? 'text-slate-500 line-through' : ''}>
                {timeText(item.startsAt)} · {item.teamName} · {item.slotLabel}
              </span>
              <button type="button" disabled={performer || item.skipped} className={smallButton} onClick={() => admin('cueSkip', { teamId: item.teamId })}>
                {item.skipped ? '건너뜀' : '이번 한 번 건너뛰기'}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <ol className="mt-3 max-h-56 overflow-auto text-xs" data-testid="iem-cue-log">
        {cue.log.map((entry, index) => (
          <li key={`${entry.at}-${index}`} className="border-b border-white/5 py-1">
            <span className="text-slate-500">{timeText(entry.at)}</span> <b className="text-cyan-300">{entry.kind}</b> {entry.teamName} — {entry.text}
          </li>
        ))}
        {cue.log.length === 0 ? <li className="text-slate-500">기록 없음</li> : null}
      </ol>
    </section>
  );
}

function IemDevicesSection({ devices, performer, admin }: { devices: UiIemDevice[]; performer: boolean; admin: Admin }) {
  return (
    <section className="rounded-xl bg-[#181B22] p-4" data-testid="iem-devices">
      <h2 className="text-lg font-semibold text-cyan-300">연결 기기</h2>
      <p className="mt-1 text-sm text-slate-400">
        접속했던 폰·패드 기록입니다(참고용). 저장값과 접속 허용은 사람(개인 로그인) 기준입니다. 브라우저는 MAC 주소를 알려 주지 않아, 브라우저가 만든 기기 번호를 쓰고 MAC은 같은 와이파이일 때 엔진 맥이 ARP 표에서 찾아 덧붙입니다.
        아이폰·안드로이드의 「비공개 Wi-Fi 주소」가 켜져 있으면 MAC이 가짜로 바뀌거나 와이파이마다 달라질 수 있습니다.
      </p>
      <ul className="mt-3 flex flex-col gap-2">
        {devices.length === 0 ? <li className="text-sm text-slate-500">기록 없음</li> : null}
        {devices.map((device) => (
          <IemDeviceRow key={device.deviceId} device={device} performer={performer} admin={admin} />
        ))}
      </ul>
    </section>
  );
}

function IemDeviceRow({ device, performer, admin }: { device: UiIemDevice; performer: boolean; admin: Admin }) {
  const [name, setName] = useState(device.name);
  useEffect(() => setName(device.name), [device.name]);
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-md bg-black/25 p-2 text-xs" data-testid={`iem-device-${device.deviceId.slice(0, 8)}`}>
      <input className={`${field} w-32`} value={name} placeholder="기기 이름" onChange={(e) => setName(e.target.value)} />
      <button type="button" className={smallButton} disabled={performer || name === device.name} onClick={() => admin('renameDevice', { deviceId: device.deviceId, name })}>
        이름 저장
      </button>
      <span>
        {device.connectedBusId ? <b className="text-emerald-300">접속 중({device.connectedBusId}) </b> : null}
        IP {device.lastIp || '-'} · MAC {device.mac ?? '모름'}
        {device.macRandomized ? <span className="text-amber-300"> (비공개 주소로 보임)</span> : null}
        {device.lastUserName ? ` · 마지막 사용자 ${device.lastUserName}` : ''} · {timeText(device.lastSeenAt)}
      </span>
      <button type="button" className={smallButton} disabled={performer} onClick={() => admin('forgetDevice', { deviceId: device.deviceId })}>
        기록 지우기
      </button>
    </li>
  );
}
