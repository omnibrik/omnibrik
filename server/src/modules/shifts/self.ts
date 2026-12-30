// То, что люди делают сами: свои смены, «не могу в этот день», свободная смена, «Поменяться» и «Отдать смену».
import { z } from 'zod';
import { phrase, tr, type Phrase } from '@crm/shared/i18n';
import { isAdmin, reachOf } from '@crm/shared/rights';
import { addDays } from '@crm/shared/report';
import { problemText, problemsOf, shiftDay, type AskAct, type MyShifts, type Placed, type ShiftAsk, type ShiftRules } from '@crm/shared/shifts';
import { loadUser, type SessionUser } from '../../core/access.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import type { Db, Fragment } from '../../db.ts';
import { People } from '../engine/people.ts';
import { loadWorkdays, zoned } from '../engine/time.ts';
import { holders } from '../finance/common.ts';
import { loadRules } from './duty.ts';
import { checkBookings } from './bookings.ts';
import { recountDue } from './due.ts';
import { pushShifts } from './edit.ts';
import { OPEN_ASK, settleShifts, tellMoves, type Move } from './publish.ts';
import { allWorkers, holdShifts, loadSetup, placedOf, planner, plansAll, plansFor, plansTeam, published, viewOf, type Stored } from './store.ts';

const f = (x: unknown) => x as Fragment;
type Person = Awaited<ReturnType<typeof allWorkers>>[number];

/** Смены людей вокруг этих дней: по ним видно, не накладывается ли новая и хватит ли отдыха. */
const around = async (db: Db, tz: string, userIds: string[], days: string[]): Promise<Stored[]> =>
  published(db, tz, f(db`s.user_id = any(${userIds}::uuid[]) and s.day between ${addDays(days.toSorted()[0], -3)}::date and ${addDays(days.toSorted().at(-1)!, 3)}::date`));
/** Чем плоха эта смена для человека. Чужие ему не нужны, поэтому смотрим только на пары с ней. «Не могу» он отмечал сам и сам же передумал. */
function troubles(p: Person, own: Stored[], add: Stored, rules: ShiftRules) {
  const plain: Placed[] = own.filter((s) => s.id !== add.id).map((s) => placedOf({ ...s, userId: p.id }));
  const near = new Map([[p.id, { id: p.id, active: p.active, roleIds: p.roleIds, teams: p.teams, away: p.away, cant: {} }]]);
  const before = new Set(problemsOf(plain, near, rules).map((x) => `${x.kind}:${x.shiftId}`));
  return problemsOf([...plain, placedOf({ ...add, userId: p.id })], near, rules).filter((x) => !before.has(`${x.kind}:${x.shiftId}`));
}
/** Кто решает обмен. ids: участники; команды нужны, чтобы понять, ведёт ли человек график каждого. Свой обмен подтверждает не участник, а тот, кто над ним; над администратором никого нет. */
const decides = (u: SessionUser, ids: string[], teams: Map<string, string | null>, rules: ShiftRules): boolean =>
  (rules.approver === 'planner' ? plansAll(u) : ids.every((id) => plansFor(u, { id, teamId: teams.get(id) ?? null }))) && (!ids.includes(u.id) || isAdmin(u.access));
/** Кому сообщить, что нужно решение: ближайший руководитель участников или все, кто ведёт график компании. */
async function bosses(tx: Db, ids: string[], rules: ShiftRules, now: Date, timezone: string): Promise<string[]> {
  if (rules.approver === 'planner') return (await holders(tx, 'schedule')).filter((id) => !ids.includes(id));
  const people = await People.load(tx, zoned(now, timezone).date);
  const [a, b] = ids.map((id) => people.up(people.list.get(id)?.teamId ?? null));
  const team = (b ? a.find((t) => b.includes(t)) : a[0]) ?? null;
  // Роль руководителя может не вести график: тогда решает тот, кто над ним. Администратор ведёт всегда.
  const passed: string[] = [];
  for (let id = people.chief(team, ids); id; id = people.chief(team, [...ids, ...passed])) {
    const user = await loadUser(tx, id);
    if (user && ids.every((x) => plansFor(user, { id: x, teamId: people.list.get(x)?.teamId ?? null }))) return [id];
    passed.push(id);
  }
  return [];
}

