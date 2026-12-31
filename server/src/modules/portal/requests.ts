// Заявки клиента: список, одна заявка, запуск, ответы на шаги, купленное и записи на время.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { RowData } from '@crm/shared/fields';
import { phrase, tr } from '@crm/shared/i18n';
import { mayCancel, type PortalBooking, type PortalCard, type PortalRequest } from '@crm/shared/portal';
import type { ExternalPage, OuterRows } from '@crm/shared/runtime';
import type { FreeTimes } from '@crm/shared/slots';
import { locate, requestFields, startBaseId } from '@crm/shared/tree';
import { loadFields } from '../../core/base-fields.ts';
import { bad, conflict, missing } from '../../core/errors.ts';
import { notify } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import { deleteRow, loadLabels, loadRow, updateRow } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { loadDef, published, type Published } from '../engine/defs.ts';
import { answerTask, limit, linkTeam, needFileField, openShown, outerAnswer, revealBody, shownTo, startPage, startRows, startTimes, takeUpload, taskForm, taskPage, taskRows, taskTimes, timesQuery } from '../engine/public.ts';
import { outerPick } from '../engine/outside.ts';
import { atomic, Run } from '../engine/run.ts';
import { startRequest } from '../engine/start.ts';
import { dateText, loadWorkdays, momentText } from '../engine/time.ts';
import { documentsOf } from './papers.ts';
import { clientOf, needClient, type Client } from './session.ts';
import { canStart } from './settings.ts';
import { bookingGone, clientNames, daysOf, isOpen, mayAct, mayDrop, mayOpenGoods, openRequest, processOf, reasonOf, requestBrief, requestsOf, requestValues, rulesOf, staffNames, stateOf, type RequestRow } from './sight.ts';
import { clientDialog, talkMode, unreadBy } from './talk.ts';

const PAGE = 30;
const one = z.object({ id: z.guid('Не найдено') });
/** Под этим именем лежат файлы, которые клиент загрузил в формы кабинета: приложить чужой нельзя. */
const linkOf = (c: Client) => `portal:${c.rowId}`;
const doerOf = (c: Client): { link: string; nameless: boolean } => ({ link: linkOf(c), nameless: c.settings.staff !== 'name' });

interface Ask {
  id: string;
  request_id: string;
  step_id: string;
  title: string;
  token: string;
  status: string;
}
/** Шаги, которых ждут от клиента. Внешний участник бывает и другой: его шаги клиенту не видны, пока администратор их не отметил. */
async function asksOf(db: Db, c: Client, list: RequestRow[]): Promise<Ask[]> {
  if (!list.length) return [];
  const all = await db<Ask[]>`select id, request_id, step_id, title, token, status from tasks where request_id = any(${list.map((r) => r.id)}::uuid[]) and external is not null and status in ('open', 'done') and token is not null order by created_at`;
  return all.filter((t) => processOf(c.settings, list.find((r) => r.id === t.request_id)!.process_id).answers.includes(t.step_id));
}
/** Можно ли сейчас открыть купленное на этом шаге. */
const goodsOpen = (c: Client, r: RequestRow, t: Ask): boolean => mayOpenGoods(c, r) && (processOf(c.settings, r.process_id).goods === 'always' || t.status === 'open');
/** Задача клиента по id: её секретную ссылку он не узнаёт, она остаётся на сервере. */
async function openAsk(db: Db, c: Client, id: string, goods = false): Promise<Ask & { process: string }> {
  const [t] = await db<Ask[]>`select id, request_id, step_id, title, token, status from tasks where id = ${id} and external is not null and token is not null`;
  if (!t) throw missing('Такого шага нет');
  const { p, r } = await openRequest(db, c, t.request_id);
  if (!p.answers.includes(t.step_id) || !(goods ? goodsOpen(c, r, t) : mayAct(c, r))) throw missing('Такого шага нет');
  return { ...t, process: p.name || r.process_name };
}
async function startable(db: Db, c: Client, id: string): Promise<{ p: Published; name: string; by: string | null; /** Заявка начнётся со строки этого клиента. */ row: string | null }> {
  const s = c.settings.processes.find((x) => x.id === id && x.start);
  const p = s && (await published(db, id));
  if (!s || !p || !canStart(p, c.settings.baseId)) throw missing('Такую заявку создать нельзя');
  return { p, name: s.name || p.name, by: s.by && p.def.form.some((f) => f.id === s.by) ? s.by : null, row: startBaseId(p.def) === c.settings.baseId ? c.rowId : null };
}

