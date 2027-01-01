import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isObj, type ConfigSource, type PartInfo, type Setup } from '@crm/shared/config/doc';
import { read } from '../../core/read.ts';
import { me, need } from '../../core/access.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { needFresh } from '../auth/session.ts';
import { tr } from '@crm/shared/i18n';
import { isAdmin } from '@crm/shared/rights';
import { allowed, applyConfig, exportDoc, openNames, planConfig, type RunOptions } from './engine.ts';
import { listHistory, undoDoc } from './history.ts';
import { configParts } from './registry.ts';
import { docSchema } from './schema.ts';
import { contentsOf, listTemplates, loadTemplate, seeTemplate } from './templates.ts';
import { upgradeDoc } from './versions.ts';

const text = (max: number) => z.string().trim().max(max);
const pick = z.array(z.string().max(200)).max(2000);
/** Что применяем: присланный документ, шаблон или откат записи истории. */
const target = z.object({
  doc: z.unknown().optional(), templateId: z.string().max(60).optional(), undo: z.number().int().positive().optional(),
  /** Название файла: попадёт в историю. */
  label: text(200).default(''),
  /** Только эти разделы документа. */
  parts: z.array(z.string().max(60)).max(100).optional(),
  publish: z.union([z.boolean(), z.array(z.string().max(120)).max(500)]).default(false),
  /** Добавить примеры строк, которые принёс шаблон или файл. */
  examples: z.boolean().default(false),
});
const STEPS = ['brand', 'currency', 'template', 'people'] as const;

