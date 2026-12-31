// Что люди делают каждый день. Каждое дело это запросы одного человека от его имени; удалось оно или нет, решает сервер.
import type { FormField } from '@crm/shared/process';
import type { TaskCard, TaskDetail } from '@crm/shared/runtime';
import type { Person } from './life-kit.ts';
import type { World } from './life-world.ts';

const day = (at: number) => new Date(at).toISOString().slice(0, 10);
export interface Act { name: string; share: number; who: (w: World) => Person[]; run: (w: World, p: Person) => Promise<unknown> }

/** Правдоподобное значение поля. Начальное значение, если оно есть, человек оставляет. */
function fill(w: World, f: FormField): unknown {
  const { rnd } = w;
  if (f.type === 'number') return 1 + rnd.int(5);
  if (f.type === 'money') return String(5 + rnd.int(60));
  if (f.type === 'bool') return f.onlyYes ? true : rnd.odds(0.8);
  if (f.type === 'list') return f.options?.length ? (rnd.odds(0.75) ? f.options[0] : rnd.one(f.options)).id : null;
  if (f.type === 'date') return day(w.L.now() + rnd.int(6) * 86_400_000);
  if (f.type === 'user') return rnd.one(w.with('junior', 'sales', 'tester')).id;
  if (f.type === 'team') return w.id[`teams.Команда ${1 + rnd.int(4)}`];
  if (f.type === 'currency') return rnd.one(['USD', 'EUR']);
  if (f.type === 'phone') return `+1202555${String(1000 + rnd.int(9000))}`;
  if (f.type === 'text' || f.type === 'long') return `Запись ${w.acts}`;
  return null;
}
export const answers = (w: World, form: FormField[], have: Record<string, unknown> = {}) => Object.fromEntries(form.flatMap((f) => {
  if (have[f.id] !== undefined && have[f.id] !== null) return [[f.id, have[f.id]]];
  const v = f.required || w.rnd.odds(0.5) ? fill(w, f) : null;
  return v === null ? [] : [[f.id, v]];
}));

/** Сделать несколько своих задач подряд. */
async function busy(w: World, p: Person, times: number, only?: string[]): Promise<void> {
  for (let i = 1 + w.rnd.int(times); i > 0; i--) await work(w, p, only);
}
/** Открыть свои задачи и сделать одну: любую, какой бы процесс её ни поставил. */
async function work(w: World, p: Person, only?: string[]): Promise<void> {
  const list = await w.get<TaskCard[]>(p, '/tasks');
  if (list.status !== 200) return;
  const { rnd } = w;
  const all = only ? list.body.filter((x) => only.some((k) => x.processId === w.id[`processes.${k}`])) : list.body;
  const own = all.filter((x) => x.assigneeId === p.id);
  if (!all.length) return;
  const card = rnd.one(own.length && rnd.odds(0.8) ? own : all);
  const r = await w.get<TaskDetail>(p, `/tasks/${card.id}`);
  if (r.status !== 200 || r.body.status !== 'open') return;
  const t = r.body;
  if (t.learning?.locked) return;
  if (!t.assigneeId) await w.act(p, 'POST', `/tasks/${t.id}/take`);
  if (rnd.odds(0.04)) return void (await w.act(p, 'POST', `/tasks/${t.id}/stuck`, { note: 'Не получается', pass: rnd.odds(0.5) }));
  if (t.blocked && rnd.odds(0.5)) await w.act(p, 'POST', `/tasks/${t.id}/resume`);
  for (const g of t.issued) for (const row of g.rows.filter((x) => x.status === 'active').slice(0, 3)) {
    if (g.editable.includes('acc_note')) await w.act(p, 'PATCH', `/issued/${row.id}`, { data: { acc_note: `Проверено ${w.acts}` } });
    if (rnd.odds(0.5)) await w.act(p, 'POST', `/issued/${row.id}/${rnd.odds(0.7) ? 'done' : 'return'}`);
  }
  const data = answers(w, t.form, t.values);
  if (t.kind === 'approval') await w.act(p, 'POST', `/tasks/${t.id}/decide`, { ok: rnd.odds(0.85), comment: rnd.odds(0.5) ? 'Решение' : '', data });
  else await w.act(p, 'POST', `/tasks/${t.id}/complete`, { data });
}

