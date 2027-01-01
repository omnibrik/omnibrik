// Блоки страницы раздела. Новый блок: registerBlock здесь или в своём модуле, тип в shared/src/section.ts и показ в web/src/pages/sections/blocks.tsx.
import { z } from 'zod';
import { calendarModes, calendarName, CALENDARS } from '@crm/shared/agenda';
import { kindOf } from '@crm/shared/fields';
import { live, mark, tr } from '@crm/shared/i18n';
import { blocksOf, type BaseBlock, type Block, type CalculatorBlock, type FormBlock, type InboxBlock, type ReportBlock, type RequestsBlock, type StartBlock, type TasksBlock, type TextBlock } from '@crm/shared/section';
import { buildsCalculators, calculatorVisible, inboxScope, processGrant } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import { AppError, bad } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { filterSchema, openBase, type Sight } from '../bases/common.ts';
import { published } from '../engine/defs.ts';
import { seesSql } from '../engine/read.ts';
import { checkReport, openReport } from './reports.ts';
import { mayRun } from './run.ts';
import { configSchema, toConfig } from './schema.ts';
import { fieldsInFilter } from './sources.ts';

export interface BlockType<B extends Block = any> {
  kind: B['kind'];
  /** Что это: для документа настройки и ИИ-агента. */
  about: string;
  /** Свойства сверх id, kind, width и title. Имена baseId, processId, processIds, reportId и calculatorId документ настройки переводит в адреса сам. */
  schema: z.ZodRawShape;
  /** Блок глазами человека, без закрытого. null: показать нечего, и о самом блоке он не узнает. */
  sight: (db: Db, user: SessionUser, block: B) => Promise<B | null>;
  /** Проверка перед сохранением. Незаконченный блок сохранить можно, его увидит только составитель. */
  check?: (db: Db, user: SessionUser, block: B) => Promise<void>;
}
const types = new Map<string, BlockType>();
export const registerBlock = <B extends Block>(t: BlockType<B>): void => void types.set(t.kind, live(t));
export const blockTypes = (): BlockType[] => [...types.values()];

const ref = z.string().max(80).nullable().default(null);
const ids = z.string().max(80);
const common = {
  id: z.string().regex(/^[\w-]{1,40}$/).describe('Ключ блока, неповторимый на странице'),
  width: z.enum(['full', 'half', 'third']).default('full').describe('Ширина. full: вся строка, half: половина, third: треть'),
  title: z.string().trim().max(120).default('').describe('Название. Пусто: подставится само'),
};
/** Схема одного блока. Собирается при каждом обращении: части системы добавляют свои блоки после загрузки. */
export const blockSchema = () => z.discriminatedUnion('kind', blockTypes().map((t) => z.object({ ...common, kind: z.literal(t.kind), ...t.schema }).describe(t.about)) as never) as unknown as z.ZodType<Block>;

const id = z.guid();
/** Базу находят и по ключу, а остальное только по номеру. Негодный номер база отвергает вместе со всей страницей. */
const wrongRef = (b: Block): boolean => ['processId', 'reportId', 'calculatorId', 'processIds'].some((k) => [(b as unknown as Record<string, unknown>)[k] ?? []].flat().some((x) => !id.safeParse(x).success));
/** Разбирает блоки по одному, чтобы ошибка называла свой блок. */
export function readBlocks(list: unknown[]): Block[] {
  const schema = blockSchema();
  const out = list.map((x, i) => {
    const r = schema.safeParse(x);
    const title = (x as { title?: unknown } | null)?.title;
    const name = (typeof title === 'string' && title) || String(i + 1);
    if (r.success && wrongRef(r.data)) throw bad(tr('Блок «{name}»: {message}', { name, message: tr('такого объекта нет, выберите его заново') }));
    if (r.success) return r.data;
    throw bad(tr('Блок «{name}»: {message}', { name, message: r.error.issues[0] ? tr(r.error.issues[0].message) : tr('проверьте настройки') }));
  });
  if (new Set(out.map((b) => b.id)).size !== out.length) throw bad('Два блока на странице получили один ключ. Обновите страницу и повторите');
  return out;
}
export async function checkBlocks(db: Db, user: SessionUser, list: Block[]): Promise<void> {
  for (const [i, b] of list.entries()) {
    try {
      await types.get(b.kind)?.check?.(db, user, b);
    } catch (e) {
      if (e instanceof AppError && e.status !== 409) throw new AppError(e.status, e.code, tr('Блок «{title}»: {message}', { title: b.title || i + 1, message: tr(e.message) }));
      throw e;
    }
  }
}
export async function sightOf(db: Db, user: SessionUser, b: Block): Promise<Block | null> {
  const t = types.get(b.kind);
  try {
    return t && !wrongRef(b) ? await t.sight(db, user, b) : null;
  } catch (e) {
    // Объект блока удалили или закрыли: для смотрящего блока нет.
    if (e instanceof AppError) return null;
    throw e;
  }
}
/** Страница глазами человека. */
export async function visibleBlocks(db: Db, user: SessionUser, layout: unknown): Promise<Block[]> {
  const out: Block[] = [];
  for (const b of blocksOf(layout)) {
    const seen = await sightOf(db, user, b);
    if (seen) out.push(seen);
  }
  return out;
}

