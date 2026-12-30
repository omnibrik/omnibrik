// Наполняет пустую базу так, как она выглядит через два года работы большой компании: сотрудники, строки, заявки и журналы.
//   CRM_DB=crm_load CRM_DATA=<папка> node server/scripts/load/fill.ts [строк] [заявок] [сотрудников]
// Заявки сначала проходят настоящий движок, а потом размножаются в базе: так за минуту появляется пятьдесят тысяч.
import { buildApp } from '../../src/app.ts';
import { drain } from '../../src/core/events.ts';
import { connect, ensureLocalDatabase, migrate, type Fragment, type Sql } from '../../src/db.ts';
import { seed } from '../../src/seed/index.ts';
import { enter, needLoadBase, PEOPLE, type Visitor } from './people.ts';

const [ROWS, REQUESTS, USERS] = [100_000, 50_000, 300].map((usual, i) => Number(process.argv[2 + i] ?? usual));
needLoadBase();
await ensureLocalDatabase();
const sql = connect(undefined, 4);
const from = Date.now();
const say = (text: string) => console.log(`${((Date.now() - from) / 1000).toFixed(1)} с  ${text}`);

await migrate(sql);
await seed(sql, { password: 'нагрузка-2026' });
if ((await sql`select 1 from users where login = 'load1'`).length) throw new Error('База уже наполнена. Для нового замера возьмите другое имя в CRM_DB');
await sql`insert into settings (key, value) values ('currency', '"USD"') on conflict (key) do update set value = excluded.value`;

// ——— Люди ———

const share = Object.entries(PEOPLE);
let n = 0;
for (const [role, part] of share) {
  const size = Math.max(2, Math.round(USERS * part));
  await sql`with u as (insert into users (login, name, password_hash, must_change_password, team_id)
      select 'load' || (${n}::int + i), 'Сотрудник ' || (${n}::int + i), 'x', false, (select id from teams order by name offset i % 10 limit 1) from generate_series(1, ${size}::int) i returning id)
    insert into user_roles (user_id, role_id) select u.id, r.id from u, roles r where r.key = ${role}`;
  n += size;
}
await sql`update teams t set lead_id = (select u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id and r.key = 'lead' where u.team_id = t.id order by u.login limit 1)`;
say(`${n} сотрудников`);

// ——— Строки ———

const base = async (key: string) => (await sql<{ id: string }[]>`select id from bases where key = ${key}`)[0].id;
const [services, accounts, orders, goods, partners] = await Promise.all(['services', 'accounts', 'orders', 'goods', 'partners'].map(base));
const COUNTRY = sql`(array['de','gb','pl','tr'])[1 + i % 4]`;
const add = async (id: string, size: number, data: Fragment, role?: string) => {
  await sql`with p as (select array_agg(u.id) as ids, array_agg(u.team_id) as teams, count(*)::int as n from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where r.key = ${role ?? 'lead'})
    insert into rows (base_id, no, owner_id, team_id, created_at, updated_at, data)
    select ${id}, i, p.ids[1 + i % p.n], p.teams[1 + i % p.n], now() - make_interval(secs => (${size}::int - i) * 60000000::float8 / ${size}::int), now() - make_interval(secs => (${size}::int - i) * 60000000::float8 / ${size}::int), ${data} from generate_series(1, ${size}::int) i, p`;
  await sql`update bases set next_no = ${size + 1} where id = ${id}`;
};
const part = (x: number) => Math.round(ROWS * x);
await add(services, part(0.01), sql`jsonb_build_object('srv_name', 'Сервис ' || i, 'srv_status', case when i % 10 = 0 then 'testing' else 'ready' end, 'srv_country', ${COUNTRY}, 'srv_url', 'https://service' || i || '.example', 'srv_reward', 100 + i % 400, 'srv_currency', 'USD', 'srv_note', 'Проверить вход и оплату')`, 'tester');
await add(accounts, part(0.6), sql`jsonb_build_object('acc_name', 'Аккаунт ' || (i::bigint * 7919 % 1000003), 'acc_status', case when i % 12 = 0 then 'blocked' else 'active' end, 'acc_country', ${COUNTRY}, 'acc_quality', (array['high','mid','low'])[1 + i % 3], 'acc_login', 'user' || i || '@mail.example', 'acc_note', 'Создан вручную, проверен в неделю ' || i % 90)`);
await add(orders, part(0.32), sql`jsonb_build_object('ord_buyer', 'Покупатель ' || (i::bigint * 104729 % 1000003), 'ord_type', (array['key','sub','card'])[1 + i % 3], 'ord_amount', 500 + i * 37 % 90000, 'ord_currency', 'USD', 'ord_payment', (array['paid','paid','paid','waiting','failed'])[1 + i % 5], 'ord_contact', '+7701' || lpad(i::text, 7, '0'))`, 'sales');
await add(goods, part(0.05), sql`jsonb_build_object('good_name', 'Ключ ' || i, 'good_type', (array['key','sub','card'])[1 + i % 3], 'good_status', case when i % 3 = 0 then 'sold' else 'stock' end, 'good_price', 300 + i % 5000, 'good_currency', 'USD')`, 'sales');
await add(partners, part(0.02), sql`jsonb_build_object('pt_name', 'Контрагент ' || i, 'pt_status', 'active', 'pt_details', 'Счёт ' || i)`, 'finance');
await sql`insert into row_history (row_id, at, user_id, event, changes) select id, created_at, owner_id, 'import', data from rows`;
await sql`analyze rows`;
say(`${ROWS} строк`);