/** Человеку закрыли вход, а в графике остались его смены: сами они ни к кому не перейдут, и узнать об этом должен тот, кто ведёт график. */
export async function tellLeftShifts(tx: Db, p: { id: string; name: string }, by: string, now = new Date()): Promise<void> {
  const { timezone } = await loadWorkdays(tx);
  const [s] = await tx<{ n: number; day: string | null }[]>`select count(*) as n, min(day)::text as day from shifts where user_id = ${p.id} and day >= ${zoned(now, timezone).date}::date`;
  if (!s.day) return;
  const rules = await loadRules(tx);
  const planners = await bosses(tx, [p.id], rules, now, timezone);
  const ids = planners.length ? planners : await bosses(tx, [p.id], { ...rules, approver: 'lead' }, now, timezone);
  await notify(tx, ids.filter((id) => id !== by), phrase('{name}: вход закрыт, а в графике остались смены: {n}. Ближайшая {day}. Поставьте на них других', { name: p.name, n: s.n, day: shiftDay(s.day) }), `/shifts?day=${s.day}`, 'time');
}

// ——— Свободная смена ———

/** Почему человек не может взять эту смену. null: может. */
function refusal(p: Person, own: Stored[], s: Stored, rules: ShiftRules, now: Date): string | null {
  if (s.end <= now) return tr('Эта смена уже прошла');
  if (s.teamId && !p.teams.includes(s.teamId)) return tr('Это смена другой команды');
  if (s.roleId && !p.roleIds.includes(s.roleId)) return tr('Эта смена для другой роли');
  // Исключение из правил делает только руководитель, поставив смену сам.
  const [found] = troubles(p, own, s, rules);
  if (!found) return null;
  if (found.kind === 'overlap') return tr('У вас в это время уже есть смена');
  if (found.kind === 'away') return tr('У вас в этот день отпуск');
  return tr('{problem}, а нужно не меньше {n}. Если всё же нужно, попросите руководителя поставить её вам', { problem: problemText(found), n: rules.minRest });
}
/** Взять свободную смену. asked: по правилам компании её отдаёт руководитель, поэтому это пока просьба. */
export async function takeShift(tx: Db, u: SessionUser, id: string, now = new Date()): Promise<{ asked: boolean }> {
  // Второй, кто нажал одновременно, ждёт здесь и видит, что смену уже взяли.
  await holdShifts(tx);
  const rules = await loadRules(tx);
  if (rules.take === 'off') throw forbidden(tr('Свободные смены раздаёт руководитель'));
  const { timezone } = await loadWorkdays(tx);
  const [s] = await published(tx, timezone, f(tx`s.id = ${id}`), true);
  if (!s) throw missing(tr('Такой смены в графике нет'));
  if (s.userId === u.id) throw conflict(tr('Это уже ваша смена'));
  if (s.userId) throw conflict(tr('Эту смену уже взяли. Выберите другую'));
  const [p] = await allWorkers(tx, { from: s.day, to: s.day }, [u.id]);
  const no = refusal(p, await around(tx, timezone, [u.id], [s.day]), s, rules, now);
  if (no) throw bad(no);
  const text = { name: u.name, day: shiftDay(s.day), from: s.from, to: s.to };
  const boss = await bosses(tx, [u.id], rules, now, timezone);
  if (rules.take === 'lead' && !(plansFor(u, p) && plansTeam(u, s.teamId))) {
    if ((await tx`select 1 from shift_asks where shift_id = ${s.id} and user_id = ${u.id} and status = any(${OPEN_ASK})`).length) throw conflict(tr('Вы уже попросили эту смену. Дождитесь ответа'));
    await tx`insert into shift_asks ${tx({ kind: 'take', shift_id: s.id, rev: s.rev, user_id: u.id, status: 'lead' })}`;
    await notify(tx, boss, phrase('{name} просит свободную смену: {day}, {from}–{to}. Нужно ваше решение', text), '/shifts', 'time');
    await pushShifts(tx);
    return { asked: true };
  }
  await give(tx, [s], new Map([[s.id, u.id]]), u.id);
  await notify(tx, boss, phrase('{name} берёт свободную смену: {day}, {from}–{to}', text), `/shifts?day=${s.day}`, 'time');
  await audit(tx, { userId: u.id, action: 'take', entity: 'shifts', entityId: s.id, title: `${shiftDay(s.day)}, ${s.from}–${s.to}` });
  return { asked: false };
}
/** Смены переходят другим людям сразу в опубликованном графике. Черновик, который эту смену ещё не публиковал, узнаёт о новом человеке. */
async function give(tx: Db, list: Stored[], to: Map<string, string>, by: string): Promise<void> {
  const fresh = list.map((s) => ({ ...s, userId: to.get(s.id)! }));
  await settleShifts(tx, list, fresh, by);
  for (const s of list) {
    await tx`update shifts set user_id = ${to.get(s.id)!}, team_id = (select team_id from users where id = ${to.get(s.id)!}), rev = rev + 1, changed_by = ${by}, changed_at = now() where id = ${s.id}`;
    await tx`update shift_drafts set user_id = ${to.get(s.id)!}, team_id = (select team_id from users where id = ${to.get(s.id)!}) where id = ${s.id} and user_id is not distinct from ${s.userId}`;
  }
  await recountDue(tx, await loadWorkdays(tx));
  await checkBookings(tx);
}

