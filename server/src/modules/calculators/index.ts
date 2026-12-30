// Калькуляторы: сборка, версии, доступ и расчёт тех, в которых есть код. Файлы миграций: 33x.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CALC_FIELD_TYPES, CALC_LINE_TYPES, calculatorProblems, CODE_BYTES, type CalcLine, type CalculatorDef, type CalculatorItem } from '@crm/shared/calculator';
import { lineDiff } from '@crm/shared/code';
import type { RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { buildsCalculators, calculatorVisible, can } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { me, type SessionUser } from '../../core/access.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { cleanData } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { fresh, syntaxError } from '../engine/code/sandbox.ts';
import { getTask } from '../engine/read.ts';
import { alone } from '../processes/code.ts';
import './config-part.ts';
import { calculateAll, calculatorDef, withoutCode } from './store.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const id = z.string().regex(/^[\w-]{1,60}$/);
const label = z.string().max(300);
const money = { currency: z.string().max(10).optional(), currencyField: id.optional() };
export const defSchema = z.object({
  fields: z.array(z.object({
    id, name: label, type: z.enum(CALC_FIELD_TYPES), required: z.boolean().optional(), hint: z.string().max(1000).optional(), ...money,
    options: z.array(z.object({ id, label, color: z.string().max(20).optional() })).max(300).optional(), default: z.union([z.string().max(1000), z.number(), z.boolean()]).optional(),
  })).max(60),
  lines: z.array(z.object({
    id, name: label, type: z.enum(CALC_LINE_TYPES), ...money, expr: z.string().max(5000), show: z.enum(['big', 'row', 'hidden']), hint: z.string().max(1000).optional(),
    code: z.object({ inputs: z.array(z.object({ name: z.string().max(60), ref: id })).max(50), text: z.string().max(CODE_BYTES * 2) }).optional(),
  })).max(100),
  note: z.string().max(5000),
});
const body = z.object({
  name: z.string().trim().min(1, 'Напишите название').max(120, 'Слишком длинное название'), about: z.string().trim().max(2000).default(''), icon: z.string().max(40).default('calculator'), def: defSchema,
});

interface Row {
  id: string;
  name: string;
  about: string;
  icon: string;
  version: number;
  created_by: string | null;
  archived_at: Date | null;
  def: CalculatorDef;
}
const select = (db: Db) => db`select c.id, c.name, c.about, c.icon, c.version, c.created_by, c.archived_at, v.def from calculators c join calculator_versions v on v.calculator_id = c.id and v.version = c.version`;
const changed = (tx: Db) => emit(tx, 'push', { userIds: 'all', topic: 'calculators' });
const lineMark = (l: CalcLine | undefined) => (l?.code ? JSON.stringify([l.code.text, l.code.inputs, l.type]) : '');

export default async function calculators(app: FastifyInstance) {
  const { sql } = app;

  const builder = (u: SessionUser): SessionUser => {
    if (!buildsCalculators(u.access)) throw forbidden('Собирать калькуляторы может тот, кто настраивает разделы меню или процессы');
    return u;
  };
  const toItem = (u: SessionUser, c: Row): CalculatorItem => ({
    id: c.id, name: c.name, about: c.about, icon: c.icon, version: c.version, archived: !!c.archived_at, def: buildsCalculators(u.access) ? c.def : withoutCode(c.def),
  });
  const sees = (u: SessionUser, c: { id: string; archived_at: Date | null }) => buildsCalculators(u.access) || (!c.archived_at && calculatorVisible(u.access, c.id));

  /** Проверяет описание целиком и право на код: новый и изменённый код вносит только тот, у кого оно есть. */
  async function check(u: SessionUser, def: CalculatorDef, before: CalculatorDef | null): Promise<void> {
    const wrong = calculatorProblems(def);
    const old = new Map(before?.lines.map((l) => [l.id, lineMark(l)]));
    for (const l of def.lines) {
      if (!l.code || old.get(l.id) === lineMark(l) || wrong[l.id]) continue;
      if (!can(u.access, 'code')) throw forbidden(tr('Строка «{name}» считается кодом. Чтобы добавить или изменить код, нужно право «Добавлять код в процессы»', { name: l.name }));
      const text = await syntaxError(l.code.text);
      if (text) wrong[l.id] = text;
    }
    const list = Object.values(wrong);
    if (list.length) throw bad(list.length === 1 ? list[0] : tr('Исправьте замечания: {text}', { text: list.slice(0, 3).join('; ') }), wrong);
  }
  async function journal(tx: Db, u: SessionUser, c: { id: string; name: string }, before: CalculatorDef | null, after: CalculatorDef): Promise<void> {
    const ids = new Set([...(before?.lines ?? []), ...after.lines].map((l) => l.id));
    for (const lineId of ids) {
      const [a, b] = [before?.lines.find((l) => l.id === lineId), after.lines.find((l) => l.id === lineId)];
      if (lineMark(a) !== lineMark(b)) await audit(tx, { userId: u.id, action: 'change_code', entity: 'calculator', entityId: c.id, title: `${c.name}: ${(b ?? a)!.name}`, data: { diff: lineDiff(a?.code?.text ?? '', b?.code?.text ?? '') } });
    }
  }

  app.get('/calculators', async (req): Promise<CalculatorItem[]> => {
    const u = me(req);
    const { archived } = read(z.object({ archived: z.string().optional() }), req.query);
    const list = await sql<Row[]>`${select(sql)} where c.archived_at is ${archived ? sql`not null` : sql`null`} order by c.position, c.created_at`;
    return list.filter((c) => sees(u, c)).map((c) => toItem(u, c));
  });
  /** Прошлая версия нужна процессу, который опубликовали до правки калькулятора. */
  const versioned = z.object({ version: z.coerce.number().int().min(1).optional() });
  const open = async (u: SessionUser, calculatorId: string, version?: number): Promise<Row> => {
    const [c] = await sql<Row[]>`${select(sql)} where c.id = ${calculatorId}`;
    if (!c || !sees(u, c)) throw missing('Такого калькулятора нет или он вам не открыт');
    if (!version || version === c.version) return c;
    const def = await calculatorDef(sql, c.id, version);
    if (!def) throw missing('Такой версии калькулятора нет');
    return { ...c, version, def };
  };
  app.get('/calculators/:id', async (req): Promise<CalculatorItem> => {
    const u = me(req);
    return toItem(u, await open(u, read(one, req.params).id, read(versioned, req.query).version));
  });

  app.post('/calculators', async (req) => {
    const u = builder(me(req));
    const b = read(body, req.body);
    const def = b.def as CalculatorDef;
    await check(u, def, null);
    return sql.begin(async (tx) => {
      const [c] = await tx<{ id: string }[]>`insert into calculators (name, about, icon, position, created_by)
        values (${b.name}, ${b.about}, ${b.icon}, (select coalesce(max(position), -1) + 1 from calculators), ${u.id}) returning id`;
      await tx`insert into calculator_versions (calculator_id, version, def, saved_by) values (${c.id}, 1, ${tx.json(def as never)}, ${u.id})`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'calculator', entityId: c.id, title: b.name });
      await journal(tx, u, { id: c.id, name: b.name }, null, def);
      await changed(tx);
      return { id: c.id, version: 1 };
    });
  });
  /** version: с какой версии начали правку. Если калькулятор тем временем изменили, чужая работа не затирается. */
  app.patch('/calculators/:id', async (req) => {
    const u = builder(me(req));
    const { id: calculatorId } = read(one, req.params);
    const b = read(body.partial().extend({ about: z.string().trim().max(2000).optional(), icon: z.string().max(40).optional(), version: z.number().int().optional() }), req.body);
    const [now] = await sql<Row[]>`${select(sql)} where c.id = ${calculatorId}`;
    if (!now) throw missing('Такого калькулятора нет');
    if (b.def) await check(u, b.def as CalculatorDef, now.def);
    return sql.begin(async (tx) => {
      const [c] = await tx<Row[]>`${select(tx)} where c.id = ${calculatorId} for update of c`;
      if (c.archived_at) throw conflict('Калькулятор в архиве. Сначала верните его');
      if (c.version !== (b.version ?? now.version)) throw conflict('Калькулятор уже изменил кто-то другой. Откройте свежую версию и повторите правку');
      const name = b.name ?? c.name;
      const [{ same }] = b.def ? await tx<{ same: boolean }[]>`select ${tx.json(b.def as never)}::jsonb = ${tx.json(c.def as never)}::jsonb as same` : [{ same: true }];
      const version = same ? c.version : c.version + 1;
      if (!same) {
        await tx`insert into calculator_versions (calculator_id, version, def, saved_by) values (${c.id}, ${version}, ${tx.json(b.def as never)}, ${u.id})`;
        await journal(tx, u, { id: c.id, name }, c.def, b.def as CalculatorDef);
      }
      await tx`update calculators set name = ${name}, about = ${b.about ?? c.about}, icon = ${b.icon ?? c.icon}, version = ${version}, updated_at = now() where id = ${c.id}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'calculator', entityId: c.id, title: name, data: { version } });
      await changed(tx);
      return { id: c.id, version };
    });
  });
  const archive = (on: boolean) => async (req: Parameters<typeof me>[0]) => {
    const u = builder(me(req));
    const { id: calculatorId } = read(one, req.params);
    return sql.begin(async (tx) => {
      const [c] = await tx<{ name: string }[]>`update calculators set archived_at = ${on ? tx`now()` : null}, updated_at = now() where id = ${calculatorId} returning name`;
      if (!c) throw missing('Такого калькулятора нет');
      await audit(tx, { userId: u.id, action: on ? 'archive' : 'restore', entity: 'calculator', entityId: calculatorId, title: c.name });
      await changed(tx);
      return { ok: true };
    });
  };
  app.post('/calculators/:id/archive', archive(true));
  app.post('/calculators/:id/restore', archive(false));
  app.put('/calculators/order', async (req) => {
    const u = builder(me(req));
    const { ids } = read(z.object({ ids: z.array(uuid).max(1000) }), req.body);
    await sql.begin(async (tx) => {
      for (const [i, calculatorId] of ids.entries()) await tx`update calculators set position = ${i} where id = ${calculatorId}`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'calculator', title: tr('Порядок калькуляторов') });
      await changed(tx);
    });
    return { ok: true };
  });

  // ——— Расчёт на сервере: нужен, когда в калькуляторе есть код ———

  const values = z.record(z.string().max(60), z.json());
  const reply = async (u: SessionUser, def: CalculatorDef, data: RowData) => {
    const r = await alone(u.id, () => calculateAll(def, cleanData(def.fields, data), fresh(), `user:${u.id}`));
    const shown = new Set(def.lines.filter((l) => l.show !== 'hidden').map((l) => l.id));
    const builds = buildsCalculators(u.access);
    // Промежуточные строки и вывод кода нужны только тому, кто калькулятор собирает.
    const keep = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).filter(([k]) => builds || shown.has(k)));
    return { values: keep(r.values), errors: keep(r.errors), ...(builds ? { log: r.log, ms: r.ms } : {}) };
  };
  app.post('/calculators/:id/run', async (req) => {
    const u = me(req);
    const { id: calculatorId } = read(one, req.params);
    const b = read(versioned.extend({ data: values }), req.body);
    return reply(u, (await open(u, calculatorId, b.version)).def, b.data);
  });
  /** Проба описания, которое ещё не сохранили. */
  app.post('/calculators/try', async (req) => {
    const u = builder(me(req));
    const b = read(z.object({ def: defSchema, data: values }), req.body);
    if (b.def.lines.some((l) => l.code) && !can(u.access, 'code')) throw forbidden('Чтобы выполнять код, нужно право «Добавлять код в процессы»');
    return reply(u, b.def as CalculatorDef, b.data);
  });
  /** Предпросмотр на экране задачи. В заявку он не попадает: при ответе всё считается заново. */
  app.post('/tasks/:id/calculate', async (req) => {
    const u = me(req);
    const b = read(z.object({ data: values }), req.body);
    const { calculator } = await getTask(sql, u, read(one, req.params).id);
    const def = calculator && (await calculatorDef(sql, calculator.id, calculator.version));
    if (!def) throw missing('Эта задача уже закрыта');
    return reply(u, def, { ...b.data, ...calculator.fixed });
  });
}