// ——— Записи на время ———

interface Booking {
  id: string;
  spot: string;
  starts_at: Date;
  minutes: number;
  request_id: string;
  request_field: string;
  row_id: string | null;
  row_field: string | null;
  /** Бронь по дням: первый день и день, когда место уже свободно. */
  from_day: string | null;
  free_day: string | null;
}
const COLS = ['id', 'spot', 'starts_at', 'minutes', 'request_id', 'request_field', 'row_id', 'row_field', 'from_day', 'free_day'];
async function bookingsOf(db: Db, ids: string[]): Promise<Booking[]> {
  return ids.length ? db<Booking[]>`select ${db(COLS)} from slot_bookings where request_id = any(${ids}::uuid[]) and starts_at + make_interval(mins => minutes) > now() order by starts_at` : [];
}
/** Когда запись, словами: время по часам компании или дни. */
const whenText = (b: Booking, rules: { turn?: boolean } | null, timezone: string): string => {
  const days = daysOf(b, rules);
  return days ? tr('{from} — {until}', { from: dateText(days.from), until: dateText(days.until) }) : momentText(b.starts_at, timezone);
};
async function viewBooking(db: Db, c: Client, r: RequestRow, b: Booking): Promise<PortalBooking> {
  const { p, def } = { p: processOf(c.settings, r.process_id), def: await loadDef(db, r.process_id, r.version) };
  const f = requestFields(def).find((x) => x.id === b.request_field);
  const rules = await rulesOf(db, f);
  const [kind, id] = b.spot.split(':');
  // К кому запись, видно только тогда, когда клиент выбирает это сам. Сотрудника называем так, как решил администратор.
  let who = '';
  if (rules?.choose && kind === 'user' && c.settings.staff === 'name') who = (await staffNames(db, c.settings, [id])).get(id) ?? '';
  if (rules?.choose && kind === 'row') who = (await loadLabels(db, [{ id: 'x', name: '', type: 'link' }], [{ x: [id] }]))[id] ?? '';
  const at = b.starts_at.toISOString();
  // Бронь отменяют за столько-то дней, запись за столько-то часов.
  const hours = rules?.cancel === null || rules?.cancel === undefined ? null : b.from_day ? rules.cancel * 24 : rules.cancel;
  const cancel = p.cancel && mayAct(c, r) && mayCancel(at, hours);
  const days = daysOf(b, rules);
  return { ...(days ? { days } : {}), id: b.id, name: p.fields.find((x) => x.id === f?.id)?.name || f?.name || tr('Запись'), at, minutes: b.minutes, who, cancel, until: cancel ? new Date(b.starts_at.getTime() - hours! * 3_600_000).toISOString() : null };
}
/** Отпускает время и строку, в которой оно записано, и говорит об этом тем, кто ждал клиента. */
async function freeBooking(tx: Db, run: Run, b: Booking): Promise<string> {
  const time = whenText(b, await rulesOf(tx, requestFields(run.def).find((f) => f.id === b.request_field)), run.workdays.timezone);
  await tx`update slot_bookings set request_id = null, request_field = null where id = ${b.id} and row_id is not null`;
  const row = b.row_id ? await loadRow(tx, b.row_id) : null;
  if (row) {
    const fields = await loadFields(tx, row.baseId);
    const field = fields.find((f) => f.id === b.row_field);
    // У брони два поля: первый день и последний.
    const ends = fields.find((f) => f.id === field?.stay?.until);
    const source = { userId: null, requestId: run.id };
    // Строка без обязательного времени уже не запись, поэтому она уходит в корзину целиком: вернуть её можно.
    if (field?.required || ends?.required) await deleteRow(tx, row.id, source);
    else await updateRow(tx, row.id, { [b.row_field!]: null, ...(ends ? { [ends.id]: null } : {}) } as RowData, source);
  } else await tx`delete from slot_bookings where id = ${b.id}`;
  const [kind, who] = b.spot.split(':');
  const staff = await run.people();
  const known = [kind === 'user' ? who : null, row?.ownerId, run.starterId].filter((x): x is string => !!x && !!staff.list.get(x)?.active);
  // Записывались к месту, а не к человеку, или этот человек уже ушёл: об отмене узнаёт руководитель.
  const people = known.length ? known : [staff.chief(run.teamId)].filter((x) => x !== null);
  await notify(tx, [...new Set(people)], phrase('Клиент отменил запись на {time}. Заявка № {no}', { time, no: run.no }), `/requests/${run.id}`);
  return time;
}
const future = (db: Db, requestId: string) => db<Booking[]>`select ${db(COLS)} from slot_bookings where request_id = ${requestId} and starts_at > now() order by starts_at for update`;

