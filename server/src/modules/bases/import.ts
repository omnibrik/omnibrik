// Импорт таблиц: загрузка, сопоставление колонок, проверка без записи и сам перенос пачками.
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setImmediate as breathe } from 'node:timers/promises';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { COMPUTED, coverValue, FIELD_TYPES, isComputed, isCovered, isEmpty, ownerFieldOf, parseValue, type FieldDef, type FieldType, type Json, type RowData } from '@crm/shared/fields';
import { phrase, tr } from '@crm/shared/i18n';
import { answered, NOTHING, picks, unansweredText } from '@crm/shared/choose';
import { matchKey } from '@crm/shared/match';
import { looksLikePhone, type PhoneRule } from '@crm/shared/phones';
import { can, inScope } from '@crm/shared/rights';
import { read } from '../../core/read.ts';
import { me, needBase, type SessionUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { initials, limited, refusals, rowLooks } from '../../core/choose.ts';
import { AppError, bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import { loadPhoneRule } from '../../core/phones.ts';
import { createRows, freshRows, holdBatch, settleData, tellOwners, updateRow, type Given, type Source } from '../../core/rows.ts';
import { openSecret, sealSecret, secretPrint } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic, savepoint } from '../engine/run.ts';
import { afterGuess } from '../guard/alerts.ts';
import { countFile, MISSES } from '../guard/guess.ts';
import { isVeiled, openBase, pickClosed, seesNear, type Sight } from './common.ts';
import { currencyInText, parseMoment, textParser } from './convert.ts';
import { filesDir } from './files.ts';
import { readBook, type Table } from './read-table.ts';
import { addField, knownZone, leadTo } from './structure.ts';

const id = z.object({ id: z.guid() });
const plan = z.object({
  columns: z
    .array(
      z.object({
        index: z.number().int().min(0),
        /** Куда писать: существующее поле или новое. */
        fieldId: z.string().max(60).optional(),
        create: z.object({ name: z.string().trim().min(1).max(80), type: z.enum(Object.keys(FIELD_TYPES) as [FieldType, ...FieldType[]]) }).optional(),
      }),
    )
    .min(1, 'Выберите хотя бы одну колонку')
    .max(250),
  /** По какому полю искать дубли. Поле ещё только создаётся: 'new:<номер колонки>', повторы ищутся внутри файла. */
  dedupe: z.string().max(60).nullish(),
  mode: z.enum(['skip', 'update', 'create']).default('create'),
  /** Не запускать процессы по новым строкам. */
  silent: z.boolean().default(false),
  tz: z.string().max(60).refine(knownZone, 'Неизвестный часовой пояс').default('UTC'),
});
type Plan = z.infer<typeof plan>;
/** value: что стоит в файле. Только в ответе проверки: отчёт о переносе остаётся в базе, а в файле бывают чужие телефоны. n: сколько таких строк в файле. Какие именно, не сказано (line: 0): по номеру строки человек узнал бы скрытое значение чужой строки базы. */
interface Problem { line: number; column: string; message: string; n?: number; value?: string }
/** Строка файла, которая уже есть: same это номер прежней строки файла, no номер строки базы. Нет ни того, ни другого: строка базы человеку не видна. */
interface Twin { line: number; same?: number; no?: number }
/** twins: первые 200 дублей. В отчётах прежних загрузок их нет. */
export interface ImportReport { created: number; updated: number; skipped: number; errorCount: number; errors: Problem[]; twins?: Twin[] }
interface Work {
  creates: { line: number; data: RowData }[]; updates: { line: number; id: string; data: RowData }[]; skipped: number; problems: Problem[]; errorCount: number; twins: Twin[];
  /** Файл сверяют с полем, скрытым от загружающего, и компания решила не говорить, какие строки совпали: importTwins. */
  quiet: boolean;
  /** Сколько строк файла совпало со скрытым значением и сколько по скрытому полю никого не нашли и новой строкой не станут. */
  matched: number;
  lost: number;
}
const tally = (list: Problem[], column: string, message: string): void => {
  const same = list.find((x) => x.n && x.column === column && x.message === message);
  if (same) same.n!++;
  else list.unshift({ line: 0, column, message, n: 1 });
};

const NOT_IMPORTED: FieldType[] = ['file', ...COMPUTED];
const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]/g, '');
const lower = (v: Json | undefined) => (typeof v === 'string' ? v.trim().toLowerCase() : JSON.stringify(v));
/** По чему значение сравнивают с уже сохранёнными. У секрета это отпечаток: расшифровывать базу ради поиска повторов не нужно. */
const mark = (f: FieldDef, v: Json | undefined) => (f.type === 'secret' ? secretPrint(String(v)).toString('hex') : lower(v));

