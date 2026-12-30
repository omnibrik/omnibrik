// Чем система была до перехода и чем стала после: строки, заявки, деньги, права, работающие процессы.
// До перехода мерит прежняя версия, после него новая. Поэтому форма записи это договор: свойства добавляют, но не меняют и не убирают.
import { CAPS } from '@crm/shared/rights';
import { checkDef } from '@crm/shared/publish';
import type { ProcessDef } from '@crm/shared/process';
import { locate } from '@crm/shared/tree';
import type { Phrase } from '@crm/shared/i18n';
import { phrase } from '@crm/shared/i18n';
import type { CheckLine } from '@crm/shared/upgrade/system';
import type { FastifyInstance } from 'fastify';
import { loadUser, type SessionUser } from '../../core/access.ts';
import { runInside } from '../../core/inside.ts';
import type { Db, Sql } from '../../db.ts';
import { loadDef } from '../engine/defs.ts';
import { loadAccounts } from '../finance/books.ts';
import { loadWorld } from '../processes/world.ts';

export interface Measure {
  /** Точное число записей в каждой таблице. */
  tables: Record<string, number>;
  /** Строк в каждой базе, без корзины. */
  rows: Record<string, number>;
  /** Заявок в каждом состоянии. */
  requests: Record<string, number>;
  /** Остаток каждого счёта в минимальных единицах. */
  balances: Record<string, number>;
  /** Роли каждого работающего человека. */
  people: Record<string, string[]>;
  /** Права ролей: «роль|вид|объект» → само право текстом. */
  grants: Record<string, string>;
  /** Какие общие права и виды объектов знала эта версия: появившееся позже изменением прав не считается. */
  caps: string[];
  objects: string[];
  /** Замечания к работающей версии каждого процесса. */
  processes: Record<string, string[]>;
  /** Открытые заявки, которым некуда идти дальше: шага, на котором они стоят, нет. */
  lost: string[];
}

/** Здесь пропажа записей недопустима никогда. Остальные таблицы миграция может перестроить. */
const KEPT = ['users', 'roles', 'user_roles', 'teams', 'bases', 'fields', 'rows', 'files', 'processes', 'process_versions', 'requests', 'tasks', 'request_log', 'issued_rows', 'operations', 'accounts', 'accruals', 'payrolls', 'payroll_items', 'secrets', 'sealed_values', 'drafts', 'reports', 'sections'];

/** Ключи объекта по алфавиту: база возвращает их в своём порядке. */
const plain = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

/** От чьего имени идёт проверка. Временный пароль ей не мешает: экраны открывает сама программа, а не человек. */
export async function admin(db: Db): Promise<SessionUser | null> {
  const [u] = await db<{ id: string }[]>`select u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where r.is_admin and u.status = 'active' order by u.created_at limit 1`;
  const user = u && (await loadUser(db, u.id));
  return user ? { ...user, mustChangePassword: false } : null;
}

export async function measure(db: Db): Promise<Measure> {
  const names = (await db<{ name: string }[]>`select c.relname as name from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') order by 1`).map((t) => t.name);
  const tables: Record<string, number> = {};
  for (const name of names) tables[name] = (await db<{ n: number }[]>`select count(*) as n from ${db(name)}`)[0].n;
  const pairs = <T>(list: { k: string; v: T }[]) => Object.fromEntries(list.map((x) => [x.k, x.v]));
  const who = await admin(db);
  const processes: Measure['processes'] = {};
  for (const p of await db<{ id: string; def: ProcessDef }[]>`select p.id, v.def from processes p join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null order by p.id`)
    processes[p.id] = who ? checkDef(p.def, await loadWorld(db, who.access, p.id)).issues.filter((i) => !i.warn).map((i) => `${i.stepId}: ${i.text}`) : [];
  const [known] = await db<{ def: string }[]>`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'grants_object_check'`;
  const lost: string[] = [];
  for (const r of await db<{ id: string; no: number; process_id: string; version: number; steps: string[] }[]>`select id, no, process_id, version, array(select t ->> 'step' from jsonb_array_elements(coalesce(state -> 'tokens', '[]')) t) as steps
      from requests where status in ('active', 'error') order by id`) {
    const { steps } = await loadDef(db, r.process_id, r.version);
    if (!r.steps.every((s) => locate(steps, s))) lost.push(r.id);
  }
  return {
    tables, processes, lost,
    rows: pairs(await db<{ k: string; v: number }[]>`select base_id as k, count(*) as v from rows where deleted_at is null group by 1`),
    requests: pairs(await db<{ k: string; v: number }[]>`select status as k, count(*) as v from requests group by 1`),
    balances: Object.fromEntries((await loadAccounts(db)).map((a) => [a.id, a.balance])),
    people: pairs(await db<{ k: string; v: string[] }[]>`select u.id as k, array(select role_id::text from user_roles where user_id = u.id order by 1) as v from users u where u.status = 'active'`),
    grants: pairs((await db<{ role: string; object: string; id: string; rights: unknown }[]>`select g.role_id as role, g.object, g.object_id as id, g.rights from grants g`).map((g) => ({ k: `${g.role}|${g.object}|${g.id}`, v: plain(g.rights) }))),
    caps: Object.keys(CAPS), objects: [...(known?.def ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1]),
  };
}

