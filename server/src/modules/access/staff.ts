// Изменения людей. Одни и те же функции работают и для ручных действий, и для шагов процессов, поэтому ограничения у них общие.
import type { RowData } from '@crm/shared/fields';
import { phrase } from '@crm/shared/i18n';
import { can, isAdmin } from '@crm/shared/rights';
import { loadAccess, type SessionUser } from '../../core/access.ts';
import { choiceOf, ruleSays } from '../../core/choices.ts';
import { AppError, bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import { loadFields, updateRow, type Source } from '../../core/rows.ts';
import { hashPassword, temporaryPassword } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { dropSessions } from '../auth.ts';
import { endShift } from '../cabinet/time.ts';
import { People } from '../engine/people.ts';
import { savepoint } from '../engine/run.ts';
import { reassignTask } from '../engine/tasks.ts';
import { loadWorkdays, zoned } from '../engine/time.ts';
import { tellLeftShifts } from '../shifts/self.ts';
import { releaseDialogs } from '../talk/events.ts';
import { tellAhead } from './ahead.ts';
import { Limits, type Actor } from './limits.ts';

export type Status = 'active' | 'blocked' | 'dismissed';
export interface Person {
  id: string;
  login: string;
  name: string;
  status: Status;
  teamId: string | null;
  substituteId: string | null;
  roleIds: string[];
  admin: boolean;
}
/** Заявка, которая меняет человека, если это делает процесс. */
export type By = { requestId: string } | null;

/** Изменения людей идут по очереди: иначе два человека одновременно сняли бы двух последних администраторов. */
const queue = (tx: Db) => tx`select pg_advisory_xact_lock(715010)`;

export async function lockUser(tx: Db, id: string): Promise<Person> {
  await queue(tx);
  const [u] = await tx`select id, login, name, status, team_id, substitute_id from users where id = ${id} for no key update`;
  if (!u) throw missing('Такого сотрудника нет');
  const roles = await tx<{ id: string; is_admin: boolean }[]>`select r.id, r.is_admin from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = ${id}`;
  return { id: u.id, login: u.login, name: u.name, status: u.status, teamId: u.team_id, substituteId: u.substitute_id, roleIds: roles.map((r) => r.id), admin: roles.some((r) => r.is_admin) };
}
export function needTarget(actor: Actor, u: { admin: boolean }): void {
  if (u.admin && !isAdmin(actor.access)) throw forbidden('Администратора может менять только администратор');
}
/** Правило компании «Могут ли люди с одинаковыми правами менять друг другу роли, пароль и доступ?». Равный тот, кто может всё, что может вошедший. */
export async function isPeer(db: Db, actor: Actor, u: { id: string; teamId: string | null }): Promise<boolean> {
  if (actor.id === u.id || isAdmin(actor.access) || (await choiceOf(db, 'peers'))) return false;
  const mine = await db<{ role_id: string }[]>`select role_id from user_roles where user_id = ${actor.id}`;
  const theirs = await Limits.load(db, { id: u.id, access: await loadAccess(db, u.id, u.teamId) });
  return mine.length > 0 && mine.every((r) => theirs.fits(r.role_id));
}
export async function needBelow(tx: Db, actor: Actor, u: { id: string; teamId: string | null }): Promise<void> {
  if (await isPeer(tx, actor, u)) throw ruleSays(actor.access, 'peers', 'У этого сотрудника такие же права, как у вас. Его роли, пароль и доступ меняет администратор');
}
async function needOtherAdmin(tx: Db, u: Person): Promise<void> {
  if (!u.admin || u.status !== 'active') return;
  const [other] = await tx`select 1 from users x join user_roles ur on ur.user_id = x.id join roles r on r.id = ur.role_id where r.is_admin and x.status = 'active' and x.kind = 'person' and x.id <> ${u.id} limit 1`;
  if (!other) throw conflict('Это последний администратор. Сначала назначьте другого, иначе управлять системой будет некому');
}
/** Команду нельзя отправить в архив, пока идёт перевод в неё. */
async function needTeam(tx: Db, id: string): Promise<string> {
  const [t] = await tx<{ name: string }[]>`select name from teams where id = ${id} and archived_at is null for share`;
  if (!t) throw bad('Такой команды нет или она в архиве', { teamId: 'Выберите команду' });
  return t.name;
}
/** Меню и права сотрудника обновятся на его экране, а закрытый вход сразу покажет страницу входа. */
async function tellScreens(tx: Db, userId: string): Promise<void> {
  await emit(tx, 'push', { userIds: [userId], topic: 'notifications' });
  await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
}

const adminsOf = async (tx: Db, except: string) => (await tx<{ id: string }[]>`select distinct x.id from users x join user_roles ur on ur.user_id = x.id join roles r on r.id = ur.role_id where r.is_admin and x.status = 'active' and x.id <> ${except}`).map((x) => x.id);
/** Команда осталась без руководителя: её решения уходят выше, и назначить нового должен кто-то живой. */
async function headless(tx: Db, teams: { name: string }[], to: string[]): Promise<void> {
  for (const t of teams) await notify(tx, to, phrase('Команда «{team}» осталась без руководителя. Назначьте нового', { team: t.name }), '/people/teams');
}

/** Роль, выданную по отметке, а не по своим правам, видят все администраторы. */
async function reportGrant(tx: Db, actor: Actor, limits: Limits, u: { id: string; name: string }, added: string[], by: By): Promise<void> {
  const marked = can(actor.access, 'roles') ? [] : added.filter((r) => limits.hireable(r));
  if (!marked.length) return;
  const admins = await adminsOf(tx, actor.id);
  const [me] = await tx<{ name: string }[]>`select name from users where id = ${actor.id}`;
  for (const roleId of marked) {
    await audit(tx, { userId: actor.id, action: 'grant_role', entity: 'user', entityId: u.id, title: u.name, data: { roleId, ...by } });
    await notify(tx, admins, phrase('{name} выдаёт роль «{name2}» сотруднику {name3}', { name: me.name, name2: limits.name(roleId), name3: u.name }), `/people?user=${u.id}`);
  }
}

// ——— Логин ———

const LATIN: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch',
  ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', ә: 'a', ғ: 'g', қ: 'k', ң: 'n', ө: 'o', ұ: 'u', ү: 'u', һ: 'h', і: 'i',
};
export const LOGIN = /^[a-z0-9][a-z0-9._-]{1,39}$/;
/** «Петров Иван Сергеевич» → petrov.ivan */
export function loginFrom(name: string): string {
  const words = name.toLowerCase().split(/[^\p{L}\p{N}]+/u).map((w) => [...w].map((c) => LATIN[c] ?? c.normalize('NFD')).join('').replace(/[^a-z0-9]/g, '')).filter(Boolean);
  const login = words.slice(0, 2).join('.').slice(0, 32);
  return LOGIN.test(login) ? login : 'user';
}
async function freeLogin(tx: Db, wanted: string): Promise<string> {
  const taken = new Set((await tx<{ login: string }[]>`select login from users where starts_with(login, ${wanted})`).map((u) => u.login));
  for (let i = 1; ; i++) if (!taken.has(i === 1 ? wanted : `${wanted}${i}`)) return i === 1 ? wanted : `${wanted}${i}`;
}
async function needFreeLogin(tx: Db, login: string, selfId: string | null): Promise<void> {
  const [twin] = await tx`select 1 from users where login = ${login} and id is distinct from ${selfId}`;
  if (twin) throw new AppError(409, 'duplicate', 'Такой логин уже есть', { login: 'Этот логин занят' });
}