// ——— «Не могу в этот день» ———

export const wishBody = z.object({ day: z.iso.date('Укажите дату'), on: z.boolean(), note: z.string().trim().max(200, 'Не длиннее 200 символов').default('') });
export async function wish(tx: Db, u: SessionUser, b: z.output<typeof wishBody>): Promise<void> {
  if (b.on && !(await loadRules(tx)).wishes) throw forbidden(tr('Отмечать дни, в которые вы не можете, в вашей компании нельзя. Скажите об этом руководителю'));
  const { timezone } = await loadWorkdays(tx);
  const today = zoned(new Date(), timezone).date;
  if (b.day < today || b.day > addDays(today, 400)) throw bad(tr('Отметить можно только будущие дни, не дальше года'), { day: tr('Другой день') });
  if (b.on) await tx`insert into shift_wishes (user_id, day, note) values (${u.id}, ${b.day}, ${b.note}) on conflict (user_id, day) do update set note = excluded.note`;
  else await tx`delete from shift_wishes where user_id = ${u.id} and day = ${b.day}`;
  await pushShifts(tx);
}

// ——— Обмен ———

const uuid = z.guid('Не найдено');
export const askBody = z.object({ toUserId: uuid.nullable().default(null), toShiftId: uuid.nullable().default(null), note: z.string().trim().max(300, 'Не длиннее 300 символов').default('') });
interface AskRow {
  id: string; kind: ShiftAsk['kind']; status: ShiftAsk['status']; shift_id: string; rev: number; user_id: string; to_user_id: string | null; to_shift_id: string | null; to_rev: number | null;
  note: string; answer: string | null; decided_by: string | null; created_at: Date;
}
/** Может ли человек работать эту смену по роли и команде. Чужой роли смену не отдают. */
const fits = (p: Person, s: Stored, from: Person): boolean => p.active && (s.roleId ? p.roleIds.includes(s.roleId) : p.roleIds.some((r) => from.roleIds.includes(r)));
const spot = (s: Stored) => ({ day: shiftDay(s.day), from: s.from, to: s.to });

/** Кому можно предложить обмен: чужую работу смена не научит делать, поэтому нужна общая роль. */
const matesOf = (db: Db, u: SessionUser, rules: ShiftRules) => db<{ id: string; name: string }[]>`select distinct x.id, x.name from users x join user_roles ur on ur.user_id = x.id where x.status = 'active' and x.kind = 'person' and x.id <> ${u.id}
  and ur.role_id = any(${u.roleIds}::uuid[]) ${plansAll(u) || rules.see === 'all' ? db`` : db`and x.team_id = any(${reachOf(u.access)}::uuid[])`} order by x.name limit 500`;

