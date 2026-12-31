// Можно ли выбрать именно эту строку и именно этого сотрудника. Одна проверка на все места, где записывают поле: карточка, формы, импорт, API, шаги процесса.
// Выбранная строка остаётся под замком до конца транзакции: пока первый не закончил, второй ждёт и видит уже новое её состояние.
import { bindSides, constantMinor, testFilter, type CastEnv, type Found } from '@crm/shared/cast';
import { fitsPeople, limitsPeople, MINE, NOTHING, picks, refsIn, upTeams, waitsFor } from '@crm/shared/choose';
import { isEmpty, SYSTEM_FIELDS, type FieldDef, type Filter, type Json, type PeopleRule, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { convertMinor } from '@crm/shared/money';
import type { Db } from '../db.ts';
import { loadFields, rowTyped, toRow, type RowRecord } from './base-fields.ts';
import { AppError, bad } from './errors.ts';
import { companyToday, companyZone } from './lang.ts';
import { rateNow } from './rates.ts';

export type Look = (ref: string) => Found;
/** Строки со значениями на эту минуту: сводные поля в базе отстают на очередь событий. */
type Fresh = (db: Db, rows: RowRecord[]) => Promise<RowRecord[]>;

/** Часы компании и курсы: этим значения одного вида приводятся к другому. */
export const castNow = (): CastEnv => ({
  timezone: companyZone(),
  exchange: (amount, from, to) => {
    const rate = rateNow(from, to);
    if (!rate) throw bad(tr('Нет курса {from} к {to}. Добавьте его в разделе «Финансы», «Курсы»', { from, to }));
    return convertMinor(amount, from, to, rate);
  },
});

const idsOf = (v: Json | undefined): string[] => (Array.isArray(v) ? v.map(String) : isEmpty(v) ? [] : [String(v)]);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const limited = (f: FieldDef): boolean => picks(f) || (f.type === 'user' && limitsPeople(f.people));

// ——— С чем сравнивает условие поля базы ———

/** Кто заполняет. id null: значение пишет процесс или человек без входа в CRM. */
export interface Filler {
  id: string | null;
}
interface Own {
  data: RowData;
  ownerId?: string | null;
  teamId?: string | null;
}
/** Соседние поля строки (row.<поле>), поля строк, на которые они ссылаются (row.<связь>.<поле>), «я» и «сегодня». Много строк читаются одним разом. */
export async function rowLooks(db: Db, fields: FieldDef[], list: Own[], who: Filler): Promise<Look[]> {
  const refs = [...new Set(fields.filter(picks).flatMap((f) => refsIn(f.where)))].map((r) => r.split('.'));
  const deep = [...new Set(refs.flatMap(([root, id, sub]) => (root === 'row' && sub ? [id] : [])))].flatMap((id) => fields.filter((f) => f.id === id && f.type === 'link' && f.linkBaseId));
  const linked = new Map<string, RowRecord>();
  const there = new Map<string, FieldDef[]>();
  const ids = [...new Set(deep.flatMap((f) => list.flatMap((x) => idsOf(x.data[f.id]).slice(0, 1))))].filter((x) => UUID.test(x));
  if (ids.length) for (const r of await db`select * from rows where id = any(${ids}::uuid[]) and deleted_at is null`) linked.set(r.id, toRow(r));
  for (const f of deep) if (!there.has(f.linkBaseId!)) there.set(f.linkBaseId!, await loadFields(db, f.linkBaseId!));
  const mine = who.id && refs.some(([a, b]) => a === 'my' && b === 'team') ? (await db<{ team_id: string | null }[]>`select team_id from users where id = ${who.id}`)[0]?.team_id : null;
  return list.map((own) => (ref) => {
    const [root, id, sub] = ref.split('.');
    if (root === 'me') return { field: { id: ref, name: '', type: 'user' }, value: who.id };
    if (root === 'my') return { field: { id: ref, name: '', type: 'team' }, value: mine };
    if (root === 'today') return { field: { id: ref, name: '', type: 'date' }, value: companyToday() };
    if (root === 'now') return { field: { id: ref, name: '', type: 'datetime' }, value: new Date().toISOString() };
    if (root !== 'row') return NOTHING;
    const f = fields.find((x) => x.id === id);
    if (sub) {
      const row = f?.linkBaseId ? linked.get(idsOf(own.data[id])[0] ?? '') : undefined;
      return row ? rowTyped(there.get(f!.linkBaseId!) ?? [], row, sub) : NOTHING;
    }
    if (id === '@owner' || id === '@team') return { field: SYSTEM_FIELDS.find((x) => x.id === id), value: id === '@owner' ? own.ownerId : own.teamId };
    return { field: f, value: own.data[id], data: own.data };
  });
}

// ——— Сотрудники ———

/** Команды человека: своя, те, которыми он руководит, и всё внутри них. */
async function teamsOf(db: Db, userId: string): Promise<string[]> {
  return (await db<{ id: string }[]>`with recursive mine as (
      select id from teams where archived_at is null and (lead_id = ${userId} or id = (select team_id from users where id = ${userId}))
      union select t.id from teams t join mine on t.parent_id = mine.id where t.archived_at is null)
    select id from mine`).map((x) => x.id);
}
/** Кто из этих сотрудников правилу не подходит. */
export async function strangers(db: Db, asks: { rule: PeopleRule; ids: string[]; who: Filler }[]): Promise<string[][]> {
  const ids = [...new Set(asks.flatMap((a) => a.ids))].filter((x) => UUID.test(x));
  if (!ids.length) return asks.map((a) => a.ids);
  const people = new Map((await db<{ id: string; teamId: string | null; roleIds: string[] }[]>`select u.id, u.team_id as "teamId", array(select x.role_id::text from user_roles x where x.user_id = u.id) as "roleIds" from users u where u.id = any(${ids}::uuid[])`).map((u) => [u.id, u]));
  const up = asks.some((a) => a.rule.team) ? upTeams(await db<{ id: string; parentId: string | null }[]>`select id, parent_id as "parentId" from teams where archived_at is null`) : () => [];
  const mine = new Map<string, string[]>();
  for (const a of asks) if (a.rule.team === MINE && a.who.id && !mine.has(a.who.id)) mine.set(a.who.id, await teamsOf(db, a.who.id));
  return asks.map((a) => a.ids.filter((id) => { const p = people.get(id); return !p || !fitsPeople(a.rule, p, a.who.id ? mine.get(a.who.id)! : null, up); }));
}

// ——— Проверка ———

export interface Ask {
  fields: FieldDef[];
  /** Что стояло раньше. Уже выбранное не проверяется заново: правка соседнего поля не должна спотыкаться о старую строку. */
  before: RowData;
  data: RowData;
  look: Look;
  who: Filler;
  /** Поля, которые заполнила сама система: место, доставшееся записи. Его держит занятость, и ждать ещё и строку нельзя: другой уже держит её и ждёт это же место. */
  auto?: string[];
}
export interface Refusal {
  id: string;
  name: string;
  text: string;
  /** Строка подходила, но её только что изменили: скорее всего, её успел занять другой. */
  taken: boolean;
}
/** Строка изменилась так недавно, что форму открыли, когда она ещё подходила. */
const JUST_NOW = 60 * 60_000;

const added = (a: Pick<Ask, 'before' | 'data'>, f: FieldDef) => { const old = idsOf(a.before[f.id]); return [...new Set(idsOf(a.data[f.id]))].filter((id) => !old.includes(id)); };
/** Замки берутся в одном порядке, чтобы две формы с несколькими полями не ждали друг друга по кругу. */
const inOrder = (db: Db, ids: string[]) => db`select * from rows where id = any(${ids}::uuid[]) and deleted_at is null order by id for no key update`;
/**
 * Берёт выбранные строки под замок заранее. Нужно тому, кто между выбором и проверкой ждёт ещё и место записи: сначала строки, потом место, и везде одинаково.
 * Иначе двое с одной услугой к одному мастеру ждали бы друг друга, хотя время у них разное.
 */
export async function holdChosen(db: Db, fields: FieldDef[], before: RowData, data: RowData): Promise<void> {
  const ids = [...new Set(fields.filter(picks).flatMap((f) => added({ before, data }, f)))].filter((x) => UUID.test(x));
  if (ids.length) await inOrder(db, ids);
}

/** Что из выбранного выбирать нельзя. db это транзакция: строки остаются под замком до её конца. */
export async function refusals(db: Db, asks: Ask[], fresh: Fresh, own: 'row' | 'data'): Promise<Refusal[][]> {
  const out: Refusal[][] = asks.map(() => []);
  const links = asks.flatMap((a, i) => a.fields.filter(picks).flatMap((f) => { const ids = added(a, f); return ids.length ? [{ a, i, f, ids }] : []; }));
  if (links.length) {
    const ids = [...new Set(links.filter((x) => !x.a.auto?.includes(x.f.id)).flatMap((x) => x.ids))].filter((x) => UUID.test(x));
    const seen = [...new Set(links.flatMap((x) => x.ids))].filter((x) => UUID.test(x) && !ids.includes(x));
    const locked = [...(ids.length ? await inOrder(db, ids) : []), ...(seen.length ? await db`select * from rows where id = any(${seen}::uuid[]) and deleted_at is null` : [])].map(toRow);
    const rows = new Map((await fresh(db, locked)).map((r) => [r.id, r]));
    const there = new Map<string, FieldDef[]>();
    for (const { f } of links) if (!there.has(f.linkBaseId!)) there.set(f.linkBaseId!, await loadFields(db, f.linkBaseId!));
    const env = castNow();
    for (const { a, i, f, ids: chosen } of links) {
      const fields = there.get(f.linkBaseId!)!;
      const fits = (r: RowRecord) => testFilter(f.where!, (id) => rowTyped(fields, r, id), a.look, env);
      const wrong = chosen.map((id) => rows.get(id)).find((r) => !r || r.baseId !== f.linkBaseId || !fits(r));
      const known = chosen.every((id) => rows.get(id)?.baseId === f.linkBaseId);
      if (known && !wrong) continue;
      const waits = waitsFor(f.where, own, a.fields, a.data);
      // Строку недавно правили, или её число связанных строк выросло только что. Та, что не менялась с рождения, и раньше не подходила.
      const taken = !!wrong && !waits.length && ((wrong.version > 1 && Date.now() - wrong.updatedAt.getTime() < JUST_NOW) || locked.some((r) => r.id === wrong.id && fits(r)));
      out[i].push({
        id: f.id, name: f.name, taken,
        text: !known ? tr('Выберите из списка') : waits.length ? tr('Сначала заполните «{name}»: от этого зависит, что можно выбрать', { name: waits[0].name }) : taken ? tr('Эту строку только что заняли. Выберите другую') : tr('Эта строка не подходит. Выберите другую из списка'),
      });
    }
  }
  const people = asks.flatMap((a, i) => a.fields.filter((f) => f.type === 'user' && limitsPeople(f.people)).flatMap((f) => { const ids = added(a, f); return ids.length ? [{ i, f, rule: f.people!, ids, who: a.who }] : []; }));
  if (people.length) for (const [n, bad] of (await strangers(db, people)).entries()) if (bad.length) out[people[n].i].push({ id: people[n].f.id, name: people[n].f.name, taken: false, text: tr('Этого сотрудника здесь выбрать нельзя. Выберите из списка') });
  return out;
}
/** Говорит, в каком поле дело: человек увидит это в форме, а программа и ИИ-агент в тексте ошибки. */
export function needChosen(list: Refusal[]): void {
  if (!list.length) return;
  const { name, text } = list[0];
  throw new AppError(400, list.some((x) => x.taken) ? 'taken' : 'bad', tr('Поле «{name}»: {error}', { name, error: text.charAt(0).toLowerCase() + text.slice(1) }), Object.fromEntries(list.map((x) => [x.id, x.text])));
}

/** Условие поля, готовое для запроса к базе: вместо ссылок стоят значения. */
export const boundWhere = (f: FieldDef, fields: FieldDef[], look: Look): Filter | null => (f.where ? bindSides(f.where, fields, look, castNow()) : null);

// ——— Начальные значения ———

/** Чего новой строке не прислали, а у поля есть начальное значение. Значение, которое поле само не разрешает, не ставится: вписал его не этот человек. */
export async function initials(db: Db, fields: FieldDef[], who: Filler): Promise<(raw: RowData) => RowData> {
  const list = fields.filter((f) => f.initial);
  if (!list.length) return () => ({});
  const uses = (ref: string) => list.some((f) => 'ref' in f.initial! && f.initial.ref === ref);
  const team = who.id && uses('my.team') ? (await db<{ team_id: string | null }[]>`select team_id from users where id = ${who.id}`)[0]?.team_id : null;
  const moving: Record<string, Json | null | undefined> = { today: companyToday(), now: new Date().toISOString(), me: who.id, 'my.team': team };
  const ready = new Map<string, Json>();
  for (const f of list) {
    const v = 'ref' in f.initial! ? moving[f.initial.ref] : f.initial!.value;
    if (isEmpty(v ?? undefined)) continue;
    if (f.type === 'user' && !(await db`select 1 from users where id::text = ${String(v)} and status = 'active'`).length) continue;
    if (f.type === 'user' && limitsPeople(f.people) && (await strangers(db, [{ rule: f.people, ids: [String(v)], who }]))[0].length) continue;
    ready.set(f.id, v!);
  }
  return (raw) => {
    const out: RowData = {};
    // Валюты раньше сумм: от них зависит, с какой точностью записать сумму.
    for (const f of list.toSorted((a, b) => Number(b.type === 'currency') - Number(a.type === 'currency'))) {
      const v = ready.get(f.id);
      if (v === undefined || f.id in raw) continue;
      out[f.id] = f.type === 'money' && typeof v === 'number' ? constantMinor(v, f, { ...raw, ...out }) : v;
    }
    return out;
  };
}
