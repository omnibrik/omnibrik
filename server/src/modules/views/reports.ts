// Отчёты: список, конструктор, просмотр, записи за числом, выгрузка и рассылка.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Json } from '@crm/shared/fields';
import { phrase, tr } from '@crm/shared/i18n';
import { rangeText, reportProblem, type Cell, type Period, type ReportCard, type ReportConfig, type ReportItem, type ReportResult, type ResultRow, type Schedule } from '@crm/shared/report';
import { can, reportVisible } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { me, need, type SessionUser } from '../../core/access.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, everySecond, notify, on } from '../../core/events.ts';
import type { Db, Sql } from '../../db.ts';
import { afterRun, loadWorkdays, nextRun } from '../engine/time.ts';
import { sendSheets, type Sheet } from '../finance/common.ts';
import { auditReport, drillReport, reading, runReport } from './run.ts';
import { configSchema, periodSchema, scheduleSchema, toConfig } from './schema.ts';
import { closed, fieldsInFilter, getSource, listSources } from './sources.ts';

const one = z.object({ id: z.guid('Такого отчёта нет') });
const head = z.object({ name: z.string().trim().min(1, 'Напишите название').max(120, 'Слишком длинное название'), about: z.string().trim().max(2000).default('') });
/** Смотрящий выбирает только период. По какой дате отбирать, решает отчёт. */
export const look = periodSchema.pick({ kind: true, from: true, to: true, days: true }).optional();
const key = z.string().max(200).nullable();
export const drill = z.object({
  /** Ключи групп по порядку. { any: true }: любая группа. */
  keys: z.array(z.union([key, z.object({ any: z.literal(true) }).transform(() => undefined)])).max(2).default([]), measure: z.string().max(40).optional(), stage: z.string().max(80).optional(),
  limit: z.number().int().min(1).max(200).default(50), offset: z.number().int().min(0).max(1_000_000).default(0),
});
export interface ReportRow {
  id: string;
  name: string;
  about: string;
  config: ReportConfig;
  schedule: Schedule | null;
  version: number;
  archived_at: Date | null;
}
export const buildsReports = (u: SessionUser) => can(u.access, 'reports');
/** Черновик считает и тот, кто собирает разделы: там отчёт может жить прямо в блоке. */
const needDraft = (req: Parameters<typeof need>[0]) => need(req, 'reports', 'sections');

/** Отчёт, открытый человеку. Закрытый неотличим от несуществующего. */
export async function openReport(db: Db, u: SessionUser, id: string): Promise<ReportRow> {
  const [r] = await db<ReportRow[]>`select id, name, about, config, schedule, version, archived_at from reports where id = ${id}`;
  if (!r || (!buildsReports(u) && (r.archived_at || !reportVisible(u.access, r.id)))) throw missing(tr('Такого отчёта нет или он вам не открыт'));
  return r;
}
const fieldsOf = (c: ReportConfig) => [...new Set([c.period.field, ...c.groups.map((g) => g.field), ...c.measures.flatMap((m) => [m.field, ...fieldsInFilter(m.filter)]), ...fieldsInFilter(c.filter), c.funnel?.field === 'step' ? null : c.funnel?.field].filter((x): x is string => !!x))];
/** Проверяет отчёт перед сохранением и черновиком. */
export async function checkReport(db: Db, u: SessionUser, c: ReportConfig): Promise<void> {
  const s = await getSource(c.source).open(db, u, c.of);
  const known = c.view === 'funnel' && c.funnel?.field === 'step' ? [...s.info.fields, { id: 'step', name: tr('Шаги процесса'), type: 'list' as const }] : s.info.fields;
  const problem = reportProblem(c, known);
  if (problem) throw bad(problem);
  if (fieldsOf(c).some((id) => !s.columns.has(id))) throw closed();
}

// ——— Рассылка ———

async function planNext(db: Db, s: Schedule | null, after = new Date()): Promise<Date | null> {
  return s && s.roleIds.length ? nextRun({ kind: 'schedule', every: s.every, day: s.day, time: s.time }, after, await loadWorkdays(db)) : null;
}
/** Поменяли часовой пояс, рабочие дни или праздники: десять утра теперь в другой час. То, чему уже пора, придёт как было. */
on('report_hours', async (tx) => {
  for (const r of await tx<ReportRow[]>`select id, name, schedule from reports where next_at > now() and archived_at is null for update`) await tx`update reports set next_at = ${await planNext(tx, r.schedule)} where id = ${r.id}`;
});
/** Роли, которые этот отчёт открывают. */
const seeing = (db: Db, reportId: string) => db`select r.id from roles r left join grants own on own.role_id = r.id and own.object = 'report' and own.object_id = ${reportId}
  left join grants every on every.role_id = r.id and every.object = 'report' and every.object_id = '*'
  where r.is_admin or coalesce(own.rights, every.rights) ->> 'view' = 'true' or exists (select 1 from grants c where c.role_id = r.id and c.object = 'cap' and c.object_id = 'reports')`;