// ——— Заявки ———

// Дневной предел выдачи остановил бы нагрузку через минуту.
await sql`update process_versions set def = replace(def::text, '"perDay": 60', '"perDay": null')::jsonb`;
const app = await buildApp(sql);
await app.ready();
const who = async (role: string): Promise<Visitor> => (await enter(sql, role, 1))[0];
const [junior, tester] = [await who('junior'), await who('tester')];
const ask = async <T = any>(v: Visitor, method: 'GET' | 'POST', url: string, payload?: object): Promise<T> => {
  const r = await app.inject({ method, url: `/api${url}`, headers: { cookie: v.cookie, 'x-crm': '1' }, ...(payload ? { payload } : {}) });
  if (r.statusCode >= 400) throw new Error(`${method} ${url}: ${r.body}`);
  return r.json();
};
const proc = async (key: string) => (await sql<{ id: string }[]>`select id from processes where key = ${key}`)[0].id;
const [tasksId, assignId] = [await proc('service_tasks'), await proc('assignment')];
const [ready] = await sql<{ id: string }[]>`select id from rows where base_id = ${services} and data ->> 'srv_status' = 'ready' limit 1`;
const taskOf = async (requestId: string): Promise<string> => (await sql<{ id: string }[]>`select id from tasks where request_id = ${requestId} and status = 'open' order by created_at desc limit 1`)[0].id;
const issue = async () => (await ask(junior, 'POST', `/processes/${tasksId}/start`, { data: { jt_service: [ready.id] } })).requestId as string;
const assign = async () => (await ask(tester, 'POST', `/processes/${assignId}/start`, { data: { as_who: junior.id, as_what: 'Собрать список вопросов клиентов' } })).requestId as string;

const doneTask = await issue();
await ask(junior, 'POST', `/tasks/${await taskOf(doneTask)}/complete`, { data: { jt_result: 'Вход и оплата прошли' } });
await sql`update tasks set assignee_id = ${tester.id} where id = ${await taskOf(doneTask)}`;
await ask(tester, 'POST', `/tasks/${await taskOf(doneTask)}/complete`, { data: { jt_mark: 'ok' } });
const doneAssign = await assign();
await ask(junior, 'POST', `/tasks/${await taskOf(doneAssign)}/complete`, { data: { as_result: 'Список готов' } });
await ask(tester, 'POST', `/tasks/${await taskOf(doneAssign)}/decide`, { ok: true });
const [openTask, openAssign] = [await issue(), await assign()];
await drain(sql);
for (const id of [doneTask, doneAssign]) {
  const [r] = await sql<{ status: string }[]>`select status from requests where id = ${id}`;
  if (r.status !== 'done') throw new Error(`Образец заявки остановился: ${r.status}`);
}