// ——— Карточки ———

export async function cards(db: Db, c: Client, list: RequestRow[]): Promise<PortalCard[]> {
  const asks = (await asksOf(db, c, list.filter((r) => mayAct(c, r)))).filter((t) => t.status === 'open');
  const booked = await bookingsOf(db, list.map((r) => r.id));
  const names = await clientNames(db, c, list.map((r) => r.owner));
  const workdays = await loadWorkdays(db);
  const unread = await unreadBy(db, c, list.filter((r) => talkMode(c, r, processOf(c.settings, r.process_id)) !== 'none').map((r) => r.id));
  return Promise.all(list.map(async (r) => {
    const p = processOf(c.settings, r.process_id);
    const def = await loadDef(db, r.process_id, r.version);
    // Клиент отменил запись, а сама заявка к тому времени уже закончилась: для него она отменена.
    const first = booked.find((b) => b.request_id === r.id);
    const days = first?.from_day ? daysOf(first, await rulesOf(db, requestFields(def).find((f) => f.id === first.request_field))) : undefined;
    const now = r.status === 'done' && bookingGone(r, def, booked.filter((b) => b.request_id === r.id)) ? { ...r, status: 'cancelled' as const } : r;
    return {
      id: r.id, no: c.settings.numbers ? r.no : null, name: p.name || r.process_name, ...stateOf(now, p, def, isOpen(r) ? (asks.find((t) => t.request_id === r.id)?.step_id ?? null) : null), createdAt: r.created_at.toISOString(), closed: !isOpen(r),
      about: await requestBrief(db, r, p, def, workdays), booked: first?.starts_at.toISOString() ?? null, ...(days ? { days } : {}), owner: r.owner && r.owner !== c.rowId ? (names.get(r.owner) ?? null) : null, unread: unread.get(r.id) ?? 0,
    };
  }));
}

