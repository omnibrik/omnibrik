// Конструктор: виды процессов, черновики, публикация, версии, свои блоки. Файлы миграций: 4xx.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AccessRow, KindItem, ProcessFull, ProcessItem, StartLink, VersionItem } from '@crm/shared/builder';
import { COLORS } from '@crm/shared/directory';
import { tr } from '@crm/shared/i18n';
import { emptyDef, type ProcessDef, type Step } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { can, NO_PROCESS, processGrant, type ProcessGrant } from '@crm/shared/rights';
import { allSteps, peopleOf, requestFields, withBranches } from '@crm/shared/tree';
import { byAlphabet } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import { config } from '../../config.ts';
import { me, need, type SessionUser } from '../../core/access.ts';
import { AppError, bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { newToken } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { publishSeeds } from '../../seed/processes.ts';
import { forgetRules } from '../engine/defs.ts';
import { forReader, neverSeen } from '../engine/sight.ts';
import { closedNow } from '../guard/erase.ts';
import { codeChanges, codeIssues, pinCalculators, tryCode } from './code.ts';
import { testBody, testHttp } from './http-test.ts';
import { readDef, readHttpStep } from './schema.ts';
import { loadWorld } from './world.ts';

interface Row {
  id: string;
  key: string | null;
  kind_id: string;
  name: string;
  about: string;
  icon: string;
  is_block: boolean;
  draft: ProcessDef;
  draft_rev: number;
  published: number | null;
  created_by: string | null;
  owner_ids: string[] | null;
  archived_at: Date | null;
  /** Описание работающей версии. */
  live: ProcessDef | null;
  changed: boolean;
}
const select = (db: Db) => db`select p.*, v.def as live, (v.def is null or v.def <> p.draft or v.name <> p.name) as changed
  from processes p left join process_versions v on v.process_id = p.id and v.version = p.published`;

const uuid = z.uuid('Не найдено');
const name = z.string().trim().min(1, 'Напишите название').max(120, 'Слишком длинное название');
const about = z.string().trim().max(2000);
const icon = z.string().max(40);
const updated = (tx: Db) => emit(tx, 'push', { userIds: 'all', topic: 'processes' });

/** Права сотрудника на процесс. Свой процесс можно менять, даже если на вид процессов права нет. */
function rightsOf(u: SessionUser, p: Pick<Row, 'id' | 'kind_id' | 'created_by' | 'live'>): ProcessGrant & { sees: boolean } {
  const g = processGrant(u.access, p.id, p.kind_id);
  const mine = p.created_by === u.id && can(u.access, 'processes');
  // Роль может следить только за отдельными шагами: их заявки отдаёт движок.
  const watched = !!p.live && allSteps(p.live.steps).some((s) => 'watchers' in s && s.watchers.some((r) => u.roleIds.includes(r)));
  return { ...g, edit: g.edit || mine, sees: g.watch !== 'none' || watched };
}

/** Тем, кто только следит, настройки запросов в сервисы и код не нужны: в них бывают ключи и правила компании. */
const withoutHttp = (steps: Step[]): Step[] =>
  steps.map((s) => {
    if (s.kind === 'http') return { ...s, url: '', headers: [], body: '', secret: null };
    if (s.kind === 'code') return { ...s, code: '' };
    if (s.kind === 'tool') return { ...s, inputs: [] };
    if (s.kind === 'ai') return { ...s, task: '', give: [] };
    return withBranches(s.kind === 'answer' ? { ...s, sign: null } : s, (b) => ({ ...b, steps: withoutHttp(b.steps) }));
  });

function toItem(u: SessionUser, p: Row): ProcessItem {
  const { sees: _, ...grant } = rightsOf(u, p);
  const def = grant.edit ? p.draft : (p.live ?? p.draft);
  const closed = p.live && !grant.edit ? neverSeen(u, { id: p.id, kindId: p.kind_id }, p.live) : null;
  const steps = allSteps(def.steps);
  const roleIds = new Set(steps.flatMap(peopleOf).flatMap((w) => (w.kind === 'role' ? [w.roleId] : [])));
  return {
    id: p.id, kindId: p.kind_id, name: p.name, about: p.about, icon: p.icon, isBlock: p.is_block, published: p.published, changed: grant.edit && p.changed,
    archived: p.archived_at !== null, startKind: (p.live ?? def).start.kind, steps: steps.length, roleIds: [...roleIds], grant, outputs: p.live ? requestFields(p.live).filter((f) => !closed?.has(f.id)) : [],
  };
}

export default async function processes(app: FastifyInstance) {
  const { sql } = app;
  // К этому времени все модули уже объявили свои системные действия.
  app.addHook('onReady', () => publishSeeds(sql));

  /** Процесс, который сотрудник может менять. lock держит строку до конца транзакции. */
  async function editable(db: Db, u: SessionUser, id: string, lock = false): Promise<Row> {
    const [p] = await db<Row[]>`${select(db)} where p.id = ${id} ${lock ? db`for update of p` : db``}`;
    if (!p) throw missing('Такого процесса нет');
    if (!rightsOf(u, p).edit) throw forbidden('Менять этот процесс вам нельзя');
    return p;
  }
  const alive = (p: Row) => {
    if (p.archived_at) throw conflict('Процесс в архиве. Сначала верните его');
    return p;
  };
  const stale = () => conflict('Процесс уже изменил кто-то другой. Откройте свежую версию и повторите правку');

  // ——— Виды процессов ———

  const kindBody = z.object({ name, icon, color: z.enum(COLORS), about });

  app.get('/kinds', async (req): Promise<KindItem[]> => {
    me(req);
    const list = await sql`select k.*, (select count(*) from processes p where p.kind_id = k.id and p.archived_at is null) as count
      from process_kinds k order by k.archived_at nulls first, k.position, k.name`;
    return list.map((k) => ({ id: k.id, key: k.key, name: k.name, icon: k.icon, color: k.color, about: k.about, archived: k.archived_at !== null, count: k.count }));
  });
  app.post('/kinds', async (req) => {
    const u = need(req, 'processes');
    const b = read(kindBody, req.body);
    return sql.begin(async (tx) => {
      const [k] = await tx<{ id: string }[]>`insert into process_kinds (name, icon, color, about, position)
        values (${b.name}, ${b.icon}, ${b.color}, ${b.about}, (select coalesce(max(position), -1) + 1 from process_kinds)) returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'kind', entityId: k.id, title: b.name });
      await updated(tx);
      return { id: k.id };
    });
  });
  app.patch('/kinds/:id', async (req) => {
    const u = need(req, 'processes');
    const { id } = read(z.object({ id: uuid }), req.params);
    const b = read(kindBody.extend({ archived: z.boolean() }).partial(), req.body);
    return sql.begin(async (tx) => {
      const [k] = await tx`select * from process_kinds where id = ${id} for update`;
      if (!k) throw missing('Такого вида процессов нет');
      if (b.archived) {
        const [{ n }] = await tx<{ n: number }[]>`select count(*) as n from processes where kind_id = ${id} and archived_at is null`;
        if (n) throw conflict('В этом виде ещё есть процессы. Сначала перенесите их в другой вид или уберите в архив');
      }
      const archived = b.archived === undefined ? k.archived_at : b.archived ? new Date() : null;
      await tx`update process_kinds set name = ${b.name ?? k.name}, icon = ${b.icon ?? k.icon}, color = ${b.color ?? k.color}, about = ${b.about ?? k.about}, archived_at = ${archived} where id = ${id}`;
      await audit(tx, { userId: u.id, action: b.archived ? 'archive' : 'change', entity: 'kind', entityId: id, title: b.name ?? k.name });
      await updated(tx);
      return { ok: true };
    });
  });

  // ——— Список и карточка ———

  app.get('/processes', async (req): Promise<ProcessItem[]> => {
    const u = me(req);
    const { archived } = read(z.object({ archived: z.string().optional() }), req.query);
    const list = await sql<Row[]>`${select(sql)} where p.archived_at is ${archived ? sql`not null` : sql`null`} order by p.name ${byAlphabet(sql)}`;
    return list.filter((p) => {
      const r = rightsOf(u, p);
      return r.edit || (!archived && !!p.live && (r.start || r.sees));
    }).map((p) => toItem(u, p));
  });

  app.post('/processes', async (req) => {
    const u = need(req, 'processes');
    const b = read(z.object({ kindId: uuid, name, about: about.default(''), icon: icon.optional(), isBlock: z.boolean().default(false), copyOf: uuid.optional(), def: z.unknown().optional() }), req.body);
    return sql.begin(async (tx) => {
      const [kind] = await tx`select id, icon from process_kinds where id = ${b.kindId} and archived_at is null`;
      if (!kind) throw bad('Выберите вид процесса', { kindId: 'Выберите вид' });
      let def = b.def === undefined ? emptyDef() : readDef(b.def);
      let from: Row | undefined;
      if (b.copyOf) {
        [from] = await tx<Row[]>`${select(tx)} where p.id = ${b.copyOf} and p.archived_at is null`;
        if (!from) throw missing('Процесса, который вы копируете, больше нет');
        const mine = rightsOf(u, from).edit;
        // Опубликованный блок сделан для общего пользования, поэтому с него может начать каждый, кто создаёт процессы.
        if (!mine && !(from.is_block && from.live)) throw forbidden('Копировать можно процессы, которые вы можете менять');
        def = mine ? from.draft : { ...from.live!, steps: withoutHttp(from.live!.steps) };
      }
      const [p] = await tx<{ id: string }[]>`insert into processes (kind_id, name, about, icon, is_block, draft, created_by)
        values (${b.kindId}, ${b.name}, ${b.about || from?.about || ''}, ${b.icon ?? from?.icon ?? kind.icon}, ${b.isBlock}, ${tx.json(def as never)}, ${u.id}) returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'process', entityId: p.id, title: b.name });
      await updated(tx);
      return { id: p.id };
    });
  });

  app.get('/processes/:id', async (req): Promise<ProcessFull> => {
    const u = me(req);
    const { id } = read(z.object({ id: uuid }), req.params);
    const [p] = await sql<Row[]>`${select(sql)} where p.id = ${id}`;
    if (!p) throw missing('Такого процесса нет');
    const r = rightsOf(u, p);
    if (!r.edit && !(p.live && r.sees && !p.archived_at)) throw forbidden('Этот процесс вам не открыт');
    const { outputs: _o, steps: _s, roleIds: _r, ...item } = toItem(u, p);
    const usedBy = r.edit
      ? await sql<{ name: string }[]>`select p.name from processes p join process_versions v on v.process_id = p.id and v.version = p.published
          where p.archived_at is null and p.id <> ${id} and v.def::text like ${`%"processId": "${id}"%`} order by p.name`
      : [];
    const shown = r.edit ? p.draft : forReader(u, { id: p.id, kindId: p.kind_id }, p.live!);
    return { ...item, def: r.edit ? shown : { ...shown, steps: withoutHttp(shown.steps) }, rev: p.draft_rev, ownerIds: r.edit ? p.owner_ids : null, authorId: r.edit ? p.created_by : null, usedBy: usedBy.map((x) => x.name) };
  });

  app.patch('/processes/:id', async (req) => {
    const u = me(req);
    const { id } = read(z.object({ id: uuid }), req.params);
    const b = read(z.object({ name, about, icon, kindId: uuid, ownerIds: z.array(uuid).min(1, 'Выберите, кто отвечает за процесс').max(20, 'Не больше 20 ответственных').nullable() }).partial(), req.body);
    return sql.begin(async (tx) => {
      const p = alive(await editable(tx, u, id, true));
      if (b.kindId && b.kindId !== p.kind_id) {
        const [kind] = await tx`select id from process_kinds where id = ${b.kindId} and archived_at is null`;
        if (!kind) throw bad('Такого вида процессов нет');
        // Вид раздаёт права, поэтому перенести процесс можно только туда, где у сотрудника уже есть право менять.
        if (!can(u.access, 'processes') && !processGrant(u.access, id, b.kindId).edit) throw forbidden('У вас нет права менять процессы этого вида');
      }
      const owners = b.ownerIds === undefined ? p.owner_ids : b.ownerIds && [...new Set(b.ownerIds)];
      const added = owners?.filter((x) => !p.owner_ids?.includes(x)) ?? [];
      if (added.length) {
        // Уволенного, который уже отвечал за процесс, правке названия не мешаем, а нового выбрать нельзя.
        const [{ n }] = await tx<{ n: number }[]>`select count(*) as n from users where id = any(${added}::uuid[]) and status = 'active'`;
        if (Number(n) !== added.length) throw bad('Отвечать за процесс может только работающий сотрудник');
      }
      await tx`update processes set name = ${b.name ?? p.name}, owner_ids = ${owners}, about = ${b.about ?? p.about}, icon = ${b.icon ?? p.icon}, kind_id = ${b.kindId ?? p.kind_id}, updated_at = now() where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'process', entityId: id, title: b.name ?? p.name, data: b });
      await updated(tx);
      return { ok: true };
    });
  });

  app.put('/processes/:id/draft', async (req) => {
    const u = me(req);
    const { id } = read(z.object({ id: uuid }), req.params);
    const b = read(z.object({ rev: z.number().int(), def: z.unknown().optional() }), req.body);
    const def = readDef(b.def);
    return sql.begin(async (tx) => {
      const p = alive(await editable(tx, u, id, true));
      if (p.draft_rev !== b.rev) throw stale();
      await tx`update processes set draft = ${tx.json(def as never)}, draft_rev = draft_rev + 1, updated_at = now() where id = ${id}`;
      return { rev: b.rev + 1 };
    });
  });

  // ——— Публикация и версии ———

  app.post('/processes/:id/publish', async (req) => {
    const u = me(req);
    const { id } = read(z.object({ id: uuid }), req.params);
    const { rev } = read(z.object({ rev: z.number().int() }), req.body);
    const done = await sql.begin(async (tx) => {
      const p = alive(await editable(tx, u, id, true));
      if (p.draft_rev !== rev) throw stale();
      const world = await loadWorld(tx, u.access, id);
      const { def, issues } = checkDef(await pinCalculators(tx, p.draft), world);
      const wrong = [...issues.filter((i) => !i.warn), ...(await codeIssues(def, p.live))];
      if (wrong.length) {
        const fields: Record<string, string> = {};
        for (const i of wrong) fields[i.stepId] = fields[i.stepId] ? `${fields[i.stepId]}\n${i.text}` : i.text;
        throw new AppError(422, 'issues', 'Опубликовать пока нельзя: исправьте замечания', fields);
      }
      if (!p.changed) return { version: p.published, rev };
      const [{ version }] = await tx<{ version: number }[]>`insert into process_versions (process_id, version, name, def, published_by)
        values (${id}, (select coalesce(max(version), 0) + 1 from process_versions where process_id = ${id}), ${p.name}, ${tx.json(def as never)}, ${u.id}) returning version`;
      // Проверка могла привести значения к виду для хранения: черновик и версия должны совпадать.
      const [next] = await tx<{ draft_rev: number }[]>`update processes set published = ${version}, draft = ${tx.json(def as never)},
        draft_rev = draft_rev + case when draft = ${tx.json(def as never)} then 0 else 1 end, updated_at = now() where id = ${id} returning draft_rev`;
      if (def.start.kind === 'link' || def.start.kind === 'webhook') await tx`insert into process_links (process_id, token) values (${id}, ${newToken()}) on conflict (process_id) do nothing`;
      await closedNow(tx, id, p.live, def);
      await emit(tx, 'process_published', { processId: id });
      await audit(tx, { userId: u.id, action: 'publish', entity: 'process', entityId: id, title: p.name, data: { version } });
      for (const { stepId: _, ...change } of codeChanges(p.live, def)) await audit(tx, { userId: u.id, action: 'change_code', entity: 'process', entityId: id, title: `${p.name}: ${change.step}`, data: { version, ...change } });
      await updated(tx);
      return { version, rev: next.draft_rev };
    });
    // Новые правила видимости действуют сразу, в том числе на прежние заявки.
    forgetRules(id);
    return done;
  });

  app.post('/processes/:id/archive', async (req) => {
    const u = me(req);
    const { id } = read(z.object({ id: uuid }), req.params);
    return sql.begin(async (tx) => {
      const p = await editable(tx, u, id, true);
      if (p.archived_at) return { ok: true };
      await tx`update processes set archived_at = now(), updated_at = now() where id = ${id}`;
      await emit(tx, 'process_archived', { processId: id });
      await audit(tx, { userId: u.id, action: 'archive', entity: 'process', entityId: id, title: p.name });
      await updated(tx);
      return { ok: true };
    });
  });
  app.post('/processes/:id/restore', async (req) => {
    const u = me(req);
    const { id } = read(z.object({ id: uuid }), req.params);
    // kindId: вернуть сразу в другой вид, например если прежний остался в архиве.
    const { kindId } = read(z.object({ kindId: uuid.optional() }), req.body ?? {});
    return sql.begin(async (tx) => {
      const p = await editable(tx, u, id, true);
      if (!p.archived_at) return { ok: true };
      const to = kindId ?? p.kind_id;
      if (to !== p.kind_id && !can(u.access, 'processes') && !processGrant(u.access, id, to).edit) throw forbidden('У вас нет права менять процессы этого вида');
      const [kind] = await tx`select archived_at from process_kinds where id = ${to}`;
      if (!kind) throw bad('Такого вида процессов нет');
      if (kind.archived_at) throw conflict('Вид этого процесса в архиве. Сначала верните вид');
      await tx`update processes set archived_at = null, kind_id = ${to}, updated_at = now() where id = ${id}`;
      if (p.published) await emit(tx, 'process_published', { processId: id });
      await audit(tx, { userId: u.id, action: 'restore', entity: 'process', entityId: id, title: p.name });
      await updated(tx);
      return { ok: true };
    });
  });

  app.get('/processes/:id/versions', async (req): Promise<VersionItem[]> => {
    const { id } = read(z.object({ id: uuid }), req.params);
    const p = await editable(sql, me(req), id);
    const list = await sql`select version, name, published_at, published_by from process_versions where process_id = ${id} order by version desc`;
    return list.map((v) => ({ version: v.version, name: v.name, publishedAt: v.published_at.toISOString(), publishedBy: v.published_by, current: v.version === p.published }));
  });
  const versionDef = async (db: Db, id: string, version: number): Promise<ProcessDef> => {
    const [v] = await db<{ def: ProcessDef }[]>`select def from process_versions where process_id = ${id} and version = ${version}`;
    if (!v) throw missing('Такой версии нет');
    return v.def;
  };
  const versionParams = z.object({ id: uuid, version: z.coerce.number().int().min(1).max(1_000_000) });
  app.get('/processes/:id/versions/:version', async (req) => {
    const { id, version } = read(versionParams, req.params);
    await editable(sql, me(req), id);
    return { version, def: await versionDef(sql, id, version) };
  });
  app.post('/processes/:id/versions/:version/restore', async (req) => {
    const u = me(req);
    const { id, version } = read(versionParams, req.params);
    const { rev } = read(z.object({ rev: z.number().int() }), req.body);
    return sql.begin(async (tx) => {
      const p = alive(await editable(tx, u, id, true));
      if (p.draft_rev !== rev) throw stale();
      const def = await versionDef(tx, id, version);
      await tx`update processes set draft = ${tx.json(def as never)}, draft_rev = draft_rev + 1, updated_at = now() where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'process', entityId: id, title: p.name, data: { restored: version } });
      return { rev: rev + 1, def };
    });
  });

  // ——— Ссылка запуска ———

  const toLink = (kind: string, l: { token: string; active: boolean }): StartLink =>
    ({ url: `${config.publicUrl}${kind === 'webhook' ? '/api/hook/' : '/start/'}${l.token}`, active: l.active });
  const linkKind = (p: Row) => {
    const kind = p.draft.start.kind;
    if (kind !== 'link' && kind !== 'webhook') throw bad('Этот процесс запускается не по ссылке');
    return kind;
  };
  app.get('/processes/:id/link', async (req): Promise<{ link: StartLink | null }> => {
    const u = me(req);
    const { id } = read(z.object({ id: uuid }), req.params);
    const [p] = await sql<Row[]>`${select(sql)} where p.id = ${id} and p.archived_at is null`;
    if (!p) throw missing('Такого процесса нет');
    const r = rightsOf(u, p);
    // Анкету рассылает и тот, кто процесс только запускает. Адрес веб-хука нужен лишь тому, кто его настраивает.
    if (!r.edit && !(r.start && p.live?.start.kind === 'link')) throw forbidden();
    const [l] = await sql<{ token: string; active: boolean }[]>`select token, active from process_links where process_id = ${id}`;
    return { link: l ? toLink(r.edit ? linkKind(p) : 'link', l) : null };
  });
  /** Создаёт ссылку или заменяет её новой: старая сразу перестаёт работать. */
  app.post('/processes/:id/link', async (req): Promise<{ link: StartLink }> => {
    const u = me(req);
    const { id } = read(z.object({ id: uuid }), req.params);
    return sql.begin(async (tx) => {
      const p = alive(await editable(tx, u, id, true));
      const kind = linkKind(p);
      const [l] = await tx<{ token: string; active: boolean }[]>`insert into process_links (process_id, token) values (${id}, ${newToken()})
        on conflict (process_id) do update set token = excluded.token, created_at = now() returning token, active`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'process', entityId: id, title: p.name, data: { link: tr('новая ссылка запуска') } });
      return { link: toLink(kind, l) };
    }) as Promise<{ link: StartLink }>;
  });

  app.post('/processes/http-test', async (req) => {
    const u = need(req, 'settings');
    const b = read(testBody, req.body);
    const step = readHttpStep(b.step);
    await audit(sql, { userId: u.id, action: 'http_test', entity: 'process', title: /^https?:\/\/([^/?#]+)/.exec(step.url)?.[1] ?? '' });
    return testHttp(sql, step, b.values);
  });

  app.post('/processes/code-test', async (req) => tryCode(need(req, 'code'), req.body));

  // ——— Доступ ———

  async function accessRows(object: 'kind' | 'process', id: string, kindId: string | null): Promise<AccessRow[]> {
    const roles = await sql<{ id: string; is_admin: boolean }[]>`select id, is_admin from roles order by position, name`;
    const grants = await sql<{ role_id: string; object: string; object_id: string; rights: ProcessGrant }[]>`select role_id, object, object_id, rights from grants
      where (object = 'kind' and object_id in ('*', ${kindId ?? id})) or (object = 'process' and object_id = ${id})`;
    return roles.map((r) => {
      const find = (o: string, x: string) => grants.find((g) => g.role_id === r.id && g.object === o && g.object_id === x)?.rights ?? null;
      const byDefault = find('kind', '*') ?? NO_PROCESS;
      return { roleId: r.id, admin: r.is_admin, own: find(object, id), inherited: object === 'process' && kindId ? (find('kind', kindId) ?? byDefault) : byDefault };
    });
  }
  app.get('/processes/:id/access', async (req) => {
    const { id } = read(z.object({ id: uuid }), req.params);
    const p = await editable(sql, me(req), id);
    return accessRows('process', id, p.kind_id);
  });
  app.get('/kinds/:id/access', async (req) => {
    need(req, 'processes', 'roles');
    const { id } = read(z.object({ id: uuid }), req.params);
    if (!(await sql`select 1 from process_kinds where id = ${id}`).length) throw missing('Такого вида процессов нет');
    return accessRows('kind', id, null);
  });
}