/** «Отдать» и «Поменяться». Это только просьба: пока её не приняли, смены остаются у тех же людей. */
export async function askShift(tx: Db, u: SessionUser, shiftId: string, b: z.output<typeof askBody>, now = new Date()): Promise<{ id: string }> {
  await holdShifts(tx);
  const rules = await loadRules(tx);
  if (rules.swaps === 'off') throw forbidden(tr('Меняться сменами в вашей компании нельзя. Попросите руководителя изменить график'));
  const { timezone } = await loadWorkdays(tx);
  const ids = [shiftId, ...(b.toShiftId ? [b.toShiftId] : [])];
  const found = new Map((await published(tx, timezone, f(tx`s.id = any(${ids}::uuid[])`), true)).map((s) => [s.id, s]));
  const [mine, other] = [found.get(shiftId), b.toShiftId ? found.get(b.toShiftId) : undefined];
  if (!mine || mine.userId !== u.id) throw missing(tr('Это не ваша смена'));
  if (mine.start <= now) throw conflict(tr('Эта смена уже началась'));
  const toId = other?.userId ?? b.toUserId;
  if (toId === u.id) throw bad(tr('Выберите коллегу'), { toUserId: tr('Не себя') });
  if ((toId || b.toShiftId) && !(await matesOf(tx, u, rules)).some((m) => m.id === toId)) throw missing(b.toShiftId ? tr('Смены коллеги, на которую вы меняетесь, в графике нет') : tr('Такого коллеги нет, или у него другая работа'));
  if (other && other.start <= now) throw conflict(tr('Смена коллеги уже началась'));
  if ((await tx`select 1 from shift_asks where status = any(${OPEN_ASK}) and (shift_id = any(${ids}::uuid[]) or to_shift_id = any(${ids}::uuid[])) limit 1`).length) throw conflict(tr('Об этой смене уже есть просьба. Дождитесь ответа или отзовите её'));
  if (toId) {
    const people = await allWorkers(tx, { from: mine.day, to: mine.day }, [u.id, toId]);
    const [me, mate] = [people.find((p) => p.id === u.id)!, people.find((p) => p.id === toId)!];
    if (!fits(mate, mine, me)) throw bad(tr('Этот человек не может работать вашу смену: у него другая роль'), { toUserId: tr('Выберите другого') });
    if (other && !fits(me, other, mate)) throw bad(tr('Вы не можете работать эту смену: она для другой роли'), { toShiftId: tr('Выберите другую') });
    await passable(tx, timezone, mine, other ?? null, u.id, toId, rules);
  }
  const [a] = await tx<{ id: string }[]>`insert into shift_asks ${tx({ kind: other ? 'swap' : 'give', shift_id: mine.id, rev: mine.rev, user_id: u.id, to_user_id: toId, to_shift_id: other?.id ?? null, to_rev: other?.rev ?? null, note: b.note })} returning id`;
  // Отдают любому: узнают те, кто может её взять по роли. Дальше первый согласившийся.
  if (!toId) {
    const mates = await allWorkers(tx, { from: mine.day, to: mine.day }, [u.id, ...(await matesOf(tx, u, rules)).map((m) => m.id)]);
    const me = mates.find((p) => p.id === u.id)!;
    await notify(tx, mates.filter((p) => p.id !== u.id && fits(p, mine, me)).slice(0, 100).map((p) => p.id), phrase('{name} отдаёт смену: {day}, {from}–{to}. Её можно взять', { name: u.name, ...spot(mine) }), '/shifts', 'time');
  } else {
    const text = other ? phrase('{name} предлагает поменяться сменами. Вам: {day}, {from}–{to}. Взамен вашей: {day2}, {from2}–{to2}', { name: u.name, ...spot(mine), day2: shiftDay(other.day), from2: other.from, to2: other.to })
      : phrase('{name} просит взять смену: {day}, {from}–{to}', { name: u.name, ...spot(mine) });
    await notify(tx, [toId], text, '/shifts', 'time');
  }
  await pushShifts(tx);
  return a;
}
/** Останавливает обмен, который правила запрещают. Если решает не руководитель, предупреждений достаточно: разрешить исключение некому. */
async function passable(tx: Db, tz: string, a: Stored, b: Stored | null, from: string | null, to: string, rules: ShiftRules): Promise<void> {
  const hard = (await tradeTroubles(tx, tz, a, b, from, to, rules)).find((x) => x.deny || x.kind === 'gone' || (from && rules.swaps === 'free'));
  if (hard) throw conflict(tr('Не получится: {name}, {day}. {problem}', { name: hard.name, day: shiftDay(hard.day), problem: problemText(hard) }));
}
/** a переходит к to, b к from. У свободной смены прежнего человека нет. */
async function tradeTroubles(tx: Db, tz: string, a: Stored, b: Stored | null, from: string | null, to: string, rules: ShiftRules) {
  const days = [a.day, ...(b ? [b.day] : [])].sort();
  const ids = [to, ...(from ? [from] : [])];
  const people = await allWorkers(tx, { from: days[0], to: days.at(-1)! }, ids);
  const all = (await around(tx, tz, ids, days)).filter((s) => s.id !== a.id && s.id !== b?.id);
  return ([[to, a], ...(b ? [[from, b]] : [])] as [string, Stored][]).flatMap(([id, s]) => {
    const p = people.find((x) => x.id === id);
    return p ? troubles(p, all.filter((x) => x.userId === id), s, rules).map((x) => ({ ...x, name: p.name })) : [];
  });
}

