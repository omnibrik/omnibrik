// Откуда берутся значения документа: настоящая строка или заявка, а в конструкторе выдуманный пример.
import { isCovered, isEmpty, isMasked, coverValue, kindOf, SYSTEM_FIELDS, type FieldDef, type Json } from '@crm/shared/fields';
import { commonField } from '@crm/shared/sight';
import { locale, localeOf, tr, trIn, type Lang } from '@crm/shared/i18n';
import { currencyLabel, currencyOf, digitsOf, mainCurrency, toMajor, toMinor, withCurrency } from '@crm/shared/money';
import { DOC_VALUES, findValue, type Format, type PaperDef, type PaperWorld, type RowsOf } from '@crm/shared/papers';
import { ourCompany, type OurCompany } from '../../core/companies.ts';
import { bad } from '../../core/errors.ts';
import { orderSql, whereSql } from '../../core/filter-sql.ts';
import { inLang } from '../../core/lang.ts';
import { freshRows, loadFields, loadLabels, toRow, type RowRecord } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { PICK_TABLES, rowTyped, type Typed, type Values } from '../engine/values.ts';
import { zoned } from '../engine/time.ts';
import { printable } from './glyphs.ts';
import { moneyWords, numberWords } from './words.ts';

export const MAX_ROWS = 2000;
export interface Item {
  no: number;
  row: RowRecord | null;
}
const listed = (v: Json | undefined): Json[] => (Array.isArray(v) ? v : isEmpty(v) ? [] : [v as Json]);
const inDoc = (id: string) => DOC_VALUES.find((f) => f.id === id);

export abstract class Reader {
  /** id → название: строки, файлы, люди, команды, справочники. */
  protected names = new Map<string, string>();
  def: PaperDef;
  doc: Record<string, Json>;
  timezone: string;
  constructor(def: PaperDef, doc: Record<string, Json>, timezone: string) {
    this.def = def;
    this.doc = doc;
    this.timezone = timezone;
  }
  /** Значения выдуманы: файлов за ними нет. */
  sample = false;
  abstract typed(ref: string, item?: Item): Promise<Typed>;
  abstract rows(t: RowsOf): Promise<Item[]>;
  /** Деньги ли это поле таблицы: у пустой таблицы узнать это по строкам нельзя. */
  async isMoney(_t: RowsOf, _field: string): Promise<boolean> {
    return false;
  }
  /** Загружает заранее то, что понадобится этим ссылкам в каждой строке таблицы: иначе тысяча строк стоила бы тысячи запросов. */
  async ahead(_refs: string[], _items: Item[]): Promise<void> {}
  /** Загружает названия всего, на что ссылаются значения. */
  async nameAll(_list: Typed[]): Promise<void> {}

