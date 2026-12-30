// Правки черновика: поставить, изменить, убрать, скопировать неделю и вернуть как было. Люди их не видят, пока график не опубликован.
import { z } from 'zod';
import { later, tr } from '@crm/shared/i18n';
import { addDays, daysBetween } from '@crm/shared/report';
import { isAwayOn, type BoardPerson, type ShiftBody, type ShiftEdit, type ShiftEdited, type ShiftView } from '@crm/shared/shifts';
import type { SessionUser } from '../../core/access.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { emit } from '../../core/events.ts';
import type { Db, Fragment } from '../../db.ts';
import { loadWorkdays, zoned } from '../engine/time.ts';
import { day } from '../finance/common.ts';
import { loadRules } from './duty.ts';
import { bodyOf, drafts, holdShifts, peopleOf, planned, plansFor, plansTeam, published, sameBody, teamTree, toRow, type Draft, type Stored } from './store.ts';

const uuid = z.guid('Не найдено');
export const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Время в виде ЧЧ:ММ');
export const rest = z.number().int('Целое число минут').min(0, 'Не меньше нуля').max(720, 'Не больше 12 часов');
const shape = { userId: uuid.nullable(), teamId: uuid.nullable(), roleId: uuid.nullable(), kindId: uuid.nullable(), day, from: clock, to: clock, rest, note: z.string().trim().max(300, 'Не длиннее 300 символов') };
const body = z.object({ ...shape, teamId: shape.teamId.default(null), roleId: shape.roleId.default(null), kindId: shape.kindId.default(null), rest: rest.default(0), note: shape.note.default('') });
/** Без значений по умолчанию: чего в правке нет, то у смены остаётся прежним. */
const patch = z.object(shape).partial().extend({ id: uuid });
/** За одну правку. Больше не нужно даже для графика отдела на два месяца. */
const MOST = 3000;
const many = later(() => tr('За один раз не больше {n} {n|смены|смен|смен}', { n: MOST }));
export const editBody = z.object({
  add: z.array(body).max(MOST, many).default([]), change: z.array(patch).max(MOST, many).default([]), remove: z.array(uuid).max(MOST, many).default([]), replace: z.boolean().default(false),
});

export const pushShifts = (db: Db, userIds: string[] | 'all' = 'all') => emit(db, 'push', { userIds, topic: 'shifts' });
const f = (x: unknown) => x as Fragment;
type Kept = ShiftBody & { gone: boolean };
const kept = (d: Draft): Kept => ({ ...bodyOf(d), gone: d.gone });
const sameKept = (a: Kept | null, b: Kept | null): boolean => (a && b ? a.gone === b.gone && sameBody(a, b) : a === b);

/** Записывает черновики разом: график отдела на месяц это сотни смен. */
async function putDrafts(tx: Db, list: Record<string, Kept | null>, authorId: string): Promise<void> {
  if (!Object.keys(list).length) return;
  await tx`delete from shift_drafts where id = any(${Object.keys(list)}::uuid[])`;
  const rows = Object.entries(list).flatMap(([id, d]) => (d ? [{ id, ...toRow(d), gone: d.gone, author_id: authorId }] : []));
  if (rows.length) await tx`insert into shift_drafts ${tx(rows)}`;
}