/** Может ли человек сам начать этот процесс кнопкой. */
async function starts(db: Db, user: SessionUser, id: string): Promise<boolean> {
  const p = await published(db, id);
  return !!p && !p.isBlock && p.def.start.kind === 'button' && processGrant(user.access, p.id, p.kindId).start;
}
const seesAll = (s: Sight, list: (string | null)[]) => list.every((id) => !id || id.startsWith('@') || s.fields.some((x) => x.id === id));

registerBlock<BaseBlock>({
  kind: 'base', about: mark('Строки базы: таблица, доска или календарь'),
  schema: {
    baseId: ref.describe('База'), view: z.enum(['table', 'board', 'calendar']).default('table').describe('Вид. table: таблица, board: доска, calendar: календарь'),
    filter: filterSchema.default({ match: 'all', items: [] }).describe('Условие отбора. Поля этой базы'), field: ref.describe('Поле. Для доски список, для календаря дата'),
    columns: z.array(ids).max(30).default([]).describe('Какие поля показать. Пусто: первые поля базы'),
    calendar: z.enum(CALENDARS).nullable().optional().describe('Каким открыть календарь. month: месяц; week: неделя и day: день по часам, для поля datetime; plan: шахматка, места по строкам и дни по столбцам, для брони по дням. null или нет значения: месяц. Человек может переключить сам'),
    processId: ids.nullable().optional().describe('Что открывает свободное место календаря. Процесс с запуском кнопкой: в его форме уже стоят время или дни и к кому запись, если они берутся из этого поля (slot.same, stay.same). null: форма новой строки. Кому процесс закрыт, получит форму строки'),
  },
  async sight(db, user, b) {
    if (!b.baseId) return null;
    const s = await openBase(db, user, b.baseId, 'view');
    if (!seesAll(s, [...fieldsInFilter(b.filter), b.view === 'table' ? null : b.field])) return null;
    return { ...b, columns: b.columns.filter((id) => seesAll(s, [id])), ...(b.processId && !(await starts(db, user, b.processId)) ? { processId: null } : {}) };
  },
  async check(db, user, b) {
    if (!b.baseId) return;
    const s = await openBase(db, user, b.baseId, 'view');
    if (!seesAll(s, [...fieldsInFilter(b.filter), b.field, ...b.columns])) throw bad('Одного из полей в базе больше нет, либо оно вам недоступно');
    if (b.view !== 'calendar') return;
    const f = s.fields.find((x) => x.id === b.field);
    const modes = f ? calendarModes(kindOf(f), s.fields.some((x) => x.id === f.stay?.until)) : [];
    if (f && b.calendar && !modes.includes(b.calendar)) throw bad(tr('Вид «{mode}» полю «{name}» не подходит. Для него есть: {list}', { mode: calendarName(b.calendar), name: f.name, list: modes.map(calendarName).join(', ') }));
    if (!b.processId) return;
    // Процесс из архива вернётся, а черновик опубликуют. Пока этого нет, свободное место открывает форму строки.
    const [known] = await db<{ name: string }[]>`select name from processes where id = ${b.processId}`;
    if (!known) throw bad('Процесса, который открывает свободное место, нет. Выберите другой');
    const p = await published(db, b.processId);
    if (p && (p.isBlock || p.def.start.kind !== 'button')) throw bad(tr('Процесс «{name}» запускают не кнопкой: свободное место календаря его не откроет. Выберите другой', { name: p.name }));
  },
});