/** Строка отчёта заблокирована до конца отправки, а время следующей записывается вместе с уведомлениями: двух одинаковых рассылок не бывает. */
export async function reportsTick(sql: Sql): Promise<void> {
  for (let i = 0; i < 50; i++) {
    const [due] = await sql`select 1 from reports where next_at <= now() and archived_at is null limit 1`;
    if (!due) return;
    await sql.begin(async (tx) => {
      const [r] = await tx<(ReportRow & { next_at: Date })[]>`select id, name, schedule, next_at from reports where next_at <= now() and archived_at is null order by next_at limit 1 for update skip locked`;
      if (!r) return;
      const people = r.schedule ? await tx<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id
        where u.status = 'active' and ur.role_id::text = any(${r.schedule.roleIds}) and exists (select 1 from user_roles x where x.user_id = u.id and x.role_id in (${seeing(tx, r.id)}))` : [];
      await notify(tx, people.map((p) => p.id), phrase('Готов отчёт «{name}»', { name: r.name }), `/reports/${r.id}`, 'report');
      await tx`update reports set next_at = ${await planNext(tx, r.schedule, afterRun(r.next_at))} where id = ${r.id}`;
    });
  }
}

// ——— Выгрузка ———

/** Таблица отчёта: как на экране, но без сокращений. Разные валюты в отдельных колонках, чтобы их нельзя было сложить по ошибке. */
function sheetOf(name: string, r: ReportResult): Sheet {
  if (r.funnel) {
    return {
      name, rows: r.funnel.map((s, i) => ({ ...s, of: r.funnel![0].count, before: i ? r.funnel![i - 1].count : null })),
      columns: [
        { name: tr('Этап'), width: 34, get: (s) => s.label }, { name: tr('Дошли'), get: (s) => s.count }, { name: tr('Сейчас на этапе'), get: (s) => s.now },
        { name: tr('От начала, %'), get: (s) => (s.of ? round((s.count / s.of) * 100) : null) }, { name: tr('С прошлого этапа, %'), get: (s) => (s.before ? round((s.count / s.before) * 100) : null) }, { name: tr('Потеряно'), get: (s) => (s.before === null ? null : s.before - s.count) },
      ],
    };
  }
  interface Line { labels: string[]; cells: Cell[]; prev?: Cell[]; row?: ResultRow }
  const lines: Line[] = [];
  const list = [...r.rows, ...(r.rest ? [r.rest] : [])];
  const flat = r.groups.length === 2;
  for (const x of list) {
    if (!flat) lines.push({ labels: [x.label], cells: x.cells, prev: x.prev, row: x });
    else for (const c of r.columns) if (x.parts?.[c.key ?? '']) lines.push({ labels: [x.label, c.label], cells: x.parts[c.key ?? ''] });
  }
  lines.push({ labels: r.groups.length ? [tr('Всего')] : [], cells: r.total, prev: r.prevTotal ?? undefined });
  const columns: Sheet<Line>['columns'] = r.groups.map((g, i) => ({ name: g.field.name + (g.step ? `, ${stepName(g.step)}` : ''), width: 34, get: (l) => l.labels[i] ?? null }));
  if (r.view === 'rating') columns.unshift({ name: tr('Место'), width: 8, get: (l) => l.row?.place ?? null });
  r.measures.forEach((m, i) => {
    const codes = [...new Set(lines.flatMap((l) => [...(l.cells[i] ?? []), ...(l.prev?.[i] ?? [])].map((a) => a.c)))].sort();
    for (const [k, title] of [['cells', m.name], ...(r.prevRange && !flat ? [['prev', tr('{name}, прошлый период', { name: m.name })] as const] : [])] as ['cells' | 'prev', string][]) {
      for (const code of codes.length ? codes : [null]) {
        const get = (l: Line) => l[k]?.[i]?.find((a) => a.c === code)?.v ?? null;
        columns.push({ name: codes.length > 1 && code ? `${title}, ${code}` : title, get: code ? get : (l) => { const v = get(l); return v === null ? null : round(v); }, ...(code ? { money: () => code } : {}) });
      }
    }
  });
  if (r.goal !== null && r.view === 'rating') {
    const code = r.total[0]?.[0]?.c ?? null;
    columns.push({ name: tr('Цель'), get: (l) => (l.row ? (l.row.goal ?? null) : r.goal), ...(code ? { money: () => code } : {}) });
  }
  return { name, columns, rows: lines };
}
const round = (v: number) => Math.round(v * 100) / 100;
const stepName = (s: string) => ({ day: tr('по дням'), week: tr('по неделям'), month: tr('по месяцам'), quarter: tr('по кварталам'), year: tr('по годам') })[s] ?? s;
export async function sendReport(sql: Sql, u: SessionUser, reply: FastifyReply, id: string | null, name: string, config: ReportConfig, period?: Partial<Period>) {
  const r = await reading(sql, (tx) => runReport(tx, u, { ...config, limit: 500 }, period));
  if (!r.may.export) throw forbidden(tr('Выгружать данные этой базы вам нельзя'));
  await auditReport(sql, u, config);
  await audit(sql, { userId: u.id, action: 'export', entity: 'report', entityId: id, title: name, data: { rows: r.count, range: r.range } });
  return sendSheets(reply, r.range ? `${name}, ${rangeText(r.range)}` : name, [sheetOf(name, r)]);
}

export default async function reports(app: FastifyInstance) {
  const { sql } = app;
  const changed = (tx: Db) => emit(tx, 'push', { userIds: 'all', topic: 'reports' });
  everySecond(reportsTick);

  const run = async (u: SessionUser, config: ReportConfig, period?: Partial<Period>): Promise<ReportResult> => {
    const r = await reading(sql, (tx) => runReport(tx, u, config, period));
    await auditReport(sql, u, config);
    return r;
  };
  const rows = (u: SessionUser, config: ReportConfig, q: z.infer<typeof drill>, period?: Partial<Period>) =>
    reading(sql, (tx) => drillReport(tx, u, config, q, period));
  const builder = (req: Parameters<typeof need>[0]) => need(req, 'reports');
  const item = (r: ReportRow, source: string): ReportItem => ({ id: r.id, name: r.name, about: r.about, view: r.config.view, source, schedule: r.schedule, archived: !!r.archived_at });
  const card = async (u: SessionUser, r: ReportRow): Promise<ReportCard> => {
    const edit = buildsReports(u);
    const source = (await listSources(sql, u)).find((s) => s.source === r.config.source && (s.of ?? null) === (r.config.of ?? null));
    const seen = edit && r.schedule ? (await seeing(sql, r.id)).map((x) => x.id as string) : [];
    return {
      ...item(r, source?.name ?? ''), schedule: edit ? r.schedule : null, version: r.version, edit, config: edit ? r.config : null, period: r.config.period, blind: edit ? (r.schedule?.roleIds.filter((id) => !seen.includes(id)) ?? []) : [],
    };
  };

  app.get('/reports', async (req): Promise<ReportItem[]> => {
    const u = me(req);
    const all = buildsReports(u);
    const known = await listSources(sql, u);
    const list = await sql<ReportRow[]>`select id, name, about, config, schedule, version, archived_at from reports where ${all ? sql`true` : sql`archived_at is null`} order by lower(name)`;
    return list.flatMap((r) => {
      const source = known.find((s) => s.source === r.config.source && (s.of ?? null) === (r.config.of ?? null));
      // Отчёт по закрытым данным всё равно не посчитается: в списке он только мешал бы. Тому, кто отчёты собирает, видны все.
      if (!all && (!source || !reportVisible(u.access, r.id))) return [];
      return [{ ...item(r, source?.name ?? ''), schedule: all ? r.schedule : null }];
    });
  });
  app.get('/reports/sources', async (req) => listSources(sql, needDraft(req)));
  app.get('/reports/source', async (req) => {
    const q = read(z.object({ source: z.string().max(40), of: z.string().max(80).optional() }), req.query);
    return (await getSource(q.source).open(sql, needDraft(req), q.of ?? null)).info;
  });

  app.post('/reports', async (req) => {
    const u = builder(req);
    const b = read(head.extend({ config: configSchema }), req.body);
    await checkReport(sql, u, toConfig(b.config));
    return sql.begin(async (tx) => {
      const [r] = await tx`insert into reports (name, about, config, created_by) values (${b.name}, ${b.about}, ${tx.json(b.config as never)}, ${u.id}) returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'report', entityId: r.id, title: b.name });
      await changed(tx);
      return { id: r.id as string };
    });
  });
  app.get('/reports/:id', async (req) => {
    const u = me(req);
    return card(u, await openReport(sql, u, read(one, req.params).id));
  });
  app.patch('/reports/:id', async (req) => {
    const u = builder(req);
    const { id } = read(one, req.params);
    const b = read(z.object({ name: head.shape.name, about: head.shape.about, config: configSchema, version: z.number().int() }).partial(), req.body);
    if (b.config) await checkReport(sql, u, toConfig(b.config));
    return sql.begin(async (tx) => {
      const [old] = await tx<ReportRow[]>`select * from reports where id = ${id} for update`;
      if (!old) throw missing(tr('Такого отчёта нет или он вам не открыт'));
      if (b.version !== undefined && b.version !== old.version) throw conflict(tr('Отчёт за это время изменил кто-то ещё. Откройте его заново'));
      await tx`update reports set name = ${b.name ?? old.name}, about = ${b.about ?? old.about}, config = ${tx.json((b.config ?? old.config) as never)}, version = version + 1 where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'report', entityId: id, title: b.name ?? old.name, data: b.config ? { before: old.config as unknown as Json, after: b.config } : undefined });
      await changed(tx);
      return { ok: true, version: old.version + 1 };
    });
  });
  const archive = (on: boolean) => async (req: Parameters<typeof need>[0]) => {
    const u = builder(req);
    const { id } = read(one, req.params);
    return sql.begin(async (tx) => {
      const [r] = await tx<ReportRow[]>`select * from reports where id = ${id} for update`;
      if (!r) throw missing(tr('Такого отчёта нет или он вам не открыт'));
      // За время в архиве срок рассылки прошёл: вернувшийся отчёт начинает с ближайшего.
      await tx`update reports set archived_at = ${on ? new Date() : null}, next_at = ${on ? null : await planNext(tx, r.schedule)} where id = ${id}`;
      await audit(tx, { userId: u.id, action: on ? 'archive' : 'restore', entity: 'report', entityId: id, title: r.name });
      await changed(tx);
      return { ok: true };
    });
  };
  app.delete('/reports/:id', archive(true));
  app.post('/reports/:id/restore', archive(false));

  app.put('/reports/:id/schedule', async (req) => {
    const u = builder(req);
    const { id } = read(one, req.params);
    const { schedule } = read(z.object({ schedule: scheduleSchema.nullable() }), req.body);
    if (schedule && !schedule.roleIds.length) throw bad(tr('Выберите, каким ролям присылать отчёт'));
    return sql.begin(async (tx) => {
      const [r] = await tx<ReportRow[]>`select * from reports where id = ${id} and archived_at is null for update`;
      if (!r) throw missing(tr('Такого отчёта нет или он вам не открыт'));
      if (schedule && (await tx`select 1 from roles where id::text = any(${schedule.roleIds})`).length !== new Set(schedule.roleIds).size) throw missing(tr('Такой роли нет'));
      await tx`update reports set schedule = ${schedule ? tx.json(schedule as never) : null}, next_at = ${await planNext(tx, schedule)} where id = ${id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'report', entityId: id, title: r.name, data: { schedule } });
      await changed(tx);
      return { ok: true };
    });
  });

  // Расчёт живёт под /data: за адресами /reports следит история настройки, а просмотр отчёта ничего в ней не меняет.
  const saved = async (req: Parameters<typeof need>[0]) => {
    const u = me(req);
    return { u, r: await openReport(sql, u, read(one, req.params).id) };
  };
  app.post('/data/reports/:id/run', async (req) => {
    const { u, r } = await saved(req);
    return run(u, r.config, read(z.object({ period: look }), req.body).period);
  });
  app.post('/data/reports/:id/rows', async (req) => {
    const { u, r } = await saved(req);
    const b = read(drill.extend({ period: look }), req.body);
    return rows(u, r.config, b, b.period);
  });
  app.post('/data/reports/:id/export', async (req, reply) => {
    const { u, r } = await saved(req);
    return sendReport(sql, u, reply, r.id, r.name, r.config, read(z.object({ period: look }), req.body).period);
  });

  // Черновик: ещё не сохранённый отчёт или блок раздела.
  const draft = z.object({ config: configSchema, period: look });
  const drafted = async (req: Parameters<typeof need>[0]) => {
    const u = needDraft(req);
    const b = read(draft, req.body);
    await checkReport(sql, u, toConfig(b.config));
    return { u, config: toConfig(b.config), period: b.period };
  };
  app.post('/data/reports/run', async (req) => {
    const { u, config, period } = await drafted(req);
    return run(u, config, period);
  });
  app.post('/data/reports/rows', async (req) => {
    const { u, config, period } = await drafted(req);
    return rows(u, config, read(drill, req.body), period);
  });
}

