// Настройка сводных полей и полей из связанной строки: что можно посчитать, какого типа выйдет результат и кому он виден.
import {
  cleanFilter, filterFields, fitsRollup, isComputed, isCovered, isDyn, isGathered, isGroup, isMasked, kindOf, opsOpen, ORDERED_TYPES, ROLLUPS, SYSTEM_FIELDS, type FieldDef, type FieldType, type Filter, type Need,
} from '@crm/shared/fields';
import { exprRefs } from '@crm/shared/expr';
import { formulaDeps, formulaProblem } from '@crm/shared/formula';
import { tr } from '@crm/shared/i18n';
import { isCurrency, mainCurrency } from '@crm/shared/money';
import { AppError, bad } from '../../core/errors.ts';
import { emit, on } from '../../core/events.ts';
import { dependents, touchedBase } from '../../core/rollup.ts';
import { stays } from '../../core/base-fields.ts';
import { loadFields, toField } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { recalc } from './convert.ts';
import { needNoSecretValue } from './secrets.ts';


const known = (fields: FieldDef[], id: string | undefined) => [...SYSTEM_FIELDS, ...fields].find((x) => x.id === id);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Условие на строки связанной базы. dyn: сравнить можно и со значением соседнего поля, сами ссылки проверяет вызвавший. */
export function readWhere(there: FieldDef[], where: Filter, name: string, dyn = false): Filter {
  const all = [...SYSTEM_FIELDS, ...there];
  const walk = (f: Filter): void => {
    for (const x of f.items) {
      if (isGroup(x)) {
        walk(x);
        continue;
      }
      const field = all.find((y) => y.id === x.field);
      if (!field) throw bad(tr('Поле «{name}»: в условии указано поле, которого нет в связанной базе', { name }), { where: 'Выберите другое поле' });
      if (isDyn(x.value) && !dyn) throw bad(tr('Поле «{name}»: здесь условие сравнивает только с постоянным значением', { name }), { where: 'Измените условие' });
      if (x.op === 'soon' && !dyn) throw bad(tr('Поле «{name}»: ближайшие дни каждый день другие, а сводное поле пересчитывается, только когда меняются строки', { name }), { where: 'Сравните с постоянной датой' });
      if (!opsOpen(field, false).includes(x.op)) throw bad(isCovered(field) ? tr('Поле «{name}»: значение «{field}» скрыто, его можно сравнить только целиком', { name, field: field.name }) : tr('Поле «{name}»: «{field}» так сравнить нельзя', { name, field: field.name }), { where: 'Измените условие' });
    }
  };
  walk(where);
  needNoSecretValue(there, where);
  const ready = cleanFilter(where, there);
  if (filterFields(ready).length < filterFields(where).length) throw bad(tr('Условие поля «{name}» заполнено не до конца', { name }), { where: 'Заполните условие' });
  return ready;
}

/**
 * Проверяет настройку и выводит из неё остальное: связанную базу, тип результата и всё, что человек должен видеть, чтобы увидеть значение.
 * fields: поля своей базы. Это же вызывается заново, когда меняется поле, от которого значение зависит.
 */