registerBlock<ReportBlock>({
  kind: 'report', about: mark('Отчёт: число, цель, график, сравнение людей и команд, воронка'),
  schema: { reportId: ref.describe('Готовый отчёт. null: отчёт описан в config'), config: configSchema.nullable().default(null).describe('Свой отчёт. Описание прямо в блоке, если reportId не задан') },
  async sight(db, user, b) {
    const saved = b.reportId ? await openReport(db, user, b.reportId) : null;
    if (saved?.archived_at) return null;
    const config = saved?.config ?? b.config;
    if (!config || !(await mayRun(db, user, config))) return null;
    return { ...b, title: b.title || saved?.name || config.measures[0].name, config: null, view: config.view, period: config.period };
  },
  async check(db, user, b) {
    if (b.reportId) await openReport(db, user, b.reportId);
    else if (b.config) await checkReport(db, user, toConfig(b.config as never));
  },
});

registerBlock<CalculatorBlock>({
  kind: 'calculator', about: mark('Калькулятор'), schema: { calculatorId: ref.describe('Калькулятор') },
  async sight(db, user, b) {
    if (!b.calculatorId || !(calculatorVisible(user.access, b.calculatorId) || buildsCalculators(user.access))) return null;
    const [c] = await db`select name from calculators where id = ${b.calculatorId} and archived_at is null`;
    return c ? { ...b, title: b.title || c.name } : null;
  },
});

registerBlock<TasksBlock>({ kind: 'tasks', about: mark('Мои задачи: у каждого свои'), schema: {}, sight: async (_db, _user, b) => b });

registerBlock<StartBlock>({
  kind: 'start', about: mark('Кнопки запуска процессов'), schema: { processIds: z.array(ids).max(12).default([]).describe('Процессы. Кнопку видит тот, кому разрешён запуск') },
  async sight(db, user, b) {
    const open: string[] = [];
    for (const id of b.processIds) if (await starts(db, user, id)) open.push(id);
    return open.length ? { ...b, processIds: open } : null;
  },
});

registerBlock<FormBlock>({
  kind: 'form', about: mark('Форма, которая добавляет строку в базу'), schema: { baseId: ref.describe('База'), fields: z.array(ids).max(60).default([]).describe('Какие поля спросить. Пусто: все, которые человек может заполнить') },
  async sight(db, user, b) {
    if (!b.baseId) return null;
    // Добавлять строки можно и без права видеть чужие.
    const s = await openBase(db, user, b.baseId, 'create');
    const fields = b.fields.filter((id) => s.writable.has(id));
    return b.fields.length && !fields.length ? null : { ...b, title: b.title || s.base.name, fields };
  },
  async check(db, user, b) {
    if (!b.baseId) return;
    const s = await openBase(db, user, b.baseId, 'create');
    const lost = b.fields.length ? s.base.fields.filter((x) => x.required && !b.fields.includes(x.id)) : [];
    if (lost.length) throw bad(tr('Без обязательного поля «{name}» строка не сохранится: добавьте его в форму', { name: lost[0].name }));
  },
});

registerBlock<RequestsBlock>({
  kind: 'requests', about: mark('Список заявок процесса'),
  schema: { processId: ref.describe('Процесс. null: все'), show: z.enum(['open', 'all']).default('open').describe('Какие. open: только в работе, all: все'), mine: z.boolean().default(false).describe('Только свои. Те, где человек участвует') },
  async sight(db, user, b) {
    if (!b.processId) return b;
    const p = await published(db, b.processId);
    if (!p) return null;
    const g = processGrant(user.access, p.id, p.kindId);
    const near = g.watch !== 'none' || g.start || g.edit || (await db`select 1 from requests r where r.process_id = ${p.id} and ${(await seesSql(db, user)).where} limit 1`).length > 0;
    return near ? { ...b, title: b.title || p.name } : null;
  },
});

registerBlock<InboxBlock>({ kind: 'inbox', about: mark('Диалоги с клиентами, которые ждут ответа'), schema: {}, sight: async (_db, user, b) => (inboxScope(user.access) === 'none' ? null : b) });

registerBlock<TextBlock>({ kind: 'text', about: mark('Текст: заголовки, списки и ссылки'), schema: { text: z.string().max(20_000).default('').describe('Текст. Разметка Markdown') }, sight: async (_db, _user, b) => (b.text.trim() ? b : null) });