function guessField(name: string, fields: FieldDef[], used: Set<string>): string | null {
  const n = norm(name);
  const free = fields.filter((f) => !used.has(f.id) && !NOT_IMPORTED.includes(f.type));
  const hit = n && (free.find((f) => norm(f.name) === n) ?? free.find((f) => n.length > 3 && norm(f.name).length > 3 && (norm(f.name).startsWith(n) || n.startsWith(norm(f.name)))));
  if (!hit) return null;
  used.add(hit.id);
  return hit.id;
}
/** Название колонки говорит, что в ней телефоны: тогда хватает одних цифр. */
const PHONE_COLUMN = /(^|[^\p{L}])(тел|моб|телефон\p{L}*|мобильн\p{L}*|phone|mobile|cell|whatsapp|tel|t[eé]l[eéè](f|ph)\p{L}*)(?!\p{L})/iu;
/** «00123» и номер карты это не числа, а код: число потеряло бы нули или последние цифры, а человек этого не заметил бы. То же с цифрами, между которыми пробелы стоят не по три. */
const isCode = (s: string) => /^0\d/.test(s) || s.replace(/\D/g, '').length > 15 || (/^\d[\d\s\u00a0\u202f]*$/.test(s) && /\d\s+\d/.test(s) && !/^\d{1,3}(\s\d{3})+$/.test(s));
/** Подходящий тип для новой колонки: в него переводится больше половины значений. links: на эти же адреса в файле ведут соседние слова. Остальные человек увидит в списке ошибок до переноса и сам решит, поправить файл или выбрать другой тип. */
function guessType(name: string, values: string[], rule: PhoneRule | null, links: boolean): FieldType {
  const all = values.map((s) => s.trim()).filter(Boolean);
  // Значения берутся по всей колонке, а не из начала файла.
  const step = Math.ceil(all.length / 300);
  const list = all.filter((_, i) => i % step === 0);
  const most = (test: (s: string) => unknown) => list.filter(test).length * 2 > list.length;
  const fits = (type: FieldType, s: string) => parseValue({ id: '', name: '', type }, s).ok;
  const moment = (s: string) => /:/.test(s) && parseMoment(s, 'UTC');
  if (most((s) => /@/.test(s) && fits('email', s))) return 'email';
  if (most((s) => (links || /^(https?:|www\.)/i.test(s)) && fits('url', s))) return 'url';
  if (most((s) => fits('date', s) || moment(s))) return list.some(moment) ? 'datetime' : 'date';
  const named = PHONE_COLUMN.test(name);
  if (most((s) => looksLikePhone(s, rule, named))) return 'phone';
  if (most((s) => fits('number', s)) && !all.some((s) => isCode(s) && fits('number', s))) return 'number';
  if (most((s) => /^(да|нет|yes|no)$/i.test(s))) return 'bool';
  if (list.length >= 8 && new Set(list).size <= list.length / 4 && list.every((s) => s.length <= 40)) return 'list';
  return all.some((s) => s.length > 200 || s.includes('\n')) ? 'long' : 'text';
}