const account = (w: World) => w.id[`accounts.${w.rnd.one(['Основной', 'Касса', 'Резерв', 'Иены'])}`];
const start = (w: World, p: Person, key: string, data: object, mark?: string) => w.act(p, 'POST', `/processes/${w.id[`processes.${key}`]}/start`, { data }, { mark });
/** Номера строк базы, какими их помнит экран: часть уже могла измениться или пропасть. */
const rows = async (w: World, base: string, where = w.L.sql``) => (await w.L.sql<{ id: string }[]>`select id from rows where base_id = ${w.id[`bases.${base}`]} and deleted_at is null ${where} order by no desc limit 60`).map((r) => r.id);
let visitor = 0;
export const stranger = () => `203.0.${Math.floor(++visitor / 250) % 250}.${1 + (visitor % 250)}`;

export const ACTS: Act[] = [
  { name: 'задача', share: 38, who: (w) => w.with('junior', 'tester', 'lead', 'sales', 'finance', 'findir', 'hr', 'keeper'), run: (w, p) => busy(w, p, 3) },
  { name: 'продажа до конца', share: 12, who: (w) => w.with('sales'), run: (w, p) => busy(w, p, 4, ['digital_sale', 'rent', 'p2p_deal']) },
  // Зарплату, увольнения и премии ждут люди: их не откладывают.
  { name: 'срочная задача', share: 7, who: (w) => w.with('finance', 'findir', 'hr', 'lead'), run: (w, p) => busy(w, p, 3, ['payroll', 'dismissal', 'advance', 'reward', 'hiring', 'payment']) },
  { name: 'взять сервис', share: 5, who: (w) => w.with('junior'), run: async (w, p) => { const l = await rows(w, 'services'); return start(w, p, 'service_tasks', { jt_service: [w.rnd.one(l)] }); } },
  { name: 'новый сервис', share: 1, who: (w) => w.with('tester'), run: (w, p) => start(w, p, 'service_testing', { sv_title: `Сервис ${w.acts}`, sv_country: 'de', sv_reward: '15' }) },
  { name: 'поручение', share: 4, who: (w) => w.with('lead', 'tester', 'hr'), run: (w, p) => { const mark = w.mark('do'); return start(w, p, 'assignment', { as_who: w.rnd.one(w.with('junior', 'sales')).id, as_what: `Сделать ${mark}`, as_until: day(w.L.now() + w.rnd.int(4) * 86_400_000) }, mark); } },
  { name: 'новый заказ', share: 5, who: (w) => w.with('sales'), run: (w, p) => {
    const mark = w.mark('ord', [p]);
    return w.act(p, 'POST', `/bases/${w.id['bases.orders']}/rows`, { data: { ord_buyer: `Покупатель ${mark}`, ord_type: w.rnd.one(['key', 'sub', 'card']), ord_amount: String(20 + w.rnd.int(200)), ord_currency: w.rnd.one(['USD', 'EUR']), ord_payment: 'waiting' } }, { mark });
  } },
  { name: 'правка заказа', share: 3, who: (w) => w.with('sales'), run: async (w, p) => {
    const q = await w.act(p, 'POST', `/bases/${w.id['bases.orders']}/query`, { search: '' });
    if (q.status !== 200 || !q.body.rows?.length) return;
    const row = w.rnd.one(q.body.rows as { id: string; version: number }[]);
    if (w.rnd.odds(0.08)) return w.act(p, 'DELETE', `/rows/${row.id}`, {});
    return w.act(p, 'PATCH', `/rows/${row.id}`, { version: row.version, data: { ord_complaint: w.rnd.odds(0.15), ord_contact: `связь ${w.acts}` } });
  } },
  { name: 'продажа со склада', share: 5, who: (w) => w.with('seller'), run: async (w, p) => start(w, p, 'stock_sale', { sa_goods: [w.rnd.one(await rows(w, 'stock_goods'))], sa_count: 1 + w.rnd.int(9), sa_way: 'here' }) },
  { name: 'приход на склад', share: 1.5, who: (w) => w.with('keeper'), run: async (w, p) => start(w, p, 'stock_arrival', { in_goods: [w.rnd.one(await rows(w, 'stock_goods'))], in_count: 5 + w.rnd.int(20) }) },
  { name: 'платёж', share: 2, who: (w) => w.with('lead', 'finance'), run: (w, p) => start(w, p, 'payment', {}) },
  { name: 'аванс', share: 0.7, who: (w) => w.with('junior', 'sales'), run: (w, p) => start(w, p, 'advance', { ad_sum: String(10 + w.rnd.int(60)), ad_currency: 'USD', ad_why: 'До зарплаты' }) },
  { name: 'премия', share: 1.2, who: (w) => w.with('lead', 'tester'), run: (w, p) => {
    const to = w.rnd.one(w.with('junior', 'sales'));
    const mark = w.mark('rew', [to, p]);
    return start(w, p, 'reward', { rw_who: to.id, rw_sum: String(5 + w.rnd.int(40)), rw_why: `За дело ${mark}` });
  } },
  { name: 'проверка сервисом', share: 2.5, who: (w) => w.with('sales'), run: (w, p) => start(w, p, 'scoring', { sc_name: `Покупатель ${w.acts}`, sc_secret: w.mark('hid', [p]) }) },
  { name: 'отправка в реестр', share: 1.5, who: (w) => w.with('sales'), run: (w, p) => { const mark = w.mark('reg'); return start(w, p, 'strict', { st_what: `Запись ${mark}` }, mark); } },
  { name: 'сделка P2P', share: 1, who: (w) => w.with('sales'), run: (w, p) => start(w, p, 'p2p_deal', { p2_side: w.rnd.one(['buy', 'sell']), p2_from: 'EUR', p2_sum: String(10 + w.rnd.int(200)), p2_to: 'USD', p2_fee: 1, p2_partner: 'Партнёр', p2_details: 'Счёт' }) },
  { name: 'повышение', share: 0.8, who: (w) => w.with('lead'), run: (w, p) => { const mark = w.mark('grw'); return start(w, p, 'promotion', { pm_user: w.rnd.one(w.with('sales')).id, pm_to: w.id[`grades.rost_${1 + w.rnd.int(3)}`], pm_facts: `Дела ${mark}` }, mark); } },
  { name: 'найм', share: 0.4, who: (w) => w.with('hr'), run: (w, p) => start(w, p, 'hiring', { hr_name: `Новичок ${w.acts}`, hr_job: 'Помощник', hr_team: w.id['teams.Команда 1'], hr_rate: '700', hr_date: day(w.L.now()), hr_role: 'Джун' }) },
  { name: 'операция', share: 4, who: (w) => w.with('finance'), run: (w, p) => {
    const mark = w.mark('op');
    const kind = w.rnd.one(['income', 'expense', 'transfer'] as const);
    const from = account(w);
    return w.act(p, 'POST', '/finance/operations', { kind, date: day(w.L.now() - w.rnd.int(9) * 86_400_000), accountId: from, ...(kind === 'transfer' ? { toAccountId: account(w) } : { categoryId: w.id[`categories.${kind === 'income' ? 'Прочие доходы' : 'Прочие расходы'}`] }), amount: String(1 + w.rnd.int(300)), comment: `Операция ${mark}` }, { mark });
  } },
  { name: 'отмена операции', share: 0.8, who: (w) => w.with('finance'), run: async (w, p) => {
    const l = await w.get(p, '/finance/operations');
    const items = (l.body?.items ?? l.body?.operations ?? []) as { id: string; cancelledAt?: string | null }[];
    if (l.status === 200 && items.length) return w.act(p, 'POST', `/finance/operations/${w.rnd.one(items).id}/cancel`, { reason: 'Ошиблись' });
  } },
  { name: 'начисление', share: 1, who: (w) => w.with('finance', 'lead'), run: (w, p) => {
    const to = w.rnd.one(w.with('junior', 'sales', 'tester'));
    const mark = w.mark('pay', [to, p]);
    return w.act(p, 'POST', '/finance/accruals', { userId: to.id, kind: w.rnd.one(['bonus', 'penalty', 'task']), amount: String(1 + w.rnd.int(25)), month: day(w.L.now()).slice(0, 7), comment: `Начисление ${mark}` }, { mark });
  } },
  { name: 'отметка времени', share: 4, who: (w) => w.with('junior', 'sales', 'tester'), run: (w, p) => w.act(p, 'POST', '/time/shift', { act: w.rnd.one(['start', 'start', 'pause', 'resume', 'end', 'end']) }) },
  { name: 'сообщение', share: 5, who: (w) => w.people.filter((p) => p.works), run: async (w, p) => {
    const to = w.rnd.one(w.people.filter((x) => x.works && x !== p));
    const c = await w.act(p, 'POST', '/chats/direct', { userId: to.id });
    if (c.status !== 200) return;
    const mark = w.mark('talk', [p, to]);
    return w.act(p, 'POST', `/talk/chats/${c.body.id}`, { text: `Лично ${mark}` }, { mark });
  } },
  { name: 'обсуждение заявки', share: 2, who: (w) => w.with('sales', 'lead', 'tester', 'findir'), run: async (w, p) => {
    const l = await w.get(p, '/requests?limit=30');
    if (l.status === 200 && l.body.items?.length) return w.act(p, 'POST', `/talk/requests/${w.rnd.one(l.body.items as { id: string }[]).id}`, { text: 'Как дела с заявкой?' });
  } },
  { name: 'смотрит', share: 14, who: (w) => w.people.filter((p) => p.works), run: async (w, p) => {
    const url = w.rnd.one(['/me', '/home', '/notifications', '/requests?limit=50', '/requests?status=open&limit=50', '/tasks', '/directory', '/shifts/mine', '/finance/mine', '/finance/operations', '/finance/payrolls', '/finance/overview', '/company/people', '/chats', '/users', '/teams', '/processes', '/bases', '/search?q=%D0%9F%D0%BE%D0%BA%D1%83%D0%BF%D0%B0%D1%82%D0%B5%D0%BB%D1%8C', '/search?q=%D0%9B%D0%B8%D1%87%D0%BD%D0%BE', '/watch/requests', '/audit', '/motivation/me', '/cabinet', '/time/now']);
    await w.get(p, url);
    const b = w.rnd.one(['orders', 'accounts', 'goods', 'staff', 'services', 'stock_goods']);
    if (w.rnd.odds(0.4)) await w.act(p, 'POST', `/bases/${w.id[`bases.${b}`]}/query`, { search: w.rnd.odds(0.3) ? 'Покупатель' : '' });
  } },
  { name: 'открывает заявку', share: 5, who: (w) => w.people.filter((p) => p.works), run: async (w, p) => {
    // Половина ссылок чужие: номер подсмотрели или прислали.
    const [any] = await w.L.sql<{ id: string }[]>`select id from requests order by random() limit 1`;
    if (!any) return;
    const r = await w.get(p, `/requests/${any.id}`);
    if (r.status !== 200) return;
    for (const x of r.body.now as { link: string | null }[]) if (x.link) { const token = x.link.split('/').at(-1)!; if (!w.links.includes(token)) w.links.push(token); }
    if (r.body.can?.cancel && w.rnd.odds(0.08)) return w.act(p, 'POST', `/requests/${any.id}/cancel`, { comment: 'Передумали' });
    if (r.body.can?.retry && w.rnd.odds(0.6)) return w.act(p, 'POST', `/requests/${any.id}/retry`);
  } },
  { name: 'передаёт задачу', share: 1.5, who: (w) => w.with('lead', 'findir'), run: async (w, p) => {
    const [t] = await w.L.sql<{ id: string }[]>`select id from tasks where status = 'open' and external is null order by random() limit 1`;
    if (t) return w.act(p, 'POST', `/tasks/${t.id}/reassign`, { userId: w.rnd.odds(0.15) ? null : w.rnd.one(w.with('junior', 'sales', 'tester', 'lead')).id });
  } },
  { name: 'график', share: 1.5, who: (w) => w.with('lead'), run: async (w, p) => {
    const at = day(w.L.now() + (1 + w.rnd.int(10)) * 86_400_000);
    const team = w.with('junior', 'sales', 'tester').filter((x) => x.team === p.team);
    if (!team.length) return;
    const one = w.rnd.one(team);
    const [from, to] = w.rnd.one([['09:00', '18:00'], ['22:00', '06:00'], ['14:00', '23:00']]);
    await w.act(p, 'POST', '/shifts/edit', { add: [{ userId: one.id, teamId: null, roleId: null, kindId: null, day: at, from, to, rest: 60, note: '' }] });
    return w.act(p, 'POST', '/shifts/publish', { from: at, to: at });
  } },
  { name: 'отпуск', share: 0.6, who: (w) => w.with('hr'), run: (w, p) => {
    const one = w.rnd.one(w.with('junior', 'sales', 'tester', 'lead', 'finance'));
    const from = w.L.now() + w.rnd.int(4) * 86_400_000;
    const back = w.rnd.odds(0.3);
    return w.act(p, 'PUT', `/users/${one.id}/away`, { from: back ? null : day(from), until: back ? null : day(from + (2 + w.rnd.int(9)) * 86_400_000), substituteId: w.rnd.odds(0.5) ? w.rnd.one(w.with(...one.roles).filter((x) => x !== one).concat(w.with('lead'))).id : null });
  } },
  { name: 'клиент бронирует', share: 2, who: (w) => [w.admin], run: async (w) => {
    const address = stranger();
    const free = await w.raw(null, 'GET', `/start/${w.id.rent}/slots?field=rn_at&from=${day(w.L.now() + w.rnd.int(4) * 86_400_000)}`, undefined, { address });
    const days = (free.body?.days ?? []) as { times: string[] }[];
    const spots = (free.body?.spots ?? []) as { id: string }[];
    // Половина клиентов хочет одно и то же ближайшее время.
    const times = days.flatMap((d) => d.times).slice(0, w.rnd.odds(0.5) ? 1 : 12);
    if (!times.length) return;
    const at = w.rnd.one(times);
    return w.act(null, 'POST', `/start/${w.id.rent}`, { data: { rn_name: `Клиент ${w.acts}`, rn_at: spots.length && w.rnd.odds(0.7) ? `${at}|${w.rnd.one(spots).id}` : at } }, { address });
  } },
  { name: 'клиент отвечает по ссылке', share: 3, who: (w) => [w.admin], run: async (w) => {
    if (!w.links.length) return;
    // Старые ссылки не выбрасываем: клиент открывает письмо и через месяц.
    const token = w.rnd.one(w.links);
    const address = stranger();
    const page = await w.raw(null, 'GET', `/x/${token}`, undefined, { address });
    const form = page.status === 200 ? (page.body.form as FormField[]) : [];
    return w.act(null, 'POST', `/x/${token}`, { data: answers(w, form), ok: true }, { address });
  } },
  { name: 'сервис присылает ответ', share: 3, who: (w) => [w.admin], run: async (w) => {
    if (!w.answers.length) return;
    // Ответ приходит вовремя, через неделю, дважды и мусором.
    const url = w.rnd.odds(0.75) ? w.answers.at(-1)! : w.rnd.one(w.answers);
    const at = new URL(url, 'http://x');
    return w.act(null, 'POST', at.pathname.replace(/^\/api/, ''), w.rnd.odds(0.15) ? ['мусор', { a: null }] : { verdict: 'годен' }, { address: stranger() });
  } },
  { name: 'заказ по API с повтором', share: 2, who: (w) => [w.admin], run: async (w) => {
    if (!w.id.key) return;
    const mark = w.mark('api');
    const send = () => w.raw(null, 'POST', '/v1/rows.create', { base: 'Заказы', items: [{ fields: { Покупатель: `Сайт ${mark}`, Товар: 'Ключ', Сумма: 30, Валюта: 'USD', Оплата: 'Ожидается' } }] }, { headers: { authorization: `Bearer ${w.id.key}`, 'idempotency-key': `order-${w.step}-${w.acts}-${mark.replace(/\D/g, '')}` } });
    const all = await Promise.all(Array.from({ length: 1 + w.rnd.int(3) }, send));
    // Ответа не было: программа повторяет, пока не узнает, чем кончилось.
    for (let i = 0; i < 5 && !all.some((r) => r.status === 200); i++) all.push(await send());
    w.once.set(mark, all.some((r) => r.status === 200));
  } },
  { name: 'уволенный пробует войти', share: 0.8, who: (w) => w.people.filter((p) => !p.works), run: async (w, p) => {
    await w.get(p, w.rnd.one(['/tasks', '/me', '/requests?limit=20']));
    return w.act(p, 'POST', '/time/shift', { act: 'start' });
  } },
];

/** Одно случайное дело случайного человека, который сейчас ничем не занят. */
export function choose(w: World, busy: Set<Person>): { act: Act; who: Person } | null {
  const sum = ACTS.reduce((n, a) => n + a.share, 0);
  for (let i = 0; i < 20; i++) {
    let x = w.rnd.next() * sum;
    const act = ACTS.find((a) => (x -= a.share) < 0) ?? ACTS[0];
    const free = act.who(w).filter((p) => !busy.has(p) || p === w.admin);
    if (free.length) return { act, who: w.rnd.one(free) };
  }
  return null;
}
