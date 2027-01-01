// Сетка календаря: кто принимает, в какие часы и что уже занято. Сами строки календарь берёт обычным запросом, здесь только то, чего в них нет.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { byDays, fullTime, joined, spansOf, stayBar, type Agenda, type Held, type Span } from '@crm/shared/agenda';
import { kindOf, type FieldDef, type Filter } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { daysBetween } from '@crm/shared/report';
import { inScope } from '@crm/shared/rights';
import { isStay, type Spot } from '@crm/shared/slots';
import { me, type SessionUser } from '../../core/access.ts';
import { boundWhere, rowLooks } from '../../core/choose.ts';
import { missing } from '../../core/errors.ts';
import { whereSql } from '../../core/filter-sql.ts';
import { read } from '../../core/read.ts';
import { lengthsOf, opening } from '../../core/slots.ts';
import { busyAt, MAX_SPOTS, MINUTE, sureOf, type Busy } from '../../core/spots.ts';
import type { RowRecord } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { instant, loadWorkdays, nextDate, zoned } from '../engine/time.ts';
import { takeViews } from '../guard/views.ts';
import { loadRules } from '../shifts/duty.ts';
import { seesSql } from '../shifts/store.ts';
import { openBase, rowsWhere, seesNear, seesWhere, titleOf, type Sight } from './common.ts';

/** Запись не длиннее суток: строки раньше этого до первого дня не доживут. */
const DAY = 1440;
/** Столько вчерашних записей проверяем по одной. */
const MOST = 1000;

type Places = Pick<Agenda, 'places' | 'limit'>;
/** Места глазами человека: подходящие строки связанной базы, которые он видит. Условие по закрытому от него полю не применяется: по списку он догадался бы о значении. */
async function rowsOf(db: Db, u: SessionUser, by: FieldDef, where: Filter | undefined): Promise<Places> {
  const s = await openBase(db, u, by.linkBaseId!, 'view').catch(() => null);
  if (!s) return { places: [] };
  const [look] = await rowLooks(db, [], [{ data: {} }], { id: u.id });
  const fits = [];
  for (const own of [by.where, where]) {
    const f = { ...by, where: sureOf(own) ?? undefined };
    if (f.where?.items.length && (await seesWhere(s, f, seesNear(db, u, [], {})))) fits.push(whereSql(db, s.base.fields, boundWhere(f, s.base.fields, look)));
  }
  const list = await db<Pick<RowRecord, 'id' | 'no' | 'data'>[]>`select r.id, r.no, r.data from rows r where ${rowsWhere(db, u, s, {})} ${fits.length ? fits.map((x) => db`and ${x}`) : db``} order by r.no limit ${MAX_SPOTS + 1}`;
  const more = list.length > MAX_SPOTS ? tr('Показаны первые {n} строк базы «{name}»: остальные в календарь не поместились', { n: MAX_SPOTS, name: s.base.name }) : undefined;
  const { ids, limit } = await takeViews(db, u, s.base, s.grant, 'list', list.slice(0, MAX_SPOTS).map((r) => r.id));
  const why = limit?.text ?? more;
  return { places: list.filter((r) => ids.has(r.id)).map((r) => ({ id: r.id, name: titleOf(s, r) })), ...(why ? { limit: why } : {}) };
}
/** Человек видит только строки своих людей, а за строку отвечает тот, к кому записывают: чужой столбец всегда был бы пуст и обманывал бы, что там свободно. */
async function peopleOf(db: Db, u: SessionUser, s: Sight, by: FieldDef, list: Agenda['places']): Promise<Agenda['places']> {
  if (!by.owner || s.grant.view === 'all' || !list.length) return list;
  const teams = new Map((await db<{ id: string; team_id: string | null }[]>`select id, team_id from users where id = any(${list.map((p) => p.id)}::uuid[])`).map((x) => [x.id, x.team_id]));
  return list.filter((p) => inScope(u.access, s.grant.view, p.id, teams.get(p.id) ?? null));
}
const byService = (s: Sight, f: FieldDef | undefined): f is FieldDef => !!f?.slot?.serviceMinutes && s.fields.some((x) => x.id === f.slot!.service);
/** Сколько минут длятся записи этих строк. Закрытую от человека услугу длина не выдаёт: тогда её нет в ответе, и на экране она обычная. */
export const lengthsFor = async (db: Db, s: Sight, fieldId: string, rows: Pick<RowRecord, 'id' | 'data'>[]): Promise<Record<string, number>> => {
  const f = s.fields.find((x) => x.id === fieldId);
  return byService(s, f) ? Object.fromEntries(await lengthsOf(db, f, s.base.fields, rows)) : {};
};
/** Когда началась запись, которая в первый день ещё идёт. */
async function startedBefore(db: Db, u: SessionUser, s: Sight, f: FieldDef, from: Date, minutes: number): Promise<string | null> {
  const start = new Date(from.getTime() - (byService(s, f) ? DAY : minutes) * MINUTE);
  const near = (op: 'gte' | 'lt', at: Date) => ({ id: op, field: f.id, op, value: at.toISOString() });
  const rows = await db<Pick<RowRecord, 'id' | 'data'>[]>`select r.id, r.data from rows r where ${rowsWhere(db, u, s, { filter: { match: 'all', items: [near('gte', start), near('lt', from)] } })} limit ${MOST + 1}`;
  // Их слишком много: календарь возьмёт весь прошлый день, и ни одна не потеряется.
  if (rows.length > MOST) return start.toISOString();
  const long = await lengthsFor(db, s, f.id, rows);
  const going = rows.flatMap((r) => { const at = Date.parse(String(r.data[f.id])); return at + (long[r.id] ?? minutes) * MINUTE > from.getTime() ? [at] : []; });
  return going.length ? new Date(Math.min(...going)).toISOString() : null;
}
type Lay = (b: Busy) => (Span & { day: string })[];
/** Занятое с этой минуты и дальше. О прошлом список свободного времени молчит, поэтому молчит и сетка: даже о том, когда началась запись, которая ещё идёт. */
async function busyNow(db: Db, spots: Spot[], from: Date, to: Date): ReturnType<typeof busyAt> {
  const start = new Date(Math.max(from.getTime(), Date.now()));
  const busy = await busyAt(db, spots, start, to);
  return new Map([...busy].map(([spot, list]) => [spot, list.map((b) => (b.starts_at < start ? { ...b, starts_at: start } : b))]));
}
/**
 * Чем места заняты: и строками, которых человек не видит, и другими базами, и заявками. Иначе занятое выглядело бы свободным.
 * Чужое о себе ничего не говорит, даже сколько там записей: одно время, а его назвал бы и список свободного.
 * full: когда записей уже столько, сколько людей на смене.
 */