/** Проверяет сопоставление и возвращает поля. Новым полям даёт временный id 'new:<номер колонки>'. */
function targets(u: SessionUser, s: Sight, p: Plan, rows: string[][]): { index: number; field: FieldDef; fresh: boolean }[] {
  const used = new Set<string>();
  return p.columns.map(({ index, fieldId, create }) => {
    if (index >= rows[0].length) throw bad('Такой колонки в файле нет');
    if (create) {
      if (!can(u.access, 'bases')) throw forbidden('Новые поля создаёт тот, кто управляет базами. Выберите существующее поле');
      if (NOT_IMPORTED.includes(create.type) || create.type === 'link') throw bad(tr('Поле «{name}»: такой тип при импорте создать нельзя', { name: create.name }));
      if (s.base.fields.some((f) => f.name.toLowerCase() === create.name.toLowerCase())) throw bad(tr('Поле «{name}» уже есть, выберите его в списке', { name: create.name }));
      const field: FieldDef = { id: `new:${index}`, name: create.name, type: create.type };
      if (create.type === 'list' || create.type === 'multi') {
        const labels = new Map<string, string>();
        for (const r of rows.slice(1)) for (const x of create.type === 'multi' ? (r[index] ?? '').split(/[;,]/) : [r[index] ?? '']) if (x.trim() && !labels.has(x.trim().toLowerCase())) labels.set(x.trim().toLowerCase(), x.trim());
        if (labels.size > 100) throw bad(tr('В колонке «{name}» больше 100 разных значений. Для списка это много, выберите тип «Текст»', { name: create.name }));
        field.options = [...labels.values()].map((label) => ({ id: label, label: label.slice(0, 100) }));
      }
      return { index, field, fresh: true };
    }
    const field = s.fields.find((f) => f.id === fieldId);
    if (!field) throw bad('Для одной из колонок не выбрано поле');
    if (!s.writable.has(field.id) || NOT_IMPORTED.includes(field.type)) throw forbidden(tr('Поле «{name}» нельзя заполнить импортом', { name: field.name }));
    if (used.has(field.id)) throw bad(tr('Поле «{name}» выбрано для двух колонок', { name: field.name }));
    used.add(field.id);
    return { index, field, fresh: false };
  });
}

