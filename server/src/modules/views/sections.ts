// Свои разделы меню: страница из блоков. Что внутри, каждый видит по своим правам.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { later, tr } from '@crm/shared/i18n';
import type { Period, ReportConfig } from '@crm/shared/report';
import { can, sectionVisible } from '@crm/shared/rights';
import { blocksOf, BLOCKS_MAX, type Block, type Layout, type ReportBlock, type SectionCard, type SectionItem } from '@crm/shared/section';
import { read } from '../../core/read.ts';
import { me, need, type SessionUser } from '../../core/access.ts';
import { conflict, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import type { Db } from '../../db.ts';
import { checkBlocks, readBlocks, sightOf, visibleBlocks } from './blocks.ts';
import { drill, look, openReport, sendReport } from './reports.ts';
import { auditReport, drillReport, reading, runReport } from './run.ts';

const one = z.object({ id: z.guid('Такого раздела нет') });
const head = z.object({ name: z.string().trim().min(1, 'Напишите название').max(60, 'Слишком длинное название'), icon: z.string().max(40).default('layout-dashboard') });
const blocks = z.array(z.record(z.string(), z.unknown())).max(BLOCKS_MAX, later(() => tr('Блоков на странице может быть не больше {n}', { n: BLOCKS_MAX })));
interface SectionRow {
  id: string;
  name: string;
  icon: string;
  layout: unknown;
  version: number;
  archived_at: Date | null;
}
const none = () => missing(tr('Такого раздела нет или он вам не открыт'));
const layoutOf = (list: Block[]): Layout => ({ version: 1, blocks: list });

export default async function sections(app: FastifyInstance) {
  const { sql } = app;
  const changed = (tx: Db) => emit(tx, 'push', { userIds: 'all', topic: 'sections' });
  /** Закрытый раздел неотличим от несуществующего. */
  const open = async (u: SessionUser, id: string): Promise<SectionRow> => {
    const [s] = await sql<SectionRow[]>`select id, name, icon, layout, version, archived_at from sections where id = ${id}`;
    if (!s || (!can(u.access, 'sections') && (s.archived_at || !sectionVisible(u.access, s.id)))) throw none();
    return s;
  };

  app.get('/sections', async (req): Promise<SectionItem[]> => {
    need(req, 'sections');
    const list = await sql<SectionRow[]>`select id, name, icon, layout, version, archived_at from sections order by position, name`;
    return list.map((s) => ({ id: s.id, name: s.name, icon: s.icon, blocks: blocksOf(s.layout).length, archived: !!s.archived_at }));
  });
  app.post('/sections', async (req) => {
    const u = need(req, 'sections');
    const b = read(head.extend({ blocks: blocks.default([]) }), req.body);
    const list = readBlocks(b.blocks);
    await checkBlocks(sql, u, list);
    return sql.begin(async (tx) => {
      const [s] = await tx`insert into sections (name, icon, layout, position, created_by) values (${b.name}, ${b.icon}, ${tx.json(layoutOf(list) as never)}, (select coalesce(max(position), -1) + 1 from sections), ${u.id}) returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'section', entityId: s.id, title: b.name });
      await changed(tx);
      return { id: s.id as string };
    });
  });
  app.put('/sections/order', async (req) => {
    const u = need(req, 'sections');
    const { ids } = read(z.object({ ids: z.array(z.guid()).max(500) }), req.body);
    return sql.begin(async (tx) => {
      const list = await tx<{ id: string }[]>`select id from sections order by position, name for update`;
      const order = [...ids.filter((id) => list.some((s) => s.id === id)), ...list.map((s) => s.id).filter((id) => !ids.includes(id))];
      for (const [i, id] of order.entries()) await tx`update sections set position = ${i} where id = ${id} and position <> ${i}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'section', title: tr('Порядок разделов') });
      await changed(tx);
      return { ok: true };
    });
  });

  /** ?edit=1: страница целиком для конструктора. Содержимое блоков, закрытых самому составителю, не приходит. */
  app.get('/sections/:id', async (req): Promise<SectionCard> => {
    const u = me(req);
    const { edit } = read(z.object({ edit: z.literal('1').optional() }), req.query);
    const s = await open(u, read(one, req.params).id);
    const may = can(u.access, 'sections');
    const card = { id: s.id, name: s.name, icon: s.icon, version: s.version, edit: may };
    if (!edit || !may) return { ...card, blocks: await visibleBlocks(sql, u, s.layout), closed: [] };
    const closed = await hidden(sql, u, blocksOf(s.layout));
    return { ...card, blocks: blocksOf(s.layout).map((b) => (closed.has(b.id) ? ({ id: b.id, kind: b.kind, width: b.width, title: b.title } as Block) : b)), closed: [...closed] };
  });
  app.patch('/sections/:id', async (req) => {
    const u = need(req, 'sections');
    const { id } = read(one, req.params);
    const b = read(z.object({ name: head.shape.name, icon: z.string().max(40), blocks, version: z.number().int() }).partial(), req.body);
    return sql.begin(async (tx) => {
      const [old] = await tx<SectionRow[]>`select * from sections where id = ${id} for update`;
      if (!old) throw none();
      if (b.version !== undefined && b.version !== old.version) throw conflict(tr('Раздел за это время изменил кто-то ещё. Откройте его заново'));
      let layout = old.layout;
      if (b.blocks) {
        const before = blocksOf(old.layout);
        const closed = await hidden(tx, u, before);
        const kept = b.blocks.map((x) => (closed.has(String(x.id)) ? { ...before.find((y) => y.id === x.id)!, width: x.width ?? 'full', title: x.title ?? '' } : x));
        const list = readBlocks(kept);
        await checkBlocks(tx, u, list.filter((x) => !closed.has(x.id)));
        layout = layoutOf(list);
      }
      await tx`update sections set name = ${b.name ?? old.name}, icon = ${b.icon ?? old.icon}, layout = ${tx.json(layout as never)}, version = version + 1 where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'section', entityId: id, title: b.name ?? old.name });
      await changed(tx);
      return { ok: true, version: old.version + 1 };
    });
  });
  const archive = (on: boolean) => async (req: Parameters<typeof need>[0]) => {
    const u = need(req, 'sections');
    const { id } = read(one, req.params);
    return sql.begin(async (tx) => {
      const [s] = await tx`update sections set archived_at = ${on ? new Date() : null} where id = ${id} returning name`;
      if (!s) throw none();
      await audit(tx, { userId: u.id, action: on ? 'archive' : 'restore', entity: 'section', entityId: id, title: s.name });
      await changed(tx);
      return { ok: true };
    });
  };
  app.delete('/sections/:id', archive(true));
  app.post('/sections/:id/restore', archive(false));

  // ——— Отчёты внутри страницы: право на них даёт сам раздел, а числа каждый видит свои ———

  const blockReport = async (req: Parameters<typeof need>[0]) => {
    const u = me(req);
    const q = read(z.object({ id: z.guid(), block: z.string().max(40) }), req.params);
    const s = await open(u, q.id);
    const b = blocksOf(s.layout).find((x): x is ReportBlock => x.kind === 'report' && x.id === q.block);
    if (!b) throw none();
    const saved = b.reportId ? await openReport(sql, u, b.reportId) : null;
    const config: ReportConfig | null = saved?.config ?? b.config;
    if (!config || saved?.archived_at) throw none();
    return { u, config, name: b.title || saved?.name || s.name, period: read(z.object({ period: look }), req.body).period as Partial<Period> | undefined };
  };
  app.post('/data/sections/:id/:block/run', async (req) => {
    const { u, config, period } = await blockReport(req);
    const r = await reading(sql, (tx) => runReport(tx, u, config, period));
    await auditReport(sql, u, config);
    return r;
  });
  app.post('/data/sections/:id/:block/rows', async (req) => {
    const { u, config, period } = await blockReport(req);
    const q = read(drill, req.body);
    return reading(sql, (tx) => drillReport(tx, u, config, q, period));
  });
  app.post('/data/sections/:id/:block/export', async (req, reply) => {
    const { u, config, name, period } = await blockReport(req);
    return sendReport(sql, u, reply, null, name, config, period);
  });
}
/** Блоки, данные которых закрыты самому составителю. Незаконченный блок закрытым не считается. */
async function hidden(db: Db, u: SessionUser, list: Block[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const b of list) if (!unfinished(b) && !(await sightOf(db, u, b))) out.add(b.id);
  return out;
}
const unfinished = (b: Block): boolean =>
  (b.kind === 'report' && !b.reportId && !b.config) || (b.kind === 'start' && !b.processIds.length) || (b.kind === 'text' && !b.text.trim()) || ((b.kind === 'base' || b.kind === 'form') && !b.baseId) || (b.kind === 'calculator' && !b.calculatorId);
