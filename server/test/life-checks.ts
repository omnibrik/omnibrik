// Что обязано сходиться в любой миг, когда все дела закончены. Считается заново по записям базы, а не функциями, которые проверяются.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ProcessDef, Step } from '@crm/shared/process';
import { allSteps } from '@crm/shared/tree';
import type { World } from './life-world.ts';
import { until, type Person } from './life-kit.ts';

type Row = Record<string, any>;

/** Дождаться, пока серверы доделают всё, чему уже пора: события, таймеры, запросы наружу, просроченные напоминания. */
export async function quiet(w: World, seconds = 25): Promise<void> {
  const { sql } = w.L;
  let last = '';
  let same = 0;
  let least = Infinity;
  const left = async () => {
    const [x] = await sql<Row[]>`select (select count(*) from outbox where done_at is null and run_at <= now()) as events, (select count(*) from timers where done_at is null and (fire_at <= now() or kind = 'http')) as timers,
      (select count(*) from tasks where status = 'open' and late_at is null and due_at <= now()) as late, (select count(*) from issued_rows where status = 'active' and return_at <= now()) as back, (select count(*) from each_passes where status = 'run') as passes,
      (select count(*) from tasks t join requests r on r.id = t.request_id and r.status in ('active', 'error') join users u on u.id = t.assignee_id where t.status = 'open' and u.status <> 'active') as orphans,
      (select count(*) from webhook_deliveries d join webhooks h on h.id = d.hook_id where ${w.L.outside.mood() === 'fine'} and d.state = 'waiting' and d.next_at <= now() and h.active and coalesce(h.rest_until, now()) <= now()) as hooks`;
    last = JSON.stringify(x);
    const sum = Object.values(x).reduce((n, y) => n + Number(y), 0);
    same = sum ? 0 : same + 1;
    // Пока дел становится меньше, работа идёт: ждём столько, сколько ей нужно.
    if (sum < least) [least, stop] = [sum, performance.now() + seconds * 1000];
    if (performance.now() > stop) throw new Error(`работа не заканчивается: ${last}`);
    // Дважды подряд пусто: обработчик мог только что взять последнее событие и ещё не поставить следующее.
    return same >= 3;
  };
  let stop = performance.now() + seconds * 1000;
  await until('тишина', 600, left).catch((e) => w.say(String((e as Error).message)));
}

/** Закрытый месяц не меняется: ни новых операций, ни отмен, ни других сумм. Операция могла начаться раньше закрытия, а записаться позже: это тоже ошибка. */
export async function books(w: World): Promise<void> {
  for (const m of await w.L.sql<Row[]>`select c.month::text as month, c.closed_at, coalesce((select md5(string_agg(o.id || ':' || o.date || ':' || o.amount || ':' || (o.cancelled_at is not null), ',' order by o.id)) from operations o where date_trunc('month', o.date)::date = c.month), '') as sum from closed_months c`) {
    const key = `${m.month} ${m.closed_at.toISOString()}`;
    if (w.books.has(key) && w.books.get(key) !== m.sum) w.say(`закрытый месяц ${m.month} изменился`);
    w.books.set(key, m.sum);
  }
}