// ——— Приём, перевод, пароль ———

export async function createUser(tx: Db, actor: Actor, o: { name: string; login?: string | null; roleIds: string[]; teamId?: string | null }, by: By = null): Promise<{ id: string; login: string; password: string }> {
  await queue(tx);
  const limits = await Limits.load(tx, actor);
  limits.need(o.roleIds);
  if (o.teamId) await needTeam(tx, o.teamId);
  if (o.login) await needFreeLogin(tx, o.login, null);
  const login = o.login || (await freeLogin(tx, loginFrom(o.name)));
  const password = temporaryPassword();
  const [{ id }] = await tx<{ id: string }[]>`insert into users (login, name, password_hash, team_id) values (${login}, ${o.name}, ${await hashPassword(password)}, ${o.teamId ?? null}) returning id`;
  await tx`insert into user_roles ${tx(o.roleIds.map((role_id) => ({ user_id: id, role_id })))}`;
  await audit(tx, { userId: actor.id, action: 'create', entity: 'user', entityId: id, title: o.name, data: { login, roleIds: o.roleIds, teamId: o.teamId ?? null, ...by } });
  await reportGrant(tx, actor, limits, { id, name: o.name }, o.roleIds, by);
  await emit(tx, 'push', { userIds: 'all', topic: 'processes' });
  return { id, login, password };
}