async function heldAt(db: Db, u: SessionUser, s: Sight, f: FieldDef, spots: Spot[], from: Date, to: Date, lay: Lay, full: ReturnType<Lay> = []): Promise<(spot: Spot) => Held[]> {
  const busy = await busyNow(db, spots, from, to);
  const list = [...busy.values()].flat().flatMap((b) => (b.row_field === f.id && b.row_id ? [b.row_id] : []));
  const seen = new Set(list.length ? (await db<{ id: string }[]>`select r.id from rows r where r.id = any(${list}::uuid[]) and ${rowsWhere(db, u, s, {})}`).map((r) => r.id) : []);
  return (spot) => {
    const here = Map.groupBy(busy.get(spot) ?? [], (b) => b.row_field === f.id && seen.has(b.row_id!));
    const others = Map.groupBy([...(here.get(false) ?? []).flatMap(lay), ...full], (x) => x.day);
    return [...(here.get(true) ?? []).flatMap((b) => lay(b).map(({ day, from, to }) => ({ day, from, to, row: b.row_id! }))), ...[...others].flatMap(([day, parts]) => joined(parts).map((x) => ({ day, ...x })))];
  };
}

interface Ask {
  from: string;
  until: string;
}
/** Чей график человеку открыт. */
const seesShifts = (db: Db, u: SessionUser) => async (ids: string[]): Promise<Set<string>> =>
  new Set(ids.length ? (await db<{ id: string }[]>`select u.id from users u where u.id = any(${ids}::uuid[]) and ${seesSql(db, u, (await loadRules(db)).see)}`).map((x) => x.id) : []);