/** Что может сделать с просьбой смотрящий. */
function actsOf(u: SessionUser, a: Pick<AskRow, 'status' | 'user_id' | 'to_user_id'>, teams: Map<string, string | null>, mayTake: boolean, rules: ShiftRules): AskAct[] {
  if (!OPEN_ASK.includes(a.status)) return [];
  const own = a.user_id === u.id;
  const peer = a.status === 'peer' && !own && (a.to_user_id === u.id || (!a.to_user_id && mayTake));
  const boss = a.status === 'lead' && decides(u, [a.user_id, a.to_user_id].filter((x) => x !== null), teams, rules);
  return [...(peer ? ['agree' as const] : []), ...(boss ? ['approve' as const] : []), ...(boss || (peer && a.to_user_id === u.id) ? ['decline' as const] : []), ...(own ? ['cancel' as const] : [])];
}

export async function decideAsk(tx: Db, u: SessionUser, id: string, act: AskAct, answer: string, now = new Date()): Promise<void> {
  await holdShifts(tx);
  const rules = await loadRules(tx);
  const { timezone } = await loadWorkdays(tx);
  const [a] = await tx<AskRow[]>`select * from shift_asks where id = ${id} for update`;
  // Чужая просьба неотличима от несуществующей.
  if (!a) throw missing(tr('Такой просьбы нет'));
  const shifts = new Map((await published(tx, timezone, f(tx`s.id = any(${[a.shift_id, a.to_shift_id].filter((x) => x !== null)}::uuid[])`), true)).map((s) => [s.id, s]));
  const [mine, other] = [shifts.get(a.shift_id)!, a.to_shift_id ? shifts.get(a.to_shift_id)! : null];
  const workers = await allWorkers(tx, { from: mine.day, to: mine.day }, [...new Set([a.user_id, u.id, ...(a.to_user_id ? [a.to_user_id] : [])])]);
  const teams = new Map(workers.map((p) => [p.id, p.teamId]));
  const [me, author] = [workers.find((p) => p.id === u.id), workers.find((p) => p.id === a.user_id)!];
  const mayTake = a.kind === 'give' && !a.to_user_id && !!me && (await matesOf(tx, u, rules)).some((m) => m.id === a.user_id) && fits(me, mine, author) && refusal(me, await around(tx, timezone, [u.id], [mine.day]), { ...mine, teamId: null }, rules, now) === null;
  if (![a.user_id, a.to_user_id].includes(u.id) && !plansFor(u, author) && !mayTake) throw missing(tr('Такой просьбы нет'));
  if (!OPEN_ASK.includes(a.status)) throw conflict(tr('Эта просьба уже решена'));
  if (!actsOf(u, a, teams, mayTake, rules).includes(act)) throw forbidden(a.status === 'peer' && act === 'approve' ? tr('Сначала должен согласиться коллега') : tr('Решить эту просьбу не можете вы'));
  const spots = { day: shiftDay(mine.day) };
  const tell = (ids: (string | null)[], text: Phrase) => notify(tx, ids.filter((x): x is string => !!x && x !== u.id), text, '/shifts', 'time');
  const close = (status: AskRow['status']) => tx`update shift_asks set status = ${status}, decided_by = ${u.id}, decided_at = ${now}, answer = ${answer || null} where id = ${id}`;

  if (act === 'cancel') {
    await close('cancelled');
    await tell([a.to_user_id], phrase('{name} больше не просит поменяться сменой {day}', { name: u.name, ...spots }));
    return void (await pushShifts(tx));
  }
  if (act === 'decline') {
    await close('declined');
    const text = a.kind === 'take' ? (answer ? phrase('Свободную смену {day} вам не дали: {answer}', { ...spots, answer }) : phrase('Свободную смену {day} вам не дали', spots))
      : answer ? phrase('Обмен сменой {day} отклонён: {answer}', { ...spots, answer }) : phrase('Обмен сменой {day} отклонён', spots);
    await tell([a.user_id, a.status === 'lead' ? a.to_user_id : null], text);
    return void (await pushShifts(tx));
  }
  const owner = a.kind === 'take' ? null : a.user_id;
  if (mine.rev !== a.rev || mine.userId !== owner || (other && (other.rev !== a.to_rev || other.start <= now)) || (owner ? mine.start : mine.end) <= now) throw conflict(tr('С тех пор смену изменили или она уже началась. Договоритесь заново'));
  const toId = a.kind === 'take' ? a.user_id : act === 'agree' ? u.id : a.to_user_id!;
  await passable(tx, timezone, mine, other, owner, toId, rules);
  if (act === 'agree' && rules.swaps !== 'free') {
    await tx`update shift_asks set status = 'lead', to_user_id = ${u.id} where id = ${id}`;
    await tell(await bosses(tx, [a.user_id, u.id], rules, now, timezone), other ? phrase('{a} и {b} хотят поменяться сменами: {day} на {day2}. Нужно ваше решение', { a: author.name, b: u.name, ...spots, day2: shiftDay(other.day) })
      : phrase('{a} отдаёт смену {day}, {from}–{to}. Берёт {b}. Нужно ваше решение', { a: author.name, b: u.name, ...spot(mine) }));
    await tell([a.user_id], phrase('{name} соглашается на обмен сменой {day}. Осталось решение руководителя', { name: u.name, ...spots }));
    return void (await pushShifts(tx));
  }
  // Сначала просьба закрыта, потом меняются смены: иначе правка смены отменила бы и саму просьбу.
  if (act === 'agree') await tx`update shift_asks set to_user_id = ${u.id} where id = ${id}`;
  await close('done');
  await give(tx, other ? [mine, other] : [mine], new Map([[mine.id, toId], ...(other ? [[other.id, a.user_id] as const] : [])]), u.id);
  const moves = new Map<string, Move[]>([[toId, [...(other ? [{ was: other, now: null }] : []), { was: null, now: mine }]]]);
  if (owner) moves.set(owner, [{ was: mine, now: null }, ...(other ? [{ was: null, now: other }] : [])]);
  await tellMoves(tx, moves, u.id);
  // Решали люди сами: руководителю остаётся узнать.
  if (act === 'agree') await tell(await bosses(tx, [a.user_id, u.id], rules, now, timezone), other ? phrase('{a} и {b} поменялись сменами: {day} на {day2}', { a: author.name, b: u.name, ...spots, day2: shiftDay(other.day) }) : phrase('{a} отдаёт смену {day}. Берёт {b}', { a: author.name, b: u.name, ...spots }));
  await audit(tx, { userId: u.id, action: a.kind === 'take' ? 'take' : 'swap', entity: 'shifts', entityId: mine.id, title: `${shiftDay(mine.day)}, ${mine.from}–${mine.to}`, data: { from: owner, to: toId, ...(other ? { shift: other.id } : {}) } });
}