export async function changeUser(tx: Db, actor: Actor, id: string, o: { name?: string; login?: string; roleIds?: string[]; teamId?: string | null }, by: By = null): Promise<void> {
  const u = await lockUser(tx, id);
  needTarget(actor, u);
  if (o.login && o.login !== u.login) {
    await needBelow(tx, actor, u);
    await needFreeLogin(tx, o.login, id);
  }
  const moved = o.teamId !== undefined && o.teamId !== u.teamId;
  // Команда открывает свои строки, заявки и переписку, поэтому перевод себя это расширение своих прав.
  if (moved && actor.id === id && !isAdmin(actor.access) && (await choiceOf(tx, 'teamSelf')) === 'admin') throw ruleSays(actor.access, 'teamSelf', 'Себя в другую команду не переводят: это делает администратор');
  if (moved && o.teamId) await needTeam(tx, o.teamId);
  if (o.roleIds) {
    const next = [...new Set(o.roleIds)];
    const added = next.filter((r) => !u.roleIds.includes(r));
    const limits = await Limits.load(tx, actor);
    if (!isAdmin(actor.access) && (added.length || next.length < u.roleIds.length)) {
      if (actor.id === id) throw forbidden('Свои роли меняет только администратор');
      await needBelow(tx, actor, u);
      if (added.length && !u.roleIds.every((r) => limits.fits(r))) throw forbidden('У этого сотрудника роли шире ваших. Новую роль ему назначает администратор');
    }
    limits.need(added);
    const [{ admin }] = await tx<{ admin: boolean }[]>`select coalesce(bool_or(is_admin), false) as admin from roles where id = any(${next}::uuid[])`;
    if (!admin) await needOtherAdmin(tx, u);
    else if (!u.admin && (await tx`select 1 from users where id = ${id} and kind = 'agent'`).length) throw bad('Агент не может быть администратором. Дайте ему роль с нужными правами');
    await tx`delete from user_roles where user_id = ${id} and role_id <> all(${next}::uuid[])`;
    await tx`insert into user_roles (user_id, role_id) select ${id}, unnest(${next}::uuid[]) on conflict do nothing`;
    await reportGrant(tx, actor, limits, { id, name: o.name ?? u.name }, added, by);
  }
  await tx`update users set name = ${o.name ?? u.name}, login = ${o.login ?? u.login}, team_id = ${moved ? o.teamId! : u.teamId}, updated_at = now() where id = ${id}`;
  if (moved) {
    // Ушёл из команды: больше не её руководитель. Другие команды, которые он ведёт, остаются за ним.
    const left = await tx<{ name: string }[]>`update teams set lead_id = null where lead_id = ${id} and id = ${u.teamId} returning name`;
    await headless(tx, left, [actor.id, ...(await adminsOf(tx, actor.id))].filter((x) => x !== id));
    await syncCard(tx, id, { teamId: o.teamId! }, actor.id, by);
  }
  const before = { name: u.name, login: u.login, roleIds: u.roleIds, teamId: u.teamId };
  await audit(tx, { userId: actor.id, action: 'change', entity: 'user', entityId: id, title: o.name ?? u.name, data: { before, after: { ...before, ...o }, ...by } });
  await tellScreens(tx, id);
}