export interface Edited extends ShiftEdited {
  skipped: number;
}
/** Всё, что нужно проверить один раз на всю правку. */
async function desk(tx: Db, u: SessionUser, ids: string[], userIds: string[]) {
  const { timezone } = await loadWorkdays(tx);
  const today = zoned(new Date(), timezone).date;
  const live = new Map((await published(tx, timezone, f(tx`s.id = any(${ids}::uuid[])`))).map((s) => [s.id, s]));
  const draft = new Map((await drafts(tx, timezone, f(tx`s.id = any(${ids}::uuid[])`))).map((s) => [s.id, s]));
  const people = new Map<string, Pick<BoardPerson, 'id' | 'teamId' | 'active' | 'name'>>();
  const load = async (list: (string | null)[]) => {
    const fresh = [...new Set(list.filter((x): x is string => !!x && !people.has(x)))];
    if (fresh.length) for (const p of await tx`select u.id, u.name, u.team_id, u.status = 'active' as active from users u where u.id = any(${fresh}::uuid[]) and u.kind = 'person'`) people.set(p.id, { id: p.id, name: p.name, teamId: p.team_id, active: p.active });
  };
  await load([...userIds, ...[...live.values(), ...draft.values()].map((s) => s.userId)]);
  const [kinds, roles, teams] = [
    new Set((await tx<{ id: string }[]>`select id from shift_kinds`).map((x) => x.id)), new Set((await tx<{ id: string }[]>`select id from roles`).map((x) => x.id)),
    new Set((await tx<{ id: string }[]>`select id from teams where archived_at is null`).map((x) => x.id)),
  ];
  /** Старый план не меняют: по нему уже посчитаны опоздания и зарплата. */
  const { back } = await loadRules(tx);
  const oldest = addDays(today, -back);
  const latest = addDays(today, 400);
  const may = (s: { userId: string | null; teamId: string | null }): void => {
    if (!s.userId) {
      if (!plansTeam(u, s.teamId)) throw forbidden(s.teamId ? tr('График этой команды ведёте не вы') : tr('Свободную смену для всех команд ставит тот, кто ведёт график всей компании. Выберите свою команду'));
      return;
    }
    const p = people.get(s.userId);
    // Чужой человек неотличим от несуществующего.
    if (!p || !plansFor(u, p)) throw forbidden(tr('График этого человека ведёте не вы'));
  };

  const inTime = (b: ShiftBody) => {
    if (b.day < oldest || b.day > latest) throw bad(b.day < oldest ? (back ? tr('Так давно график уже не меняют: не больше {n} {n|дня|дней|дней} назад', { n: back }) : tr('График за прошедшие дни не меняют')) : tr('Так далеко вперёд график не ставят: не больше {n} {n|дня|дней|дней}', { n: 400 }), { day: tr('Другой день') });
  };
  const settle = (b: ShiftBody, old?: ShiftBody): ShiftBody => {
    inTime(b);
    if (b.kindId && !kinds.has(b.kindId)) throw bad(tr('Такого вида смены нет'), { kindId: tr('Выберите из списка') });
    if (b.roleId && !roles.has(b.roleId)) throw bad(tr('Такой роли нет'), { roleId: tr('Выберите из списка') });
    const p = b.userId ? people.get(b.userId) : undefined;
    if (!b.userId && b.teamId && !teams.has(b.teamId)) throw bad(tr('Такой команды нет'), { teamId: tr('Выберите из списка') });
    const next = { ...b, teamId: b.userId ? (p?.teamId ?? null) : b.teamId };
    may(next);
    if (p && !p.active && old?.userId !== p.id) throw bad(tr('{name} больше не работает', { name: p.name }), { userId: tr('Выберите другого') });
    return next;
  };
  return { live, draft, people, may, inTime, settle };
}