export async function buildGathered(db: Db, baseId: string, fields: FieldDef[], f: FieldDef): Promise<FieldDef> {
  const { name } = f;
  const fail = (text: string, at: keyof FieldDef, hint: string) => bad(tr('Поле «{name}»: {text}', { name, text }), { [at]: hint });
  const [link] = f.via ? await db`select f.*, b.name as base from fields f join bases b on b.id = f.base_id and b.archived_at is null where f.id = ${f.via} and f.type = 'link' and f.archived_at is null` : [];
  if (!link) throw fail(tr('выберите поле типа «Связь с базой», по которому искать строки'), 'via', tr('Выберите связь'));
  const back = link.base_id !== baseId || !!f.back;
  if (back && link.config.linkBaseId !== baseId) throw fail(tr('поле «{field}» базы «{base}» ссылается на другую базу', { field: link.name, base: link.base }), 'via', tr('Выберите другую связь'));
  if (f.type === 'lookup' && back) throw fail(tr('на эту строку могут ссылаться многие, поэтому одно значение взять не у кого. Для них подойдёт сводное поле'), 'via', tr('Выберите связь этой базы'));
  const from: string = back ? link.base_id : link.config.linkBaseId;
  if (!(await db`select 1 from bases where id = ${from} and archived_at is null`).length) throw fail(tr('связанной базы больше нет'), 'via', tr('Выберите другую связь'));
  const there = from === baseId ? fields.filter((x) => x.id !== f.id) : await loadFields(db, from);

  const op = f.type === 'lookup' ? undefined : f.op;
  if (f.type === 'rollup' && !op) throw fail(tr('выберите, что посчитать'), 'op', tr('Выберите из списка'));
  const of = op === 'count' ? undefined : known(there, f.of);
  if (op !== 'count') {
    if (!of) throw fail(tr('выберите, какое поле связанной базы взять'), 'of', tr('Выберите поле'));
    if (of.type === 'secret') throw fail(tr('секрет «{field}» взять нельзя: его значение стало бы видно здесь', { field: of.name }), 'of', tr('Выберите другое поле'));
    if (of.type === 'file') throw fail(tr('файлы из связанной строки не показываются'), 'of', tr('Выберите другое поле'));
    if (op && !fitsRollup(op, of)) throw fail(tr('для «{op}» поле «{field}» не подходит', { op: tr(ROLLUPS[op]), field: of.name }), 'of', op === 'sum' || op === 'avg' ? tr('Нужно число или деньги') : tr('Нужны число, деньги или дата'));
  }
  const by = op === 'last' && f.by && f.by !== '@created' ? known(there, f.by) : undefined;
  if (op === 'last' && f.by && f.by !== '@created' && (!by || !ORDERED_TYPES.includes(kindOf(by)))) throw fail(tr('последнюю строку находят по дате или числу'), 'by', tr('Выберите другое поле'));
  const where = f.type === 'rollup' && f.where?.items.length ? readWhere(there, f.where, name) : undefined;

  // Что нужно видеть. Формула и другое сводное поле тянут за собой всё, из чего посчитаны они.
  const needs = new Map<string, { fields: Set<string>; all: boolean }>();
  const need = (base: string) => needs.get(base) ?? needs.set(base, { fields: new Set(), all: false }).get(base)!;
  let personal = !!f.personal;
  const follow = (id: string | undefined): void => {
    const x = there.find((y) => y.id === id);
    if (!x || need(from).fields.has(x.id)) return;
    need(from).fields.add(x.id);
    personal ||= !!x.personal;
    follow(x.currencyField);
    if (x.type === 'formula') for (const d of formulaDeps(x.expr ?? '', there)) follow(d);
    for (const n of x.needs ?? []) {
      const own = need(n.base);
      own.all ||= n.all;
      for (const y of n.fields) own.fields.add(y);
    }
  };
  if (!f.partial) need(from).all = true;
  [of?.id, by?.id, ...filterFields(where), ...(back ? [link.id] : [])].forEach(follow);
  if (!back) need(baseId).fields.add(link.id);

  const kind: FieldType = !of ? 'number' : isMasked(of) ? 'text' : kindOf(of);
  const out: FieldDef = {
    id: f.id, name, type: f.type, required: false, unique: false, personal, ...(f.hint ? { hint: f.hint } : {}), ...(f.showWhen ? { showWhen: f.showWhen } : {}),
    // Настройки показа своего поля: пересчёт из-за соседней базы их не трогает.
    ...(typeof f.total === 'boolean' ? { total: f.total } : {}), ...(f.urlField ? { urlField: f.urlField } : {}),
    via: link.id, ...(back ? { back } : {}), ...(op ? { op } : {}), ...(of ? { of: of.id } : {}), ...(where ? { where } : {}), ...(by ? { by: by.id } : {}), ...(f.partial ? { partial: true } : {}),
    from, needs: [...needs].map(([base, n]): Need => ({ base, fields: [...n.fields].sort(), all: n.all })).sort((a, b) => (a.base < b.base ? -1 : 1)), resultType: kind,
  };
  if (of && (kind === 'list' || kind === 'multi')) out.options = of.options ?? [];
  if (of && kind === 'link') out.linkBaseId = of.linkBaseId;
  if (of?.pick && kind === 'text') out.pick = of.pick;
  if (of && kind === 'money') {
    if (f.type === 'lookup') {
      if (of.currencyField) {
        const coin = fields.find((x) => x.type === 'lookup' && x.via === link.id && x.of === of.currencyField);
        if (!coin) throw fail(tr('валюта у каждой строки своя. Сначала добавьте поле из этой же связанной строки, которое берёт «{field}»', { field: there.find((x) => x.id === of.currencyField)?.name ?? '' }), 'of', tr('Сначала добавьте поле с валютой'));
        out.currencyField = coin.id;
      } else if (of.currency) out.currency = of.currency;
    } else {
      if (f.into && !isCurrency(f.into)) throw fail(tr('валюты «{code}» нет в списке', { code: f.into }), 'into', tr('Выберите из списка'));
      if (of.currencyField && !f.into && !mainCurrency()) throw fail(tr('выберите, в какой валюте считать'), 'into', tr('Выберите валюту'));
      if (f.into) out.into = f.into;
      const currency = f.into ?? (of.currencyField ? undefined : of.currency);
      if (currency) out.currency = currency;
    }
  }
  return out;
}

/** Поля, которые считаются друг через друга по кругу, даже если круг идёт через несколько баз. next: поле, которое сейчас сохраняют. */
export async function needNoLoop(db: Db, next: FieldDef): Promise<void> {
  const all = new Map((await db`select * from fields where archived_at is null and type in ('formula', 'rollup', 'lookup')`).map((r) => [r.id as string, toField(r)]));
  all.set(next.id, next);
  const deps = (f: FieldDef): string[] => (f.type === 'formula' ? exprRefs(f.expr ?? '') : [f.of, f.by, f.via, ...filterFields(f.where)].filter((x) => x !== undefined));
  const seen = new Set<string>();
  const queue = deps(next);
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (id === next.id) throw bad(tr('Поле «{name}» считалось бы само через себя: то, из чего оно складывается, зависит от него', { name: next.name }), { [next.type === 'formula' ? 'expr' : 'of']: 'Выберите другое поле' });
    const f = all.get(id);
    if (!f || seen.has(id)) continue;
    seen.add(id);
    queue.push(...deps(f));
  }
}