export default async function routes(app: FastifyInstance) {
  const { sql } = app;

  async function resolve(req: Parameters<typeof need>[0], b: z.infer<typeof target>): Promise<{ doc: unknown; o: RunOptions; source: ConfigSource; label: string; undoOf?: number }> {
    const user = need(req, 'settings');
    if (b.undo) {
      const u = await sql.begin((tx) => undoDoc(tx, user, b.undo!));
      return { doc: u.doc, o: { publish: b.publish, soft: true, notes: u.notes, rows: u.rows }, source: 'undo', label: u.label, undoOf: b.undo };
    }
    const { doc, notes } = b.templateId ? await loadTemplate(sql, b.templateId) : { doc: upgradeDoc(b.doc), notes: undefined };
    const parts = b.parts ? Object.fromEntries(Object.entries(doc.parts).filter(([k]) => b.parts!.includes(k))) : doc.parts;
    return { doc: { ...doc, parts }, o: { publish: b.publish, examples: b.examples, notes }, source: b.templateId ? 'template' : 'file', label: b.templateId ? doc.name! : b.label || (doc.name ?? '') };
  }

  /** Разделы и объекты, которые этот человек может выгрузить. */
  app.get('/config/parts', async (req): Promise<PartInfo[]> => {
    const user = need(req, 'settings');
    return (await sql.begin(async (tx) => {
      const names = await openNames(tx);
      const ref = (part: string, id: string | null | undefined) => (id && names.key(part, id) ? `${part}.${names.key(part, id)}` : null);
      const out: PartInfo[] = [];
      for (const p of configParts()) {
        const ok = allowed(user, p);
        const seen = ok ? await p.visible?.({ db: tx, names, ref }, user) : undefined;
        const items = ok && !p.single ? names.live(p.key).filter((x) => !seen || seen.includes(x.key)).map((x) => ({ key: x.key, name: x.name })) : [];
        out.push({ key: p.key, title: p.title, about: p.about, single: !!p.single, allowed: ok, items });
      }
      return out;
    })) as PartInfo[];
  });
  app.get('/config/schema', async (req) => {
    need(req, 'settings', 'agents');
    const { parts } = read(z.object({ parts: z.string().max(500).optional() }), req.query);
    return docSchema(parts?.split(','));
  });
  /** pick: разделы и адреса объектов, вместе с ними выгружается всё нужное. Без него: всё, что доступно. */
  app.post('/config/export', async (req) => {
    const user = need(req, 'settings');
    const b = read(z.object({ pick: pick.optional(), name: text(100).optional(), about: text(1000).optional() }), req.body);
    const doc = await exportDoc(sql, user, b);
    await audit(sql, { userId: user.id, action: 'export', entity: 'config', title: b.name || tr('Настройка системы') });
    return doc;
  });

  app.post('/config/plan', async (req) => {
    const user = need(req, 'settings');
    const x = await resolve(req, read(target, req.body));
    return (await planConfig(app, user, x.doc, { ...x.o, only: true })).plan;
  });
  app.post('/config/apply', async (req) => {
    const user = need(req, 'settings');
    const b = read(target.extend({ stamp: z.string().min(1, 'Сначала посмотрите, что изменится').max(100) }), req.body);
    const x = await resolve(req, b);
    // Документ может ослабить вход всем, поэтому здесь та же проверка, что и на странице «Вход».
    if (isObj(x.doc) && isObj(x.doc.parts) && 'signin' in x.doc.parts) needFresh(req);
    const r = await applyConfig(app, user, x.doc, { ...x.o, stamp: b.stamp, source: x.source, label: x.label, undoOf: x.undoOf, stale: !!req.session && !req.session.fresh });
    return { historyId: r.historyId, plan: r.plan, returned: r.returned };
  });

  // ——— История ———

  app.get('/config/history', async (req) => {
    const user = need(req, 'settings');
    const q = read(z.object({ before: z.coerce.number().int().positive().optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }), req.query);
    return listHistory(sql, user, q);
  });

  // ——— Шаблоны ———

  app.get('/config/templates', async (req) => {
    return listTemplates(sql, need(req, 'settings'));
  });
  app.get('/config/templates/:id', async (req) => {
    return (await seeTemplate(sql, need(req, 'settings'), read(z.object({ id: z.string().max(60) }), req.params).id, { whole: true })).doc;
  });
  /** Из текущей системы (pick) или из файла (doc). */
  app.post('/config/templates', async (req) => {
    const user = need(req, 'settings');
    const b = read(z.object({ name: text(100).min(1, 'Напишите название'), about: text(1000).default(''), pick: pick.optional(), doc: z.unknown().optional() }), req.body);
    const doc = b.doc === undefined ? await exportDoc(sql, user, { pick: b.pick }) : upgradeDoc(b.doc);
    if (!contentsOf(doc).length) throw bad('В шаблоне ничего нет. Выберите хотя бы один раздел');
    return sql.begin(async (tx) => {
      const [same] = await tx`select 1 from config_templates where lower(name) = lower(${b.name})`;
      if (same) throw conflict('Шаблон с таким названием уже есть');
      const [t] = await tx<{ id: string }[]>`insert into config_templates (name, about, doc, created_by) values (${b.name}, ${b.about}, ${JSON.stringify({ version: doc.version, parts: doc.parts, ...(doc.examples ? { examples: doc.examples } : {}) })}::text::json, ${user.id}) returning id`;
      await audit(tx, { userId: user.id, action: 'create', entity: 'template', entityId: t.id, title: b.name });
      return { id: t.id };
    });
  });
  app.delete('/config/templates/:id', async (req) => {
    const user = need(req, 'settings');
    const { id } = read(z.object({ id: z.guid('Готовый шаблон удалить нельзя') }), req.params);
    await sql.begin(async (tx) => {
      const [t] = await tx`delete from config_templates where id = ${id} returning name`;
      if (!t) throw missing('Такого шаблона нет');
      await audit(tx, { userId: user.id, action: 'delete', entity: 'template', entityId: id, title: t.name });
    });
    return { ok: true };
  });

  // ——— Первый запуск ———

  /** Пройден последний шаг: первая настройка позади, даже если «Начать работу» так и не нажали. Иначе «Главная» каждый раз открывала бы мастер. */
  const closed = (s: Setup): Setup => ({ ...s, fresh: s.fresh && STEPS.some((k) => !s.done.includes(k) && !s.skipped.includes(k)) });
  const loadSetup = async (): Promise<Setup> => {
    const [s] = await sql`select value from settings where key = 'setup'`;
    const v = isObj(s?.value) ? s.value : {};
    const list = (x: unknown) => (Array.isArray(x) ? STEPS.filter((k) => x.includes(k)) : []);
    // Нет записи: система стоит давно или наполнена без мастера.
    return closed({ fresh: v.fresh === true, done: list(v.done), skipped: list(v.skipped) });
  };
  app.get('/config/setup', async (req): Promise<Setup> => {
    if (!isAdmin(me(req).access)) throw forbidden();
    return loadSetup();
  });
  app.put('/config/setup', async (req): Promise<Setup> => {
    if (!isAdmin(me(req).access)) throw forbidden();
    const steps = z.array(z.enum(STEPS)).max(10);
    const b = read(z.object({ fresh: z.boolean(), done: steps, skipped: steps }).partial(), req.body);
    const next = closed({ ...(await loadSetup()), ...b });
    await sql`insert into settings (key, value) values ('setup', ${sql.json(next as never)}) on conflict (key) do update set value = excluded.value`;
    return next;
  });
}
