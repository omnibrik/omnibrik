// Документы по шаблону: шаблоны, создание, список документов строки и заявки, просьба о согласии. Файлы миграций: 93x.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { FieldDef } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { matchTags, numberText, paperIssues, type ConsentView, type PaperChoice, type PaperDef, type PaperItem, type PaperMade, type PapersOf, type WordCheck } from '@crm/shared/papers';
import { can, inScope, processGrant } from '@crm/shared/rights';
import { ruled } from '@crm/shared/sight';
import { me, need, type SessionUser } from '../../core/access.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, everySecond } from '../../core/events.ts';
import { inside } from '../../core/inside.ts';
import { inLang } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { openRow } from '../bases/common.ts';
import { fileSeers } from '../bases/files.ts';
import { loadDef } from '../engine/defs.ts';
import { requestSight } from '../engine/read.ts';
import { atomic, Run } from '../engine/run.ts';
import { sightOf, type Case } from '../engine/sight.ts';
import { loadWorkdays, zoned } from '../engine/time.ts';
import './config-part.ts';
import { askConsent, contactFrom, contactsOf, openWays, touched, viewConsent, type ConsentRecord, type Contact } from './consent.ts';
import { buildContent } from './content.ts';
import { buildFiles, createDocument, loadPaper, requestTopic, rowTopic, store, type DocRecord, type FileKind } from './make.ts';
import { findOffice } from './office.ts';
import './ops.ts';
import { loadFile, logoId, MAX_WORD, readPicture } from './pictures.ts';
import publicPages from './public.ts';
import { makeWith, papersIdle, papersTick } from './queue.ts';
import { RealReader, SampleReader, type Reader } from './reader.ts';
import { render } from './render.ts';
import { defSchema } from './schema.ts';
import { PaperError } from './sheet.ts';
import { consentDone } from './step.ts';
import { loadPaperWorld, paperInfos } from './world.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const body = z.object({ name: z.string().trim().min(1, 'Напишите название').max(120, 'Слишком длинное название'), about: z.string().trim().max(2000).default(''), icon: z.string().max(40).default('file-text'), def: defSchema });
const formats = z.array(z.enum(['pdf', 'word'])).min(1).max(2).optional();
const place = z.object({ rowId: uuid.optional(), requestId: uuid.optional() }).refine((x) => !!x.rowId !== !!x.requestId, 'Нужна строка или заявка');

interface Row {
  id: string;
  name: string;
  about: string;
  icon: string;
  version: number;
  archived_at: Date | null;
  def: PaperDef;
  made: number;
  last: string | null;
}
const changed = (tx: Db) => emit(tx, 'push', { userIds: 'all', topic: 'papers' });
/** Понятная ошибка сборки доходит до человека, остальные остаются внутренними. */
const human = (e: unknown): never => {
  throw e instanceof PaperError ? bad(e.message) : e;
};

/** Как сотрудник связан с документом. null: он его не видит. works: может создать новую версию и просить согласие. */
export async function documentSight(db: Db, u: SessionUser, d: Pick<DocRecord, 'request_id' | 'row_id'>): Promise<{ works: boolean } | null> {
  const request = d.request_id ? await requestSight(db, u, d.request_id) : null;
  if (request?.works) return { works: true };
  const row = d.row_id ? await openRow(db, u, d.row_id, 'view').catch(() => null) : null;
  if (!request && !row) return null;
  return { works: !!row && inScope(u.access, row.grant.edit, row.row.ownerId, row.row.teamId) };
}
fileSeers.push(async (db, u, id) => {
  const list = await db<{ request_id: string | null; row_id: string | null }[]>`select request_id, row_id from documents where pdf_id = ${id} or word_id = ${id}
    union all select d.request_id, d.row_id from document_consents c join documents d on d.id = c.document_id where c.sheet_id = ${id}`;
  for (const d of list) if (await documentSight(db, u, d)) return true;
  // Картинки и файлы Word самих шаблонов открыты тем, кто шаблоны меняет.
  if (!can(u.access, 'processes')) return false;
  return !!(await db`select 1 from paper_versions where def::text like ${`%"${id}"%`} limit 1`).length;
});