const sameMap = (a: Record<string, unknown>, b: Record<string, unknown>): string[] => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => plain(a[k] ?? null) !== plain(b[k] ?? null));
const line = (id: string, ok: boolean, yes: Phrase, no: Phrase): CheckLine => ({ id, ok, text: ok ? yes : no });

/** Сверяет две записи. Свойства, которых не знала прежняя версия, не сравниваются. */
export function compare(before: Partial<Measure>, after: Measure): CheckLine[] {
  const out: CheckLine[] = [];
  const total = (x: Record<string, number>) => Object.values(x).reduce((n, v) => n + v, 0);
  if (before.rows) {
    const n = sameMap(before.rows, after.rows).length;
    out.push(line('rows', !n, phrase('Все строки на месте: {n}', { n: total(after.rows) }), phrase('Число строк изменилось в {n} {n|базе|базах|базах}: было {was}, стало {now}', { n, was: total(before.rows), now: total(after.rows) })));
  }
  if (before.requests) {
    const n = sameMap(before.requests, after.requests).length;
    out.push(line('requests', !n, phrase('Все заявки на месте и в прежнем состоянии: {n}', { n: total(after.requests) }), phrase('Заявок было {was}, стало {now}, или у части из них поменялось состояние', { was: total(before.requests), now: total(after.requests) })));
  }
  if (before.balances) {
    const n = sameMap(before.balances, after.balances).length;
    out.push(line('balances', !n, phrase('Остатки счетов не изменились'), phrase('Изменились остатки {n} {n|счёта|счетов|счетов}', { n })));
  }
  if (before.tables) {
    const lost = KEPT.filter((t) => before.tables![t] !== undefined && before.tables![t] !== after.tables[t]);
    out.push(line('tables', !lost.length, phrase('Операции, начисления, файлы и история на месте'), phrase('Поменялось число записей: {list}', { list: lost.map((t) => `${t} ${before.tables![t]} → ${after.tables[t] ?? 0}`).join(', ') })));
  }
  if (before.grants && before.people) {
    // Новая версия может принести новый вид прав. Прежние права при этом не меняются ни у кого.
    const known = (k: string) => {
      const [, object, id] = k.split('|');
      return object === 'cap' ? !before.caps || id === '*' || before.caps.includes(id) : !before.objects || before.objects.includes(object);
    };
    const n = sameMap(before.grants, after.grants).filter((k) => k in before.grants! || known(k)).length + sameMap(before.people, after.people).length;
    out.push(line('rights', !n, phrase('Права у всех прежние'), phrase('Права поменялись в {n} {n|месте|местах|местах}', { n })));
  }
  if (before.processes) {
    const worse = Object.keys(before.processes).filter((id) => !after.processes[id] || after.processes[id].length > before.processes![id].length);
    const [first] = worse.flatMap((id) => after.processes[id]?.filter((x) => !before.processes![id].includes(x)) ?? []);
    out.push(line('processes', !worse.length, phrase('Работающие процессы читаются и проходят проверку: {n}', { n: Object.keys(after.processes).length }), phrase('Не проходят проверку процессы: {n}. {why}', { n: worse.length, why: first ?? '' })));
  }
  const newLost = after.lost.filter((id) => !before.lost?.includes(id));
  out.push(line('moving', !newLost.length, phrase('Начатые заявки могут идти дальше'), phrase('Начатым заявкам некуда идти дальше: {n}', { n: newLost.length })));
  return out;
}

class Undo extends Error {}
/** Открывает каждую базу и последние начатые заявки теми же маршрутами, что и человек. Всё идёт в транзакции, которая потом отменяется. */
export async function tryScreens(app: FastifyInstance, sql: Sql): Promise<CheckLine[]> {
  const out: CheckLine[] = [];
  await sql.begin(async (tx) => {
    const user = await admin(tx);
    if (!user) return void out.push({ id: 'screens', ok: false, text: phrase('Нет ни одного работающего администратора, проверить экраны некому') });
    const open = async (method: 'GET' | 'POST', url: string, body?: object): Promise<string | null> => {
      const r = await runInside({ tx, userId: user.id, user }, () => app.inject({ method, url: `/api${url}`, headers: { 'x-crm': '1' }, ...(body ? { payload: body } : {}) }));
      return r.statusCode < 400 ? null : ((r.json() as { error?: { message?: string } }).error?.message ?? String(r.statusCode));
    };
    const bases = await tx<{ id: string; name: string }[]>`select id, name from bases where archived_at is null order by position`;
    const broken: string[] = [];
    let why = '';
    for (const b of bases) {
      const e = await open('POST', `/bases/${b.id}/query`, {});
      if (e) [why] = [why || e, broken.push(b.name)];
    }
    out.push(line('bases', !broken.length, phrase('Все базы открываются: {n}', { n: bases.length }), phrase('Не открываются базы: {list}. {why}', { list: broken.join(', '), why })));
    const requests = await tx<{ id: string; no: number }[]>`select id, no from requests where status in ('active', 'error') order by id desc limit 200`;
    const shut: number[] = [];
    why = '';
    for (const r of requests) {
      const e = await open('GET', `/requests/${r.id}`);
      if (e) [why] = [why || e, shut.push(r.no)];
    }
    out.push(line('opened', !shut.length, phrase('Начатые заявки открываются: {n}', { n: requests.length }), phrase('Не открываются заявки № {list}. {why}', { list: shut.slice(0, 10).join(', '), why })));
    throw new Undo();
  }).catch((e) => {
    if (!(e instanceof Undo)) throw e;
  });
  return out;
}
