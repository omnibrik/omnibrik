// Запуск заявок: кнопкой, по изменению строки, по расписанию, по ссылке, другим сервисом и другим процессом.
import { isEmpty, type RowData } from '@crm/shared/fields';
import { unconfirmed } from '@crm/shared/ai';
import { tr } from '@crm/shared/i18n';
import type { ProcessDef } from '@crm/shared/process';
import { allSteps } from '@crm/shared/tree';
import { getAction } from '../../core/actions.ts';
import { bad } from '../../core/errors.ts';
import { emit, notify, on } from '../../core/events.ts';
import { loadFields, toRow, type RowEvent } from '../../core/rows.ts';
import { moveStays } from '../../core/stays.ts';
import { recountDue } from '../shifts/due.ts';
import { newToken } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { loadDef, published, type Published } from './defs.ts';
import { wakeBase } from './issue.ts';
import { editorsOf } from './people.ts';
import { isBroken, newState, Run, savepoint } from './run.ts';
import { bookForm, innerForm, readForm, type Doer } from './tasks.ts';
import { afterRun, loadWorkdays, nextRun } from './time.ts';
import { rowTyped, Values } from './values.ts';

export interface StartOptions {
  data: RowData;
  /** Требовать обязательные поля. Автоматическому запуску заполнить их некому. */
  strict: boolean;
  /** Кто прислал значения. Без него значения собрал сам движок и проверять подмену не нужно. */
  doer?: Doer;
  /** Значения, которые ставит сам сервер поверх присланных: например, какой клиент запустил заявку из кабинета. */
  own?: RowData;
  starterId: string | null;
  teamId: string | null;
  actorId?: string | null;
  rowId?: string | null;
  depth?: number;
  /** row: строка прохода «Для каждой строки», которая ждёт эту заявку. */
  parent?: { id: string; step: string; wait: boolean; row?: number };
  /** Переписка с клиентом, к которой относится заявка. */
  dialogId?: string | null;
  /** Сообщение клиента для ссылок client.*. */
  client?: RowData;
  /** Начать отдельной транзакцией: чтобы не держать под замком и основную, и дочернюю заявку. */
  later?: boolean;
  /** Заявку начинает ответ ИИ, который сотрудник ещё не подтвердил. */
  ai?: boolean;
  /** Одна из многих заявок, начатых разом: в канал «по одному» её сообщения не уйдут. */
  many?: boolean;
  how?: string;
  /** Что ещё записать в историю сразу после начала: например, какое значение не удалось взять из сообщения сервиса. */
  notes?: string[];
}

export async function startRequest(db: Db, p: Published, o: StartOptions): Promise<Run> {
  if (p.def.teams && !(o.teamId && p.def.teams.includes(o.teamId))) throw bad('Этот процесс доступен другим командам');
  // Иначе заявка прошла бы все согласования и остановилась в самом конце.
  for (const s of allSteps(p.def.steps)) { const wants = s.kind === 'action' ? getAction(s.action)?.wants : undefined; if (wants) throw bad(wants); }
  const { form, title } = p.def;
  // Счётчик номеров назад не отматывается. Номер выдаётся, когда форма принята: иначе каждое «Заполните поле» оставляло бы в номерах дыру. Нужен самой форме: выдаётся сразу.
  const early = /\breq\.no\b/.test(JSON.stringify(form));
  const row = {
    process_id: p.id, version: p.version, title: p.name, starter_id: o.starterId, team_id: o.teamId, row_id: o.rowId ?? null,
    parent_id: o.parent?.id ?? null, parent_step: o.parent?.step ?? null, parent_item: o.parent?.row ?? null, depth: o.depth ?? 0, state: db.json({ ...newState(), ...(o.ai ? { ai: ['start'] } : {}), ...(o.many ? { many: true } : {}) } as never), dialog_id: o.dialogId ?? null, steps: db.json((o.client ? { '@client': o.client } : {}) as never),
  };
  // До номера заявку отличает номер транзакции со знаком минус: снаружи его никто не увидит.
  const [{ id }] = early
    ? await db<{ id: string }[]>`insert into requests ${db(row)} returning id`
    : await db<{ id: string }[]>`insert into requests (${db(Object.keys(row))}, no) overriding system value select ${db(row)}, -(pg_current_xact_id()::text::bigint) returning id`;
  const run = await Run.load(db, id, o.actorId ?? null);
  await run.values.prepare(form, title);
  if (o.doer) run.setData({ ...(await bookForm(run, form, o.data, {}, await readForm(db, run.values, form, o.data, {}, o.doer, o.strict), o.doer)), ...o.own });
  else run.setData(await innerForm(run.values, form, o.data, o.strict));
  if (!early) [{ no: run.no }] = await db<{ no: number }[]>`update requests set no = default where id = ${id} returning no`;
  await run.values.prepare(title);
  run.title = ((await run.values.fill(title)) || p.name).slice(0, 300);
  await run.log('start', o.how ?? (o.parent ? tr('Заявка создана другой заявкой') : tr('Заявка создана')));
  for (const text of o.notes ?? []) await run.log('note', text);
  run.begin();
  if (o.later) {
    await run.save();
    await emit(db, 'engine_run', { requestId: id });
  } else await run.go();
  return run;
}

