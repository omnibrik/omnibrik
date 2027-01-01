// Наполнение пустой копии. Работает внутри самой копии, до того как в ней запустятся очереди и расписания.
import type { FastifyInstance } from 'fastify';
import { isObj, type ConfigDoc, type Obj } from '@crm/shared/config/doc';
import type { FieldDef, RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { isBooked } from '@crm/shared/slots';
import { loadUser } from '../../core/access.ts';
import { getChannel } from '../../core/channels.ts';
import { AppError, bad } from '../../core/errors.ts';
import { refreshLang } from '../../core/lang.ts';
import { refreshMoney } from '../../core/rates.ts';
import { touchedBase } from '../../core/rollup.ts';
import { createRow, loadFields, updateRow, withFormulas } from '../../core/rows.ts';
import { sealSecret } from '../../core/security.ts';
import { rebuildSlots } from '../../core/slots.ts';
import type { Db, Sql } from '../../db.ts';
import { keepPeople } from '../config/def-map.ts';
import { applyConfig, openNames, planConfig, readDocs, type Docs } from '../config/engine.ts';
import { loadWorkdays, nextDate } from '../engine/time.ts';
import { fillModules } from '../plugins/copy.ts';
import { Faker, sampleOf } from './mask.ts';
import type { Pack } from './pack.ts';

/** Заглушка вместо каждого настоящего ключа и пароля: шаги, которым он нужен, проходят, а наружу всё равно ничего не уходит. */
const STUB = 'sandbox';

/** Новые объекты получают номера, которые у них в рабочей системе. */
async function keepIds(sql: Sql, ids: Pack['ids']): Promise<() => Promise<void>> {
  await sql`create table if not exists copy.ids (tab text not null, name text not null, id uuid not null, used boolean not null default false)`;
  await sql`create index if not exists ids_name on copy.ids (tab, name)`;
  await sql`insert into copy.ids (tab, name, id) select * from unnest(${ids.map((x) => x.tab)}::text[], ${ids.map((x) => x.name)}::text[], ${ids.map((x) => x.id)}::uuid[])`;
  await sql.unsafe(`create or replace function copy.take_id() returns trigger language plpgsql as $$
    declare mine uuid;
    begin
      update copy.ids set used = true where ctid = (select ctid from copy.ids where tab = tg_table_name and name = new.name and not used limit 1) returning id into mine;
      new.id := coalesce(mine, new.id);
      return new;
    end $$`);
  const tabs = (await sql<{ tab: string }[]>`select table_name as tab from information_schema.columns where table_schema = 'public' and table_name = any(${[...new Set(ids.map((x) => x.tab))]}) and (column_name = 'name' or (column_name = 'id' and data_type = 'uuid')) group by table_name having count(*) = 2`).map((x) => x.tab);
  for (const tab of tabs) await sql`create trigger copy_id before insert on ${sql(tab)} for each row execute function copy.take_id()`;
  return async () => {
    for (const tab of tabs) await sql`drop trigger copy_id on ${sql(tab)}`;
  };
}
/** То, что есть в любой новой системе: главная роль и своя компания. */
async function adoptIds(sql: Sql, ids: Pack['ids']): Promise<void> {
  const own = (tab: string, key: string) => ids.find((x) => x.tab === tab && x.key === key)?.id;
  const [admin, company] = [own('roles', 'admin'), own('companies', 'main')];
  await sql.begin(async (tx) => {
    if (admin) {
      const people = await tx<{ user_id: string }[]>`delete from user_roles where role_id = (select id from roles where key = 'admin') returning user_id`;
      await tx`update roles set id = ${admin} where key = 'admin'`;
      await tx`insert into user_roles (user_id, role_id) select unnest(${people.map((p) => p.user_id)}::uuid[]), ${admin}`;
    }
    if (company) await tx`update companies set id = ${company} where key = 'main'`;
  });
}

async function apply(app: FastifyInstance, adminId: string, doc: ConfigDoc, publish: boolean): Promise<{ path?: string; text: string }[]> {
  const user = (await loadUser(app.sql, adminId))!;
  const { plan } = await planConfig(app, user, doc, { publish });
  if (plan.problems.length) throw bad(tr('Настройка не перенеслась в копию. {list}', { list: plan.problems.slice(0, 5).map((p) => p.text).join('. ') }));
  if (plan.changes.length) await applyConfig(app, user, doc, { publish, stamp: plan.stamp, source: 'file', label: tr('Создание копии') });
  return plan.warnings.filter((w) => w.kind === 'note' && /^(processes|bases)\./.test(w.path ?? ''));
}

async function addPeople(sql: Sql, p: Pack): Promise<void> {
  await sql`insert into users ${sql(p.people.map((x) => ({ id: x.id, login: x.login, name: x.name, kind: x.kind, status: x.status, password_hash: STUB, must_change_password: false })))}`;
}
/** Роли, команды, руководители и всё, что в документ настройки не входит. */
async function connect(sql: Sql, p: Pack): Promise<void> {
  const keys = new Map((await sql<{ scope: string; key: string; object_id: string }[]>`select scope, key, object_id from config_keys`).map((k) => [`${k.scope}.${k.key}`, k.object_id]));
  const id = (scope: string, key: string | null) => (key ? (keys.get(`${scope}.${key}`) ?? null) : null);
  await sql.begin(async (tx) => {
    for (const x of p.people) {
      if (id('teams', x.team)) await tx`update users set team_id = ${id('teams', x.team)} where id = ${x.id}`;
      const roles = x.roles.map((r) => id('roles', r)).filter((r) => r !== null);
      if (roles.length) await tx`insert into user_roles (user_id, role_id) select ${x.id}, unnest(${roles}::uuid[]) on conflict do nothing`;
    }
    // Сообщение в Телеграм должно попасть в «Что было бы отправлено», поэтому получатель у него есть, а чат придуман.
    for (const [i, x] of p.people.entries()) if (id('telegramBots', x.telegram?.bot ?? null)) await tx`insert into telegram_people (user_id, tg_id, bot_id, name, kinds) values (${x.id}, ${i + 1}, ${id('telegramBots', x.telegram!.bot)}, ${x.name}, ${x.telegram!.kinds})`;
    for (const l of p.leads) await tx`update teams set lead_id = ${l.user} where id = ${id('teams', l.team)}`;
    for (const o of p.owners) await tx`update processes set owner_ids = ${o.users} where id = ${id('processes', o.process)}`;
    // Роль, на которой никого нет, тоже нужно чем-то проверить.
    const empty = await tx<{ id: string; name: string }[]>`select r.id, r.name from roles r where not exists (select 1 from user_roles ur join users u on u.id = ur.user_id and u.status = 'active' where ur.role_id = r.id) order by r.position`;
    for (const [i, r] of empty.entries()) {
      const [u] = await tx<{ id: string }[]>`insert into users (login, name, password_hash, must_change_password, team_id) values (${`demo${i + 1}`}, ${`${r.name} 1`}, ${STUB}, false, (select id from teams where archived_at is null and parent_id is not distinct from null order by created_at limit 1)) returning id`;
      await tx`insert into user_roles (user_id, role_id) values (${u.id}, ${r.id})`;
    }
    await tx`update mailboxes set secret = ${sealSecret(STUB)}, status = 'ok', error = null`;
    for (const a of await tx<{ id: string; channel: string }[]>`select id, channel from channel_accounts where archived_at is null`) {
      const keys = (getChannel(a.channel)?.connect?.fields ?? []).filter((f) => f.secret).map((f) => [f.id, STUB]);
      await tx`update channel_accounts set status = 'ok', error = null, secret = ${keys.length ? sealSecret(JSON.stringify(Object.fromEntries(keys))) : null} where id = ${a.id}`;
    }
    await tx`update connections set status = 'ok', error = null, secret = case when auth = 'key' then ${sealSecret(STUB)}::bytea else secret end where archived_at is null`;
    for (const { connection, ...t } of p.tools) {
      const service = id('connections', String(connection));
      if (!service) continue;
      await tx`delete from connection_tools where connection_id = ${service} and name = ${String(t.name)}`;
      await tx`insert into connection_tools ${tx({ ...t, connection_id: service, agreed: t.agreed ? tx.json(t.agreed as never) : null } as unknown as Record<string, never>)}`;
    }
    for (const x of p.permits) {
      const [target, process] = [x.target === 'ai' ? 'ai' : id('connections', x.target.slice('connections.'.length)), id('processes', x.process)];
      if (target && process) await tx`insert into give_permits (process_id, target, ref) values (${process}, ${target}, ${x.ref}) on conflict do nothing`;
    }
    for (const r of p.rates) {
      if (id('rateSets', r.set)) await tx`insert into rates (set_id, code, rate, at, source, checked_at) select ${id('rateSets', r.set)}, ${r.code}, ${r.rate}::numeric, ${r.at}, ${r.source}, now() where exists (select 1 from currencies where code = ${r.code}) on conflict do nothing`;
    }
  });
  await refreshMoney(sql);
}

/** Настоящие строки уже без имён. Номера и даты прежние. */
async function putRows(sql: Sql, rows: Pack['rows']): Promise<void> {
  for (const { base, list } of rows) {
    const [b] = await sql<{ id: string }[]>`select object_id::uuid as id from config_keys where scope = 'bases' and key = ${base}`;
    if (!b || !list.length) continue;
    const fields = await loadFields(sql, b.id);
    const ids = new Map((await sql<{ key: string; id: string }[]>`select key, object_id as id from config_keys where scope = ${`bases/${b.id}/fields`}`).map((x) => [x.key, x.id]));
    const own = (data: RowData): RowData => withFormulas(fields, Object.fromEntries(Object.entries(data).flatMap(([key, v]) => (ids.has(key) ? [[ids.get(key)!, v]] : []))));
    await sql.begin(async (tx) => {
      for (let i = 0; i < list.length; i += 500) {
        const part = list.slice(i, i + 500);
        await tx`insert into rows (id, base_id, no, data, owner_id, team_id, created_by, created_at, updated_at)
          select x.id, ${b.id}, x.no, x.data::jsonb, x.owner, (select id from teams t where t.id = x.team), x.author, x.at, x.at
          from unnest(${part.map((r) => r.id)}::uuid[], ${part.map((r) => r.no)}::bigint[], ${part.map((r) => JSON.stringify(own(r.data)))}::text[], ${part.map((r) => r.owner)}::uuid[], ${part.map((r) => r.team)}::uuid[], ${part.map((r) => r.author)}::uuid[], ${part.map((r) => r.at)}::timestamptz[]) x(id, no, data, owner, team, author, at)`;
      }
      await tx`update bases set next_no = greatest(next_no, (select max(no) + 1 from rows where base_id = ${b.id})) where id = ${b.id}`;
    });
  }
  for (const { base } of rows) for (const b of await sql<{ id: string }[]>`select object_id::uuid as id from config_keys where scope = 'bases' and key = ${base}`) {
    await touchedBase(sql, b.id);
    // Строки легли в базу мимо обычной записи, поэтому занятое время в копии считается отдельно.
    for (const f of (await loadFields(sql, b.id)).filter(isBooked)) await sql.begin((tx) => rebuildSlots(tx, b.id, f.id));
  }
}

/** Вымышленные строки. Идут обычным путём записи, поэтому в них всё, что положено: номера, формулы, проверка повторов. */
async function makeRows(sql: Sql, count: number, adminId: string): Promise<string[]> {
  const bases = await sql<{ id: string; key: string | null; name: string }[]>`select id, key, name from bases where archived_at is null order by position, name`;
  const people = await sql<{ id: string; name: string; team_id: string | null }[]>`select u.id, u.name, u.team_id from users u where u.status = 'active' and u.kind = 'person' and u.id <> ${adminId} order by u.created_at, u.login`;
  const teams = (await sql<{ id: string }[]>`select id from teams where archived_at is null order by created_at`).map((t) => t.id);
  const faker = new Faker();
  const { timezone } = await loadWorkdays(sql);
  const made = new Map<string, string[]>();
  const failed: string[] = [];
  /** Связи по кругу: вторая база появляется позже первой. */
  const late: { id: string; field: FieldDef; n: number }[] = [];
  const all = new Map<string, FieldDef[]>();
  for (const b of bases) all.set(b.id, await loadFields(sql, b.id));
  // Сначала базы, на которые ссылаются остальные.
  const order: { id: string; key: string | null; name: string }[] = [];
  const visit = (b: (typeof order)[number], path: string[]) => {
    if (order.includes(b) || path.includes(b.id)) return;
    for (const f of all.get(b.id)!) if (f.type === 'link') for (const to of bases) if (to.id === f.linkBaseId) visit(to, [...path, b.id]);
    order.push(b);
  };
  for (const b of bases) visit(b, []);
  for (const b of order) {
    const fields = all.get(b.id)!;
    const staff = b.key === 'staff';
    for (let n = 0; n < (staff ? people.length : count); n++) {
      const person = people.length ? people[n % people.length] : null;
      const data: RowData = {};
      const waits: FieldDef[] = [];
      for (const f of fields.toSorted((x, y) => Number(y.type === 'currency') - Number(x.type === 'currency'))) {
        if (f.type === 'user') data[f.id] = person?.id ?? null;
        else if (f.type === 'team') data[f.id] = (staff ? person?.team_id : teams[n % (teams.length || 1)]) ?? null;
        else if (f.type === 'link') {
          const to = made.get(f.linkBaseId ?? '');
          if (to?.length) data[f.id] = [to[(n * 3) % to.length]];
          else waits.push(f);
        } else if (f.pick) data[f.id] = null;
        else if (f.onlyYes) data[f.id] = true;
        else data[f.id] = staff && f.type === 'text' && f.required ? (person?.name ?? null) : sampleOf(f, n, data, faker, timezone);
      }
      // Бронь заканчивается после начала, а не когда попало.
      for (const f of fields) if (f.stay && typeof data[f.id] === 'string') data[f.stay.until] = nextDate(data[f.id] as string, 1 + (n % 3));
      try {
        // moved: вымышленным строкам неоткуда знать, кого и какие строки можно выбрать, и начальные значения им не нужны.
        const row = await sql.begin((tx) => createRow(tx, b.id, data, { userId: adminId, silent: true, batch: true, moved: true }, { ownerId: person?.id ?? null, teamId: person?.team_id ?? null }));
        made.set(b.id, [...(made.get(b.id) ?? []), row.id]);
        late.push(...waits.map((field) => ({ id: row.id, field, n })));
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        if (!failed.some((x) => x.startsWith(`«${b.name}»`))) failed.push(tr('«{name}»: {list}', { name: b.name, list: [e.message, ...Object.values(e.fields ?? {}).filter((x) => !e.message.includes(x))].join(', ') }));
      }
    }
  }
  for (const x of late) {
    const to = made.get(x.field.linkBaseId ?? '');
    if (to?.length) await sql.begin((tx) => updateRow(tx, x.id, { [x.field.id]: [to[(x.n * 3) % to.length]] }, { userId: adminId, silent: true, batch: true, moved: true })).catch((e) => { if (!(e instanceof AppError)) throw e; });
  }
  return failed.length ? [tr('Часть вымышленных строк не подошла под правила баз. {list}', { list: failed.join('. ') })] : [];
}

/** Процесс, который в копии остался черновиком, в кабинет не попадает: из-за него не создалась бы вся копия. */
function livePortal(portal: Obj, works: Set<string>): Obj {
  const alive = (at: unknown) => works.has(String(at).split('.')[1]);
  const site = isObj(portal.site) ? portal.site : null;
  return {
    ...portal,
    ...(Array.isArray(portal.processes) ? { processes: portal.processes.filter((x) => isObj(x) && alive(x.process)) } : {}),
    ...(site ? { site: { ...site, ...(Array.isArray(site.forms) ? { forms: site.forms.filter(alive) } : {}) } } : {}),
  };
}

export async function fill(app: FastifyInstance, p: Pack): Promise<{ doc: Docs; notes: string[] }> {
  const { sql } = app;
  const [admin] = await sql<{ id: string }[]>`update users set must_change_password = false, name = ${tr('Администратор копии')} where login = 'admin' returning id`;
  const notes = [...p.notes];
  await adoptIds(sql, p.ids);
  const free = await keepIds(sql, p.ids);
  if (p.people.length) await addPeople(sql, p);
  if (p.secrets.length) await sql`insert into secrets ${sql(p.secrets.map((name) => ({ name, value: sealSecret(STUB) })))}`;

  const drafts = isObj(p.doc.parts.processes) ? (p.doc.parts.processes as Record<string, Obj>) : {};
  const first = Object.fromEntries(Object.entries(drafts).map(([k, x]) => [k, p.working[k] ? { ...x, def: p.working[k], published: true } : x]));
  // Кабинет клиента принимает только опубликованные процессы, поэтому ждёт публикации.
  const { portal, ...parts } = p.doc.parts;
  const found = await apply(app, admin.id, { ...p.doc, parts: { ...parts, ...(p.doc.parts.processes ? { processes: first } : {}) } }, false);
  await connect(sql, p);
  await fillModules(sql, p.modules, STUB);
  // Публикация проверяет, есть ли люди, ключи и инструменты, поэтому идёт отдельно и после них.
  const live = Object.keys(first).filter((k) => first[k].published);
  if (live.length) found.push(...(await apply(app, admin.id, { version: p.doc.version, parts: { processes: Object.fromEntries(live.map((k) => [k, { published: true }])), ...(p.doc.parts.promotionRules ? { promotionRules: p.doc.parts.promotionRules } : {}) } }, true)));
  const ahead = Object.keys(p.working).filter((k) => drafts[k]);
  if (ahead.length) await apply(app, admin.id, { version: p.doc.version, parts: { processes: Object.fromEntries(ahead.map((k) => [k, { def: drafts[k].def, published: false }])) } }, false);
  await free();
  // «Останется черновиком» на первом проходе верно для всех: важно то, что не опубликовалось и на втором.
  const works = new Set((await sql<{ key: string }[]>`select k.key from config_keys k join processes x on x.id::text = k.object_id::text where k.scope = 'processes' and x.published is not null`).map((x) => x.key));
  if (isObj(portal)) await apply(app, admin.id, { version: p.doc.version, parts: { portal: livePortal(portal, works) } }, false);
  notes.push(...new Set(found.filter((w) => !(w.path?.startsWith('processes.') && works.has(w.path.split('.')[1]) && /черновик/.test(w.text))).map((w) => w.text)));

  if (p.rows.length) await putRows(sql, p.rows);
  if (p.examples) notes.push(...(await makeRows(sql, p.examples, admin.id)));
  await sql.begin(async (tx: Db) => {
    // Следы самого наполнения: в копии должно быть видно только то, что сделали в ней люди.
    await tx`delete from config_history`;
    await tx`delete from audit_log`;
    await tx`delete from notifications`;
    await tx`delete from webhook_deliveries`;
    await tx`delete from webhook_events`;
    await tx`delete from outside_log`;
    // Перенесённые процессы людям знакомы: точка «новый» в меню остаётся тому, что сделают уже в копии.
    await tx`insert into process_visits (user_id, process_id, weight) select u.id, p.id, 0 from users u cross join processes p where p.published is not null on conflict do nothing`;
    await tx`insert into settings (key, value) values ('setup', ${tx.json({ fresh: false, done: [], skipped: [] })}) on conflict (key) do update set value = excluded.value`;
    await tx`insert into settings (key, value) values ('sandbox', ${tx.json({ filled: true, answers: 'example' })}) on conflict (key) do update set value = excluded.value`;
  });
  await refreshLang(sql);
  const doc = (await sql.begin((tx) => keepPeople(async () => readDocs(tx, await openNames(tx))))) as Docs;
  return { doc, notes };
}