async function hourGrid(db: Db, u: SessionUser, s: Sight, f: FieldDef, by: FieldDef | undefined, q: Ask): Promise<Agenda> {
  const { places: people, queue, crew, ...grid } = await opening(db, f, s.base.fields, q.from, q.until, seesShifts(db, u));
  const [from, to] = [instant(q.from, '00:00', grid.timezone), instant(nextDate(q.until), '00:00', grid.timezone)];
  const since = await startedBefore(db, u, s, f, from, grid.minutes);
  // Записывают к кому-то, а к кому, человеку закрыто: и о занятости ему сказать нечего.
  if (!by && f.slot?.by) return { ...grid, places: [], since };
  const found: Places = by?.type === 'link' ? await rowsOf(db, u, by, f.slot!.where)
    : { places: by && people ? await peopleOf(db, u, s, by, people) : [], ...(people && people.length >= MAX_SPOTS ? { limit: tr('Показаны первые {n} сотрудников: остальные в календарь не поместились', { n: MAX_SPOTS }) } : {}) };
  const lay: Lay = (b) => byDays(b.starts_at.getTime(), b.ends_at.getTime(), grid.timezone).filter((p) => p.day >= q.from && p.day <= q.until);
  const booked = crew ? [...(await busyNow(db, crew.spots, from, to)).values()].flat().flatMap(lay) : [];
  const full = [...Map.groupBy(booked, (x) => x.day)].flatMap(([day, list]) => fullTime(list, crew!.duty.flatMap((x) => spansOf(x, day))).map((x) => ({ day, ...x })));
  const spot = (id: string): Spot => (by!.type === 'user' ? `user:${id}` : `row:${id}`);
  const held = await heldAt(db, u, s, f, queue ? [queue] : found.places.map((p) => spot(p.id)), from, to, lay, full);
  return { ...grid, since, ...found, places: found.places.map((p) => ({ ...p, held: held(spot(p.id)) })), ...(queue ? { held: held(queue) } : crew && !by ? { held: full } : {}) };
}
async function stayGrid(db: Db, u: SessionUser, s: Sight, f: FieldDef, by: FieldDef | undefined, q: Ask): Promise<Agenda> {
  const { timezone } = await loadWorkdays(db);
  const { turn, where, by: near } = f.stay!;
  const { places, ...rest }: Places = by?.linkBaseId ? await rowsOf(db, u, by, where) : { places: [] };
  const queue: Spot = `field:${f.id}`;
  const held = await heldAt(db, u, s, f, near ? places.map((p): Spot => `row:${p.id}`) : [queue], instant(nextDate(q.from, -1), '00:00', timezone), instant(nextDate(q.until), '00:00', timezone), (b) => {
    const [first, free] = [zoned(b.starts_at, timezone).date, nextDate(zoned(new Date(b.ends_at.getTime() - 1), timezone).date)];
    const bar = stayBar(q.from, daysBetween(q.from, q.until), turn, first, turn ? free : nextDate(free, -1));
    return bar ? [{ day: q.from, from: bar.from, to: bar.to }] : [];
  });
  return { timezone, minutes: 0, gap: 0, open: {}, since: null, ...rest, places: places.map((p) => ({ ...p, held: held(`row:${p.id}`) })), ...(near ? {} : { held: held(queue) }) };
}

export default async function agenda(app: FastifyInstance) {
  const { sql } = app;
  app.get('/bases/:id/calendar', async (req): Promise<Agenda> => {
    const u = me(req);
    const q = read(z.object({ field: z.string().min(1).max(60), from: z.iso.date(), until: z.iso.date() }).refine((x) => x.from > '1000' && x.until < '9990' && x.until >= x.from && daysBetween(x.from, x.until) <= 62, 'Не больше двух месяцев за один раз'), req.query);
    const s = await openBase(sql, u, read(z.object({ id: z.guid() }), req.params).id, 'view');
    const f = s.fields.find((x) => x.id === q.field && (kindOf(x) === 'datetime' || isStay(x)));
    if (!f) throw missing('Такого поля нет');
    // Закрытое поле «к кому» о себе не говорит: ни именами, ни их числом.
    const by = s.fields.find((x) => x.id === (f.slot?.by ?? f.stay?.by));
    return (isStay(f) ? stayGrid : hourGrid)(sql, u, s, f, by, q);
  });
}