export async function resetPassword(tx: Db, actor: Actor, id: string): Promise<{ login: string; password: string }> {
  if (actor.id === id) throw bad('Свой пароль меняют в меню профиля');
  const u = await lockUser(tx, id);
  needTarget(actor, u);
  if ((await tx`select 1 from users where id = ${id} and kind = 'agent'`).length) throw bad('У агента нет пароля: он работает по ключу');
  // Новый пароль видит тот, кто его сбросил, а значит, может войти за этого человека.
  const limits = await Limits.load(tx, actor);
  if (!u.roleIds.every((r) => limits.fits(r))) throw forbidden('У этого сотрудника права шире ваших. Сбросить пароль может администратор');
  await needBelow(tx, actor, u);
  const password = temporaryPassword();
  await tx`update users set password_hash = ${await hashPassword(password)}, must_change_password = true, updated_at = now() where id = ${id}`;
  await dropSessions(tx, id);
  await tx`delete from password_slips where user_id = ${id}`;
  await tx`delete from login_attempts where login = ${u.login} and not ok`;
  await audit(tx, { userId: actor.id, action: 'reset_password', entity: 'user', entityId: id, title: u.name });
  await tellScreens(tx, id);
  return { login: u.login, password };
}

// ——— Блокировка, увольнение, возвращение ———

/** Возвращает false, если менять нечего: например, увольняемого уже заблокировали. */
export async function setStatus(tx: Db, actor: Actor, id: string, status: Status, by: By = null): Promise<boolean> {
  const u = await lockUser(tx, id);
  needTarget(actor, u);
  if (u.status === status || (u.status === 'dismissed' && status === 'blocked')) return false;
  await needBelow(tx, actor, u);
  if (status !== 'active') {
    if (actor.id === id) throw bad(status === 'blocked' ? 'Себя заблокировать нельзя' : 'Себя уволить нельзя');
    await needOtherAdmin(tx, u);
  }
  // Пока человека не было, его команду могли отправить в архив.
  await tx`update users set status = ${status}, updated_at = now(),
    team_id = case when ${status} = 'active' and exists (select 1 from teams where id = team_id and archived_at is not null) then null else team_id end where id = ${id}`;
  // Отпуск, указанный до увольнения, вернувшегося не касается: иначе новые задачи молча уходили бы заместителю.
  const today = zoned(new Date(), (await loadWorkdays(tx)).timezone).date;
  if (u.status === 'dismissed') {
    await tx`update users set away_from = null, away_until = null where id = ${id}`;
    await tx`delete from away_more where user_id = ${id} and until_day >= ${today}`;
  }
  if (status !== 'active') {
    await dropSessions(tx, id);
    await handOver(tx, u, actor, by);
    await releaseDialogs(tx, id);
    await endShift(tx, id, u.roleIds);
    await tellLeftShifts(tx, u, actor.id);
    // Их отпуск ещё впереди или идёт, а заменить их уже некому.
    const left = await tx<{ id: string }[]>`select id from users u where status = 'active' and ((substitute_id = ${id} and away_from is not null and coalesce(away_until, 'infinity') >= ${today})
      or exists (select 1 from away_more a where a.user_id = u.id and a.substitute_id = ${id} and a.until_day >= ${today}))`;
    await notify(tx, left.map((x) => x.id), phrase('{name} не сможет заменить вас в отпуске. Выберите другого заместителя', { name: u.name }), '/me/away');
  }
  if (status === 'dismissed') {
    await tellAhead(tx, u, actor.id);
    await headless(tx, await tx<{ name: string }[]>`update teams set lead_id = null where lead_id = ${id} returning name`, await adminsOf(tx, actor.id));
    await tx`delete from password_slips where user_id = ${id}`;
  }
  if (status === 'dismissed' || u.status === 'dismissed') await syncCard(tx, id, { status: status === 'dismissed' ? 'dismissed' : 'works' }, actor.id, by);
  await audit(tx, { userId: actor.id, action: { blocked: 'block', dismissed: 'dismiss', active: 'return' }[status], entity: 'user', entityId: id, title: u.name, data: by ?? undefined });
  await tellScreens(tx, id);
  return true;
}