/** Автоматический запуск. Сбой одного процесса не мешает остальным, о нём узнают редакторы. */
export async function startAuto(db: Db, p: Published, o: Omit<StartOptions, 'data' | 'strict'>): Promise<Run | null> {
  try {
    return await savepoint(db, (sp) => startRequest(sp, p, { ...o, data: {}, strict: false }));
  } catch (e) {
    if (isBroken(e)) throw e;
    console.error(tr('Запуск процесса {id}:', { id: p.id }), e);
    await notify(db, await editorsOf(db, p), tr('Процесс «{name}» не запустился: {message}', { name: p.name, message: (e as Error).message }), `/processes/${p.id}`, 'error');
    return null;
  }
}

// ——— По изменению строки ———

/** Дату поменяли, а потом вернули прежнюю: это снова впереди или снова настало, и процесс по ней начнётся ещё раз. Поэтому отметка о прежней дате снимается вместе с ней. */
async function forgetDates(tx: Db, e: RowEvent): Promise<void> {
  for (const [field, was] of Object.entries(e.before ?? {})) {
    if (typeof was !== 'string' || was === e.after?.[field] || !/^\d{4}-\d\d-\d\d/.test(was)) continue;
    await tx`delete from date_runs d using processes p, process_versions v where d.row_id = ${e.rowId} and p.id = d.process_id and v.process_id = p.id and v.version = p.published
      and v.def -> 'start' ->> 'kind' = 'date' and v.def -> 'start' ->> 'field' = ${field} and (d.moment = ${was} or d.moment like ${`${was}@%`})`;
  }
}

on('row', async (tx, e: RowEvent) => {
  await wakeBase(tx, e.baseId);
  for (const t of await tx<{ id: number }[]>`select id from timers where kind = 'change' and done_at is null and payload ->> 'rowId' = ${e.rowId}`) {
    await emit(tx, 'engine_change', { timerId: t.id, after: e.after });
  }
  if (e.event === 'delete' || !e.after) return;
  await forgetDates(tx, e);
  const list = await tx<{ id: string }[]>`select p.id from processes p join process_versions v on v.process_id = p.id and v.version = p.published
    where p.archived_at is null and not p.is_block and v.def -> 'start' ->> 'kind' = 'row' and v.def -> 'start' ->> 'baseId' = ${e.baseId} order by p.created_at`;
  if (!list.length) return;
  const [raw] = await tx`select * from rows where id = ${e.rowId}`;
  if (!raw) return;
  const row = toRow(raw);
  const fields = await loadFields(tx, e.baseId);
  const [user] = e.userId ? await tx<{ team_id: string | null }[]>`select team_id from users where id = ${e.userId}` : [];
  const workdays = await loadWorkdays(tx);
  for (const { id } of list) {
    const p = await published(tx, id, true);
    if (p?.def.start.kind !== 'row') continue;
    const { start } = p.def;
    const teamId = row.teamId ?? user?.team_id ?? null;
    if (p.def.teams && !(teamId && p.def.teams.includes(teamId))) continue;
    if (start.on === 'create' && e.event !== 'create') continue;
    const values = new Values({ db: tx, def: p.def, no: null, starterId: e.userId, teamId, createdAt: new Date(), rowId: e.rowId, data: {}, steps: {}, me: { id: e.userId, teamId: user?.team_id ?? null }, workdays });
    await values.prepare(start.filter);
    const fits = (data: RowData) => values.test(start.filter, (f) => rowTyped(fields, { ...row, data }, f));
    // Условие должно стать верным именно сейчас: повторная правка подходящей строки вторую заявку не запускает.
    if (!fits(e.after) || (start.on === 'change' && e.before && fits(e.before))) continue;
    await startAuto(tx, p, { starterId: e.userId, teamId, rowId: e.rowId, depth: e.depth, ai: e.ai, how: tr('Заявка создана по строке № {no}', { no: row.no }) });
  }
});


// ——— Вложенные процессы ———

on('engine_run', async (tx, e: { requestId: string }) => {
  const run = await Run.load(tx, e.requestId);
  if (run.open) await run.go();
});
on('engine_child', async (tx, e: { childId: string; parentId: string }) => {
  const [child] = await tx`select no, title, status, result, result_phrase, data, parent_item, process_id, version, state from requests where id = ${e.childId}`;
  const from: string[] = child.state.ai ?? [];
  const unsure = unconfirmed(await loadDef(tx, child.process_id, child.version), from.includes('start'), (s) => from.includes(s.id)).has('finish');
  const run = await Run.resume(tx, { request_id: e.parentId, item_id: child.parent_item });
  const token = run?.state.tokens.find((t) => t.wait === 'child' && t.child === e.childId);
  if (!run?.open || !token) return;
  run.steps[token.step] = { ...child.data, requestId: e.childId, status: child.status };
  // Ответ ИИ, который никто не подтвердил там, остаётся неподтверждённым и здесь.
  if (unsure) run.state.ai = [...new Set([...(run.state.ai ?? []), token.step])];
  await run.log('subprocess', tr('Заявка № {no} «{title}» закончена: {result}', { no: child.no, title: child.title, result: child.result_phrase ?? child.result ?? '' }), { stepId: token.step });
  delete token.child;
  // Другая заявка шла долго: это работа, а не бег по кругу. Так же с таймером.
  if (Date.now() - Date.parse(token.since) > 30_000) run.state.autos = 0;
  await run.leave(token);
  await run.go();
});

