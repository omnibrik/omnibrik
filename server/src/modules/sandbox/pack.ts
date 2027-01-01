// Что рабочая система отдаёт копии. Всё читается одним снимком и выходит отсюда уже без настоящих людей: сама копия рабочую базу не видит.
import { HIDDEN, type ConfigDoc } from '@crm/shared/config/doc';
import type { FieldDef, RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { ProcessDef } from '@crm/shared/process';
import type { CommissionDef } from '@crm/shared/motivation';
import type { ReportConfig } from '@crm/shared/report';
import { baseGrant, isAdmin } from '@crm/shared/rights';
import { blocksOf } from '@crm/shared/section';
import type { CopyBase, CopyOptions } from '@crm/shared/sandbox';
import { loadUser, type SessionUser } from '../../core/access.ts';
import { AppError } from '../../core/errors.ts';
import { loadFields } from '../../core/rows.ts';
import type { Db, Sql } from '../../db.ts';
import { keepPeople, mapDef } from '../config/def-map.ts';
import { openNames, readDocs, type Docs } from '../config/engine.ts';
import type { Names } from '../config/names.ts';
import { defWorld } from '../config/parts/processes.ts';
import { configParts } from '../config/registry.ts';
import { loadGrades, loadOptions, tidy, troubles } from '../motivation/rules.ts';
import { packModules, type PackedModule } from '../plugins/copy.ts';
import { checkBlocks } from '../views/blocks.ts';
import { checkReport } from '../views/reports.ts';
import { Faker, learnNames, maskRow } from './mask.ts';

export interface PackedRow {
  id: string;
  no: number;
  data: RowData;
  owner: string | null;
  team: string | null;
  author: string | null;
  at: string;
}
export interface Pack {
  doc: ConfigDoc;
  /** Работающие версии процессов, у которых черновик уже другой: сначала публикуются они. */
  working: Record<string, ProcessDef>;
  /** Номера объектов: в копии они те же, поэтому адреса страниц и строки баз подходят обеим системам. */
  ids: { tab: string; name: string; id: string; key: string }[];
  /** telegram: какой бот пишет этому сотруднику и о чём. Самого Телеграма в копии нет: номер в нём придуманный. */
  people: { id: string; name: string; login: string; kind: string; status: string; team: string | null; roles: string[]; telegram: { bot: string; kinds: string[] } | null }[];
  leads: { team: string; user: string }[];
  owners: { process: string; users: string[] }[];
  secrets: string[];
  modules: PackedModule[];
  tools: Record<string, unknown>[];
  permits: { process: string; target: string; ref: string }[];
  rates: { set: string; code: string; rate: string; at: string; source: string | null }[];
  /** base: ключ базы. */
  rows: { base: string; list: PackedRow[] }[];
  /** Сколько вымышленных строк сделать в каждой базе. */
  examples: number;
  notes: string[];
}

/** Базы, из которых этот человек вправе взять настоящие строки: он и так может выгрузить их файлом. */
const mayCopy = (u: SessionUser, baseId: string): boolean => {
  const g = baseGrant(u.access, baseId);
  return g.view === 'all' && g.export && !g.hidden.length;
};
export async function choices(db: Db, u: SessionUser): Promise<CopyBase[]> {
  const list = await db<{ id: string; name: string; icon: string; n: number }[]>`select b.id, b.name, b.icon, (select count(*) from rows r where r.base_id = b.id and r.deleted_at is null) as n from bases b where b.archived_at is null order by b.position, b.name`;
  const out: CopyBase[] = [];
  for (const b of list) {
    if (!mayCopy(u, b.id)) continue;
    out.push({ id: b.id, name: b.name, icon: b.icon, rows: b.n, texts: (await loadFields(db, b.id)).filter((f) => (f.type === 'text' || f.type === 'long') && !f.pick && !f.personal).map((f) => ({ id: f.id, name: f.name })) });
  }
  return out;
}

/** Имена заменяются ролью и номером: «Руководитель 2». По ним видно, под кем проверять. */
async function packPeople(db: Db, names: { key: (scope: string, id: string) => string | null }): Promise<Pick<Pack, 'people' | 'leads'>> {
  const list = await db<{ id: string; kind: string; status: string; team_id: string | null; bot: string | null; about: string[] | null; roles: string[]; title: string | null }[]>`select u.id, u.kind, u.status, u.team_id, tg.bot_id as bot, tg.kinds as about, array(select ur.role_id from user_roles ur where ur.user_id = u.id) as roles,
      (select r.name from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id order by r.position, r.name limit 1) as title from users u left join telegram_people tg on tg.user_id = u.id and tg.stopped_at is null order by u.created_at, u.id`;
  const counts = new Map<string, number>();
  const people = list.map((u, i) => {
    const title = u.kind === 'agent' ? tr('Агент') : u.status !== 'active' ? tr('Бывший сотрудник') : (u.title ?? tr('Сотрудник'));
    const n = (counts.get(title) ?? 0) + 1;
    const bot = u.bot && names.key('telegramBots', u.bot);
    counts.set(title, n);
    return { id: u.id, name: `${title} ${n}`, login: `copy${i + 1}`, kind: u.kind, status: u.status, team: u.team_id && names.key('teams', u.team_id), roles: u.roles.map((r) => names.key('roles', r)).filter((r) => r !== null), telegram: bot ? { bot, kinds: u.about ?? [] } : null };
  });
  const leads = (await db<{ id: string; lead_id: string }[]>`select id, lead_id from teams where lead_id is not null and archived_at is null`).flatMap((t) => (names.key('teams', t.id) ? [{ team: names.key('teams', t.id)!, user: t.lead_id }] : []));
  return { people, leads };
}

async function packRows(db: Db, u: SessionUser, o: CopyOptions, people: Set<string>, keyOf: (scope: string, id: string) => string | null, notes: string[]): Promise<Pack['rows']> {
  const all = await db<{ id: string; name: string; title_field: string | null }[]>`select id, name, title_field from bases where archived_at is null order by position, name`;
  const bases: { id: string; name: string; titleField: string | null; fields: FieldDef[] }[] = [];
  for (const b of all) bases.push({ id: b.id, name: b.name, titleField: b.title_field, fields: await loadFields(db, b.id) });
  const wanted = bases.filter((b) => (!o.bases || o.bases.includes(b.id)) && mayCopy(u, b.id));
  const faker = new Faker();
  await learnNames(db, faker, bases);
  const open = new Set(o.open ?? []);
  const teams = new Set((await db<{ id: string }[]>`select id from teams where archived_at is null`).map((t) => t.id));

  const taken = new Map<string, Map<string, PackedRow & { fields: FieldDef[] }>>();
  const keep = (b: (typeof bases)[number], list: any[]): string[][] => list.map((r) => {
    const mine = taken.get(b.id) ?? new Map();
    taken.set(b.id, mine);
    if (mine.has(r.id)) return [];
    const data = maskRow(b.fields, r.data, { faker, open, people, teams: (id) => (teams.has(id) ? id : null), picks: (_kind, id) => id });
    mine.set(r.id, { id: r.id, no: r.no, data, owner: r.owner_id && people.has(r.owner_id) ? r.owner_id : null, team: r.team_id && teams.has(r.team_id) ? r.team_id : null, author: r.created_by && people.has(r.created_by) ? r.created_by : null, at: r.created_at.toISOString(), fields: b.fields });
    return b.fields.filter((f) => f.type === 'link').flatMap((f) => (Array.isArray(data[f.id]) ? (data[f.id] as string[]) : []));
  });
  let linked: string[] = [];
  for (const b of wanted) linked.push(...keep(b, await db`select id, no, data, owner_id, team_id, created_by, created_at from rows where base_id = ${b.id} and deleted_at is null order by created_at desc, id limit ${o.limit}`).flat());
  // Строки, на которые ссылаются взятые. Дальше трёх связей не идём: иначе за одной сделкой пришла бы вся база.
  for (let i = 0; i < 3 && linked.length; i++) {
    const more = await db`select id, base_id, no, data, owner_id, team_id, created_by, created_at from rows where id = any(${[...new Set(linked)].slice(0, 5000)}::uuid[]) and deleted_at is null`;
    linked = [];
    for (const b of wanted) linked.push(...keep(b, more.filter((r) => r.base_id === b.id)).flat());
  }
  const known = new Set([...taken.values()].flatMap((m) => [...m.keys()]));
  const skipped = bases.filter((b) => !wanted.includes(b) && (!o.bases || o.bases.includes(b.id)));
  if (skipped.length) notes.push(tr('Строки не взяты, потому что вы не можете выгрузить эти базы целиком: {list}', { list: skipped.map((b) => b.name).join(', ') }));
  return [...taken].map(([base, rows]) => ({
    base: keyOf('bases', base)!,
    // Поля, как и в документе настройки, названы ключами: номера полей у каждой системы свои.
    list: [...rows.values()].map(({ fields, ...r }) => ({ ...r, data: Object.fromEntries(Object.entries(r.data).map(([k, v]) => [keyOf(`bases/${base}/fields`, k) ?? k, fields.find((f) => f.id === k)?.type === 'link' && Array.isArray(v) ? v.filter((id) => known.has(String(id))) : v])) })),
  }));
}

/**
 * Документ для копии: без отчётов, блоков и правил комиссий, которые перестали работать, потому что их поле удалили или процесс убрали в архив.
 * В рабочей системе они лежат как есть, а пустая копия такое не примет и не создалась бы вовсе. Что не вошло, говорят заметки.
 */
async function withoutBroken(tx: Db, u: SessionUser, names: Names, live: Docs, notes: string[]): Promise<Docs> {
  // Копию наполняет администратор, поэтому и проверка его глазами: того, что закрыто создателю копии, сломанным не считаем.
  const [boss] = isAdmin(u.access) ? [] : await tx<{ id: string }[]>`select u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id and r.key = 'admin' where u.status = 'active' limit 1`;
  const admin = (boss && (await loadUser(tx, boss.id))) || u;
  const wrong = (check: Promise<void>): Promise<string | null> => check.then(() => null, (e) => { if (e instanceof AppError) return tr(e.message); throw e; });
  let gone = false;
  for (const r of await tx<{ id: string; name: string; config: ReportConfig }[]>`select id, name, config from reports where archived_at is null order by created_at`) {
    const key = names.key('reports', r.id)!;
    const why = live.reports?.[key] === undefined ? tr('То, по чему он построен, в архиве или удалено') : await wrong(checkReport(tx, admin, r.config));
    if (!why) continue;
    notes.push(tr('Отчёт «{name}» не вошёл в копию: он не работает и сейчас. {why}', { name: r.name, why }));
    // Дальше он для документа всё равно что в архиве: ссылок на него в правах, разделах и меню тоже не будет.
    names.byKey('reports', key)!.archived = gone = true;
  }
  const doc: Docs = { ...(gone ? await readDocs(tx, names) : live) };
  const sections = { ...doc.sections } as Record<string, { blocks: { id: string }[] }>;
  for (const s of await tx<{ id: string; name: string; layout: unknown }[]>`select id, name, layout from sections where archived_at is null order by position, name`) {
    const key = names.key('sections', s.id)!;
    for (const [i, b] of blocksOf(s.layout).entries()) {
      const why = await wrong(checkBlocks(tx, admin, [{ ...b, title: b.title || String(i + 1) }]));
      if (!why || !sections[key]) continue;
      notes.push(tr('Раздел «{name}» вошёл в копию без одного блока: он не работает и сейчас. {why}', { name: s.name, why }));
      sections[key] = { ...sections[key], blocks: sections[key].blocks.filter((x) => x.id !== b.id) };
    }
  }
  doc.sections = sections;
  const rules = await tx<{ id: string; name: string; active: boolean; def: CommissionDef }[]>`select r.id, r.name, r.active, v.def from commission_rules r join commission_rule_versions v on v.rule_id = r.id and v.version = r.version where r.archived_at is null order by r.position`;
  if (!rules.length) return doc;
  const [options, grades] = await Promise.all([loadOptions(tx, true), loadGrades(tx)]);
  const paid = { ...doc.commissionRules };
  for (const r of rules) {
    // Остальные процессы правила работают: копия получит его только с ними.
    const def = tidy({ ...r.def, processes: r.def.processes.filter((x) => options.processes.some((p) => p.id === x)), kinds: r.def.kinds.filter((x) => options.kinds.some((k) => k.id === x)) }, grades);
    const why = Object.values(troubles(def, options, grades, r.active))[0];
    if (!why) continue;
    notes.push(tr('Правило комиссий «{name}» не вошло в копию: оно не работает и сейчас. {why}', { name: r.name, why }));
    delete paid[names.key('commissionRules', r.id)!];
  }
  return { ...doc, commissionRules: paid };
}

/** Таблицы, куда всё время пишет обычная работа. */
const BUSY: Record<string, string> = { bases: 'bases', mailboxes: 'mailboxes', channels: 'channel_accounts' };
/** Всё одним снимком: пока копия создаётся, люди продолжают работать. */
export async function pack(sql: Sql, u: SessionUser, o: CopyOptions): Promise<{ pack: Pack; live: Docs }> {
  return (await sql.begin('isolation level repeatable read', async (tx) => keepPeople(async () => {
    const names = await openNames(tx);
    const live = await readDocs(tx, names);
    const { people, leads } = await packPeople(tx, names);
    const known = new Set(people.map((p) => p.id));
    const notes: string[] = [];
    const doc = await withoutBroken(tx, u, names, live, notes);

    // Названия, которые повторяются, по имени не различить: у таких объектов в копии будут свои номера.
    const ids: Pack['ids'] = [];
    for (const p of configParts()) {
      if (p.single) continue;
      const list = names.live(p.key);
      // Таблиц из BUSY раздел не называет, но номера баз, ящиков и подключений нужны.
      for (const tab of new Set([...(p.tables ?? []), ...(p.key in BUSY ? [BUSY[p.key]] : [])])) for (const x of list) if (list.filter((y) => y.name === x.name).length === 1) ids.push({ tab, name: x.name, id: x.id, key: x.key });
    }
    const world = await defWorld(tx, names, 'doc', (id) => id);
    const working: Pack['working'] = {};
    for (const p of await tx<{ id: string; def: ProcessDef }[]>`select p.id, v.def from processes p join process_versions v on v.process_id = p.id and v.version = p.published where p.archived_at is null and v.def <> p.draft`) working[names.key('processes', p.id)!] = mapDef(p.def, world);
    const key = (scope: string, id: string) => names.key(scope, id);
    const at = <T extends object, K extends string>(k: K, v: string | null, x: T): (T & Record<K, string>)[] => (v ? [{ ...x, [k]: v } as T & Record<K, string>] : []);
    return {
      live,
      pack: {
        doc: { version: 1, parts: doc }, working, ids, people, leads, notes,
        owners: (await tx<{ id: string; owner_ids: string[] }[]>`select id, owner_ids from processes where archived_at is null and owner_ids is not null`).flatMap((p) => at('process', key('processes', p.id), { users: p.owner_ids })),
        secrets: (await tx<{ name: string }[]>`select name from secrets order by name`).map((s) => s.name),
        modules: await packModules(tx, names),
        tools: (await tx`select t.*, null as agreed_raw from connection_tools t join connections c on c.id = t.connection_id where c.archived_at is null and t.allowed`).flatMap(({ connection_id, agreed_raw: _, ...t }) => at('connection', key('connections', connection_id), t)),
        permits: (await tx<{ process_id: string; target: string; ref: string }[]>`select process_id, target, ref from give_permits`).flatMap((p) => at('process', key('processes', p.process_id), { target: p.target === 'ai' ? 'ai' : `connections.${key('connections', p.target)}`, ref: p.ref })),
        rates: (await tx`select distinct on (r.set_id, r.code) r.set_id, r.code, r.rate::text as rate, r.at, r.source from rates r join rate_sets s on s.id = r.set_id and s.archived_at is null where r.rate is not null order by r.set_id, r.code, r.at desc`)
          .flatMap((r) => at('set', key('rateSets', r.set_id), { code: r.code as string, rate: r.rate as string, at: r.at.toISOString() as string, source: r.source as string | null })),
        rows: o.rows === 'real' ? await packRows(tx, u, o, known, (scope, id) => names.key(scope, id), notes) : [], examples: o.rows === 'example' ? o.limit : 0,
      },
    };
  }))) as { pack: Pack; live: Docs };
}

/** Своё имя сотрудника в тексте сравнения вместо адреса. */
export async function sayPeople(db: Db, lines: string[]): Promise<string[]> {
  const found = [...new Set(lines.join('\n').match(/users\.u[0-9a-f]{32}/g) ?? [])];
  if (!found.length) return lines;
  const uuid = (a: string) => a.slice(7).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  const names = new Map((await db<{ id: string; name: string }[]>`select id, name from users where id = any(${found.map(uuid)}::uuid[])`).map((u) => [u.id, u.name]));
  return lines.map((l) => found.reduce((t, a) => t.replaceAll(a, names.get(uuid(a)) ?? HIDDEN), l));
}