/** Разбирает весь файл и решает, что станет с каждой строкой. В базу ничего не пишет. */
async function prepare(db: Db, u: SessionUser, s: Sight, p: Plan, rows: string[][]): Promise<Work> {
  // Валюта раньше суммы: от неё зависит точность записи.
  const list = targets(u, s, p, rows).sort((a, b) => Number(b.field.type === 'currency') - Number(a.field.type === 'currency'));
  for (const { field } of list.filter((t) => picks(t.field))) {
    const closed = await pickClosed(db, u, field, { look: () => NOTHING, sees: seesNear(db, u, s.fields, {}) });
    if (closed) throw forbidden(tr('Поле «{name}»: {error}', { name: field.name, error: closed.charAt(0).toLowerCase() + closed.slice(1) }));
  }
  const parse = await textParser(db, u, list.map((t) => t.field), p.tz);
  const start = await initials(db, s.base.fields, { id: u.id });
  const rule = await loadPhoneRule(db);
  const key = p.mode === 'create' ? undefined : list.find((t) => t.field.id === p.dedupe);
  if (p.mode !== 'create') {
    if (!key) throw bad('Выберите поле, по которому искать дубли. Для него в файле должна быть колонка', { dedupe: 'Выберите поле' });
    if (['multi', 'link', 'bool', 'long', 'secret'].includes(key.field.type)) throw bad(tr('По полю «{name}» дубли не ищутся', { name: key.field.name }), { dedupe: 'Выберите другое поле' });
    if (p.mode === 'update') needBase(u, s.base.id, 'edit');
  }
  const currencies = [...new Set(list.flatMap((t) => (t.field.currencyField ? [t.field.currencyField] : [])))];

  interface Known { id: string; no: number; owner_id: string | null; team_id: string | null; cur: RowData | null }
  /** alike: телефон, записанный иначе, это тот же телефон. Для запрета повторов значения сравниваются как есть, так же проверяет и сама база. */
  const load = async (field: FieldDef, alike = false) => {
    const map = new Map<string, Known>();
    const own = (v: Json) => (alike ? (matchKey(field.type, v, rule) ?? '') : lower(v));
    if (field.type === 'secret') {
      for (const r of await db<(Known & { print: string })[]>`select r.id, r.no, r.owner_id, r.team_id, encode(v.print, 'hex') as print from sealed_values v join rows r on r.id = v.row_id and r.deleted_at is null where v.field_id = ${field.id} and v.dropped_at is null`) map.set(r.print, { ...r, cur: null });
      return map;
    }
    for (const r of await db<(Known & { v: Json })[]>`select id, no, owner_id, team_id, data -> ${field.id} as v,
      (select jsonb_object_agg(e.key, e.value) from jsonb_each(data) e where e.key = any(${currencies})) as cur
      from rows where base_id = ${s.base.id} and deleted_at is null and data ? ${field.id} order by created_at, id`) if (!map.has(own(r.v))) map.set(own(r.v), r);
    return map;
  };
  const known = key && !key.fresh ? await load(key.field, true) : new Map<string, Known>();
  const unique = await Promise.all(list.filter((t) => t.field.unique).map(async (t) => ({ field: t.field, veiled: isVeiled(s, t.field), seen: await load(t.field), lines: new Map<string, number>() })));
  const veiledKey = !!key && isVeiled(s, key.field);
  const quiet = (veiledKey || unique.some((x) => x.veiled)) && (await choiceOf(db, 'importTwins')) === 'count';
  const always = s.base.fields.filter((f) => f.required && !isComputed(f));
  const depends = s.base.fields.some((f) => f.showWhen || f.requiredWhen);
  /** Какие поля нужны новой строке: у полей с условием это зависит от её же значений. */
  const required = (data: RowData) => {
    if (!depends) return always;
    const { states } = settleData(s.base.fields, {}, data);
    return s.base.fields.filter((f) => states.required.has(f.id));
  };

  const out: Work = { creates: [], updates: [], skipped: 0, problems: [], errorCount: 0, twins: [], quiet, matched: 0, lost: 0 };
  const inFile = new Map<string, Work['creates'][number] | { line: number; id: string }>();
  // При quiet номер строки называют только у ошибок, которые видны из самого файла. Остальные зависят от совпадений, даже незаполненное
  // обязательное поле: у совпавшей строки его не было бы. Их считают вместе. alone: что известно о строке файла без оглядки на базу.
  const alone = new Map<string, RowData>();
  const first = new Map<string, number>();
  /** Повтор внутри файла виден из него самого. Совпадение с базой называют, только если значение поля от человека не скрыто. */
  const twin = (line: number, own: string, found?: Known) => {
    const same = first.get(own);
    if (own && same === undefined) first.set(own, line);
    if (out.twins.length >= 200) return;
    if (found && !(quiet && veiledKey)) out.twins.push({ line, ...(inScope(u.access, s.grant.view, found.owner_id, found.team_id) ? { no: found.no } : {}) });
    else if (same !== undefined) out.twins.push({ line, same });
  };
  for (let i = 1; i < rows.length; i++) {
    if (i % 1000 === 0) await breathe();
    const line = i + 1;
    const problems: Problem[] = [];
    const counted: [string, string][] = [];
    const wrong = (column: string, message: string, secret = false, value?: string) => void (secret ? counted.push([column, message]) : problems.push({ line, column, message, ...(value ? { value } : {}) }));
    const cell = (t: (typeof list)[number]) => rows[i][t.index] ?? '';

    let found: Known | undefined;
    let earlier: ReturnType<typeof inFile.get>;
    let own = '';
    if (key) {
      const k = parse(key.field, cell(key));
      if (k.ok && !isEmpty(k.value)) {
        own = matchKey(key.field.type, k.value, rule) ?? '';
        found = known.get(own);
        earlier = inFile.get(own);
      }
      if (!quiet && (found || earlier) && p.mode === 'skip') {
        if (found && veiledKey) out.matched++;
        twin(line, own, found);
        out.skipped++;
        continue;
      }
      if (found && p.mode === 'update' && !inScope(u.access, s.grant.edit, found.owner_id, found.team_id)) wrong(key.field.name, tr('Такая строка уже есть, но менять её вам нельзя'), quiet && veiledKey);
    }

    const readCells = (context: RowData, secret: boolean): RowData => {
      const data: RowData = {};
      for (const t of list) {
        const text = cell(t);
        const coin = t.field.currencyField;
        if (coin && !context[coin] && !data[coin] && s.writable.has(coin)) {
          const code = currencyInText(text);
          if (code) data[coin] = code;
        }
        const r = parse(t.field, text, { ...context, ...data });
        if (!r.ok) wrong(t.field.name, r.error, secret, t.field.type === 'secret' || isCovered(t.field) ? undefined : text.trim().slice(0, 80));
        else if (!isEmpty(r.value)) data[t.field.id] = r.value!;
      }
      return data;
    };
    const context: RowData = { ...found?.cur, ...(earlier && 'data' in earlier ? earlier.data : {}) };
    const plain: RowData = quiet ? { ...(veiledKey ? {} : found?.cur), ...alone.get(own) } : context;
    const own0 = readCells(plain, false);
    // Валюта, которой в файле нет, берётся из найденной строки: от неё зависит точность суммы.
    const data = quiet && !problems.length && currencies.some((id) => (plain[id] ?? null) !== (context[id] ?? null)) ? readCells(context, true) : own0;
    const again = quiet ? alone.has(own) : !!earlier;
    let hit = !!found && veiledKey;
    for (const x of unique) {
      const v = own0[x.field.id];
      if (v === undefined) continue;
      const seen = x.seen.get(mark(x.field, v));
      const twin = seen && seen.id !== found?.id ? seen : undefined;
      const before = x.lines.get(mark(x.field, v));
      if (before && !again && (quiet || !twin)) wrong(x.field.name, tr('Такое же значение в строке файла {before}', { before }));
      if (twin) wrong(x.field.name, quiet && (x.veiled || veiledKey) ? tr('Такое значение уже есть в базе') : tr('Такое значение уже есть в строке № {no}', { no: twin.no }), quiet && (x.veiled || veiledKey));
      hit ||= !!twin && x.veiled;
    }
    if (hit) out.matched++;
    // Начальное значение новой строке поставит запись, поэтому такое поле не пустое.
    const full = !found && !earlier ? { ...start(data), ...data } : data;
    if (!found && !earlier) for (const f of required(full)) if (!answered(f, full[f.id]) && !problems.some((x) => x.column === f.name)) wrong(f.name, isEmpty(full[f.id]) ? tr('Обязательное поле не заполнено') : unansweredText(f, full[f.id]), quiet && (veiledKey || again));
    if (problems.length) {
      out.errorCount++;
      if (out.problems.length < 200) out.problems.push(...problems);
      continue;
    }
    for (const x of unique) if (own0[x.field.id] !== undefined) x.lines.set(mark(x.field, own0[x.field.id]), line);
    twin(line, own, found);
    if (quiet) {
      if (own) alone.set(own, { ...alone.get(own), ...own0 });
      if ((found || earlier) && p.mode === 'skip') {
        out.skipped++;
        continue;
      }
      if (counted.length) {
        out.errorCount++;
        if (veiledKey && !found) out.lost++;
        for (const [column, message] of counted) tally(out.problems, column, message);
        continue;
      }
    }

    if (found) out.updates.push({ line, id: found.id, data });
    else if (earlier && 'data' in earlier) {
      // Дубль внутри файла: дополняет строку, которая появится раньше.
      Object.assign(earlier.data, data);
      out.skipped++;
    } else {
      const made = { line, data };
      out.creates.push(made);
      if (own) inFile.set(own, made);
    }
  }
  // Кого и какие строки выбирать нельзя, лучше сказать до переноса. У строк, которые обновляются, это решит сама запись: там важно, что стояло раньше.
  if (list.some((t) => limited(t.field))) {
    const lead = ownerFieldOf(s.base.fields);
    const who = { id: u.id };
    const good: Work['creates'] = [];
    for (let i = 0; i < out.creates.length; i += 500) {
      const part = out.creates.slice(i, i + 500);
      const looks = await rowLooks(db, s.base.fields, part.map((x) => ({ data: x.data, ownerId: (lead && (x.data[lead.id] as string)) || u.id, teamId: u.teamId })), who);
      const wrong = await refusals(db, part.map((x, n) => ({ fields: s.base.fields, before: {}, data: x.data, look: looks[n], who })), freshRows, 'row');
      for (const [n, x] of part.entries()) {
        if (!wrong[n].length) good.push(x);
        else {
          out.errorCount++;
          for (const w of wrong[n]) if (quiet) tally(out.problems, w.name, w.text); else if (out.problems.length < 200) out.problems.push({ line: x.line, column: w.name, message: w.text });
        }
      }
    }
    out.creates = good;
  }
  return out;
}