/** Одна правка: сколько бы смен в ней ни было, вернуть её можно одной кнопкой. */
export async function editShifts(tx: Db, u: SessionUser, raw: ShiftEdit): Promise<ShiftEdited> {
  const b = editBody.parse(raw);
  await holdShifts(tx);
  const remove = new Set(b.remove);
  if (b.replace && b.add.length) {
    const { timezone } = await loadWorkdays(tx);
    const days = b.add.map((s) => s.day).sort();
    const keys = new Set(b.add.filter((s) => s.userId).map((s) => `${s.userId}:${s.day}`));
    for (const s of await planned(tx, timezone, days[0], days.at(-1)!)) if (s.userId && s.draft !== 'gone' && keys.has(`${s.userId}:${s.day}`)) remove.add(s.id);
  }
  const d = await desk(tx, u, [...remove, ...b.change.map((c) => c.id)], [...b.add, ...b.change].flatMap((s) => (s.userId ? [s.userId] : [])));
  const before: Record<string, Kept | null> = {};
  const after: Record<string, Kept | null> = {};
  const put = (id: string, next: Kept | null) => {
    const old = d.draft.get(id);
    before[id] = old ? kept(old) : null;
    const live = d.live.get(id);
    // Правка, которая вернула смену к опубликованному виду, черновиком не считается.
    after[id] = next && live && !next.gone && sameBody(next, live) ? null : next;
  };
  /** Смена, которую правят. Убранную правка возвращает на место. */
  const now = (id: string, back = false): Stored | Draft => {
    const draft = d.draft.get(id);
    const s = draft?.gone ? (back ? d.live.get(id) : undefined) : (draft ?? d.live.get(id));
    if (!s) throw missing(tr('Этой смены в графике уже нет. Обновите страницу'));
    d.may(s);
    d.inTime(s);
    return s;
  };
  for (const id of remove) {
    now(id);
    const live = d.live.get(id);
    put(id, live ? { ...bodyOf(live), gone: true } : null);
  }
  for (const { id, ...patch } of b.change) {
    if (remove.has(id)) continue;
    const s = now(id, true);
    put(id, { ...d.settle({ ...bodyOf(s), ...patch }, s), gone: false });
  }
  const added = b.add.length ? (await tx<{ id: string }[]>`select uuidv7()::text as id from generate_series(1, ${b.add.length}::int)`).map((x) => x.id) : [];
  b.add.forEach((s, i) => put(added[i], { ...d.settle(s), gone: false }));
  await putDrafts(tx, after, u.id);
  return { edit: await keepEdit(tx, u, before, after), added, changed: Object.keys(after).length };
}
async function keepEdit(tx: Db, u: SessionUser, before: Record<string, Kept | null>, after: Record<string, Kept | null>): Promise<string | null> {
  for (const id of Object.keys(after)) if (sameKept(before[id], after[id])) { delete before[id]; delete after[id]; }
  if (!Object.keys(after).length) return null;
  const [e] = await tx<{ id: string }[]>`insert into shift_edits (author_id, before, after) values (${u.id}, ${tx.json(before as never)}, ${tx.json(after as never)}) returning id`;
  await pushShifts(tx);
  return e.id;
}

/** Возвращает черновик к виду до правки. Отмена это тоже правка, поэтому и её можно вернуть. */
export async function undoEdit(tx: Db, u: SessionUser, id: string): Promise<ShiftEdited> {
  await holdShifts(tx);
  const [e] = await tx<{ before: Record<string, Kept | null>; after: Record<string, Kept | null>; undone_at: Date | null }[]>`select before, after, undone_at from shift_edits where id = ${id} and author_id = ${u.id} for update`;
  if (!e) throw missing(tr('Такой правки нет, или её сделал другой человек'));
  if (e.undone_at) throw conflict(tr('Эта правка уже отменена'));
  const d = await desk(tx, u, Object.keys(e.after), Object.values(e.before).flatMap((s) => (s?.userId ? [s.userId] : [])));
  for (const [shift, was] of Object.entries(e.after)) {
    const now = d.draft.get(shift);
    if (!sameKept(now ? kept(now) : null, was)) throw conflict(tr('Отменить нельзя: эти смены уже опубликованы или их поменял кто-то ещё'));
    if (e.before[shift]) d.may(e.before[shift]);
  }
  await putDrafts(tx, e.before, u.id);
  await tx`update shift_edits set undone_at = now() where id = ${id}`;
  return { edit: await keepEdit(tx, u, e.after, e.before), added: [], changed: Object.keys(e.before).length };
}

/** Чьи смены человек может менять: из списка на экране остаются только они. */
export const mine = (u: SessionUser, people: Map<string, { id: string; teamId: string | null }>) => (s: Pick<ShiftBody, 'userId' | 'teamId'>): boolean => {
  const p = s.userId ? people.get(s.userId) : undefined;
  return s.userId ? !!p && plansFor(u, p) : plansTeam(u, s.teamId);
};