/** Просьбы, которые видит человек: свои, к нему и те, что ждут его решения. boss: только последние. */
export async function asksOf(db: Db, u: SessionUser, boss = false, now = new Date()): Promise<ShiftAsk[]> {
  const { timezone } = await loadWorkdays(db);
  const led = planner(u);
  const rows = await db<AskRow[]>`select a.* from shift_asks a join shifts s on s.id = a.shift_id join users x on x.id = a.user_id
    where (a.status = any(${OPEN_ASK}) or a.decided_at > now() - interval '14 days') and s.day >= ${addDays(zoned(now, timezone).date, -14)}::date
      ${boss ? db`and a.status = 'lead'` : db`and (a.user_id = ${u.id} or a.to_user_id = ${u.id} or (a.status = 'peer' and a.to_user_id is null))`}
      ${boss && led !== 'all' ? db`and x.team_id = any(${led ?? []}::uuid[])` : db``} order by a.created_at desc limit 200`;
  if (!rows.length) return [];
  const shifts = new Map((await published(db, timezone, f(db`s.id = any(${rows.flatMap((a) => [a.shift_id, a.to_shift_id]).filter((x) => x !== null)}::uuid[])`))).map((s) => [s.id, s]));
  const days = [...shifts.values()].map((s) => s.day);
  const people = new Map((await allWorkers(db, { from: days.toSorted()[0], to: days.toSorted().at(-1)! }, [...new Set([u.id, ...rows.flatMap((a) => [a.user_id, a.to_user_id]).filter((x) => x !== null)])])).map((p) => [p.id, p]));
  const teams = new Map([...people.values()].map((p) => [p.id, p.teamId]));
  const rules = await loadRules(db);
  const own = await around(db, timezone, [u.id], days);
  const mates = new Set((await matesOf(db, u, rules)).map((m) => m.id));
  const out: ShiftAsk[] = [];
  for (const a of rows) {
    const [mine, other] = [shifts.get(a.shift_id)!, a.to_shift_id ? shifts.get(a.to_shift_id)! : null];
    const me = people.get(u.id);
    const open = a.kind === 'give' && !a.to_user_id && a.user_id !== u.id;
    const mayTake = open && !!me && mates.has(a.user_id) && fits(me, mine, people.get(a.user_id)!) && refusal(me, own, { ...mine, teamId: null }, rules, now) === null;
    if (open && !boss && !mayTake) continue;
    const can = actsOf(u, a, teams, mayTake, rules);
    if (boss && !can.includes('approve')) continue;
    out.push({
      id: a.id, kind: a.kind, status: a.status, userId: a.user_id, toUserId: a.to_user_id, shift: viewOf(mine), toShift: other && viewOf(other), note: a.note, answer: a.answer, decidedBy: a.decided_by, at: a.created_at.toISOString(), can,
      warn: can.includes('approve') ? (await tradeTroubles(db, timezone, mine, other, a.kind === 'take' ? null : a.user_id, a.to_user_id ?? a.user_id, rules)).map((x) => tr('{name}, {day}: {problem}', { name: x.name, day: shiftDay(x.day), problem: problemText(x) })) : [],
    });
  }
  return out;
}
/** Смена началась, а об обмене так и не договорились: просьба закрывается, смена остаётся у прежнего человека. Свободную можно дать и после начала, пока она не кончилась. */
export async function expireAsks(tx: Db, now = new Date()): Promise<void> {
  const { timezone } = await loadWorkdays(tx);
  const open = await tx<AskRow[]>`select a.* from shift_asks a join shifts s on s.id = a.shift_id where a.status = any(${OPEN_ASK}) and s.day <= ${zoned(now, timezone).date}::date for update of a skip locked`;
  if (!open.length) return;
  const shifts = new Map((await published(tx, timezone, f(tx`s.id = any(${open.map((a) => a.shift_id)}::uuid[])`))).map((s) => [s.id, s]));
  for (const a of open) {
    const s = shifts.get(a.shift_id);
    if (!s || (a.kind === 'take' ? s.end : s.start) > now) continue;
    await tx`update shift_asks set status = 'cancelled', decided_at = ${now} where id = ${a.id}`;
    if (a.kind !== 'take') await notify(tx, [a.user_id], phrase('Обмен сменой {day} не успели подтвердить. Смена остаётся вашей', { day: shiftDay(s.day) }), '/shifts', 'time');
    await pushShifts(tx, [a.user_id, ...(a.to_user_id ? [a.to_user_id] : [])]);
  }
}