async function execute(sql: Sql, u: SessionUser, importId: string, baseId: string, name: string, p: Plan, { rows, leads }: Table): Promise<void> {
  let s = await openBase(sql, u, baseId, 'import');
  // Новые поля создаются до строк и сразу получают настоящие id.
  const fresh = targets(u, s, p, rows).filter((t) => t.fresh);
  const columns = [...p.columns.filter((c) => !c.create)];
  for (const t of fresh) {
    const f = (await sql.begin((tx) => addField(tx, u, baseId, { name: t.field.name, type: t.field.type, options: t.field.options?.map((o) => ({ label: o.label })) }))) as FieldDef;
    columns.push({ index: t.index, fieldId: f.id });
  }
  // Под словами в файле стояли ссылки: нажатие на слово и здесь будет их открывать.
  const made = new Map(columns.map((c) => [c.index, c.fieldId!]));
  for (const [word, to] of leads.filter((x) => fresh.some((t) => x.includes(t.index)))) {
    if (made.has(word) && made.has(to)) await sql.begin((tx) => leadTo(tx, u, baseId, made.get(word)!, made.get(to)!));
  }
  if (fresh.length) s = await openBase(sql, u, baseId, 'import');
  const work = await prepare(sql, u, s, { ...p, columns, dedupe: columns.find((c) => `new:${c.index}` === p.dedupe)?.fieldId ?? p.dedupe }, rows);
  const report: ImportReport = { created: 0, updated: 0, skipped: work.skipped, errorCount: work.errorCount, errors: work.problems.map(({ value: _, ...x }) => x), twins: work.twins };
  const given: Given[] = [];
  const source: Source = { userId: u.id, batch: true, silent: p.silent, given };
  const fail = (line: number, e: unknown) => {
    if (!(e instanceof AppError)) throw e;
    report.errorCount++;
    if (work.quiet) tally(report.errors, '', e.code === 'duplicate' ? tr('Такое значение уже есть в базе') : tr(e.message));
    else if (report.errors.length < 200) report.errors.push({ line, column: '', message: tr(e.message) });
  };
  const progress = async (tx: Db, n: number) => {
    await tx`update imports set done = done + ${n}, updated_at = now() where id = ${importId}`;
    await emit(tx, 'push', { userIds: 'all', topic: `rows:${baseId}` });
  };

  /** Пачка в одной транзакции. Если база отменила её из-за чужой правки тех же строк, пачка и её счёт начинаются заново. */
  const portion = async (work: (tx: Db) => Promise<void>) => {
    const [before, told] = [structuredClone(report), given.length];
    await atomic(sql, async (tx) => {
      Object.assign(report, structuredClone(before));
      given.length = told;
      await work(tx);
    });
  };
  const owner = { ownerId: u.id, teamId: u.teamId };
  for (let i = 0; i < work.creates.length; i += 500) {
    const part = work.creates.slice(i, i + 500);
    await portion(async (tx) => {
      try {
        await savepoint(tx, (sp) => createRows(sp, baseId, part.map((x) => x.data), source, { ...owner, spread: Math.floor(i / 500) }));
        report.created += part.length;
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        // Кто-то успел создать такое же значение: ищем, какая строка мешает, остальные переносим.
        for (const x of part) {
          try {
            await savepoint(tx, (sp) => createRows(sp, baseId, [x.data], source, owner));
            report.created++;
          } catch (one) {
            fail(x.line, one);
          }
        }
      }
      await progress(tx, part.length);
    });
  }
  for (let i = 0; i < work.updates.length; i += 200) {
    const part = work.updates.slice(i, i + 200).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.line - b.line));
    await portion(async (tx) => {
      const held = await holdBatch(tx, baseId);
      for (const x of part) {
        try {
          await savepoint(tx, (sp) => updateRow(sp, x.id, x.data, { ...source, held }, { check: (row) => void needBase(u, baseId, 'edit', row) }));
          report.updated++;
        } catch (e) {
          fail(x.line, e);
        }
      }
      await progress(tx, part.length);
    });
  }
  await sql.begin(async (tx) => {
    await tellOwners(tx, baseId, given);
    await tx`update imports set status = 'done', done = total, report = ${tx.json(report as never)}, updated_at = now() where id = ${importId}`;
    await audit(tx, { userId: u.id, action: 'import', entity: 'base', entityId: baseId, title: s.base.name, data: { file: name, created: report.created, updated: report.updated, skipped: report.skipped, errors: report.errorCount } });
    if (rows.length > 2000) await notify(tx, [u.id], phrase('Импорт «{name}» закончен: создано {created}, обновлено {updated}, с ошибками {errorCount}', { name, created: report.created, updated: report.updated, errorCount: report.errorCount }), `/bases/${baseId}`);
  });
}

