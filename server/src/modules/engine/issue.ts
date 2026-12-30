// Выдача строк: кому, какие, сколько и можно ли выдать ту же строку ещё раз.
import { setTimeout as sleep } from 'node:timers/promises';
import { isCovered, isEmpty, isSecretRef, kindOf, toHuman, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { baseGrant, leads } from '@crm/shared/rights';
import { recall, tr } from '@crm/shared/i18n';
import type { IssueStep } from '@crm/shared/process';
import { locate, startBaseId } from '@crm/shared/tree';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { orderSql, whereSql } from '../../core/filter-sql.ts';
import { loadBase, loadFields, loadLabels, loadRow, updateRow } from '../../core/rows.ts';
import type { SessionUser } from '../../core/access.ts';
import { afresh, type Db, type Fragment } from '../../db.ts';
import { seenField } from '@crm/shared/sight';
import { attachFiles, checkRefs, openGathered } from '../bases/common.ts';
import type { Hidden } from '../guard/views.ts';
import { waitShift } from '../shifts/wait.ts';
import { loadDef } from './defs.ts';
import type { Run, Token } from './run.ts';
import { seenData } from './sight.ts';
import { instant, loadWorkdays, momentText, nextDate, zoned } from './time.ts';
import { keepPhrase } from '../../core/lang.ts';
import { toText } from '../bases/convert.ts';


/** Заявки, которые ждут строк этой базы, проверят её заново в ближайшую секунду. */
export const wakeBase = (db: Db, baseId: string) =>
  db`update timers set fire_at = now() where kind = 'rows' and done_at is null and payload ->> 'baseId' = ${baseId} and fire_at > now()`;

/** Закрывает активные выдачи и сообщает тем, кто ждёт возвращённых строк. Возвращает, сколько закрыто. */
export async function closeIssued(db: Db, status: 'done' | 'returned', where: Fragment): Promise<number> {
  const list = await db<{ base_id: string }[]>`update issued_rows set status = ${status}, closed_at = now() where status = 'active' and (${where}) returning base_id`;
  if (status === 'returned') for (const id of new Set(list.map((r) => r.base_id))) await wakeBase(db, id);
  return list.length;
}

/**
 * Ключ, в пределах которого строка не повторяется. Он общий для всех процессов: если строку выдали в сервис,
 * туда она не попадёт и из другого процесса. Поэтому в ключ идёт само значение, а не место, откуда его взяли.
 */
function scopeKey(run: Run, step: IssueStep, user: { id: string; teamId: string | null }, rowFields: FieldDef[]): string {
  if (step.repeat === 'once') return 'once';
  if (step.repeat === 'free') return 'free';
  const parts = step.scope.map((ref) => {
    if (ref === 'user') return `user=${user.id}`;
    if (ref === 'process') return `process=${run.processId}`;
    if (ref === 'team') {
      const teamId = user.teamId ?? run.teamId;
      if (!teamId) throw bad('Строки не повторяются в пределах команды, но у получателя нет команды');
      return `team=${teamId}`;
    }
    const t = run.values.look(ref);
    if (isEmpty(t.value)) throw bad(tr('Не заполнено «{name}», а по нему проверяется, выдавали ли строку раньше', { name: t.field?.name ?? ref }));
    // Уникальное поле строки запуска означает саму строку: так ключ совпадёт со ссылкой на неё из другого процесса.
    const own = ref.startsWith('row.') && ref.split('.').length === 2 ? ref.slice(4) : null;
    if (run.rowId && own && (own === '@no' || rowFields.find((f) => f.id === own)?.unique)) return `ref=${run.rowId}`;
    const type = t.field?.type;
    if (type === 'link' || type === 'user' || type === 'team' || t.field?.pick) return `ref=${[t.value].flat().map(String).sort().join(',')}`;
    // Ключ нигде не показывают. Точки вместо части телефона сделали бы одинаковыми разных людей.
    const text = isSecretRef(t.value) ? t.value.secret : JSON.stringify(toHuman(t.field && { ...t.field, mask: undefined }, t.value, t.data)).trim().toLowerCase();
    return `${t.field?.name.trim().toLowerCase() ?? ''}=${text}`;
  });
  return parts.sort().join('|');
}

/** Строка свободна: в том же ключе её не выдавали и ни у кого на руках её нет. Условия отдельные, а не через «или»: иначе база проверяет строки по одной. */
function free(db: Db, rowId: Fragment, step: IssueStep, key: string): Fragment {
  const days = step.cooldownDays;
  const done = step.repeat === 'free' ? db`false` : days ? db`i.status = 'done' and i.issued_at > now() - make_interval(days => ${days})` : db`i.status = 'done'`;
  return db`not exists (select 1 from issued_rows i where i.row_id = ${rowId} and i.scope_key = ${key} and (i.status = 'active' or ${done}))
    ${step.exclusive ? db`and not exists (select 1 from issued_rows i where i.row_id = ${rowId} and i.status = 'active')` : db``}` as unknown as Fragment;
}
/** Строка сейчас занята: выдана в том же ключе или у кого-то на руках. */
export const taken = (db: Db, rowId: Fragment, step: IssueStep, key: string): Fragment => db`not (${free(db, rowId, step, key)})` as unknown as Fragment;

function orderOf(db: Db, step: IssueStep, fields: FieldDef[]): Fragment {
  if (step.order === 'random') return db`random()` as unknown as Fragment;
  if (step.order === 'old') return db`r.created_at, r.id` as unknown as Fragment;
  if (step.order === 'new') return db`r.created_at desc, r.id desc` as unknown as Fragment;
  const f = fields.find((x) => x.id === step.order);
  if (!f) throw bad('Поля, по которому строки выдаются по порядку, больше нет');
  // Варианты списка идут так, как стоят в настройках поля: «Высокое» раньше «Низкого».
  if (f.type === 'list') return db`array_position(${(f.options ?? []).map((o) => o.id)}::text[], r.data ->> ${f.id}) ${step.orderDesc ? db`desc` : db`asc`} nulls last, r.created_at, r.id` as unknown as Fragment;
  return orderSql(db, fields, [{ field: f.id, desc: step.orderDesc }]);
}

interface Candidate {
  id: string;
  left: number;
}
/** Самый свободный из подходящих: сначала у кого не исчерпан дневной лимит, потом у кого меньше работы на руках. */
async function pickPerson(run: Run, step: IssueStep, ids: string[]): Promise<Candidate> {
  const { db } = run;
  // Выбор и подсчёт лимита идут по очереди, иначе одновременные заявки увидят одних и тех же свободных людей.
  const turn = `issue:${run.processId}:${step.id}:`;
  if (ids.length > 1) await db`select pg_advisory_xact_lock(hashtextextended(${turn}, 0))`;
  // Лимит у человека один, даже если в другой заявке этот шаг уже закреплён за ним и выбирать там не из кого.
  if (step.perDay) await db`select pg_advisory_xact_lock(hashtextextended(${turn} || id, 0)) from unnest(${ids}::text[]) x(id)`;
  const dayStart = instant(zoned(new Date(), run.workdays.timezone).date, '00:00', run.workdays.timezone);
  // Обмен строк в той же заявке дневной предел не тратит: иначе прежние забрали бы, а новых не дали.
  const swapped = step.renew ? db`and not (i.request_id = ${run.id} and i.status = 'returned')` : db``;
  const list = await db<{ id: string; today: number }[]>`
    select u.id, (select count(*) from issued_rows i where i.user_id = u.id and i.process_id = ${run.processId} and i.step_id = ${step.id} and i.issued_at >= ${dayStart} ${swapped}) as today
    from unnest(${ids}::uuid[]) u(id)
    order by (select count(*) from issued_rows i where i.user_id = u.id and i.status = 'active') + (select count(*) from tasks t where t.assignee_id = u.id and t.status = 'open'),
      (select max(i.issued_at) from issued_rows i where i.user_id = u.id) nulls first, random()`;
  const all = list.map((x) => ({ id: x.id, left: step.perDay ? Math.max(0, step.perDay - x.today) : Infinity }));
  return all.find((x) => x.left > 0) ?? all[0];
}

/** Сколько первых строк очереди смотреть сначала и сколько из них брать на примету: соседи в этот миг берут те же. */
const HEAD = 2000;
const CANDIDATES = 300;
/** Забирает строки под замок. Один и тот же вопрос задаётся дважды: до замка и после него, потому что первый ответ видит прошлое. skip: этих строк не брать. */
async function grab(run: Run, step: IssueStep, fields: FieldDef[], key: string, need: number, skip: string[] = []): Promise<string[]> {
  const { db } = run;
  const got: string[] = [];
  const tried: string[] = [...skip];
  const fits = db`r.base_id = ${step.baseId} and r.deleted_at is null and ${whereSql(db, fields, run.values.bind(step.filter, fields))}`;
  const open = db`${fits} and ${free(db, db`r.id` as unknown as Fragment, step, key)}`;
  const take = async (from: Fragment | typeof open): Promise<boolean> => {
    const found = await afresh(db<{ id: string }[]>`select r.id from rows r where ${from} and r.id <> all(${tried}::uuid[]) order by ${orderOf(db, step, fields)} limit ${need - got.length} for update of r skip locked`);
    if (!found.length) return false;
    const ids = found.map((r) => r.id);
    tried.push(...ids);
    const good = await db<{ id: string }[]>`select x.id from unnest(${ids}::uuid[]) with ordinality x(id, i) where ${free(db, db`x.id` as unknown as Fragment, step, key)} order by x.i`;
    got.push(...good.map((r) => r.id));
    return true;
  };
  // Когда строки идут по порядку поступления, обычно хватает начала очереди. Перебирать все подходящие в большой базе в десятки раз дольше.
  if (step.order === 'new' || step.order === 'old') {
    const to = step.order === 'new' ? db`desc` : db`asc`;
    const near = await afresh(db<{ id: string }[]>`select r.id from (select * from rows where base_id = ${step.baseId} and deleted_at is null order by created_at ${to}, id ${to} limit ${HEAD}) r where ${open} order by ${orderOf(db, step, fields)} limit ${CANDIDATES}`);
    if (near.length) while (got.length < need && (await take(db`r.id = any(${near.map((r) => r.id)}::uuid[]) and ${fits}`)));
  }
  // Под условие на поле база ждёт единицы строк, а подходят тысячи. Без этой настройки она спрашивала бы, занята ли каждая, вместо того чтобы один раз собрать все занятые.
  const planner = (nestloop: 'on' | 'off') => db`select set_config('enable_nestloop', ${nestloop}, true)`;
  if (got.length < need) await planner('off');
  for (let waits = 0; got.length < need; ) {
    if (await take(open)) continue;
    // Подходящие строки ещё есть, но их держит чужая транзакция. Она короткая: либо заберёт их, либо отпустит.
    const [locked] = await afresh(db`select 1 from rows r where ${open} and r.id <> all(${tried}::uuid[]) limit 1`);
    if (!locked || ++waits > 40) break;
    await sleep(15 + Math.random() * 25);
  }
  await planner('on');
  return got;
}

/** Заявка вернулась на шаг, который выдаёт заново. Обработанное и то, чей секрет клиент уже получил, остаётся: второй раз этого никому не отдать. Возвращает прежних получателей. */
async function takeBack(run: Run, step: IssueStep): Promise<string[]> {
  const { db } = run;
  const mine = db`i.request_id = ${run.id} and i.step_id = ${step.id} and i.status = 'active'`;
  const list = await db<{ id: number; user_id: string | null; spent: boolean }[]>`select i.id, i.user_id, exists (select 1 from secret_handouts h join rows r on r.id = i.row_id
    where h.request_id = i.request_id and jsonb_path_exists(r.data, '$.*.secret ? (@ == $s)', jsonb_build_object('s', h.sealed_id))) as spent from issued_rows i where ${mine} order by i.id for update of i`;
  const back = list.filter((i) => !i.spent);
  if (!back.length) return [];
  await closeIssued(db, 'returned', db`id = any(${back.map((i) => i.id)}::bigint[])` as unknown as Fragment);
  await run.log('return', tr('Заявка вернулась на выдачу, прежние строки вернулись в базу: {n} {n|строка|строки|строк}', { n: back.length }), { stepId: step.id, userId: null });
  return [...new Set(back.flatMap((i) => i.user_id ?? []))];
}

export async function issue(run: Run, token: Token, step: IssueStep): Promise<void> {
  if (!step.baseId) throw bad('Не выбрана база, из которой выдаются строки');
  const base = await loadBase(run.db, step.baseId);
  const crew = await run.crew(step.who);
  if (crew.kind === 'external') throw bad('Строки можно выдать только сотруднику');
  if (crew.shift === 'wait') return waitShift(run, token, step.id, tr('Выдать строки базы «{name}»', { name: base.name }), crew);
  if (!crew.ids.length) throw bad('Некому выдать строки');
  const people = await run.people();
  // Первый приход заявки забирать нечего. У строк прохода приход всегда первый, а чужие строки того же шага у них общие.
  const again = !!step.renew && token.visit > 1;
  // Пока заявка ждёт строк, руководитель мог добавить их сам: забирать это назад при каждой новой попытке нельзя.
  const holders = again && !token.told ? await takeBack(run, step) : [];
  const person = await pickPerson(run, step, crew.ids);
  run.touch(holders);
  await run.tell(holders.filter((id) => id !== person.id), tr('{request} вернулась на выдачу, поэтому ваши строки вернулись в базу', { request: run.called }), undefined, 'rows');
  const user = { id: person.id, teamId: people.list.get(person.id)?.teamId ?? null };
  run.me = user;

  const need = Math.max(1, Math.min(step.perTake || 1, person.left));
  const startBase = startBaseId(run.def);
  const rowFields = startBase ? await run.values.baseFields(startBase) : [];
  const key = scopeKey(run, step, user, rowFields);
  // Строки, которые в этой заявке уже побывали, идут последними: возвращают чаще всего как раз из-за них.
  const been = again ? await run.db<{ id: string; kept: boolean }[]>`select row_id as id, bool_or(status <> 'returned') as kept from issued_rows where request_id = ${run.id} and step_id = ${step.id} group by row_id` : [];
  const ids = person.left > 0 ? await grab(run, step, base.fields, key, need, been.map((r) => r.id)) : [];
  if (been.length && person.left > 0 && ids.length < need) ids.push(...(await grab(run, step, base.fields, key, need - ids.length, [...ids, ...been.filter((r) => r.kept).map((r) => r.id)])));
  const name = people.name(person.id);
  const lacking = person.left <= 0 ? tr('{name}: дневной лимит исчерпан', { name: name ?? '' }) : ids.length < need ? tr('в базе «{name}» подходит {n} из {need}', { name: base.name, n: ids.length, need }) : null;

  if (lacking && step.short === 'wait') {
    if (!token.told) {
      token.told = true;
      await run.log('wait', tr('Строк не хватает: {lacking}. Заявка ждёт', { lacking }), { stepId: step.id });
      await run.tell([people.chief(run.teamId)], tr('{request} ждёт строк: {lacking}', { request: run.called, lacking }), undefined, 'stuck');
    }
    token.wait = 'rows';
    const at = person.left > 0 ? new Date(Date.now() + 60_000) : instant(nextDate(zoned(new Date(), run.workdays.timezone).date), '00:00', run.workdays.timezone);
    return run.timer(token, 'rows', at, { baseId: base.id });
  }

  if (ids.length) {
    const returnAt = step.returnHours ? new Date(Date.now() + step.returnHours * 3_600_000) : null;
    await run.db`insert into issued_rows (row_id, base_id, process_id, request_id, step_id, user_id, team_id, scope_key, return_at)
      select x.id, ${base.id}, ${run.processId}, ${run.id}, ${step.id}, ${user.id}, ${user.teamId ?? run.teamId}, ${key}, ${returnAt} from unnest(${ids}::uuid[]) x(id)`;
    await audit(run.db, { userId: user.id, action: 'issue', entity: 'base', entityId: base.id, title: base.name, data: { requestId: run.id, rowIds: ids } });
    await run.tell([user.id], tr('Вам {n|выдана|выданы|выдано} {n} {n|строка|строки|строк} базы «{base}». {request}', { n: ids.length, base: base.name, request: run.called }), undefined, 'rows');
  }
  await run.log('issue', ids.length ? tr('{name}: {n|выдана|выданы|выдано} {n} {n|строка|строки|строк} базы «{base}»', { name: name ?? '', n: ids.length, base: base.name }) : tr('Строки базы «{name}» не выданы', { name: base.name }), { stepId: step.id, userId: user.id, data: { rowIds: ids } });
  if (crew.why) await run.log('substitute', tr('Строки получает {name}: {why}', { name: name ?? '', why: crew.why }), { stepId: step.id });
  if (lacking) {
    await run.log('note', tr('Строк не хватило: {lacking}', { lacking }), { stepId: step.id });
    await run.tell([people.chief(run.teamId)], tr('{request}: строк не хватило, {lacking}', { request: run.called, lacking }), undefined, 'stuck');
  }
  if (crew.roleId) run.state.workers[crew.roleId] = user.id;
  run.touch([user.id]);
  run.steps[step.id] = { userId: user.id, at: new Date().toISOString(), count: ids.length, rowIds: ids, ...(ids.length ? { rowId: ids[0] } : {}), ...(lacking ? { lack: recall(lacking) as unknown as string } : {}) };
  await run.leave(token);
}

/** Передаёт строки вместе с задачей другому сотруднику. */
export async function handOver(run: Run, from: string[], to: { id: string; teamId: string | null }): Promise<void> {
  const list = await run.db<{ id: number; row_id: string; scope_key: string; user_id: string }[]>`
    select id, row_id, scope_key, user_id from issued_rows where request_id = ${run.id} and status = 'active' and user_id = any(${from}::uuid[]) and user_id <> ${to.id} for update`;
  for (const r of list) {
    const key = r.scope_key.replace(`user=${r.user_id}`, `user=${to.id}`);
    const [seen] = key === r.scope_key ? [] : await run.db`select 1 from issued_rows where row_id = ${r.row_id} and scope_key = ${key} and status in ('active', 'done')`;
    // Новый исполнитель уже работал с этой строкой: по правилу шага второй раз он её не получает.
    if (seen) await closeIssued(run.db, 'returned', run.db`id = ${r.id}`);
    else await run.db`update issued_rows set user_id = ${to.id}, team_id = ${to.teamId}, scope_key = ${key} where id = ${r.id}`;
  }
  if (list.length) await run.log('handover', tr('Выданные строки перешли вместе с задачей: {n} {n|строка|строки|строк}', { n: list.length }));
}

// ——— Что получатель видит в строке ———

/** Каким шагом выдана строка. */
export interface GivenBy {
  process_id: string;
  step_id: string;
  process_version: number;
}
const stepOf = async (db: Db, i: GivenBy): Promise<IssueStep | undefined> => {
  const step = locate((await loadDef(db, i.process_id, i.process_version)).steps, i.step_id)?.step;
  return step?.kind === 'issue' ? step : undefined;
};
/** Поля выданной строки глазами получателя: сводные из закрытых ему баз убраны, остальное как решил автор шага. */
export async function issuedFields(db: Db, user: SessionUser, fields: FieldDef[], i: GivenBy): Promise<FieldDef[]> {
  const step = await stepOf(db, i);
  const open = openGathered(user, fields);
  if (!step?.see?.length) return open;
  return open.flatMap((f) => {
    const show = step.see!.find((x) => x.field === f.id)?.show;
    if (!show) return [f];
    // Поле, которое получатель заполняет, он видит в любом случае, хотя бы как «Заполнено».
    const least = show === 'none' && step.editable.includes(f.id) ? 'filled' : show;
    return seenField({ ...f, see: { who: [], rest: least } } as FieldDef, least, least === 'dots') ?? [];
  });
}
/** Значения строки под эти поля. Секрет, который получателю показывают сразу, открывается здесь, с записью в журнал. */
export async function issuedData(db: Db, user: SessionUser, seen: FieldDef[], i: { row_id: string; request_id: string; data: RowData }): Promise<RowData> {
  return seenData(db, user.id, seen, i.data, i.request_id);
}

// ——— Работа получателя со строкой ———

export async function openIssued(db: Db, user: SessionUser, id: number, manage: boolean) {
  const [i] = await db`select i.*, r.version as process_version, r.team_id as request_team, r.depth, r.status as request_status, r.no, r.title, t.lead_id
    from issued_rows i join requests r on r.id = i.request_id left join teams t on t.id = r.team_id where i.id = ${id} for update of i`;
  if (!i) throw missing('Такой выдачи нет');
  const boss = manage && (user.access.roles.some((r) => r.admin) || i.lead_id === user.id || leads(user.access, i.request_team));
  if (i.user_id !== user.id && !boss) throw missing('Такой выдачи нет');
  if (i.status !== 'active') throw conflict(i.status === 'done' ? 'Эта строка уже отмечена готовой' : 'Эта строка уже вернулась в базу');
  return i;
}

export async function editIssued(db: Db, user: SessionUser, id: number, data: RowData): Promise<Record<string, Json>> {
  const i = await openIssued(db, user, id, false);
  const step = locate((await loadDef(db, i.process_id, i.process_version)).steps, i.step_id)?.step;
  const editable = step?.kind === 'issue' ? step.editable : [];
  const wrong = Object.keys(data).filter((x) => !editable.includes(x));
  if (wrong.length) throw forbidden('Это поле выданной строки менять нельзя');
  const before = await loadRow(db, i.row_id);
  const fields = await loadFields(db, before.baseId);
  await checkRefs(db, user, fields, data, before.data);
  await attachFiles(db, fields, data);
  const row = await updateRow(db, i.row_id, data, { userId: user.id, requestId: i.request_id, depth: i.depth + 1 });
  await emit(db, 'push', { userIds: [user.id], topic: 'tasks' });
  return issuedData(db, user, await issuedFields(db, user, fields, i as never), { row_id: i.row_id, request_id: i.request_id, data: row.data });
}
/** Скрытое значение выданной строки. Право открыть его дала сама выдача, поэтому права на базу здесь не нужны, а предел роли действует. */
export async function hiddenOfIssued(db: Db, user: SessionUser, id: number, fieldId: string): Promise<Hidden> {
  const [i] = await db`select i.row_id, i.request_id, i.status, i.process_id, i.step_id, r.version as process_version from issued_rows i join requests r on r.id = i.request_id where i.id = ${id} and i.user_id = ${user.id}`;
  if (!i) throw missing('Такой выдачи нет');
  if (i.status !== 'active') throw conflict(i.status === 'done' ? 'Эта строка уже отмечена готовой' : 'Эта строка уже вернулась в базу');
  const row = await loadRow(db, i.row_id);
  const base = await loadBase(db, row.baseId);
  const field = base.fields.find((f) => f.id === fieldId);
  const seen = (await issuedFields(db, user, base.fields, i as never)).find((f) => f.id === fieldId);
  if (!field || !seen || !isCovered(seen)) throw missing('Такого скрытого поля нет');
  if (seen.locked) throw forbidden('Автор процесса закрыл это поле: открыть его из выданной строки нельзя');
  const about = { title: tr('{name}, № {no}', { name: base.name, no: row.no }), base: { place: base, grant: baseGrant(user.access, base.id) }, rowId: row.id, requestId: i.request_id as string };
  const value = row.data[field.id];
  // Число, дату и вариант списка автор закрыл сам: в базе они открыты, поэтому показываются словами.
  return { field, value: seen.shut && !isEmpty(value) ? await shownText(db, field, value, row.data) : value, ...(field.type === 'file' && seen.shut ? { files: value as string[] } : {}), ...about };
}
async function shownText(db: Db, field: FieldDef, value: Json, data: RowData): Promise<string> {
  if (kindOf(field) === 'datetime') return momentText(new Date(String(value)), (await loadWorkdays(db)).timezone);
  const labels = await loadLabels(db, [field], [{ [field.id]: value }]);
  const ids = kindOf(field) === 'user' || kindOf(field) === 'team' ? [String(value)] : [];
  const people = new Map(ids.length ? (await db<{ id: string; name: string }[]>`select id, name from users where id = any(${ids}::uuid[]) union all select id, name from teams where id = any(${ids}::uuid[])`).map((x) => [x.id, x.name]) : []);
  return toText(field, value, (id) => labels[id] ?? people.get(id), data);
}

export async function finishIssued(db: Db, user: SessionUser, id: number, status: 'done' | 'returned'): Promise<void> {
  const i = await openIssued(db, user, id, status === 'returned');
  await closeIssued(db, status, db`id = ${id}` as unknown as Fragment);
  const [row] = await db<{ no: number }[]>`select no from rows where id = ${i.row_id}`;
  const text = status === 'done' ? tr('Строка № {no} обработана', { no: row.no }) : tr('Строка № {no} возвращена в базу', { no: row.no });
  await db`insert into request_log (request_id, step_id, user_id, kind, text, phrase) values (${i.request_id}, ${i.step_id}, ${user.id}, ${status === 'done' ? 'row_done' : 'return'}, ${text}, ${keepPhrase(db, text)})`;
  await emit(db, 'push', { userIds: [...new Set([i.user_id, user.id])], topic: 'tasks' });
  await emit(db, 'push', { userIds: 'all', topic: `request:${i.request_id}` });
}