/** Копирует образец заявки вместе с задачами, лентой и выдачей. Каждой копии достаётся свой сотрудник, день и свои строки. */
async function multiply(sql: Sql, sample: string, size: number, days: number): Promise<void> {
  await sql.begin(async (tx) => {
    const staff = (role: string) => tx`(select array_agg(u.id) as ids, array_agg(u.team_id) as teams, count(*)::int as n from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where r.key = ${role})`;
    await tx`create temp table made on commit drop as
      select i, uuidv7() as id, p.ids[1 + i % p.n] as who, q.ids[1 + i % q.n] as boss, p.teams[1 + i % p.n] as team, now() - make_interval(secs => (${size}::int - i) * ${days * 86_400}::float8 / ${size}::int) as at from generate_series(1, ${size}::int) i, ${staff('junior')} p, ${staff('tester')} q`;
    const copy = async (table: string, own: Record<string, Fragment>, where: Fragment) => {
      const cols = (await tx<{ name: string }[]>`select column_name as name from information_schema.columns where table_schema = 'public' and table_name = ${table} and is_identity = 'NO' and is_generated = 'NEVER' order by ordinal_position`).map((c) => c.name).filter((c) => c !== 'id' || 'id' in own);
      const list = cols.map((c, i) => tx`${i ? tx`, ` : tx``}${own[c] ?? tx`t.${tx(c)}`}`);
      await tx`insert into ${tx(table)} (${tx(cols)}) select ${list} from ${tx(table)} t cross join made m ${where}`;
    };
    const late = tx`m.at + interval '3 hours'`;
    const mine = (c: string) => tx`case t.${tx(c)} when ${junior.id} then m.who when ${tester.id} then m.boss else t.${tx(c)} end`;
    await copy('requests', { id: tx`m.id`, starter_id: mine('starter_id'), team_id: tx`m.team`, created_at: tx`m.at`, updated_at: late, finished_at: tx`case when t.finished_at is not null then ${late} end` }, tx`where t.id = ${sample}`);

    await copy('tasks', { id: tx`uuidv7()`, request_id: tx`m.id`, team_id: tx`m.team`, assignee_id: mine('assignee_id'), done_by: mine('done_by'), created_at: tx`m.at`, taken_at: tx`m.at`, done_at: tx`case when t.done_at is not null then ${late} end`, due_at: tx`case when t.status = 'open' then now() + make_interval(mins => 600 + m.i) else t.due_at end`, token: tx`null` }, tx`where t.request_id = ${sample}`);
    await copy('request_log', { request_id: tx`m.id`, at: tx`m.at`, user_id: mine('user_id') }, tx`where t.request_id = ${sample}`);
    await tx`create temp table free on commit drop as select id, (row_number() over (order by no) - 1)::int as i from rows r where base_id = ${accounts} and data ->> 'acc_status' = 'active' and not exists (select 1 from issued_rows x where x.row_id = r.id and x.status = 'active')`;
    await tx`analyze made`;
    await tx`analyze free`;
    const [{ n }] = await tx<{ n: number }[]>`select count(*) as n from free`;
    await tx`insert into issued_rows (row_id, base_id, process_id, request_id, step_id, user_id, team_id, scope_key, status, issued_at, return_at, closed_at)
      select f.id, t.base_id, t.process_id, m.id, t.step_id, m.who, m.team, t.scope_key || m.i, t.status, m.at, case when t.status = 'active' then now() + interval '1 day' end, case when t.status <> 'active' then ${late} end
      from (select *, row_number() over (order by id) as k from issued_rows where request_id = ${sample}) t cross join made m join free f on f.i = ((m.i * 5 + t.k) % ${n})::int where t.k <= 5`;
    await tx`insert into counted_requests (request_id) select id from made on conflict do nothing`;
  });
}
await multiply(sql, doneTask, Math.round(REQUESTS * 0.58), 700);
await multiply(sql, doneAssign, Math.round(REQUESTS * 0.4), 700);
await multiply(sql, openTask, Math.round(REQUESTS * 0.01), 1);
await multiply(sql, openAssign, Math.round(REQUESTS * 0.01), 2);
say(`${REQUESTS} заявок`);

// ——— Журналы за два года ———

const people = sql`(select array_agg(id) as ids, count(*)::int as n from users) p`;
const ago = (size: number) => sql`now() - make_interval(secs => (${size}::int - i) * ${730 * 86_400}::float8 / ${size}::int)`;
const [LOG, NOTES, EVENTS] = [REQUESTS * 8, REQUESTS * 6, REQUESTS * 10];
await sql`insert into audit_log (at, user_id, action, entity, entity_id, title, data) select ${ago(LOG)}, p.ids[1 + i % p.n], (array['login','change','create','export'])[1 + i % 4], (array['user','row','request','base'])[1 + i % 4], null, 'Запись ' || i, '{"before": 1, "after": 2}' from generate_series(1, ${LOG}::int) i, ${people}`;
await sql`insert into notifications (user_id, text, link, kind, created_at, read_at) select p.ids[1 + i % p.n], 'Новая задача № ' || i, '/tasks', 'tasks', ${ago(NOTES)}, case when i < ${NOTES * 0.99}::int then ${ago(NOTES)} end from generate_series(1, ${NOTES}::int) i, ${people}`;
await sql`insert into outbox (kind, payload, created_at, run_at, done_at) select (array['push','row','notified'])[1 + i % 3], jsonb_build_object('userIds', jsonb_build_array(p.ids[1 + i % p.n]), 'topic', 'tasks', 'no', i), ${ago(EVENTS)}, ${ago(EVENTS)}, ${ago(EVENTS)} from generate_series(1, ${EVENTS}::int) i, ${people}`;
say('журналы');
await sql`vacuum analyze`;
say('готово');
await app.close();
await sql.end();