export default async function importing(app: FastifyInstance) {
  const { sql } = app;
  /** Сверка файла со скрытым полем это тоже подбор: у неё общий с поиском предел. Возвращает названия скрытых полей, с которыми сверяют. */
  const countHidden = async (u: SessionUser, s: Sight, p: Plan, rows: string[][]): Promise<string[]> => {
    const shut = targets(u, s, p, rows).filter((t) => !t.fresh && isVeiled(s, t.field) && (t.field.unique || (p.mode !== 'create' && p.dedupe === t.field.id)));
    for (const t of shut) {
      try {
        countFile(u.id, t.field.id, [...new Set(rows.slice(1).map((r) => (r[t.index] ?? '').trim()).filter(Boolean))]);
      } catch (e) {
        await afterGuess(sql, u.id, { id: s.base.id, name: s.base.name });
        throw e;
      }
    }
    return shut.map((t) => t.field.name);
  };
  const open = async (u: SessionUser, importId: string) => {
    const [x] = await sql`select * from imports where id = ${importId} and user_id = ${u.id}`;
    if (!x) throw missing('Файл импорта уже удалён. Загрузите его ещё раз');
    return x;
  };
  // В таблице могут быть пароли и телефоны, поэтому и на диске она лежит зашифрованной, а после переноса стирается сразу.
  const table = async (path: string): Promise<Table> => {
    const file = await readFile(resolve(filesDir(), path)).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') throw conflict('Этот файл уже перенесён. Чтобы повторить, загрузите его ещё раз');
      throw e;
    });
    const saved = JSON.parse(openSecret(file)) as Table | string[][];
    // До версии 1.1.0 файл лежал без сведений о ссылках.
    return Array.isArray(saved) ? { rows: saved, leads: [] } : saved;
  };
  const erase = async (x: { id: string; path: string }) => {
    await rm(resolve(filesDir(), x.path), { force: true });
  };

  app.post('/bases/:id/import', async (req) => {
    const u = me(req);
    const s = await openBase(sql, u, read(id, req.params).id, 'import');
    const part = await req.file();
    if (!part) throw bad('Выберите файл');
    const key = randomUUID();
    const path = `${key.slice(0, 2)}/${key}`;
    const full = resolve(filesDir(), path);
    await mkdir(dirname(full), { recursive: true });
    const raw = `${full}.raw`;
    let file: Table;
    const name = (part.filename || tr('Таблица')).slice(-200);
    try {
      await pipeline(part.file, createWriteStream(raw, { flags: 'wx' }));
      if (part.file.truncated) throw new AppError(413, 'large', 'Файл больше 25 МБ. Разделите его на части');
      file = await readBook(raw, name);
    } finally {
      await rm(raw, { force: true });
    }
    const { rows, leads } = file;
    const width = Math.max(...rows.slice(0, 1000).map((r) => r.length), rows[0].length);
    rows[0] = Array.from({ length: width }, (_, i) => rows[0][i] || tr('Колонка {value}', { value: i + 1 }));
    await writeFile(full, sealSecret(JSON.stringify(file)));
    const [x] = await sql`insert into imports (base_id, user_id, name, path, columns, total) values (${s.base.id}, ${u.id}, ${name}, ${path}, ${sql.json(rows[0])}, ${rows.length - 1}) returning id`;
    const used = new Set<string>();
    const free = s.fields.filter((f) => s.writable.has(f.id));
    const rule = await loadPhoneRule(sql);
    const found: (string | null)[] = [];
    /** Поле, куда уже ведёт нажатие на соседнее слово: ссылкам из файла место в нём. */
    const leadOf = (index: number): string | null => {
      const word = leads.find((l) => l[1] === index)?.[0];
      const to = word === undefined ? undefined : free.find((f) => f.id === s.fields.find((w) => w.id === found[word])?.urlField && !used.has(f.id));
      if (to) used.add(to.id);
      return to?.id ?? null;
    };
    return {
      id: x.id, name, total: rows.length - 1,
      columns: rows[0].map((title, index) => {
        const values = rows.slice(1).map((r) => r[index] ?? '');
        const fieldId = (found[index] = leadOf(index) ?? guessField(title, free, used));
        const f = s.fields.find((y) => y.id === fieldId);
        const shown = values.filter(Boolean).slice(0, 3).map((x) => (!isCovered(f) ? x : f!.type === 'secret' ? '•••' : String(coverValue(f, x))));
        return { index, name: title, samples: shown, fieldId, type: guessType(title, values, rule, leads.some((l) => l[1] === index)) };
      }),
    };
  });

  app.post('/imports/:id/check', async (req) => {
    const u = me(req);
    const p = read(plan, req.body);
    const x = await open(u, read(id, req.params).id);
    const s = await openBase(sql, u, x.base_id, 'import');
    const { rows } = await table(x.path);
    const hidden = await countHidden(u, s, p, rows);
    const work = await prepare(sql, u, s, p, rows);
    if (hidden.length) await audit(sql, { userId: u.id, action: 'import_check', entity: 'base', entityId: s.base.id, title: s.base.name, data: { file: x.name, fields: hidden, rows: rows.length - 1, found: work.matched } });
    return { create: work.creates.length, update: work.updates.length, skip: work.skipped, errorCount: work.errorCount, errors: work.problems, twins: work.twins };
  });

  app.post('/imports/:id/run', async (req) => {
    const u = me(req);
    const p = read(plan, req.body);
    const x = await open(u, read(id, req.params).id);
    const s = await openBase(sql, u, x.base_id, 'import');
    const twice = () => conflict('Этот файл уже перенесён. Чтобы повторить, загрузите его ещё раз');
    if (x.status !== 'ready') throw twice();
    const file = await table(x.path);
    const { rows } = file;
    const hidden = await countHidden(u, s, p, rows).catch(async (e) => {
      // Первое нажатие уже создаёт поля из этого файла: «Поле уже есть» человеку ничего бы не объяснило.
      if (!(await sql`select 1 from imports where id = ${x.id} and status = 'ready'`).length) throw twice();
      throw e;
    });
    // Файл, где на одну настоящую строку сотни выдуманных, вписал бы в неё подошедший номер.
    if (hidden.length && p.mode === 'update') {
      const work = await prepare(sql, u, s, p, rows);
      if (work.quiet && work.lost > Math.max(MISSES, work.updates.length)) throw bad(tr('Для {n} {n|строки|строк|строк} файла в базе никого не нашлось, а новая строка без обязательных полей не получится. Поле, по которому ищут, скрыто, поэтому такой файл строки не обновит. Уберите из него лишнее или добавьте обязательные колонки', { n: work.lost }));
    }
    // Двойное нажатие не должно перенести файл дважды.
    const [mine] = await sql`update imports set status = 'running', done = 0, updated_at = now() where id = ${x.id} and status = 'ready' returning id`;
    if (!mine) throw twice();
    try {
      targets(u, s, p, rows);
    } catch (e) {
      await sql`update imports set status = 'ready' where id = ${x.id}`;
      throw e;
    }
    void execute(sql, u, x.id, x.base_id, x.name, p, file).catch(async (e) => {
      if (!(e instanceof AppError)) console.error(tr('Импорт:'), e);
      const text = e instanceof AppError ? tr(e.message) : tr('Импорт прервался. Уже перенесённые строки остались в базе');
      await sql`update imports set status = 'failed', error = ${text}, updated_at = now() where id = ${x.id} and status = 'running'`.catch(() => {});
    }).finally(() => erase(x as never));
    return { ok: true };
  });

  app.get('/imports/:id', async (req) => {
    const x = await open(me(req), read(id, req.params).id);
    return { id: x.id, status: x.status, done: x.done, total: x.total, report: x.report as ImportReport | null, error: x.error };
  });
}

/** Старые загрузки удаляются через сутки, а прерванные перезапуском сервера получают понятный итог. */
export async function removeOldImports(sql: Sql): Promise<void> {
  await sql`update imports set status = 'failed', error = ${tr('Импорт прервался. Уже перенесённые строки остались в базе')} where status = 'running' and updated_at < now() - interval '3 minutes'`;
  const gone = await sql<{ path: string }[]>`delete from imports where created_at < now() - interval '1 day' and status <> 'running' returning path`;
  for (const x of gone) await rm(resolve(filesDir(), x.path), { force: true });
}