export default async function requests(app: FastifyInstance) {
  const { sql } = app;
  const own = { config: { public: true }, preHandler: needClient };

  app.get('/portal/requests', own, async (req): Promise<{ items: PortalCard[]; more: boolean }> => {
    const c = clientOf(req);
    const q = read(z.object({ closed: z.enum(['0', '1']).default('0'), before: z.guid().optional() }), req.query);
    const list = await requestsOf(sql, c, { closed: q.closed === '1', before: q.before, limit: PAGE + 1 });
    return { items: await cards(sql, c, list.slice(0, PAGE)), more: list.length > PAGE };
  });

  app.get('/portal/requests/:id', own, async (req): Promise<PortalRequest> => {
    const c = clientOf(req);
    const { r, p, def } = await openRequest(sql, c, read(one, req.params).id);
    const [card] = await cards(sql, c, [r]);
    const asks = await asksOf(sql, c, [r]);
    const goods: PortalRequest['goods'] = [];
    const sold = asks.filter((t) => goodsOpen(c, r, t)).filter((t) => { const s = locate(def.steps, t.step_id)?.step; return s?.kind === 'task' && s.reveal?.length; });
    if (sold.length) {
      await sql.begin(async (tx) => {
        const run = await Run.load(tx, r.id);
        for (const t of sold) {
          const step = run.step(t.step_id);
          await run.values.prepare(step);
          // Одно и то же мог показывать и прошлый заход на этот шаг.
          for (const x of await shownTo(run, step)) if (!goods.some((g) => g.n === x.n && g.row === (x.row ?? null) && g.name === x.name)) goods.push({ task: t.id, n: x.n, row: x.row ?? null, name: x.name });
        }
      });
    }
    const talk = talkMode(c, r, p);
    return {
      ...card, reason: await reasonOf(sql, r, p), fields: await requestValues(sql, c, r, p, def), tasks: isOpen(r) && mayAct(c, r) ? asks.filter((t) => t.status === 'open').map((t) => ({ id: t.id, title: t.title })) : [], goods,
      documents: await documentsOf(sql, c, { requestId: r.id }), bookings: await Promise.all((await bookingsOf(sql, [r.id])).map((b) => viewBooking(sql, c, r, b))),
      talk, cancel: mayDrop(c, r, p, def),
    };
  });

  app.post('/portal/requests/:id/cancel', own, async (req) => {
    const c = clientOf(req);
    const { id } = read(one, req.params);
    const { r, p } = await openRequest(sql, c, id);
    if (!p.cancel || !mayAct(c, r)) throw missing('Эту заявку отменяют сотрудники. Напишите им');
    await atomic(sql, async (tx) => {
      const run = await Run.load(tx, r.id);
      if (!run.open) throw conflict('Заявка уже закрыта');
      // Пока человек думал, заявка могла уйти дальше: шаг проверяем уже под замком.
      const now = await openRequest(tx, c, id);
      if (!mayDrop(c, now.r, p, now.def)) throw bad('На этом этапе отменить заявку самому уже нельзя. Напишите нам');
      // Время, которое по правилам отменить уже нельзя, не отменяется и вместе с заявкой.
      const booked = await future(tx, r.id);
      for (const b of booked) if (!(await viewBooking(tx, c, r, b)).cancel) throw bad('До записи осталось слишком мало времени. Напишите или позвоните нам');
      for (const b of booked) await freeBooking(tx, run, b);
      await run.close('cancelled', tr('Отменена клиентом'));
    });
    return { ok: true };
  });

  // ——— Запуск ———

  app.get('/portal/processes/:id', own, async (req): Promise<ExternalPage> => {
    const { p, name, by } = await startable(sql, clientOf(req), read(one, req.params).id);
    return { ...(await startPage(sql, p, by)), title: name };
  });
  app.post('/portal/processes/:id/pick', own, async (req): Promise<OuterRows> => {
    const c = clientOf(req);
    limit(`portal-pick:${c.rowId}`, 60);
    const { p, row } = await startable(sql, c, read(one, req.params).id);
    return startRows(sql, p, read(outerPick, req.body), row);
  });
  app.get('/portal/processes/:id/slots', own, async (req): Promise<FreeTimes> => {
    const c = clientOf(req);
    const { p, row } = await startable(sql, c, read(one, req.params).id);
    return startTimes(sql, p, read(timesQuery, req.query), doerOf(c).nameless, row);
  });
  app.post('/portal/processes/:id/files', own, async (req) => {
    const c = clientOf(req);
    limit(`portal-file:${c.rowId}`, 20);
    needFileField((await startable(sql, c, read(one, req.params).id)).p.def.form);
    return takeUpload(sql, req, linkOf(c));
  });
  app.post('/portal/processes/:id', own, async (req) => {
    const c = clientOf(req);
    limit(`portal-start:${c.rowId}`, 6);
    const { p, by, row: from } = await startable(sql, c, read(one, req.params).id);
    const b = read(outerAnswer, req.body);
    const run = await atomic(sql, async (tx) => {
      const row = await loadRow(tx, c.rowId);
      const { teams } = p.def;
      return startRequest(tx, p, {
        data: b.data, strict: true, doer: doerOf(c), own: by ? { [by]: [c.rowId] } : {}, starterId: null, teamId: row.teamId && (!teams || teams.includes(row.teamId)) ? row.teamId : linkTeam(p),
        rowId: from, dialogId: await clientDialog(tx, c), how: tr('Заявку создал клиент в кабинете'),
      });
    });
    return { id: run.id };
  });

  // ——— Шаги, которых ждут от клиента ———

  app.get('/portal/tasks/:id', own, async (req): Promise<ExternalPage> => {
    const t = await openAsk(sql, clientOf(req), read(one, req.params).id);
    return { ...(await taskPage(sql, t.token)), about: t.process };
  });
  app.get('/portal/tasks/:id/slots', own, async (req): Promise<FreeTimes> => {
    const c = clientOf(req);
    return taskTimes(sql, (await openAsk(sql, c, read(one, req.params).id)).token, read(timesQuery, req.query), doerOf(c).nameless);
  });
  app.post('/portal/tasks/:id/pick', own, async (req): Promise<OuterRows> => {
    const c = clientOf(req);
    limit(`portal-pick:${c.rowId}`, 60);
    return taskRows(sql, (await openAsk(sql, c, read(one, req.params).id)).token, read(outerPick, req.body));
  });
  app.post('/portal/tasks/:id/files', own, async (req) => {
    const c = clientOf(req);
    limit(`portal-file:${c.rowId}`, 20);
    needFileField(await taskForm(sql, (await openAsk(sql, c, read(one, req.params).id)).token));
    return takeUpload(sql, req, linkOf(c));
  });
  app.post('/portal/tasks/:id', own, async (req) => {
    const c = clientOf(req);
    await answerTask(sql, (await openAsk(sql, c, read(one, req.params).id)).token, read(outerAnswer, req.body), doerOf(c));
    return { ok: true };
  });
  /** Купленное открывается и после ответа на шаг: в кабинете клиент возвращается к нему когда угодно. */
  app.post('/portal/tasks/:id/reveal', own, async (req): Promise<{ value: string }> => {
    const c = clientOf(req);
    limit(`portal-open:${c.rowId}`, 30);
    const t = await openAsk(sql, c, read(one, req.params).id, true);
    if (t.status !== 'open' && t.status !== 'done') throw missing('Такого шага нет');
    const b = read(revealBody, req.body);
    return atomic(sql, async (tx) => {
      const run = await Run.load(tx, t.request_id);
      return openShown(run, run.step(t.step_id), b, (field) => tr('«{field}» открыто клиентом в кабинете: товар получен', { field }));
    });
  });

  // ——— Записи на время ———

  app.get('/portal/bookings', own, async (req): Promise<(PortalBooking & { requestId: string })[]> => {
    const c = clientOf(req);
    const list = await requestsOf(sql, c, { limit: 200 });
    return Promise.all((await bookingsOf(sql, list.map((r) => r.id))).slice(0, 20).map(async (b) => ({ ...(await viewBooking(sql, c, list.find((r) => r.id === b.request_id)!, b)), requestId: b.request_id })));
  });
  app.post('/portal/bookings/:id/cancel', own, async (req) => {
    const c = clientOf(req);
    const { id } = read(one, req.params);
    const [seen] = await sql<Booking[]>`select ${sql(COLS)} from slot_bookings where id = ${id} and request_id is not null`;
    if (!seen) throw missing('Такой записи нет');
    const { r } = await openRequest(sql, c, seen.request_id);
    await atomic(sql, async (tx) => {
      const run = await Run.load(tx, r.id);
      const [b] = await tx<Booking[]>`select ${tx(COLS)} from slot_bookings where id = ${id} for update`;
      if (!b) throw conflict('Эту запись уже отменили');
      if (!(await viewBooking(tx, c, r, b)).cancel) throw bad('Отменить эту запись здесь уже нельзя. Напишите или позвоните нам');
      const text = tr('Клиент отменил запись на {time}', { time: await freeBooking(tx, run, b) });
      if (run.open) await run.close('cancelled', text);
      else await run.log('cancelled', text, { userId: null });
    });
    return { ok: true };
  });
}