  /** Значение словами и цифрами на языке документа. open: скрытую часть показать целиком. */
  show(t: Typed, format: Format | null, open: boolean): string {
    const { value: v } = t;
    if (isEmpty(v) || t.field?.type === 'secret') return '';
    // Файл прочитает каждый, кому открыта заявка или строка, поэтому закрытое хоть для кого-то из них выходит точками, пока автор шаблона не решил иначе.
    const field = commonField(t.field);
    if (isCovered(field) && !(open && (isMasked(field) || field!.shut))) return String(coverValue(field, v));
    const { lang } = this.def;
    const names = () => listed(v).map((id) => this.names.get(String(id)) ?? '').filter(Boolean).join(', ');
    if (field?.pick) return names();
    switch (field && kindOf(field)) {
      case 'money':
        if (typeof v !== 'number') return String(v);
        return format === 'words' ? moneyWords(v, currencyOf(field, t.data), lang) : moneyText(v, currencyOf(field, t.data), lang, format === 'bare');
      case 'list':
      case 'multi': return listed(v).map((id) => field!.options?.find((o) => o.id === id)?.label ?? String(id)).join(', ');
      case 'user':
      case 'team':
      case 'link':
      case 'file': return names();
      case 'date': return dayText(String(v), lang, format === 'long');
      case 'datetime': {
        const z = zoned(new Date(String(v)), this.timezone);
        const m = Math.floor(z.minutes);
        return `${dayText(z.date, lang, format === 'long')}, ${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      }
      default:
        if (typeof v === 'boolean') return trIn(lang, v ? 'Да' : 'Нет');
        if (typeof v === 'number') return format === 'words' ? numberWords(v, lang) : inLang(lang, () => v.toLocaleString(locale(), { maximumFractionDigits: 10 }));
        return typeof v === 'object' ? listed(v).join(', ') : String(v);
    }
  }
}
/** В документе копейки пишутся всегда: столбец сумм читается ровно, и ничего нельзя дописать. */
export function moneyText(minor: number, code: string | null, lang: Lang, bare = false): string {
  const digits = digitsOf(code);
  const text = inLang(lang, () => toMajor(minor, code).toLocaleString(locale(), { minimumFractionDigits: Math.min(2, digits), maximumFractionDigits: digits }));
  const label = currencyLabel(code);
  return bare || !label ? text : inLang(lang, () => withCurrency(text, printable(label) ? label : code!, '\u00a0'));
}
export function dayText(date: string, lang: Lang, long = false): string {
  const at = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return date;
  if (lang === 'ru' && !long) return date.slice(0, 10).split('-').reverse().join('.');
  // «03/04/2026» в разных странах разные дни, поэтому месяц по-английски всегда словом.
  return at.toLocaleDateString(localeOf(lang), { day: 'numeric', month: long ? 'long' : 'short', year: 'numeric', timeZone: 'UTC' });
}

export interface Topic {
  row: RowRecord | null;
  /** Значения заявки. Есть у шаблона процесса. */
  values: Values | null;
  /** От имени какой нашей компании документ. null: основная. */
  companyId: string | null;
}
export class RealReader extends Reader {
  private db: Db;
  private topic: Topic;
  private cache = new Map<string, RowRecord>();
  private bases = new Map<string, FieldDef[]>();
  private our: OurCompany | null = null;
  private lists = new Map<string, Item[]>();

  constructor(db: Db, def: PaperDef, topic: Topic, doc: Record<string, Json>, timezone: string) {
    super(def, doc, timezone);
    this.db = db;
    this.topic = topic;
    if (topic.row) this.cache.set(topic.row.id, topic.row);
  }
  private async fields(baseId: string): Promise<FieldDef[]> {
    let list = this.bases.get(baseId);
    if (!list) this.bases.set(baseId, (list = await loadFields(this.db, baseId)));
    return list;
  }
  private async load(ids: string[]): Promise<void> {
    const list = [...new Set(ids)].filter((id) => !this.cache.has(id));
    if (!list.length) return;
    const found = (await this.db`select * from rows where id = any(${list}::uuid[])`).map(toRow);
    for (const r of await freshRows(this.db, found, (id) => this.fields(id))) this.cache.set(r.id, r);
  }
  private async follow(from: Typed, rest: string[]): Promise<Typed> {
    let at = from;
    for (const id of rest) {
      const next = at.field && kindOf(at.field) === 'link' ? String(listed(at.value)[0] ?? '') : '';
      if (!next) return { value: undefined };
      await this.load([next]);
      const row = this.cache.get(next);
      if (!row) return { value: undefined };
      at = rowTyped(await this.fields(row.baseId), row, id);
    }
    return at;
  }
  async typed(ref: string, item?: Item): Promise<Typed> {
    const [root, ...rest] = ref.split('.');
    if (root === 'doc') return { field: inDoc(ref), value: this.doc[ref] };
    if (root === 'our') {
      this.our ??= await ourCompany(this.db, this.topic.companyId);
      return this.follow({ field: this.our.fields.find((f) => f.id === rest[0]), value: this.our.data[rest[0]], data: this.our.data }, rest.slice(1));
    }
    if (root === 'item') {
      if (rest[0] === '@index') return { field: { id: ref, name: '', type: 'number' }, value: item?.no };
      return item?.row ? this.follow(rowTyped(await this.fields(item.row.baseId), item.row, rest[0]), rest.slice(1)) : { value: undefined };
    }
    const { row, values } = this.topic;
    if (this.def.source.kind === 'base') return root === 'row' && row ? this.follow(rowTyped(await this.fields(row.baseId), row, rest[0]), rest.slice(1)) : { value: undefined };
    if (!values) return { value: undefined };
    const near = root === 'data' || root === 'row' ? 1 : root === 'step' ? 2 : rest.length;
    return this.follow(values.look([root, ...rest.slice(0, near)].join('.')), rest.slice(near));
  }
  override async ahead(refs: string[], items: Item[]): Promise<void> {
    for (const ref of refs) {
      const [root, ...rest] = ref.split('.');
      if (root !== 'item' || rest.length < 2) continue;
      for (let n = 1; n < rest.length; n++) {
        const near = await Promise.all(items.map((i) => this.typed(['item', ...rest.slice(0, n)].join('.'), i)));
        await this.load(near.flatMap((t) => (t.field && kindOf(t.field) === 'link' ? listed(t.value).slice(0, 1).map(String) : [])));
      }
    }
  }
  override async isMoney(t: RowsOf, field: string): Promise<boolean> {
    const f = t.baseId ? (await this.fields(t.baseId)).find((x) => x.id === field) : undefined;
    return !!f && kindOf(f) === 'money';
  }
  async rows(t: RowsOf): Promise<Item[]> {
    let list = this.lists.get(t.id);
    if (!list) this.lists.set(t.id, (list = await this.find(t)));
    return list;
  }
  private async find(t: RowsOf): Promise<Item[]> {
    if (!t.baseId) return [];
    const { db } = this;
    const from = t.from === 'row' ? (this.topic.row ? [this.topic.row.id] : []) : listed((await this.typed(t.from)).value).map(String);
    if (!from.length) return [];
    const fields = await this.fields(t.baseId);
    if (t.via && !fields.some((f) => f.id === t.via)) throw bad(tr('В шаблоне выбраны строки по полю, которого больше нет. Откройте шаблон и выберите таблицу заново'));
    const link = t.via ? db`r.data @> any((${from.map((id) => JSON.stringify({ [t.via!]: [id] }))}::text[])::jsonb[])` : db`r.id = any(${from}::uuid[])`;
    const order = t.order ? orderSql(db, fields, [{ field: t.order, desc: t.desc }]) : t.via ? db`r.no` : db`array_position(${from}::uuid[], r.id)`;
    const now = new Date();
    const resolve = (ref: string): Json | undefined => ({ today: zoned(now, this.timezone).date, now: now.toISOString() })[ref];
    const found = await db`select r.* from rows r where r.base_id = ${t.baseId} and r.deleted_at is null and ${link} and ${whereSql(db, fields, t.filter, resolve)} order by ${order} limit ${MAX_ROWS + 1}`;
    if (found.length > MAX_ROWS) throw bad(tr('В таблице документа больше {n} строк. Сузьте условие в шаблоне', { n: MAX_ROWS }));
    return (await freshRows(db, found.map(toRow), (id) => this.fields(id))).map((row, i) => ({ no: i + 1, row }));
  }
  override async nameAll(list: Typed[]): Promise<void> {
    const want = new Map<string, Set<string>>();
    for (const { field, value } of list) {
      const kind = field && (field.pick ? `pick:${field.pick}` : kindOf(field));
      if (!kind || !(field.pick || ['user', 'team', 'link', 'file'].includes(kind))) continue;
      const set = want.get(kind) ?? want.set(kind, new Set()).get(kind)!;
      for (const id of listed(value)) if (!this.names.has(String(id))) set.add(String(id));
    }
    for (const [kind, set] of want) {
      const ids = [...set];
      if (!ids.length) continue;
      if (kind === 'link' || kind === 'file') {
        for (const [id, name] of Object.entries(await loadLabels(this.db, [{ id: 'x', name: '', type: kind }], [{ x: ids }]))) this.names.set(id, name);
        continue;
      }
      const table = kind === 'user' ? 'users' : kind === 'team' ? 'teams' : PICK_TABLES[kind.slice(5) as keyof typeof PICK_TABLES];
      for (const x of await this.db<{ id: string; name: string }[]>`select id::text, name from ${this.db(table)} where id::text = any(${ids})`) this.names.set(x.id, x.name);
    }
  }
}

/** Пример для конструктора: значения выдуманы, поэтому показать его можно любому автору. */
export class SampleReader extends Reader {
  override sample = true;
  private world: PaperWorld;
  constructor(def: PaperDef, world: PaperWorld, doc: Record<string, Json>, timezone: string) {
    super(def, doc, timezone);
    this.world = world;
  }
  async rows(t: RowsOf): Promise<Item[]> {
    return t.baseId ? [1, 2, 3].map((no) => ({ no, row: null })) : [];
  }
  async typed(ref: string, item?: Item): Promise<Typed> {
    if (ref.startsWith('doc.')) return { field: inDoc(ref), value: this.doc[ref] };
    if (ref === 'item.@index') return { field: { id: ref, name: '', type: 'number' }, value: item?.no };
    const field = this.at(ref);
    return field ? { field, value: this.invent(field, item?.no ?? 1), data: {} } : { value: undefined };
  }
  private at(ref: string): FieldDef | undefined {
    // Поле строки ищется в той таблице, где оно есть: пример от этого не меняется.
    for (const t of [undefined, ...(this.def.word ? this.def.word.loops.map((l) => l.rows) : this.def.blocks.flatMap((b) => (b.kind === 'table' ? [b.rows] : [])))]) {
      const f = findValue(this.def, ref, this.world, t)?.field;
      if (f) return f;
    }
    return undefined;
  }
  private invent(f: FieldDef, n: number): Json {
    const name = `${f.name}${n > 1 ? ` ${n}` : ''}`;
    const label = (text: string): Json => {
      this.names.set(text, text);
      return [text];
    };
    if (f.pick) return label(name);
    switch (kindOf(f)) {
      case 'number': return f.id === SYSTEM_FIELDS[0].id ? 100 + n : n + 1;
      case 'money': return toMinor(12_500 * n, currencyOf(f, {}));
      case 'currency': return mainCurrency() ?? 'USD';
      case 'date': return String(this.doc['doc.date']);
      case 'datetime': return `${this.doc['doc.date']}T09:30:00Z`;
      case 'list': return f.options?.[(n - 1) % (f.options.length || 1)]?.id ?? '';
      case 'multi': return f.options?.slice(0, 2).map((o) => o.id) ?? [];
      case 'bool': return true;
      case 'phone': return '+12025550123';
      case 'email': return 'client@example.com';
      case 'url': return 'https://example.com';
      case 'user': return label(tr('Имя сотрудника'));
      case 'link': return label((f.linkBaseId && this.world.baseName(f.linkBaseId)) || name);
      case 'team':
      case 'file': return label(name);
      default: return name;
    }
  }
}