export async function check(w: World): Promise<void> {
  const { sql } = w.L;
  // Один неподвижный снимок базы: серверы продолжают работать, и второй запрос увидел бы уже другой миг.
  for (let i = 0; ; i++) {
    await sql.unsafe('begin isolation level repeatable read read only');
    try {
      const [{ n }] = await sql<Row[]>`select count(*) as n from outbox where done_at is null and run_at <= now()`;
      // Пока сверка собиралась, наступил ещё чей-то срок.
      if (!Number(n) || i > 8) { await compare(w); break; }
    } finally { await sql.unsafe('commit'); }
    await quiet(w);
  }
  await seen(w);
  for (const x of w.L.bad.splice(0)) w.say(`журнал: ${x} (шаг ${w.step})`);
}
export async function compare(w: World): Promise<void> {
  const { sql } = w.L;
  const say = (x: string) => w.say(`${x} (шаг ${w.step})`);
  const [{ busy }] = await sql<Row[]>`select count(*) as busy from outbox where done_at is null and run_at <= now()`;
  if (Number(busy)) return say(`сверка началась раньше времени: событий ${busy}`);
  const defs = new Map<string, Step[]>();
  for (const v of await sql<{ process_id: string; version: number; def: ProcessDef }[]>`select process_id, version, def from process_versions`) defs.set(`${v.process_id}:${v.version}`, allSteps(v.def.steps));
  const names = new Map((await sql<Row[]>`select id, name from processes`).map((p) => [p.id, p.name as string]));

  // ——— Заявки ———
  const requests = await sql<Row[]>`select id, no, process_id, version, status, error, state, row_id, starter_id, parent_id, created_at, data from requests`;
  const open = await sql<Row[]>`select id, request_id, step_id, visit, assignee_id, role_id, external from tasks where status = 'open'`;
  const timers = await sql<Row[]>`select request_id, step_id, visit, kind from timers where done_at is null and request_id is not null and item_id is null`;
  const key = (x: Row) => `${x.request_id}:${x.step_id}:${x.visit}`;
  const [taskAt, timerAt] = [new Set(open.map(key)), new Set(timers.map((t) => `${key(t)}:${t.kind}`))];
  const live = new Map(requests.map((r) => [r.id, r]));
  const active = ['active', 'error'];
  for (const r of requests) {
    const name = `№ ${r.no} «${names.get(r.process_id)}»`;
    const tokens = r.state.tokens as { step: string; visit: number; wait?: string; error?: string; child?: string }[];
    if (!active.includes(r.status)) {
      if (tokens.length) say(`${name} закрыта (${r.status}), а стоит на шагах ${tokens.map((t) => t.step)}`);
      continue;
    }
    if (!tokens.length) say(`${name} живая, но нигде не стоит`);
    if (r.status === 'error' && !r.error) say(`${name} остановлена без причины`);
    for (const t of tokens) {
      const at = `${r.id}:${t.step}:${t.visit}`;
      const fine = !t.wait ? false : t.wait === 'task' ? taskAt.has(at) : t.wait === 'error' ? !!t.error : t.wait === 'child' ? active.includes(live.get(t.child!)?.status) : ['each', 'sent', 'paper'].includes(t.wait) ? true : timerAt.has(`${at}:${t.wait}`);
      if (!fine) say(`${name} стоит на шаге ${t.step} (${t.wait ?? 'ничего не ждёт'}), а дела и срока для неё нет`);
      if (t.wait === 'error' && /Внутренняя ошибка/.test(t.error ?? '')) say(`${name}: шаг ${t.step} остановлен внутренней ошибкой`);
    }
  }
  for (const t of open) if (!active.includes(live.get(t.request_id)?.status)) say(`у закрытой заявки ${live.get(t.request_id)?.no} открыта задача ${t.step_id}`);
  for (const t of timers) if (!active.includes(live.get(t.request_id)?.status)) say(`у закрытой заявки ${live.get(t.request_id)?.no} идёт срок ${t.kind}`);
  for (const x of await sql<Row[]>`select r.no, i.id from issued_rows i join requests r on r.id = i.request_id where i.status = 'active' and r.status not in ('active', 'error')`) say(`у закрытой заявки ${x.no} осталась выданная строка`);
  // Задача уволенного или ничья: исполнителя обязаны были найти.
  for (const x of await sql<Row[]>`select t.title, r.no, u.name, u.status from tasks t join requests r on r.id = t.request_id join users u on u.id = t.assignee_id where t.status = 'open' and u.status <> 'active'`) say(`задача «${x.title}» заявки ${x.no} висит на сотруднике «${x.name}» (${x.status})`);
  for (const x of await sql<Row[]>`select request_id, step_id, visit, count(*) as n from tasks where status = 'open' group by 1, 2, 3 having count(*) > 1`) {
    const step = defs.get(`${live.get(x.request_id)!.process_id}:${live.get(x.request_id)!.version}`)?.find((s) => s.id === x.step_id);
    if (step?.kind !== 'approval' || step.mode === 'one') say(`заявка ${live.get(x.request_id)!.no}: на шаге ${x.step_id} открыто ${x.n} задач сразу`);
  }

  // ——— Деньги ———
  const accounts = await sql<Row[]>`select id, name, opening from accounts`;
  const ops = await sql<Row[]>`select id, kind, amount, to_amount, account_id, to_account_id, request_id, cancelled_at, comment from operations`;
  const own = new Map(accounts.map((a) => [a.id, Number(a.opening)]));
  for (const o of ops) {
    if (o.cancelled_at) continue;
    own.set(o.account_id, own.get(o.account_id)! + (o.kind === 'income' ? o.amount : -o.amount));
    if (o.kind === 'transfer') own.set(o.to_account_id, own.get(o.to_account_id)! + o.to_amount);
  }
  await books(w);
  const shown = await w.get(w.admin, '/finance/accounts?archived=1');
  if (shown.status !== 200) say(`счета не открылись: ${shown.status}`);
  for (const a of (Array.isArray(shown.body) ? shown.body : (shown.body.accounts ?? [])) as Row[]) if (a.balance !== own.get(a.id)) say(`счёт «${a.name}»: на экране ${a.balance}, по операциям ${own.get(a.id)}`);
  const byRequest = Map.groupBy(ops.filter((o) => o.request_id), (o) => o.request_id as string);
  const given = Map.groupBy(await sql<Row[]>`select request_id, kind, amount, user_id from accruals where request_id is not null`, (a) => a.request_id as string);
  for (const r of requests) {
    const steps = defs.get(`${r.process_id}:${r.version}`) ?? [];
    if (steps.some((s) => s.kind === 'action' && /^payroll\./.test(s.action))) continue;
    // Шаг, на котором заявка стоит с ошибкой, денег не провёл. Остановился сразу, как на отключённом счёте: посещение не записано (visit 0), и вычитать нечего.
    const stuck = (r.state.tokens as Row[]).filter((t) => t.wait === 'error' && t.visit).map((t) => t.step);
    const passed = (kinds: string[]) => steps.reduce((n, s) => n + (s.kind === 'money' && kinds.includes(s.op) ? (r.state.visits[s.id] ?? 0) - (stuck.includes(s.id) ? 1 : 0) : 0), 0);
    const [want, have] = [passed(['income', 'expense']), byRequest.get(r.id)?.length ?? 0];
    if (want !== have) say(`№ ${r.no} «${names.get(r.process_id)}» (${r.status}): шагов с деньгами пройдено ${want}, операций ${have}`);
    const [wantPay, havePay] = [passed(['accrual']), given.get(r.id)?.filter((a) => a.kind !== 'percent').length ?? 0];
    if (wantPay !== havePay) say(`№ ${r.no} «${names.get(r.process_id)}» (${r.status}): шагов начисления ${wantPay}, начислений ${havePay}`);
  }

  // Зарплата: одна ведомость на месяц и компанию, одна живая выплата на всю её сумму, начисление входит в одну ведомость.
  const sheets = await sql<Row[]>`select p.*, to_char(month, 'YYYY-MM') as m, (select coalesce(sum(coalesce(main_total, total)), 0) from payroll_items i where i.payroll_id = p.id) as total from payrolls p`;
  for (const [m, list] of Map.groupBy(sheets, (p) => `${p.m} ${p.company_id} ${p.kind}`)) if (list.length > 1) say(`ведомостей за ${m}: ${list.length}`);
  for (const p of sheets) {
    const op = p.operation_id && ops.find((o) => o.id === p.operation_id);
    if (p.status === 'paid' && Number(p.total) > 0 && (!op || op.cancelled_at || op.amount !== Number(p.total))) say(`ведомость ${p.m} выплачена, операция ${op ? `${op.amount}${op.cancelled_at ? ' отменена' : ''}` : 'не найдена'}, а к выплате ${p.total}`);
    if (p.status !== 'paid' && op && !op.cancelled_at) say(`ведомость ${p.m} не выплачена (${p.status}), а деньги ушли`);
    if (!['approved', 'paid'].includes(p.status) || p.kind !== 'salary') continue;
    for (const i of await sql<Row[]>`select user_id, total, slip, lines from payroll_items where payroll_id = ${p.id}`) {
      const sum = (l: { amount: number }[] = []) => l.reduce((s, x) => s + x.amount, 0);
      if (i.slip && i.slip.accrued + (i.slip.over?.amount ?? 0) !== i.total + sum(i.slip.withheld) + sum(i.slip.advances)) say(`ведомость ${p.m}: начислено ${i.slip.accrued}, выплачено ${i.total}, а удержано и вычтено ${sum(i.slip.withheld) + sum(i.slip.advances)}`);
      const lines = i.lines as { kind: string; amount: number; paid?: number; currency?: string }[];
      if (i.slip && i.slip.accrued !== lines.reduce((s, l) => s + (l.paid ?? l.amount), 0)) say(`ведомость ${p.m}: строки листка не складываются в ${i.slip.accrued}`);
      // Каждое начисление вошло в листок ровно один раз, в своей валюте.
      const listed = new Map<string, number>();
      for (const l of lines) if (!['salary', 'hours', 'advance'].includes(l.kind)) listed.set(l.currency ?? 'USD', (listed.get(l.currency ?? 'USD') ?? 0) + l.amount);
      const own = new Map((await sql<Row[]>`select coalesce(currency, 'USD') as code, sum(amount) as n from accruals where payroll_id = ${p.id} and user_id = ${i.user_id} group by 1`).map((x) => [x.code as string, Number(x.n)]));
      for (const c of new Set([...listed.keys(), ...own.keys()])) if ((listed.get(c) ?? 0) !== (own.get(c) ?? 0)) say(`ведомость ${p.m}: начислено ${own.get(c) ?? 0} ${c}, а в листке ${listed.get(c) ?? 0}`);
    }
  }
  for (const x of await sql<Row[]>`select user_id, month, count(*) as n from payroll_items i join payrolls p on p.id = i.payroll_id where p.kind = 'salary' group by 1, 2, p.company_id having count(*) > 1`) say(`сотрудник ${x.user_id} дважды в ведомости за ${x.month}`);
  for (const x of await sql<Row[]>`select a.id from advances a where (select coalesce(sum(amount), 0) from advance_returns r where r.advance_id = a.id) > a.amount`) say(`с аванса ${x.id} вычли больше, чем выдали`);
  // Комиссия: одна на заявку, правило и человека, и начисление у неё своё.
  for (const x of await sql<Row[]>`select accrual_id, count(*) as n from commissions where accrual_id is not null group by 1 having count(*) > 1`) say(`начисление ${x.accrual_id} записано в ${x.n} комиссий`);
  for (const x of await sql<Row[]>`select r.no, r.status from requests r where r.status = 'done' and r.finished_at < now() - interval '1 hour' and not exists (select 1 from counted_requests c where c.request_id = r.id) limit 5`) say(`выполненная заявка ${x.no} не посчитана: событие о закрытии потерялось`);

  // ——— Склад, выдача, запись на время ———
  for (const g of await sql<Row[]>`select id, no, (data ->> 'gd_left')::numeric as have, 40 + coalesce((select sum((m.data ->> 'mv_count')::numeric * case m.data ->> 'mv_kind' when 'in' then 1 else -1 end) from rows m where m.base_id = ${w.id['bases.stock_moves']} and m.data -> 'mv_goods' ? r.id::text), 0) as want from rows r where base_id = ${w.id['bases.stock_goods']} and deleted_at is null`) {
    if (Number(g.have) < 0) say(`остаток товара ${g.no} ушёл в минус: ${g.have}`);
    if (Number(g.have) !== Number(g.want)) say(`остаток товара ${g.no}: ${g.have}, а по движению ${g.want}`);
  }
  for (const x of await sql<Row[]>`select row_id, count(*) as n from issued_rows where status = 'active' group by 1 having count(*) > 1`) say(`строка ${x.row_id} выдана ${x.n} людям сразу`);
  for (const x of await sql<Row[]>`select i.row_id, count(distinct i.request_id) as n from issued_rows i where i.base_id = ${w.id['bases.goods']} and i.status = 'done' group by 1 having count(distinct i.request_id) > 1`) say(`товар ${x.row_id} продан ${x.n} раза`);
  for (const x of await sql<Row[]>`select a.spot, a.starts_at from slot_bookings a join slot_bookings b on b.spot = a.spot and b.id > a.id and b.starts_at < a.ends_at and a.starts_at < b.ends_at`) say(`на ${x.starts_at.toISOString()} записаны двое: ${x.spot}`);
  for (const x of await sql<Row[]>`select b.starts_at, r.no, r.status from slot_bookings b join requests r on r.id = b.request_id where r.status in ('failed', 'cancelled')`) say(`отменённая заявка ${x.no} держит время ${x.starts_at.toISOString()}`);

  // ——— Уровень по заявке назначен один раз и только одобренной ———
  for (const x of await sql<Row[]>`select r.no, r.status, count(*) as n from user_grades g join requests r on r.id = g.request_id group by r.id having count(*) > 1 or r.status in ('failed', 'cancelled')`) say(`повышение по заявке ${x.no} (${x.status}) записано ${x.n} раз(а)`);
  for (const x of await sql<Row[]>`select r.no from requests r where r.process_id = ${w.id['processes.promotion']} and r.status = 'done' and not exists (select 1 from user_grades g where g.request_id = r.id) and not exists (select 1 from user_grades g where g.user_id::text = r.data ->> 'pm_user' and g.grade_id::text = r.data ->> 'pm_to' and g.since < r.finished_at)`) say(`повышение ${x.no} одобрили, а уровня нет`);

  // ——— Каждое событие один раз ———
  for (const x of await sql<Row[]>`select id, kind, left(error, 600) as error from outbox where error is not null limit 10`) say(`событие ${x.id} ${x.kind}: ${x.error}`);
  const sold = w.id['processes.digital_sale'];
  for (const x of await sql<Row[]>`select row_id, count(*) as n from requests where process_id = ${sold} and row_id is not null group by 1 having count(*) > 1`) say(`по заказу ${x.row_id} начато ${x.n} заявок`);
  const nights = new Set<string>();
  for (const name of ['nightly', 'monthly', 'weekly']) {
    const starts = (await sql<{ at: Date }[]>`select created_at as at from requests where process_id = ${w.id[`processes.${name}`]}`).map((x) => w.dayOf(x.at));
    for (const [day, list] of Map.groupBy(starts, (d) => d)) if (list.length > (w.jumped.has(day) ? 2 : 1) && !w.shifted.has(day)) say(`процесс ${name} начался ${day} ${list.length} раз(а)`);
    if (name === 'nightly') for (const d of starts) nights.add(d);
  }
  for (const d of w.nights) if (!nights.has(d) && !w.shifted.has(d)) say(`ночная сверка ${d} не началась`);
  // Поздравление приходит в свой день: и тем, кто родился 29 февраля, и 1 января, и в день перевода часов.
  const born = Map.groupBy(await sql<Row[]>`select id, substr(data ->> 'st_birth', 6) as day from rows where base_id = ${w.id['bases.staff']} and deleted_at is null and data ->> 'st_birth' is not null`, (r) => r.day as string);
  const told = new Set((await sql<Row[]>`select row_id, created_at as at from requests where process_id = ${w.id['processes.birthday']}`).map((x) => `${x.row_id} ${w.dayOf(x.at)}`));
  // Прыжок часов через десять утра то же, что выключенный сервер: поздравление приходит, как только он включился, если прошло меньше недели.
  for (const d of w.nights) {
    const next = w.moments.filter((m) => m.replace(' ', 'T') >= `${d}T10:00`).map((m) => m.slice(0, 10));
    if (w.shifted.has(d) || next.length < 3 || Date.parse(next[0]) - Date.parse(d) > 6 * 86_400_000) continue;
    for (const r of born.get(d.slice(5)) ?? []) if (!next.slice(0, 2).some((x) => told.has(`${r.id} ${x}`)) && !told.has(`${r.id} ${d}`)) say(`день рождения ${d} прошёл без поздравления: ${r.id}`);
  }
  for (const x of await sql<Row[]>`select row_id, extract(year from created_at) as y, count(*) as n from requests where process_id = ${w.id['processes.birthday']} group by 1, 2 having count(*) > 1`) say(`день рождения ${x.row_id} отметили ${x.n} раза за ${x.y}`);

  // ——— Сколько раз подтвердили, столько раз и сделано. Отказ не оставляет следа ———
  const found = new Map<string, number>();
  for (const x of await sql<Row[]>`select t.mark, count(*) as n from (
      select substring(comment from '⟦op#[^⟧]*⟧') as mark from operations where request_id is null
      union all select substring(comment from '⟦pay#[^⟧]*⟧') from accruals where request_id is null and from_payroll is null
      union all select substring(data ->> 'ord_buyer' from '⟦ord#[^⟧]*⟧') from rows where base_id = ${w.id['bases.orders']}
      union all select substring(data ->> 'as_what' from '⟦do#[^⟧]*⟧') from requests union all select substring(data ->> 'st_what' from '⟦reg#[^⟧]*⟧') from requests union all select substring(data ->> 'pm_facts' from '⟦grw#[^⟧]*⟧') from requests
      union all select substring(text from '⟦talk#[^⟧]*⟧') from talk_messages) t where t.mark is not null group by 1`) found.set(x.mark, Number(x.n));
  for (const [mark, m] of w.made) {
    const n = found.get(mark) ?? 0;
    if (n < m.ok || n > m.ok + m.unknown) say(`дело ${mark}: подтверждено ${m.ok}, неизвестно ${m.unknown}, а сделано ${n}`);
  }

  if (w.once.size) {
    const kept = new Map((await sql<Row[]>`select substring(data ->> 'ord_buyer' from '⟦api#[^⟧]*⟧') as mark, count(*) as n from rows where base_id = ${w.id['bases.orders']} and data ->> 'ord_buyer' like '%⟦api#%' group by 1`).map((x) => [x.mark as string, Number(x.n)]));
    for (const [mark, sure] of w.once) if ((kept.get(mark) ?? 0) > 1 || (sure && !kept.get(mark))) say(`запрос ${mark} с ключом от повторов ${sure ? 'подтверждён' : 'не подтверждён'}, а строк ${kept.get(mark) ?? 0}`);
  }

}