/** Поле, из которого считается сводное поле любой базы, просто так не убрать. */
export async function needNoGathered(db: Db, fieldId: string): Promise<void> {
  const [user] = await db`select f.name, b.name as base from fields f join bases b on b.id = f.base_id
    where ${stays(db)} and f.type in ('rollup', 'lookup') and f.id <> ${fieldId} and f.config -> 'needs' @> ${db.json([{ fields: [fieldId] }])} limit 1`;
  if (user) throw bad(tr('Из этого поля берёт значение поле «{name}» базы «{base}». Сначала измените или удалите его', { name: user.name, base: user.base }));
}

/**
 * Вызывается, когда в базе поменяли поле: у полей, которые из него считаются, заново выводятся тип, варианты и права.
 * values: изменились и сами значения строк, поэтому всё посчитанное из них пересчитает событие.
 */
export async function fieldsChanged(db: Db, baseId: string, save: (f: FieldDef) => Promise<void>, values: boolean): Promise<void> {
  // Поле из базы, которая лежит в корзине, ждёт её возвращения: тогда оно соберётся заново. Здесь оно только мешало бы править живые.
  const list = await db`select f.* from fields f join bases b on b.id = f.base_id and b.archived_at is null where f.archived_at is null and f.type in ('rollup', 'lookup') and f.config -> 'needs' @> ${db.json([{ base: baseId }])}`;
  for (const r of list) {
    const old = toField(r);
    const next = await buildGathered(db, r.base_id, await loadFields(db, r.base_id), old);
    if (same(sorted(next), sorted(old))) continue;
    await save(next);
    await emit(db, 'push', { userIds: 'all', topic: `rows:${r.base_id}` });
    await fieldsChanged(db, r.base_id, save, false);
  }
  if (values) await touchedBase(db, baseId);
}
/**
 * Базы вернулись из корзины. Пока они там лежали, поля, из которых они считают, могли измениться или исчезнуть. Поле, которому считать больше не из чего,
 * уходит в корзину полей, а за ним и формула от него: в базе они показывали бы старое. Возвращает, что ушло.
 */
export async function gatherAgain(db: Db, baseIds: string[], save: (f: FieldDef) => Promise<void>): Promise<{ id: string; name: string }[]> {
  const lost: { id: string; name: string }[] = [];
  // Одно сводное поле бывает собрано из другого, в том числе из соседней вернувшейся базы: проходим, пока что-то меняется.
  for (let again = true; again;) {
    again = false;
    for (const baseId of baseIds) for (const f of (await loadFields(db, baseId)).filter(isComputed)) {
      const fields = await loadFields(db, baseId);
      const next = f.type === 'formula' ? (formulaProblem(f.expr ?? '', fields, f.id) ? null : f) : await buildGathered(db, baseId, fields, f).catch((e) => { if (e instanceof AppError) return null; throw e; });
      if (next && sameField(next, f)) continue;
      if (next) await save(next);
      else {
        await db`update fields set archived_at = now() where id = ${f.id}`;
        lost.push({ id: f.id, name: f.name });
      }
      again = true;
    }
  }
  return lost;
}
const sorted = (x: unknown): unknown => (Array.isArray(x) ? x.map(sorted) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)])) : x);
export const sameField = (a: FieldDef, b: FieldDef): boolean => same(sorted(a), sorted(b));

/** Закрывает для записи базу и ту, из которой считается поле: строка, записанная посреди пересчёта, осталась бы неучтённой. */
export const holdSources = (db: Db, baseIds: string[]) => db`select 1 from bases where id = any(${baseIds}::uuid[]) order by id for update`;

/** Пересчитывает во всей базе эти поля. Возвращает, сколько строк изменилось. */
export async function refill(db: Db, baseId: string, only: Set<string>): Promise<number> {
  const fields = await loadFields(db, baseId);
  const list = fields.filter((f) => isGathered(f) && only.has(f.id));
  if (!list.length) return 0;
  await holdSources(db, [...new Set([baseId, ...list.flatMap((f) => f.from ?? [])])]);
  const n = await recalc(db, baseId, fields, only);
  if (n) {
    await emit(db, 'push', { userIds: 'all', topic: `rows:${baseId}` });
    await touchedBase(db, baseId);
  }
  return n;
}
on('rollup_base', async (tx, e: { base: string }) => {
  for (const [id, list] of Map.groupBy(await dependents(tx, e.base), (f) => f.baseId)) await refill(tx, id, new Set(list.map((f) => f.id)));
});