// ——— Моя страница ———

export async function myShifts(db: Db, u: SessionUser, range: { from: string; to: string }, now = new Date()): Promise<MyShifts> {
  const { timezone } = await loadWorkdays(db);
  const today = zoned(now, timezone).date;
  const [me] = await allWorkers(db, range, [u.id]);
  const rules = await loadRules(db);
  const shifts = await published(db, timezone, f(db`s.user_id = ${u.id} and s.day between ${range.from}::date and ${range.to}::date`));
  const free = rules.take === 'off' ? [] : (await published(db, timezone, f(db`s.user_id is null and s.day between ${addDays(today, -1)}::date and ${addDays(today, 62)}::date and (s.team_id is null or s.team_id = any(${me?.teams ?? []}::uuid[]))`))).filter((s) => s.end > now && (!s.roleId || u.roleIds.includes(s.roleId)));
  const own = free.length ? await around(db, timezone, [u.id], free.map((s) => s.day)) : [];
  const [{ used }] = await db<{ used: boolean }[]>`select exists (select 1 from shifts) as used`;
  return {
    range, today, now: now.toISOString(), timezone, shifts: shifts.map((s) => viewOf(s)), free: free.map((s) => ({ ...viewOf(s), block: me ? refusal(me, own, s, rules, now) : null })), asks: await asksOf(db, u, false, now), cant: me?.cant ?? {}, away: me?.away ?? null,
    kinds: (await loadSetup(db)).kinds, mates: rules.swaps === 'off' ? [] : [...(await matesOf(db, u, rules))], used, manage: planner(u) !== null, rules: { swaps: rules.swaps, take: rules.take, wishes: rules.wishes, see: rules.see },
  };
}