/** Человеку давали задачу в заявке, где это лежит: вместе с задачей ему открыли и её содержимое. Личной переписки и паролей это не касается. */
async function handed(w: World, userId: string, tag: string): Promise<boolean> {
  if (/⟦(talk|pass|hid)#/.test(tag)) return false;
  const { sql } = w.L;
  return (await sql`select 1 from requests r left join rows x on x.id = r.row_id where (strpos(r.data::text, ${tag}) > 0 or strpos(r.title, ${tag}) > 0 or strpos(x.data::text, ${tag}) > 0)
    and exists (select 1 from tasks t where t.request_id = r.id and (t.assignee_id = ${userId} or t.done_by = ${userId} or exists (select 1 from notifications n where n.user_id = ${userId} and n.link = '/tasks/' || t.id))) limit 1`).length > 0;
}
/** Ответы этой пачки против прав до неё и после: пока права менялись, верно и то и другое. */
export async function seen(w: World): Promise<void> {
  const before = new Map(w.people.map((p) => [p, { ...p, roles: new Set(p.roles) }]));
  await w.sync();
  for (const h of w.hits.splice(0)) {
    const was = before.get(h.who)!;
    const now = h.who.roles;
    if (w.may(h.who, h.tag)) continue;
    h.who.roles = was.roles;
    const could = w.may(h.who, h.tag);
    h.who.roles = now;
    if (!could && !(await handed(w, h.who.id, h.tag))) w.say(`${h.who.login} (${[...now].join(', ')}) увидел чужое ${h.tag} в ${h.url}`);
  }
  for (const d of w.doors.splice(0)) {
    const was = before.get(d.who)!.works;
    if (was && d.who.works && d.status === 401 && w.L.calm()) w.say(`${d.who.login} работает, а ${d.url} не узнал его`);
    // Оборвали базу: узнать человека нечем, и отвечает 500. В спокойное время такой ответ замечает сам вызов в life-world.ts.
    if (!was && !d.who.works && d.status !== 401 && d.status !== 0 && d.status < 500) w.say(`${d.who.login} уволен, а ${d.url} ответил ${d.status}`);
  }
}

const middle = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
/** Память процессов и скорость ответов в начале и в конце жизни. */
export function pace(w: World): void {
  for (const [n, list] of w.heap) if (list.length >= 6) {
    // Первые замеры это разогрев: программа ещё загружает свои части.
    const [first, last] = [Math.max(...list.slice(1, 3)), Math.min(...list.slice(-2))];
    if (last > first * 1.5 && last - first > 60e6) w.say(`память процесса ${n} растёт: ${list.map((x) => Math.round(x / 1e6)).join(', ')} МБ`);
  }
  for (const [name, list] of w.times) {
    if (list.length < 80) continue;
    const part = Math.floor(list.length / 4);
    const [first, last] = [middle(list.slice(0, part).map((x) => x.ms)), middle(list.slice(-part).map((x) => x.ms))];
    if (last > 400 && last > first * 4) w.say(`${name} замедлился: ${Math.round(first)} → ${Math.round(last)} мс`);
  }
}

/** Все адреса чтения, какие есть в коде, с номерами чужих записей: так смотрит тот, кому переслали ссылку. Чужие метки в ответах ловит стенд. */
export async function prowl(w: World, people: Person[], each: number): Promise<number> {
  const { sql } = w.L;
  const dir = resolve(import.meta.dirname, '../src/modules');
  const urls = new Set<string>();
  for (const f of readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((x) => x.endsWith('.ts'))) for (const m of readFileSync(resolve(dir, f), 'utf8').matchAll(/\bapp\.get(?:<[^(]*>)?\(\s*'(\/[^']+)'/g)) urls.add(m[1]);
  // Поток не кончается, копия поднимает ещё один сервер, а страницы для людей снаружи открываются своим ключом.
  const own = [...urls].filter((u) => !/stream|\*|^\/(copy|sandbox|x|start|portal|site|oauth|agree|hook|answer|brand|help|v1|signin|mail\/unsub)\b/.test(u));
  const ids: string[] = [];
  const of: Record<string, string[]> = {};
  for (const t of ['rows', 'requests', 'tasks', 'users', 'bases', 'processes', 'operations', 'payrolls', 'chats', 'teams', 'roles', 'reports'] as const) for (const r of await sql<Row[]>`select id::text as id from ${sql(t)} order by random() limit ${each}`) { ids.push(r.id); (of[t] ??= []).push(r.id); }
  const list = own.flatMap((u) => (u.includes(':') ? ids.map((id) => u.replace(':version', '1').replace(/:[A-Za-z]+(\([^)]*\))?/g, id)) : [u]));
  // Этим адресам кроме номера нужны даты или место, откуда спрашивают.
  const [from, to] = [-20, 10].map((n) => w.dayOf(new Date(w.L.now() + n * 86_400_000)));
  const span = `from=${from}&to=${to}`;
  list.push(`/shifts?${span}`, `/shifts/mine?${span}`, `/time/sheet?${span}`, `/time/sheet/export?${span}`, ...(of.teams ?? []).flatMap((id) => [`/shifts?${span}&team=${id}`, `/time/sheet?${span}&team=${id}`]), ...(of.users ?? []).map((id) => `/time/people/${id}?${span}`),
    ...(of.requests ?? []).flatMap((id) => [`/company/card?link=/requests/${id}`, `/papers/for?requestId=${id}`]), ...(of.rows ?? []).flatMap((id) => [`/papers/for?rowId=${id}`, `/drafts/one?rowId=${id}&processId=${of.processes?.[0]}`]), ...(of.tasks ?? []).map((id) => `/drafts/one?taskId=${id}`),
    ...(of.roles ?? []).map((id) => `/grants?roleId=${id}`), ...(of.bases ?? []).map((id) => `/reports/source?source=base&of=${id}`), '/reports/source?source=requests');
  for (const p of people) for (let i = 0; i < list.length; i += 8) await Promise.all(list.slice(i, i + 8).map((u) => w.get(p, u)));
  await seen(w);
  return list.length * people.length;
}