export const copyBody = z.object({ from: day, to: day, weeks: z.number().int().min(1, 'Хотя бы одна неделя').max(12, 'Не больше 12 недель').default(1), teamId: uuid.nullish(), userIds: z.array(uuid).max(500).optional() });
/** Копия недели: у тех, кто в ней работал, новые недели становятся такими же. Уволенным и в отпуск смены не ставятся. */
export async function copyWeek(tx: Db, u: SessionUser, b: z.output<typeof copyBody>): Promise<Edited> {
  await holdShifts(tx);
  if (daysBetween(b.from, b.to) < 8) throw bad(tr('Копировать можно только на следующие недели'), { to: tr('Позже исходной недели') });
  const { timezone } = await loadWorkdays(tx);
  const end = addDays(b.to, 7 * b.weeks - 1);
  const people = new Map((await peopleOf(tx, u, { from: b.from, to: end }, b.teamId ?? null, b.userIds ?? null)).map((p) => [p.id, p]));
  const own = mine(u, people);
  const teams = b.teamId ? await teamTree(tx, b.teamId) : null;
  const inside = (s: ShiftView) => s.draft !== 'gone' && own(s) && (s.userId ? people.has(s.userId) : !b.userIds && (!teams || teams.has(s.teamId ?? '')));
  const week = (await planned(tx, timezone, b.from, addDays(b.from, 6))).filter(inside);
  if (!week.length) throw bad(tr('На этой неделе смен нет, копировать нечего'));
  const who = new Set(week.map((s) => s.userId).filter(Boolean));
  const there = (await planned(tx, timezone, b.to, end)).filter(inside);
  let skipped = 0;
  const add: ShiftBody[] = [];
  for (let i = 0; i < b.weeks; i++) for (const s of week) {
    const next = { ...bodyOf(s), day: addDays(s.day, daysBetween(b.from, b.to) - 1 + 7 * i) };
    const p = s.userId ? people.get(s.userId)! : null;
    if (p && (!p.active || isAwayOn(p.away, next.day))) skipped++;
    // Такая же свободная смена там уже стоит.
    else if (s.userId || !there.some((x) => !x.userId && sameBody(x, next))) add.push(next);
  }
  const done = await editShifts(tx, u, { add, remove: there.filter((s) => s.userId && who.has(s.userId)).map((s) => s.id) });
  return { ...done, skipped };
}

/** Убирает черновик: график снова такой, каким его видят люди. */
export async function dropDrafts(tx: Db, u: SessionUser, range: { from: string; to: string }, teamId: string | null): Promise<ShiftEdited> {
  await holdShifts(tx);
  const list = await pending(tx, u, range, teamId);
  const before = Object.fromEntries(list.map((d) => [d.id, kept(d)]));
  const after = Object.fromEntries(list.map((d) => [d.id, null]));
  await putDrafts(tx, after, u.id);
  return { edit: await keepEdit(tx, u, before, after), added: [], changed: list.length };
}
/** Правки этого периода, которые человек может опубликовать. Смена, перенесённая из периода или в него, тоже здесь. */
export async function pending(db: Db, u: SessionUser, range: { from: string; to: string }, teamId: string | null): Promise<Draft[]> {
  const { timezone } = await loadWorkdays(db);
  const list = await drafts(db, timezone, f(db`(s.day between ${range.from}::date and ${range.to}::date or s.id in (select id from shifts where day between ${range.from}::date and ${range.to}::date))`));
  if (!list.length) return [];
  const live = new Map((await published(db, timezone, f(db`s.id = any(${list.map((d) => d.id)}::uuid[])`))).map((s) => [s.id, s]));
  const people = new Map((await db`select u.id, u.team_id from users u`).map((p) => [p.id as string, { id: p.id as string, teamId: p.team_id as string | null }]));
  const inTeam = teamId ? await teamTree(db, teamId) : null;
  const lead = teamId ? (await db<{ lead_id: string | null }[]>`select lead_id from teams where id = ${teamId}`)[0]?.lead_id : null;
  const own = mine(u, people);
  const near = (s: ShiftBody) => !inTeam || (s.userId ? s.userId === lead || inTeam.has(people.get(s.userId)?.teamId ?? '') : inTeam.has(s.teamId ?? ''));
  return list.filter((d) => { const old = live.get(d.id); return own(d) && (!old || own(old)) && (near(d) || (!!old && near(old))); });
}