/**
 * Задачи выбывшего получает его заместитель. Если заместителя нет, их в ту же секунду раздаёт движок (engineTick):
 * свободным людям с той же ролью, руководителю или администратору. Он же возвращает в базу строки без задач.
 */
async function handOver(tx: Db, u: Person, actor: Actor, by: By): Promise<void> {
  if (!u.substituteId) return;
  const people = await People.load(tx, zoned(new Date(), (await loadWorkdays(tx)).timezone).date);
  const seen = new Set([u.id]);
  let next: string | null = u.substituteId;
  while (next && !people.here(next)) {
    seen.add(next);
    const p = people.list.get(next);
    next = p?.active && p.substituteId && !seen.has(p.substituteId) ? p.substituteId : null;
  }
  if (!next) return;
  // Заявку, шаг которой сейчас выполняется, трогать нельзя: движок держит её в памяти и сохранит поверх.
  const tasks = await tx<{ id: string }[]>`select t.id from tasks t join requests r on r.id = t.request_id and r.status in ('active', 'error')
    where t.assignee_id = ${u.id} and t.status = 'open' and t.external is null and r.id is distinct from ${by?.requestId ?? null} order by t.request_id, t.id`;
  for (const t of tasks) {
    try {
      await savepoint(tx, (sp) => reassignTask(sp, t.id, actor as SessionUser, next, () => true));
    } catch (e) {
      // Например, заместитель уже голосует в этом же решении. Такую задачу заберёт движок.
      if (!(e instanceof AppError)) throw e;
    }
  }
}

// ——— Карточка в базе «Сотрудники» ———

export async function cardOf(db: Db, userId: string): Promise<{ id: string; baseId: string } | null> {
  const [r] = await db<{ id: string; base_id: string }[]>`select r.id, r.base_id from rows r join bases b on b.id = r.base_id and b.key = 'staff'
    where r.deleted_at is null and r.data @> ${db.json({ st_user: userId })} order by r.created_at desc limit 1`;
  return r ? { id: r.id, baseId: r.base_id } : null;
}
/** Поля карточки, которые повторяют состояние входа. Чего в базе настроили иначе, того не трогаем. */
export async function cardData(db: Db, baseId: string, o: { status?: 'works' | 'dismissed'; teamId?: string | null }): Promise<RowData> {
  const fields = await loadFields(db, baseId);
  const has = (id: string, type: string) => fields.find((f) => f.id === id && f.type === type);
  return {
    ...(o.status && has('st_status', 'list')?.options?.some((x) => x.id === o.status) ? { st_status: o.status } : {}),
    ...(o.teamId !== undefined && has('st_team', 'team') ? { st_team: o.teamId } : {}),
  };
}
async function syncCard(tx: Db, userId: string, o: { status?: 'works' | 'dismissed'; teamId?: string | null }, actorId: string, by: By): Promise<void> {
  const card = await cardOf(tx, userId);
  if (!card) return;
  const source: Source = { userId: actorId };
  if (by) {
    const [r] = await tx<{ depth: number }[]>`select depth from requests where id = ${by.requestId}`;
    Object.assign(source, { requestId: by.requestId, depth: r.depth + 1 });
  }
  await updateRow(tx, card.id, await cardData(tx, card.baseId, o), source, o.teamId === undefined ? {} : { teamId: o.teamId });
}