// ——— Публикация, расписания и ссылки ———

async function planNext(db: Db, processId: string, def: ProcessDef, after = new Date()): Promise<void> {
  if (def.start.kind !== 'schedule') return;
  const at = nextRun(def.start, after, await loadWorkdays(db));
  await db`insert into timers (process_id, kind, fire_at) values (${processId}, 'schedule', ${at}) on conflict (process_id) where done_at is null and kind = 'schedule' do update set fire_at = excluded.fire_at`;
}
const stopSchedule = (db: Db, processId: string) => db`update timers set done_at = now() where process_id = ${processId} and kind = 'schedule' and done_at is null`;

on('process_published', async (tx, e: { processId: string }) => {
  const p = await published(tx, e.processId);
  await stopSchedule(tx, e.processId);
  if (!p) return;
  await planNext(tx, p.id, p.def);
  // Прошедшие даты новый процесс не поднимает. Повторная публикация продолжает с того места, где проверка остановилась.
  if (p.def.start.kind === 'date') await tx`insert into date_checks (process_id) values (${p.id}) on conflict do nothing`;
  else await tx`delete from date_checks where process_id = ${p.id}`;
  const open = p.def.start.kind === 'link' || p.def.start.kind === 'webhook';
  if (open) await tx`insert into process_links (process_id, token) values (${p.id}, ${newToken()}) on conflict (process_id) do update set active = true`;
  else await tx`update process_links set active = false where process_id = ${p.id}`;
});
on('process_archived', async (tx, e: { processId: string }) => {
  await stopSchedule(tx, e.processId);
  await tx`delete from date_checks where process_id = ${e.processId}`;
  await tx`update process_links set active = false where process_id = ${e.processId}`;
});

/** Поменяли часовой пояс, рабочие дни или праздники. То, чему уже пора, запустится как было. */
on('workdays_changed', async (tx) => {
  const list = await tx<{ process_id: string }[]>`select process_id from timers where kind = 'schedule' and done_at is null and fire_at > now() order by process_id for update`;
  for (const t of list) {
    const p = await published(tx, t.process_id);
    if (p) await planNext(tx, p.id, p.def);
  }
  // Смена с 9 до 18 в новом поясе это другие часы, поэтому сроки по часам смены считаются заново. И день брони начинается в другой момент.
  const w = await loadWorkdays(tx);
  await recountDue(tx, w);
  await moveStays(tx, w);
});

/** Расписания процессов, опубликованных в обход события: например, готовых процессов новой системы. */
export async function planMissing(db: Db): Promise<void> {
  const list = await db<{ id: string }[]>`select p.id from processes p join process_versions v on v.process_id = p.id and v.version = p.published
    where p.archived_at is null and v.def -> 'start' ->> 'kind' = 'schedule' and not exists (select 1 from timers t where t.process_id = p.id and t.kind = 'schedule' and t.done_at is null)`;
  for (const { id } of list) {
    const p = await published(db, id);
    if (p) await planNext(db, id, p.def);
  }
}
export async function runSchedule(db: Db, timerId: number): Promise<void> {
  const [t] = await db<{ process_id: string; fire_at: Date }[]>`update timers set done_at = now() where id = ${timerId} and done_at is null and fire_at <= now() returning process_id, fire_at`;
  if (!t) return;
  const p = await published(db, t.process_id, true);
  if (p?.def.start.kind !== 'schedule') return;
  // Процесс для нескольких команд по расписанию запускается отдельно у каждой.
  for (const teamId of p.def.teams ?? [null]) await startAuto(db, p, { starterId: null, teamId, how: tr('Заявка создана по расписанию') });
  await planNext(db, p.id, p.def, afterRun(t.fire_at));
}

/** Данные от другого сервиса: ключами могут быть id полей или их названия. */
export function byName(def: ProcessDef, raw: Record<string, unknown>): RowData {
  const out: RowData = {};
  const find = (key: string) => Object.entries(raw).find(([k]) => k.trim().toLowerCase() === key.trim().toLowerCase())?.[1];
  for (const f of def.form) {
    const v = Object.hasOwn(raw, f.id) ? raw[f.id] : find(f.name);
    if (isEmpty(v as never)) continue;
    // Число в поле денег от сервиса это обычная сумма, а не минимальные единицы.
    out[f.id] = (f.type === 'money' && typeof v === 'number' ? String(v) : typeof v === 'object' && f.type !== 'multi' && f.type !== 'link' ? JSON.stringify(v) : v) as never;
  }
  return out;
}
