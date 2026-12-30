// Публикация: черновик становится графиком. Каждый узнаёт только о своих сменах, задачи и сроки сразу идут по новому графику.
import { z } from 'zod';
import { phrase, tr, type Phrase } from '@crm/shared/i18n';
import { addDays } from '@crm/shared/report';
import { problemsOf, problemText, shiftDay, type ShiftBody } from '@crm/shared/shifts';
import type { SessionUser } from '../../core/access.ts';
import { conflict } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import type { Db, Fragment } from '../../db.ts';
import { dateText, loadWorkdays } from '../engine/time.ts';
import { checkBookings } from './bookings.ts';
import { recountDue } from './due.ts';
import { loadRules } from './duty.ts';
import { pending, pushShifts } from './edit.ts';
import { allWorkers, holdShifts, placedOf, published, toRow, type Draft, type Stored } from './store.ts';

const f = (x: unknown) => x as Fragment;
export const OPEN_ASK = ['peer', 'lead'];

/** Одно изменение глазами человека: было, стало. null: смены у него не было или больше нет. */
export interface Move {
  was: ShiftBody | null;
  now: ShiftBody | null;
}
const when = (s: ShiftBody) => ({ day: shiftDay(s.day), from: s.from, to: s.to });
function moveText({ was, now }: Move): Phrase {
  if (!was) return phrase('Вам поставили смену: {day}, {from}–{to}', when(now!));
  if (!now) return phrase('Вашу смену отменили: {day}, {from}–{to}', when(was));
  if (was.day === now.day && was.from === now.from && was.to === now.to) return phrase('В вашей смене изменились подробности: {day}, {from}–{to}', when(now));
  return phrase('Вашу смену перенесли. Было: {day}, {from}–{to}. Стало: {day2}, {from2}–{to2}', { ...when(was), day2: shiftDay(now.day), from2: now.from, to2: now.to });
}
/** Сообщает каждому о его сменах: об одной подробно, о нескольких одной строкой. Себе о своей правке не пишем. */
export async function tellMoves(tx: Db, moves: Map<string, Move[]>, by: string): Promise<void> {
  for (const [userId, list] of moves) {
    if (userId === by) continue;
    const first = list.map((m) => (m.now ?? m.was)!.day).sort()[0];
    const n = (fn: (m: Move) => boolean) => list.filter(fn).length;
    const text = list.length === 1 ? moveText(list[0])
      : phrase('Ваш график изменился. Новых смен: {added}, перенесено или исправлено: {changed}, отменено: {gone}. Первая из них {day}', { added: n((m) => !m.was), changed: n((m) => !!m.was && !!m.now), gone: n((m) => !m.now), day: shiftDay(first) });
    await notify(tx, [userId], text, `/shifts?day=${first}`, 'time');
  }
}

/**
 * Приводит в порядок то, что держится на прежних сменах: обмены о них и отметку «смену отменили» у тех, кто сейчас работает.
 * old: смены до правки, fresh: они же после неё. Смены, которой не стало, в fresh нет. Сроки по часам смены пересчитывают после записи: recountDue.
 */
export async function settleShifts(tx: Db, old: Stored[], fresh: Stored[], by: string, now = new Date()): Promise<void> {
  const next = new Map(fresh.map((s) => [s.id, s]));
  const running = (s: Stored) => s.start <= now && s.end > now;
  for (const s of old) {
    const same = next.get(s.id);
    if (s.userId && running(s) && !(same?.userId === s.userId && running(same))) await tx`insert into shift_cuts (user_id, at, until) values (${s.userId}, ${now}, ${s.end})`;
  }
  const ids = old.map((s) => s.id);
  const asks = await tx<{ id: string; kind: string; user_id: string; to_user_id: string | null; day: string }[]>`update shift_asks a set status = 'cancelled', decided_at = now(), answer = ${tr('Смену изменили в графике')} from shifts s
    where a.status = any(${OPEN_ASK}) and (a.shift_id = any(${ids}::uuid[]) or a.to_shift_id = any(${ids}::uuid[])) and s.id = a.shift_id returning a.id, a.kind, a.user_id, a.to_user_id, s.day`;
  for (const a of asks) {
    const day = { day: shiftDay(a.day) };
    await notify(tx, [a.user_id, a.to_user_id].filter((x): x is string => !!x && x !== by), a.kind === 'take' ? phrase('Свободную смену {day}, которую вы просили, уже отдали или изменили', day) : phrase('Обмен сменой {day} не состоится: её изменили в графике', day), '/shifts', 'time');
  }
  const people = [...new Set([...old, ...fresh].flatMap((s) => (s.userId ? [s.userId] : [])))];
  await pushShifts(tx);
  // План виден и в табеле, а от смены зависит, какие задачи свободны.
  if (people.length) {
    await emit(tx, 'push', { userIds: people, topic: 'time' });
    await emit(tx, 'push', { userIds: people, topic: 'tasks' });
  }
}