export default async function papers(app: FastifyInstance) {
  const { sql } = app;
  everySecond(papersTick);
  app.addHook('onClose', papersIdle);
  await app.register(publicPages);

  // ——— Шаблоны ———

  const select = (db: Db) => db`select p.id, p.name, p.about, p.icon, p.version, p.archived_at, v.def, (select count(*)::int from documents d where d.paper_id = p.id) as made,
    (select d.number from documents d where d.paper_id = p.id and d.number <> '' order by d.created_at desc limit 1) as last from papers p join paper_versions v on v.paper_id = p.id and v.version = p.version`;
  const toItem = (p: Row): PaperItem => ({ id: p.id, name: p.name, about: p.about, icon: p.icon, version: p.version, archived: !!p.archived_at, def: p.def, made: p.made, last: p.last });

  /** Список нужен и тому, кто правит только свой процесс: шаг «Создать документ» выбирает из него шаблон. */
  app.get('/papers', async (req): Promise<PaperItem[]> => {
    const u = me(req);
    if (!can(u.access, 'processes')) {
      const list = await sql<{ id: string; kind_id: string }[]>`select id, kind_id from processes where archived_at is null`;
      if (!list.some((p) => processGrant(u.access, p.id, p.kind_id).edit)) throw forbidden();
    }
    const { archived } = read(z.object({ archived: z.string().optional() }), req.query);
    const [list, infos] = await Promise.all([sql<Row[]>`${select(sql)} where p.archived_at is ${archived ? sql`not null` : sql`null`} order by p.position, p.created_at`, paperInfos(sql, u.access)]);
    return list.map((p) => ({ ...toItem(p), problems: infos.get(p.id)?.problems ?? [] }));
  });
  /** Чего нет в справочнике сайта: умеет ли сервер делать PDF из Word и годится ли логотип. */
  app.get('/papers/setup', async (req): Promise<{ office: boolean; logo: 'ok' | 'none' | 'wrong' }> => {
    need(req, 'processes');
    const id = await logoId(sql);
    const logo = !id ? 'none' : await loadFile(sql, id, MAX_WORD).then(({ data }) => (readPicture(data) ? 'ok' as const : 'wrong' as const), () => 'none' as const);
    return { office: !!(await findOffice()), logo };
  });
  /** Процесс, о заявке которого документ: его поля нужны конструктору. Открыт тем, кто этот процесс меняет. */
  app.get('/papers/processes/:id', async (req) => {
    const u = need(req, 'processes');
    const found = (await loadPaperWorld(sql, u.access)).process(read(one, req.params).id);
    if (!found) throw missing('Такого процесса нет или он вам не открыт');
    return { name: found.name, values: found.values, def: found.def };
  });
  app.get('/papers/:id', async (req): Promise<PaperItem> => {
    need(req, 'processes');
    const [p] = await sql<Row[]>`${select(sql)} where p.id = ${read(one, req.params).id}`;
    if (!p) throw missing('Такого шаблона нет');
    const { version } = read(z.object({ version: z.coerce.number().int().min(1).optional() }), req.query);
    if (!version || version === p.version) return toItem(p);
    const [v] = await sql<{ def: PaperDef }[]>`select def from paper_versions where paper_id = ${p.id} and version = ${version}`;
    if (!v) throw missing('Такой версии шаблона нет');
    return { ...toItem(p), version, def: v.def };
  });

  /** Шаблон с ошибкой не сохраняется: по нему уже могут делать документы. */
  async function check(db: Db, u: SessionUser, def: PaperDef): Promise<void> {
    // В документе настройки файлов нет, их загрузят потом: всё остальное в нём проверяется как обычно.
    const seen: PaperDef = inside()?.tx ? { ...def, word: def.word && { ...def.word, file: def.word.file ?? 'later' }, blocks: def.blocks.map((b) => (b.kind === 'image' && !b.ref ? { ...b, file: b.file ?? 'logo' } : b)) } : def;
    const wrong = paperIssues(seen, await loadPaperWorld(db, u.access)).filter((i) => !i.warn);
    if (def.word && def.formats.length && !def.formats.includes('word') && !(await findOffice())) wrong.push({ at: 'title', text: tr('На сервере нет LibreOffice, поэтому из своего файла Word получается только Word. Включите его') });
    if (def.word?.file && !inside()?.tx) wrong.push(...(await readTags(db, def, def.word.file, u)).problems);
    if (wrong.length) throw bad(wrong.length === 1 ? wrong[0].text : tr('Исправьте замечания: {text}', { text: wrong.slice(0, 3).map((i) => i.text).join('; ') }), Object.fromEntries([...Map.groupBy(wrong, (i) => i.at)].map(([at, list]) => [at, list.map((i) => i.text).join('\n')])));
    const files = [def.word?.file, ...def.blocks.map((b) => (b.kind === 'image' && b.file !== 'logo' ? b.file : null))].filter((x): x is string => !!x);
    await needFiles(db, u, files);
    if (files.length) await db`update files set used_at = coalesce(used_at, now()) where id = any(${files}::uuid[])`;
  }
  /** Метки файла Word и то, что за ними стоит. */
  async function readTags(db: Db, def: PaperDef, file: string, u: SessionUser) {
    const { name, data } = await loadFile(db, file, MAX_WORD).catch(human);
    const found = await render({ kind: 'tags', file: data }).catch(human);
    const matched = matchTags(def, found.tags, await loadPaperWorld(db, u.access));
    if (!found.tags.length) matched.problems.push({ at: 'word', text: tr('Меток в файле нет. Напишите в нём, например, {{Номер документа}} там, где нужен номер') });
    return { name, data, clean: Buffer.from(found.file), ...matched };
  }
  /** Чужой файл по угаданному id в шаблон не попадёт: только своя загрузка или то, что уже стоит в шаблонах. */
  async function needFiles(db: Db, u: SessionUser, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const own = await db<{ id: string }[]>`select id from files f where id = any(${ids}::uuid[]) and (created_by = ${u.id} or exists (select 1 from paper_versions v where v.def::text like '%"' || f.id || '"%'))`;
    if (own.length < new Set(ids).size) throw bad('Одного из файлов шаблона больше нет. Загрузите его заново');
  }

  app.post('/papers', async (req) => {
    const u = need(req, 'processes');
    const b = read(body.extend({ stub: z.boolean().optional() }), req.body);
    return sql.begin(async (tx) => {
      // Документ настройки сначала создаёт пустой шаблон, а описание записывает, когда готовы базы и процессы.
      if (!b.stub || !inside()?.tx) await check(tx, u, b.def);
      const [p] = await tx<{ id: string }[]>`insert into papers (name, about, icon, position, created_by) values (${b.name}, ${b.about}, ${b.icon}, (select coalesce(max(position), -1) + 1 from papers), ${u.id}) returning id`;
      await tx`insert into paper_versions (paper_id, version, def, saved_by) values (${p.id}, 1, ${tx.json(b.def as never)}, ${u.id})`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'paper', entityId: p.id, title: b.name });
      await changed(tx);
      return { id: p.id, version: 1 };
    });
  });
  /** version: с какой версии начали правку. Если шаблон тем временем изменили, чужая работа не затирается. */
  app.patch('/papers/:id', async (req) => {
    const u = need(req, 'processes');
    const { id } = read(one, req.params);
    const b = read(body.partial().extend({ about: z.string().trim().max(2000).optional(), icon: z.string().max(40).optional(), version: z.number().int().optional() }), req.body);
    return sql.begin(async (tx) => {
      const [p] = await tx<Row[]>`${select(tx)} where p.id = ${id} for update of p`;
      if (!p) throw missing('Такого шаблона нет');
      if (p.archived_at) throw conflict('Шаблон в архиве. Сначала верните его');
      if (b.version !== undefined && b.version !== p.version) throw conflict('Шаблон уже изменил кто-то другой. Откройте свежую версию и повторите правку');
      const [{ same }] = b.def ? await tx<{ same: boolean }[]>`select ${tx.json(b.def as never)}::jsonb = ${tx.json(p.def as never)}::jsonb as same` : [{ same: true }];
      if (!same) await check(tx, u, b.def!);
      const version = same ? p.version : p.version + 1;
      if (!same) await tx`insert into paper_versions (paper_id, version, def, saved_by) values (${id}, ${version}, ${tx.json(b.def as never)}, ${u.id})`;
      const name = b.name ?? p.name;
      await tx`update papers set name = ${name}, about = ${b.about ?? p.about}, icon = ${b.icon ?? p.icon}, version = ${version}, updated_at = now() where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'paper', entityId: id, title: name, data: { version } });
      await changed(tx);
      return { id, version };
    });
  });
  const shelf = (archived: boolean) => async (req: Parameters<typeof me>[0]) => {
    const u = need(req, 'processes');
    return sql.begin(async (tx) => {
      const [p] = await tx<{ id: string; name: string }[]>`update papers set archived_at = ${archived ? tx`coalesce(archived_at, now())` : null}, updated_at = now() where id = ${read(one, req.params).id} returning id, name`;
      if (!p) throw missing('Такого шаблона нет');
      await audit(tx, { userId: u.id, action: archived ? 'archive' : 'restore', entity: 'paper', entityId: p.id, title: p.name });
      await changed(tx);
      return { ok: true };
    });
  };
  app.post('/papers/:id/archive', shelf(true));
  app.post('/papers/:id/restore', shelf(false));
  app.put('/papers/order', async (req) => {
    need(req, 'processes');
    const { ids } = read(z.object({ ids: z.array(uuid).max(1000) }), req.body);
    await sql.begin(async (tx) => {
      await tx`update papers p set position = x.n from unnest(${ids}::uuid[]) with ordinality x(id, n) where p.id = x.id`;
      await changed(tx);
    });
    return { ok: true };
  });

  // ——— Свой файл Word и вид документа ———

  /** Загруженный файл: проверка, метки и что за каждой стоит. Хранится уже очищенный файл. */
  app.post('/papers/word', async (req): Promise<WordCheck> => {
    const u = need(req, 'processes');
    const { file, def } = read(z.object({ file: uuid, def: defSchema }), req.body);
    await needFiles(sql, u, [file]);
    const { name, data, clean, tags, loops, problems } = await readTags(sql, def, file, u);
    // Повторная проверка уже очищенного файла не плодит копии.
    const saved = clean.equals(data) ? file : (await store(sql, clean, name, 'word', u.id)).id;
    return { word: { file: saved, name, tags, loops }, problems };
  });
  /** Настоящий PDF из ещё не сохранённого шаблона. Без строки и заявки: на выдуманном примере. */
  app.post('/papers/preview', { bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    const u = need(req, 'processes');
    const { def, rowId, requestId } = read(z.object({ def: defSchema, rowId: uuid.optional(), requestId: uuid.optional() }), req.body);
    const world = await loadPaperWorld(sql, u.access);
    const { timezone } = await loadWorkdays(sql);
    const date = zoned(new Date(), timezone).date;
    const doc = { 'doc.no': def.number ? numberText(def.number, 12, date) : '', 'doc.date': date, 'doc.author': u.name };
    const content = await atomic(sql, async (tx) => {
      let reader: Reader = new SampleReader(def, world, doc, timezone);
      if (rowId || requestId) {
        // На настоящих данных видно то, что закрыто автору, поэтому сначала те же проверки, что при сохранении.
        const [wrong] = paperIssues(def, world).filter((i) => !i.warn);
        if (wrong) throw bad(wrong.text);
        if (rowId) {
          const s = await openRow(tx, u, rowId, 'view');
          if (def.source.kind !== 'base' || s.base.id !== def.source.baseId) throw bad('Эта строка из другой базы');
          reader = new RealReader(tx, def, await rowTopic(tx, rowId), doc, timezone);
        } else {
          if (!(await requestSight(tx, u, requestId!))) throw missing('Такой заявки нет или она вам не открыта');
          const run = await Run.load(tx, requestId!, u.id);
          if (def.source.kind !== 'process' || run.processId !== def.source.processId) throw bad('Эта заявка другого процесса');
          reader = new RealReader(tx, def, await requestTopic(run, def), doc, timezone);
        }
      }
      return inLang(def.lang, () => buildContent(def, reader));
    });
    if ('word' in content) await needFiles(sql, u, [content.word.file].filter(Boolean));
    else await needFiles(sql, u, content.sheet.blocks.flatMap((b) => (b.kind === 'image' && b.file !== 'logo' && !rowId && !requestId ? [b.file] : [])));
    if ('word' in content && !(await findOffice())) throw bad('Показать здесь свой файл Word нельзя: на сервере нет LibreOffice. Создайте документ и откройте его в Word');
    const made = await buildFiles(sql, content, ['pdf']).catch(human);
    return reply.header('content-type', 'application/pdf').header('cache-control', 'no-store').header('x-paper-pages', String(made!.pages ?? '')).header('x-paper-lost', encodeURIComponent(made!.lost ?? '')).send(Buffer.from(made!.pdf!));
  });

  // ——— Документы строки и заявки ———

  async function sight(db: Db, u: SessionUser, at: { rowId?: string; requestId?: string }): Promise<{ works: boolean }> {
    const s = await documentSight(db, u, { row_id: at.rowId ?? null, request_id: at.requestId ?? null });
    if (!s) throw missing(at.rowId ? 'Такой строки нет или она вам не открыта' : 'Такой заявки нет или она вам не открыта');
    return s;
  }
  const choice = (p: { id: string; name: string; about: string; icon: string; def: PaperDef }, office: boolean): PaperChoice => ({ id: p.id, name: p.name, about: p.about, icon: p.icon, formats: p.def.formats.filter((f) => f === 'word' || !p.def.word || office) });
  async function views(db: Db, list: DocRecord[], works: boolean): Promise<PaperMade[]> {
    if (!list.length) return [];
    const names = new Map((await db<{ id: string; name: string }[]>`select id, name from papers where id = any(${list.map((d) => d.paper_id)}::uuid[]) union all select id, name from users where id = any(${list.map((d) => d.created_by).filter((x): x is string => !!x)}::uuid[])`).map((x) => [x.id, x.name]));
    const last = new Map((await db<{ first_id: string; edition: number }[]>`select first_id, max(edition) as edition from documents where first_id = any(${list.map((d) => d.first_id)}::uuid[]) group by first_id`).map((x) => [x.first_id, x.edition]));
    const consents = await db<ConsentRecord[]>`select * from document_consents where document_id = any(${list.map((d) => d.id)}::uuid[]) order by created_at desc`;
    const seen = new Map<string, ConsentView[]>();
    for (const c of consents) seen.set(c.document_id, [...(seen.get(c.document_id) ?? []), await viewConsent(db, c, works)]);
    return list.map((d) => ({
      id: d.id, title: d.title, number: d.number, paper: { id: d.paper_id, name: names.get(d.paper_id) ?? '', version: d.version }, edition: d.edition, old: d.edition < last.get(d.first_id)!, status: d.status, error: d.error, createdAt: d.created_at.toISOString(), by: d.created_by ? (names.get(d.created_by) ?? null) : null,
      requestId: d.request_id, rowId: d.row_id, ...(d.step_id ? { byStep: true } : {}), pdf: d.pdf_id, word: d.word_id, print: d.pdf_hash?.toString('hex') ?? d.word_hash?.toString('hex') ?? null, consents: seen.get(d.id) ?? [],
    }));
  }
  const view = async (u: SessionUser, id: string): Promise<PaperMade> => {
    const [d] = await sql<DocRecord[]>`select * from documents where id = ${id}`;
    const s = d && (await documentSight(sql, u, d));
    if (!s) throw missing('Такого документа нет или он вам не открыт');
    return (await views(sql, [d], s.works))[0];
  };
  /** Документ, с которым сотрудник может что-то сделать. */
  async function working(db: Db, u: SessionUser, id: string): Promise<DocRecord> {
    const [d] = await db<DocRecord[]>`select * from documents where id = ${id}`;
    const s = d && (await documentSight(db, u, d));
    if (!s) throw missing('Такого документа нет или он вам не открыт');
    if (!s.works) throw forbidden('Документы здесь создаёт тот, кто работает с этой строкой или заявкой');
    return d;
  }
  /** Контакты, которые сотрудник и так видит: свои и связанных строк, например клиента в заказе. Скрытая часть остаётся за точками. */
  async function contacts(db: Db, u: SessionUser, at: { row_id: string | null; request_id: string | null }) {
    const linked = async (fields: FieldDef[], data: Record<string, unknown>) => {
      const out: Awaited<ReturnType<typeof contactsOf>> = [];
      for (const f of fields.filter((x) => x.type === 'link').slice(0, 10)) {
        const [id, more] = Array.isArray(data[f.id]) ? (data[f.id] as string[]) : [];
        const s = id && !more ? await openRow(db, u, id, 'view').catch(() => null) : null;
        if (s) out.push(...(await contactsOf(db, s.fields, s.row.data, null)).map((c) => ({ ...c, id: `${f.id}.${c.id}`, name: tr('{field}: {name}', { field: f.name, name: c.name }) })));
      }
      return out;
    };
    if (at.request_id && (await requestSight(db, u, at.request_id))) {
      const [r] = await db<(Case & { data: Record<string, never>; dialog_id: string | null })[]>`select id, process_id, version, starter_id, team_id, finished_at, data, dialog_id from requests where id = ${at.request_id}`;
      const def = await loadDef(db, r.process_id, r.version);
      const fields = (await sightOf(db, u, r, { def })).fields(ruled(def).fields);
      return [...(await contactsOf(db, fields, r.data, r.dialog_id)), ...(await linked(fields, r.data))];
    }
    if (!at.row_id) return [];
    const s = await openRow(db, u, at.row_id, 'view');
    const [d] = await db<{ id: string }[]>`select id from dialogs where row_id = ${at.row_id} order by last_at desc limit 1`;
    return [...(await contactsOf(db, s.fields, s.row.data, d?.id ?? null)), ...(await linked(s.fields, s.row.data))];
  }

  app.get('/papers/for', async (req): Promise<PapersOf> => {
    const u = me(req);
    const at = read(place, req.query);
    const { works } = await sight(sql, u, at);
    const office = !!(await findOffice());
    const source = at.rowId ? sql`v.def -> 'source' ->> 'baseId' = (select base_id::text from rows where id = ${at.rowId})` : sql`v.def -> 'source' ->> 'processId' = (select process_id::text from requests where id = ${at.requestId!})`;
    const choices = works ? await sql<{ id: string; name: string; about: string; icon: string; def: PaperDef }[]>`select p.id, p.name, p.about, p.icon, v.def from papers p join paper_versions v on v.paper_id = p.id and v.version = p.version where p.archived_at is null and ${source} order by p.position, p.created_at` : [];
    const list = await sql<DocRecord[]>`select * from documents where ${at.rowId ? sql`row_id = ${at.rowId}` : sql`request_id = ${at.requestId!}`} order by created_at desc limit 200`;
    const known = works && list.length ? await contacts(sql, u, { row_id: at.rowId ?? null, request_id: at.requestId ?? null }) : [];
    return { papers: choices.map((p) => choice(p, office)), made: await views(sql, list, works), can: works, ways: works ? await openWays(sql) : [], contacts: known.map(({ id, name, shown }) => ({ id, name, shown })) };
  });
  app.get('/documents/:id', async (req): Promise<PaperMade> => view(me(req), read(one, req.params).id));

  async function make(tx: Db, u: SessionUser, o: { paperId: string; rowId: string | null; requestId: string | null; formats?: FileKind[]; before?: DocRecord; again?: DocRecord }): Promise<DocRecord> {
    const paper = await loadPaper(tx, o.paperId);
    const { source } = paper.def;
    const wanted = o.formats ?? o.again?.formats ?? o.before?.formats ?? paper.def.formats;
    if (source.kind === 'process') {
      if (!o.requestId) throw bad('Этот шаблон сделан для заявок процесса, а не для строк базы');
      const run = await Run.load(tx, o.requestId, u.id);
      if (run.processId !== source.processId) throw bad('Этот шаблон сделан для заявок другого процесса');
      return createDocument(tx, { paper, topic: await requestTopic(run, paper.def), requestId: run.id, rowId: null, formats: wanted, userId: u.id, before: o.before, again: o.again });
    }
    if (!o.rowId) throw bad('Этот шаблон сделан для строк базы, а не для заявок');
    const topic = await rowTopic(tx, o.rowId);
    if (topic.row!.baseId !== source.baseId) throw bad('Этот шаблон сделан для строк другой базы');
    return createDocument(tx, { paper, topic, requestId: o.requestId, rowId: o.rowId, formats: wanted, userId: u.id, before: o.before, again: o.again });
  }
  /** Ответ приходит, когда файлы готовы. before: новая версия этого документа с тем же номером. wait false: не ждать, файлы соберёт очередь. */
  app.post('/documents', async (req): Promise<PaperMade> => {
    const u = me(req);
    const b = read(z.object({ paperId: uuid, rowId: uuid.optional(), requestId: uuid.optional(), formats, before: uuid.optional(), wait: z.boolean().default(true) }), req.body);
    const { id } = await atomic(sql, async (tx) => {
      const before = b.before ? await working(tx, u, b.before) : undefined;
      if (!before && !b.rowId === !b.requestId) throw bad('Нужна строка или заявка');
      if (!before && !(await sight(tx, u, b)).works) throw forbidden('Документы здесь создаёт тот, кто работает с этой строкой или заявкой');
      if (before && before.paper_id !== b.paperId) throw bad('Новая версия делается по тому же шаблону');
      const [busy] = before ? await tx`select 1 from document_consents where document_id in (select id from documents where first_id = ${before.first_id}) and state = 'open' and waits` : [];
      if (busy) throw conflict('Заявка ждёт, согласен ли клиент с этим документом. Сначала закройте просьбу');
      const d = await make(tx, u, { paperId: b.paperId, rowId: before ? before.row_id : (b.rowId ?? null), requestId: before ? before.request_id : (b.requestId ?? null), formats: b.formats, before });
      await audit(tx, { userId: u.id, action: 'create', entity: 'document', entityId: d.id, title: d.title, data: { template: d.version, edition: d.edition } });
      await touched(tx, d);
      return d;
    });
    if (b.wait) await makeWith(sql, id);
    return view(u, id);
  });
  /** Файлы не собрались: собрать ещё раз под тем же номером. */
  app.post('/documents/:id/retry', async (req): Promise<PaperMade> => {
    const u = me(req);
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      const d = await working(tx, u, id);
      if (d.status !== 'failed') throw conflict('Этот документ уже собран');
      if (d.step_id) throw bad('Этот документ делает заявка: нажмите «Повторить» в ней');
      await make(tx, u, { paperId: d.paper_id, rowId: d.row_id, requestId: d.request_id, again: d });
    });
    await makeWith(sql, id);
    return view(u, id);
  });

  // ——— Согласие ———

  app.post('/documents/:id/consent', async (req): Promise<{ consent: ConsentView; sent: boolean }> => {
    const u = me(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ contact: z.string().max(100).optional(), address: z.string().trim().max(300).optional() }).refine((x) => !!x.contact !== !!x.address, 'Выберите, куда прислать код'), req.body);
    const { consent, sent } = await atomic(sql, async (tx) => {
      const d = await working(tx, u, id);
      let to: Contact;
      if (b.address) to = await contactFrom(tx, b.address);
      else {
        const known = (await contacts(tx, u, d)).find((c) => c.id === b.contact);
        if (!known) throw bad('Этого контакта больше нет. Выберите другой');
        to = await known.contact();
      }
      const r = await askConsent(tx, d, to, { userId: u.id });
      await touched(tx, d);
      return r;
    });
    return { consent: await viewConsent(sql, consent, true), sent };
  });
  /** Просьба больше не нужна: ссылка перестаёт работать, а заявка, которая ждала ответа, идёт по ветке «Не согласился». */
  app.post('/consents/:id/close', async (req) => {
    const u = me(req);
    const { id } = read(one, req.params);
    await atomic(sql, async (tx) => {
      const [c] = await tx<ConsentRecord[]>`select * from document_consents where id = ${id}`;
      if (!c) throw missing('Такой просьбы нет');
      const d = await working(tx, u, c.document_id);
      const run = c.waits && d.request_id ? await Run.load(tx, d.request_id, u.id) : null;
      const [mine] = await tx`update document_consents set state = 'closed', answered_at = now() where id = ${id} and state = 'open' returning id`;
      if (!mine) throw conflict('Клиент уже ответил или просьбу закрыли раньше');
      await audit(tx, { userId: u.id, action: 'close_consent', entity: 'document', entityId: d.id, title: d.title });
      await touched(tx, d);
      const token = run?.token(d.step_id!, d.visit!);
      if (!run?.open || token?.wait !== 'consent') return;
      const step = run.step(d.step_id!);
      if (step.kind !== 'paper') return;
      await run.guard(token, () => consentDone(run, run.token(d.step_id!, d.visit!)!, step, null));
      await run.go();
    });
    return { ok: true };
  });
}
