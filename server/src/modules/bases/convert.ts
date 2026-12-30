// Перевод значений в другой тип и разбор текста из файлов: общее для смены типа поля и импорта.
import { currencyList, currencyOf } from '@crm/shared/money';
import { isEmpty, kindOf, parseValue, toHuman, type FieldDef, type Json, type Parsed, type RowData } from '@crm/shared/fields';
import { withUsers } from '@crm/shared/formula';
import { tr } from '@crm/shared/i18n';
import type { SessionUser } from '../../core/access.ts';
import { gather, gatherWhole, putGathered } from '../../core/rollup.ts';
import { withFormulas } from '../../core/rows.ts';
import { asJson, type Db } from '../../db.ts';
import { openBase, rowsWhere, titleOf } from './common.ts';

const key = (s: string) => s.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');

/** Местное время часового пояса → UTC. */
function zoned(y: number, mo: number, d: number, h: number, mi: number, tz: string): Date {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(wall);
  const n = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return new Date(wall - (Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute')) - wall));
}
/** «25.12.2026 14:30», «2026-12-25 14:30» и «12/25/2026 2:30 PM» по часам человека. */
export function parseMoment(text: string, tz: string): string | null {
  const s = text.trim();
  if (/T.*(Z|[+-]\d\d:?\d\d)$/.test(s)) return Number.isNaN(Date.parse(s)) ? null : new Date(s).toISOString();
  const time = /(?:^|[ T])(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:\s*([ap])\.?m\.?)?$/i.exec(s);
  // 12 AM это полночь, а 12 PM полдень.
  const half = time?.[3]?.toLowerCase();
  if (half && (Number(time![1]) < 1 || Number(time![1]) > 12)) return null;
  const hour = Number(time?.[1] ?? 0);
  const date = parseValue({ id: '', name: '', type: 'date' }, time ? s.slice(0, time.index).replace(/,$/, '') : s);
  if (!date.ok || !date.value || (time && (hour > 23 || Number(time[2]) > 59))) return null;
  const [y, m, d] = String(date.value).split('-').map(Number);
  return zoned(y, m, d, half ? (hour % 12) + (half === 'p' ? 12 : 0) : hour, Number(time?.[2] ?? 0), tz).toISOString();
}

/** Валюта, написанная рядом с суммой: «100 $», «20 USDT», «€5». */
export function currencyInText(text: string): string | null {
  const mark = text.replace(/[\d.,+\-\s\u00a0\u202f']/g, '').toLowerCase();
  return mark ? (currencyList().find((c) => c.code.toLowerCase() === mark || c.symbol.toLowerCase() === mark)?.code ?? null) : null;
}

/** data: соседние значения строки, из них берётся валюта суммы. */
export type TextParser = (field: FieldDef, text: string, data?: RowData) => Parsed;
/** Разбирает текст в значение поля. Сотрудников, команды и строки других баз ищет по названию. */
export async function textParser(db: Db, user: SessionUser, fields: FieldDef[], tz = 'UTC'): Promise<TextParser> {
  // Одинаковые названия неоднозначны: null вместо случайного выбора.
  const index = (pairs: [string, string][]) => {
    const m = new Map<string, string | null>();
    for (const [name, id] of pairs) m.set(key(name), m.has(key(name)) && m.get(key(name)) !== id ? null : id);
    return m;
  };
  const maps = new Map<string, Map<string, string | null>>();
  if (fields.some((f) => f.type === 'user')) maps.set('user', index((await db`select id, name, login from users where status = 'active'`).flatMap((x) => [[x.name, x.id], [x.login, x.id]] as [string, string][])));
  if (fields.some((f) => f.type === 'team')) maps.set('team', index((await db`select id, name from teams where archived_at is null`).map((x) => [x.name, x.id])));
  for (const baseId of new Set(fields.filter((f) => f.type === 'link').map((f) => f.linkBaseId))) {
    const s = baseId ? await openBase(db, user, baseId, 'view').catch(() => null) : null;
    const rows = s ? await db`select r.id, r.no, r.data from rows r where ${rowsWhere(db, user, s, {})}` : [];
    maps.set(`link:${baseId}`, index(rows.flatMap((r) => [[titleOf(s!, r as never), r.id], [tr('№ {no}', { no: r.no }), r.id]] as [string, string][])));
  }
  const find = (map: string, text: string, what: string): Parsed => {
    const id = maps.get(map)?.get(key(text));
    if (id) return { ok: true, value: id };
    return { ok: false, error: id === null ? tr('«{text}»: подходит несколько {what}', { text, what }) : tr('Не нашли «{text}»', { text }) };
  };
  return (field, text, data) => {
    if (!text.trim()) return { ok: true, value: undefined };
    if (field.type === 'user') return find('user', text, tr('сотрудников'));
    if (field.type === 'team') return find('team', text, tr('команд'));
    if (field.type === 'link') {
      const whole = find(`link:${field.linkBaseId}`, text, tr('строк'));
      if (whole.ok) return { ok: true, value: [whole.value as string] };
      const ids: string[] = [];
      for (const part of text.split(';').map((x) => x.trim()).filter(Boolean)) {
        const one = find(`link:${field.linkBaseId}`, part, tr('строк'));
        if (!one.ok) return one;
        ids.push(one.value as string);
      }
      return { ok: true, value: ids };
    }
    if (field.type === 'datetime') {
      const at = parseMoment(text, tz);
      return at ? { ok: true, value: at } : { ok: false, error: tr('Нужны дата и время, например 25.12.2026 14:30') };
    }
    if (field.type === 'file') return { ok: false, error: tr('Файлы так не перенести') };
    if (field.type === 'currency') {
      const c = currencyList().find((x) => [x.code, x.symbol, x.name].some((n) => n && key(n) === key(text)));
      return parseValue(field, c?.code ?? text);
    }
    if (field.type === 'money') {
      const [written, own] = [currencyInText(text), currencyOf(field, data)];
      if (written && own && written !== own) return { ok: false, error: tr('Сумма в {written}, а валюта строки {own}', { written, own }) };
      return parseValue(field, written ? text.replace(/[^\d.,+\-\s\u00a0\u202f']/g, '') : text, data);
    }
    return parseValue(field, text, data);
  };
}

/** Без степени и лишних нулей: 1e-8 → 0.00000001. */
export const plain = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(10).replace(/0+$/, ''));
/** Значение словами: для таблиц и переноса в другой тип. data: соседние значения. names: подписи сотрудников, команд, строк и файлов по id. */
export function toText(field: FieldDef, value: Json | undefined, names: (id: string) => string | undefined, data?: RowData): string {
  if (isEmpty(value)) return '';
  const kind = kindOf(field);
  if (kind === 'secret') return tr('Заполнено');
  if (kind === 'bool') return value ? tr('Да') : tr('Нет');
  if (kind === 'user' || kind === 'team') return names(String(value)) ?? '';
  if (kind === 'link' || kind === 'file') return (value as Json[]).map((id) => names(String(id)) ?? '').filter(Boolean).join('; ');
  const human = toHuman(field, value, data);
  if (typeof human === 'number') return plain(human);
  return human === null ? '' : typeof human === 'object' ? JSON.stringify(human) : String(human);
}

/** Имена сотрудников и команд по id. */
export async function peopleNames(db: Db): Promise<Map<string, string>> {
  return new Map((await db<{ id: string; name: string }[]>`select id, name from users union all select id, name from teams`).map((x) => [x.id, x.name]));
}

/** Проходит по всем строкам базы, включая корзину, и сохраняет те, что fn изменила. fn видит пачку целиком. */
export async function rewriteRows(db: Db, baseId: string, fn: (rows: { id: string; no: number; data: RowData }[]) => Promise<(RowData | null)[]> | (RowData | null)[]): Promise<number> {
  // По номеру, а не по id: у пары «база и номер» есть указатель, а номера одной базы среди всех строк искать дорого.
  let last = 0;
  let changed = 0;
  for (;;) {
    const rows = await db<{ id: string; no: number; data: RowData }[]>`select id, no, data from rows where base_id = ${baseId} and no > ${last} order by no limit 2000`;
    if (!rows.length) return changed;
    last = rows.at(-1)!.no;
    const next = await fn(rows);
    const edits = rows.flatMap((r, i) => (next[i] ? [{ id: r.id, data: asJson(next[i]) }] : []));
    if (edits.length) await db`update rows r set data = v.data::jsonb from unnest(${edits.map((e) => e.id)}::uuid[], ${edits.map((e) => e.data)}::text[]) v(id, data) where r.id = v.id`;
    changed += edits.length;
  }
}

/** Пересчитывает формулы всей базы, а вместе с ними сводные поля из sums. Поменялось одно поле, changed: считаются только формулы, которые от него зависят, а сумма по старому курсу в соседней остаётся. */
export async function recalc(db: Db, baseId: string, fields: FieldDef[], sums: Set<string> = new Set(), changed?: string): Promise<number> {
  if (!sums.size && !fields.some((f) => f.type === 'formula')) return 0;
  const whole = sums.size ? await gatherWhole(db, fields, sums) : undefined;
  const only = changed ? withUsers(fields, [changed]) : sums.size ? withUsers(fields, sums) : undefined;
  return rewriteRows(db, baseId, async (rows) => {
    const values = sums.size ? await gather(db, fields, rows, sums, whole) : null;
    return rows.map((r, i) => {
      const data = withFormulas(fields, values ? putGathered(r.data, values[i]) : r.data, only);
      return JSON.stringify(data) === JSON.stringify(r.data) ? null : data;
    });
  });
}