/** Правила компании могут запрещать две смены сразу, мало отдыха или смену в отпуск. Старые нарушения новой публикации не мешают. */
async function allowed(tx: Db, tz: string, old: Stored[], next: Stored[]): Promise<void> {
  const rules = await loadRules(tx);
  const ids = [...new Set(next.flatMap((s) => (s.userId ? [s.userId] : [])))];
  if (!ids.length || !Object.values(rules.checks).includes('deny')) return;
  const days = next.map((s) => s.day).sort();
  const range = { from: addDays(days[0], -3), to: addDays(days.at(-1)!, 3) };
  const people = await allWorkers(tx, range, ids);
  const workers = new Map(people.map((p) => [p.id, p]));
  const was = await published(tx, tz, f(tx`s.user_id = any(${ids}::uuid[]) and s.day between ${range.from}::date and ${range.to}::date`));
  const gone = new Set([...old, ...next].map((s) => s.id));
  const before = new Set(problemsOf(was.map(placedOf), workers, rules).map((p) => `${p.kind}:${p.shiftId}`));
  const bad = problemsOf([...was.filter((s) => !gone.has(s.id)), ...next].map(placedOf), workers, rules).filter((p) => p.deny && (gone.has(p.shiftId) || !before.has(`${p.kind}:${p.shiftId}`)));
  if (!bad.length) return;
  const lines = bad.slice(0, 5).map((p) => tr('{name}, {day}: {problem}', { name: workers.get(p.userId)?.name ?? '', day: shiftDay(p.day), problem: problemText(p) }));
  throw conflict(tr('Опубликовать нельзя, такие смены запрещены правилами. {list}{more}', { list: lines.join('. '), more: bad.length > lines.length ? tr(' и ещё {n}', { n: bad.length - lines.length }) : '' }));
}

export const publishBody = z.object({ from: z.iso.date('Укажите дату'), to: z.iso.date('Укажите дату'), teamId: z.guid().nullish() });
export interface Published {
  /** Скольких людей коснулось. */
  people: number;
  shifts: number;
  /** Сколько записей клиентов осталось без сотрудника. Ответственные о них уже знают. */
  lost?: number;
}
export async function publish(tx: Db, u: SessionUser, b: z.output<typeof publishBody>): Promise<Published> {
  await holdShifts(tx);
  const { timezone } = await loadWorkdays(tx);
  const list = await pending(tx, u, b, b.teamId ?? null);
  if (!list.length) return { people: 0, shifts: 0 };
  const ids = list.map((d) => d.id);
  const old = await published(tx, timezone, f(tx`s.id = any(${ids}::uuid[])`), true);
  const live = new Map(old.map((s) => [s.id, s]));
  // Обмены закрываются раньше, чем исчезнет сама смена.
  const next: Draft[] = list.filter((d) => !d.gone);
  await settleShifts(tx, old, next, u.id);
  await allowed(tx, timezone, old, next);
  const stamp = { changed_by: u.id, changed_at: new Date() };
  const added = next.filter((d) => !live.has(d.id));
  if (added.length) await tx`insert into shifts ${tx(added.map((d) => ({ id: d.id, ...toRow(d), ...stamp })))}`;
  for (const d of next) if (live.has(d.id)) await tx`update shifts set ${tx({ ...toRow(d), ...stamp })}, rev = rev + 1 where id = ${d.id}`;
  await tx`delete from shifts where id = any(${list.filter((d) => d.gone).map((d) => d.id)}::uuid[])`;
  await tx`delete from shift_drafts where id = any(${ids}::uuid[])`;
  await recountDue(tx, await loadWorkdays(tx));

  const moves = new Map<string, Move[]>();
  const move = (userId: string | null, m: Move) => { if (userId) moves.set(userId, [...(moves.get(userId) ?? []), m]); };
  for (const d of list) {
    const was = live.get(d.id) ?? null;
    if (!d.gone && was && was.userId === d.userId) move(d.userId, { was, now: d });
    else {
      if (was) move(was.userId, { was, now: null });
      if (!d.gone) move(d.userId, { was: null, now: d });
    }
  }
  await tellMoves(tx, moves, u.id);
  await audit(tx, {
    userId: u.id, action: 'publish', entity: 'shifts', title: tr('График с {from} по {to}', { from: dateText(b.from), to: dateText(b.to) }),
    data: { added: added.length, changed: next.length - added.length, removed: list.length - next.length, users: [...moves.keys()] },
  });
  const lost = await checkBookings(tx);
  return { people: moves.size, shifts: list.length, ...(lost ? { lost } : {}) };
}
