// «Компания» для снимка выпуска: базы, деньги, права, черновики и заявки, остановленные на каждом шаге каждого вида.
// Наружу ничего не уходит: сервер работает как пробная копия (CRM_SANDBOX=1), вместо ответов сервисов стоят примеры.
// Ответы людей и итоги лежат в story.json рядом со снимком, поэтому старый снимок доводится до конца без этого файла целиком: нужна только finishAll.
import { setTimeout as sleep } from 'node:timers/promises';
import { emptyPaper } from '@crm/shared/papers';
import { emptyDef, type ProcessDef, type Step, type StepKind } from '@crm/shared/process';
import { KIND_NAME } from '@crm/shared/steps';
import type { Filter, Json } from '@crm/shared/fields';
import { NO_BASE } from '@crm/shared/rights';
import { allSteps } from '@crm/shared/tree';
import type { FastifyInstance } from 'fastify';
import { drain, runTicks } from '../../src/core/events.ts';
import { hashPassword } from '../../src/core/security.ts';
import type { Db, Sql } from '../../src/db.ts';
import { channelsIdle, receive } from '../../src/core/channels.ts';
import { codeIdle } from '../../src/modules/engine/code/step.ts';
import { eachIdle } from '../../src/modules/engine/each.ts';
import { httpIdle } from '../../src/modules/engine/http.ts';
import { papersIdle } from '../../src/modules/papers/queue.ts';
import { measure, type Measure } from '../../src/modules/system/measure.ts';
import { all, branch, choice, field, must, ref, starter, val, when } from '../../src/seed/processes.ts';

export const PASSWORD = 'снимок-выпуска';
type Answer = { data?: Record<string, Json>; ok?: boolean; comment?: string };
export interface Story {
  version: string;
  /** Кто под каким логином работает. Пароль у всех один. */
  logins: string[];
  /** Что отвечают люди: по шагам, первый ответ для первого захода. */
  answers: Record<string, Answer[]>;
  /** Что прислал сервис и что написал клиент. */
  outside: Record<string, Json>;
  /** Начатые заявки: № → каким словом назван их итог. */
  open: Record<string, string>;
  /** Чем они обязаны закончиться. */
  ends: Record<string, Json>;
  /** Что стояло, когда снимок сняли. */
  stood: string[];
  /** Замер той же версией: строки, остатки, права. */
  measure: Measure;
  /** Версия ещё не вышла: снимок можно переснять. */
  draft: boolean;
}

export interface Stand {
  app: FastifyInstance;
  sql: Sql;
  /** Запрос под сотрудником. Ошибка сервера это ошибка снимка. */
  ask: <T = any>(login: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) => Promise<T>;
}
export function stand(app: FastifyInstance, sql: Sql): Stand {
  const cookies = new Map<string, string>();
  const enter = async (login: string): Promise<string> => {
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { login, password: PASSWORD } });
    if (r.statusCode !== 200) throw new Error(`Вход ${login}: ${r.body}`);
    const c = r.cookies.find((x) => x.name.endsWith('_session'))!;
    cookies.set(login, `${c.name}=${c.value}`);
    return cookies.get(login)!;
  };
  return {
    app, sql,
    async ask(login, method, url, body) {
      const r = await app.inject({ method, url: `/api${url}`, headers: { cookie: cookies.get(login) ?? (await enter(login)), 'x-crm': '1' }, ...(body === undefined ? {} : { payload: body as object }) });
      if (r.statusCode !== 200) throw new Error(`${login} ${method} ${url}: ${r.statusCode} ${r.body}`);
      return r.json();
    },
  };
}
/** Чего ждут шаги, которые сервер делает сам. */
const WORK = ['http', 'tool', 'ai', 'code', 'paper', 'each', 'module'];
/** Обороты сервера, пока вся начатая работа не закончится. */
export async function settle({ sql }: Stand): Promise<void> {
  // Два спокойных оборота подряд: первый мог застать работу между «сделано» и «поставлено следующее».
  for (let i = 0, calm = 0; calm < 2; i++) {
    await drain(sql);
    await runTicks(sql);
    for (const idle of [eachIdle, httpIdle, codeIdle, channelsIdle, papersIdle]) await idle();
    const [{ n }] = await sql<{ n: number }[]>`select (select count(*) from timers where done_at is null and fire_at <= now())::int + (select count(*) from client_messages where status in ('queued', 'sending'))::int
      + (select count(*) from requests r, jsonb_array_elements(coalesce(r.state -> 'tokens', '[]')) t where r.status = 'active' and t ->> 'wait' = any(${WORK}))::int as n`;
    calm = n ? 0 : calm + 1;
    if (i > 2000) throw new Error('Сервер не успокаивается: работа в очереди не заканчивается');
    if (n) await sleep(5);
  }
}

const at = (requestId: string, db: Db) => db`(select id from requests where id = ${requestId} or parent_id = ${requestId})`;
/** Одно действие человека или события, которого ждёт заявка. false: ждать больше нечего. */
export async function act(s: Stand, story: Pick<Story, 'logins' | 'answers' | 'outside'>, requestId: string): Promise<boolean> {
  const { sql } = s;
  const [task] = await sql<{ id: string; step_id: string; kind: string; visit: number }[]>`select t.id, t.step_id, t.kind, (select count(*)::int from tasks o where o.request_id = t.request_id and o.step_id = t.step_id and o.id <> t.id and o.status <> 'open') as visit
    from tasks t where t.status = 'open' and t.request_id in ${at(requestId, sql)} order by t.step_id, t.created_at limit 1`;
  if (task) {
    const list = story.answers[task.step_id] ?? [{}];
    const a = list[Math.min(task.visit, list.length - 1)];
    for (const login of story.logins) {
      if (!(await s.ask<{ id: string }[]>(login, 'GET', '/tasks')).some((x) => x.id === task.id)) continue;
      await s.ask(login, 'POST', `/tasks/${task.id}/${task.kind === 'approval' ? 'decide' : 'complete'}`, { data: a.data ?? {}, comment: a.comment ?? '', ...(task.kind === 'approval' ? { ok: a.ok ?? true } : {}) });
      return true;
    }
    throw new Error(`Задача шага ${task.step_id} никому не досталась`);
  }
  const waits = await sql<{ id: string; step: string; wait: string }[]>`select r.id, t ->> 'step' as step, t ->> 'wait' as wait from requests r, jsonb_array_elements(coalesce(r.state -> 'tokens', '[]')) t where r.id in ${at(requestId, sql)} and r.status = 'active' order by 2`;
  for (const w of waits) {
    if (w.wait === 'answer') {
      const [l] = await sql<{ token: string }[]>`select token from answer_links where request_id = ${w.id} and step_id = ${w.step} and used_at is null order by visit desc limit 1`;
      const r = await s.app.inject({ method: 'POST', url: `/api/answer/${l.token}`, payload: story.outside[w.step] as object });
      if (r.statusCode !== 200) throw new Error(`Ответ сервиса: ${r.body}`);
      return true;
    }
    if (story.outside[w.step] !== undefined) {
      const [c] = await sql<{ channel: string; account: string; address: string; name: string }[]>`select c.channel, c.account, c.address, c.name from client_messages m join contacts c on c.id = m.contact_id where m.request_id = ${w.id} order by m.id desc limit 1`;
      await sql.begin((tx) => receive(tx, { ...c, externalId: `<${w.id}-${w.step}@example.com>`, text: String(story.outside[w.step]) }));
      return true;
    }
  }
  return (await sql`update timers set fire_at = now() where done_at is null and kind = 'time' and request_id in ${at(requestId, sql)} returning id`).length > 0;
}
/** Чем закончилась заявка: без номеров записей и дат, одинаково у любой заявки того же процесса. */
export async function endOf(s: Stand, requestId: string): Promise<Json> {
  const { sql } = s;
  const requests = await sql<{ id: string }[]>`select r.id, r.status, r.result, r.error, r.data from requests r where r.id in ${at(requestId, sql)} order by r.parent_id nulls first, r.created_at`;
  const ids = requests.map((r) => r.id);
  const money = await sql`select o.kind, o.amount, a.currency, count(*)::int as n from operations o join accounts a on a.id = o.account_id where o.request_id = any(${ids}) group by 1, 2, 3 order by 1, 2`;
  const rows = await sql`select h.event, h.changes, count(*)::int as n from row_history h where h.request_id = any(${ids}) group by 1, 2 order by h.changes::text`;
  const issued = await sql`select step_id, status, count(*)::int as n from issued_rows where request_id = any(${ids}) group by 1, 2 order by 1, 2`;
  const papers = await sql<{ n: number }[]>`select count(*)::int as n from documents where request_id = any(${ids})`;
  const text = JSON.stringify({ requests: requests.map(({ id: _id, ...r }) => r), money, rows, issued, papers })
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'id').replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, 'время');
  return sortKeys(JSON.parse(text));
}
const sortKeys = (v: Json): Json => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sortKeys(x as Json)])) : v);
/** Доводит до конца все начатые заявки: по одному действию у каждой, потом обороты сервера. № → итог. */
export async function finishAll(s: Stand, story: Pick<Story, 'logins' | 'answers' | 'outside' | 'open'>): Promise<Record<string, Json>> {
  const left = new Map((await s.sql<{ no: string; id: string }[]>`select no::text as no, id from requests where no = any(${Object.keys(story.open)}::bigint[])`).map((r) => [r.no, r.id]));
  const ends: Record<string, Json> = {};
  for (let i = 0; left.size; i++) {
    if (i > 60) throw new Error(`Не закончились заявки № ${[...left.keys()].join(', ')}`);
    await settle(s);
    for (const [no, id] of left) {
      const [{ status }] = await s.sql<{ status: string }[]>`select status from requests where id = ${id}`;
      if (status === 'active' && (await act(s, story, id))) continue;
      ends[no] = await endOf(s, id);
      left.delete(no);
    }
  }
  return ends;
}

// ——— Сама компания ———

const everything = all();
const task = (id: string, form: ProcessDef['form'] = []): Step => ({ id, kind: 'task', who: starter, action: 'делает работу', form, due: { n: 2, unit: 'day' }, late: 'remind', watchers: [] });

/** Заводит компанию и заявки. Возвращает всё, что нужно, чтобы потом довести их до конца. */
export async function grow(s: Stand, version: string): Promise<Story> {
  const { sql, ask } = s;
  const hash = await hashPassword(PASSWORD);
  await sql`update users set password_hash = ${hash}, must_change_password = false`;
  const [team] = await sql<{ id: string }[]>`insert into teams (name) values ('Первая команда') returning id`;
  const people = { lead: 'Ольга Лебедева', junior: 'Martin Weber', finance: 'Sofia Rossi' };
  for (const [role, name] of Object.entries(people)) {
    const [u] = await sql<{ id: string }[]>`insert into users (login, name, password_hash, must_change_password, team_id) values (${role}, ${name}, ${hash}, false, ${team.id}) returning id`;
    await sql`insert into user_roles (user_id, role_id) select ${u.id}, id from roles where key = ${role}`;
    if (role === 'lead') await sql`update teams set lead_id = ${u.id} where id = ${team.id}`;
  }
  const idOf = async (login: string) => (await sql<{ id: string }[]>`select id from users where login = ${login}`)[0].id;
  const admin = <T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) => ask<T>('admin', method, url, body);

  // Деньги: курсы, счета в двух валютах, операции, начисления, ведомость.
  const [set] = await sql<{ id: string }[]>`select id from rate_sets where parent_id is null limit 1`;
  await sql`update rate_sets set sources = '{}'`;
  await admin('PUT', '/finance/main', { currency: 'USD' });
  await admin('PUT', '/finance/rates', { setId: set.id, code: 'EUR', rate: '1.25', sure: true });
  const account = await admin('POST', '/finance/accounts', { name: 'Банк, евро', currency: 'EUR', opening: '1000' });
  const [cat] = await sql<{ id: string }[]>`select id from categories where kind = 'income' and archived_at is null order by name limit 1`;

  // Базы: поля всех основных видов, связь, формула, скрытое значение, корзина.
  const base = async (name: string, fields: Record<string, object>) => {
    const { id } = await admin('POST', '/bases', { name });
    const f: Record<string, string> = {};
    for (const [n, x] of Object.entries(fields)) f[n] = (await admin('POST', `/bases/${id}/fields`, { name: n, ...x })).id;
    const [title] = await sql<{ id: string }[]>`select id from fields where base_id = ${id} and name = 'Название'`;
    const add = async (data: Record<string, unknown>) => (await admin('POST', `/bases/${id}/rows`, { data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k === 'Название' ? title.id : f[k], v])) })).row.id as string;
    return { id, f: { ...f, Название: title.id } as Record<string, string>, add };
  };
  const clients = await base('Клиенты', { Почта: { type: 'email', mask: 2 }, Телефон: { type: 'phone' }, Заметка: { type: 'long' } });
  const orders = await base('Заказы', { Клиент: { type: 'link', linkBaseId: clients.id }, Сумма: { type: 'money', currency: 'USD' }, Срок: { type: 'date' }, Оплачен: { type: 'bool' }, Этап: { type: 'list', options: [choice('new', 'Новый', 'blue'), choice('done', 'Готов', 'green')] } });
  const goods = await base('Коды', { Код: { type: 'secret' } });
  const steps = await base('Памятка', { Вес: { type: 'number' } });
  const journal = await base('Записи', { Сумма: { type: 'money', currency: 'USD' } });
  await admin('POST', `/bases/${orders.id}/fields`, { name: 'С наценкой', type: 'formula', expr: `{${orders.f.Сумма}} * 1.1` });
  const client = await clients.add({ Название: 'Example GmbH', Почта: 'client@example.com', Телефон: '+1 202 555 01 23', Заметка: 'Работаем с **января**' });
  const order = await orders.add({ Название: 'Заказ 1', Клиент: [client], Сумма: '250.50', Срок: '2027-02-01', Оплачен: false, Этап: 'Новый' });
  const gone = await orders.add({ Название: 'Удалённый' });
  await admin('DELETE', `/rows/${gone}`);
  for (let i = 1; i <= 80; i++) await goods.add({ Название: `Код ${i}`, Код: `demo-${i}` });
  for (const [i, n] of ['Проверить', 'Упаковать', 'Отправить'].entries()) await steps.add({ Название: n, Вес: i + 1 });

  const roleOf = async (key: string) => (await sql<{ id: string }[]>`select id from roles where key = ${key}`)[0].id;
  for (const b of [clients, orders, steps, journal]) await admin('PUT', '/grants', { roleId: await roleOf('lead'), object: 'base', objectId: b.id, rights: { ...NO_BASE, view: 'all', create: true, edit: 'all' } });

  // Чем пользуются шаги: калькулятор, шаблон документа, сервис, ящик.
  const calculator = await admin('POST', '/calculators', { name: 'Скидка', def: { fields: [field('sum', 'Сумма', 'money', must), field('percent', 'Процент', 'number', must)], lines: [{ ...field('off', 'Скидка', 'money'), expr: '{sum} * {percent} / 100', show: 'big' }], note: '' } });
  const paper = await admin('POST', '/papers', { name: 'Счёт', def: { ...emptyPaper({ kind: 'base', baseId: orders.id }), title: 'Счёт № {{doc.no}}', formats: ['pdf'], blocks: [{ id: 'h', kind: 'heading', text: 'Счёт № {{doc.no}}', size: 'big', align: 'left' }, { id: 't', kind: 'text', text: `{{row.${orders.f.Клиент}}}`, align: 'left', size: 0 }] } });
  const [service] = await sql<{ id: string }[]>`insert into connections (name, about, url, status) values ('Склад', 'Учебный сервис', 'https://example.com/mcp', 'ok') returning id`;
  const input = JSON.stringify({ type: 'object', properties: { code: { type: 'string', title: 'Код' } }, required: ['code'] });
  await sql`insert into connection_tools (connection_id, name, title, input, allowed, changes, seen_at, agreed) values (${service.id}, 'reserve', 'Отложить', ${input}, true, false, now(), ${sql.json({ title: 'Отложить', about: '', input, changes: false, destroys: false })})`;
  const [box] = await sql<{ id: string }[]>`insert into mailboxes (name, address, login, smtp, status) values ('Общая', 'office@example.com', 'office', '{"host":"mail.example.com","port":465,"tls":"ssl"}', 'ok') returning id`;

  await admin('PUT', '/ai', { enabled: true, provider: 'claude', model: 'claude-haiku-5-5', key: 'sk-example-not-a-real-key', limit: null, priceIn: null, priceOut: null });

  const kindId = (await sql<{ id: string }[]>`select id from process_kinds order by position limit 1`)[0].id;
  const process = async (name: string, def: Partial<ProcessDef>) => {
    const { id } = await admin('POST', '/processes', { kindId, name, def: { ...emptyDef(), ...def } });
    await admin('POST', `/processes/${id}/publish`, { rev: 1 });
    return id as string;
  };
  const inner = await process('Проверка качества', { title: 'Проверка: {{data.what}}', form: [field('what', 'Что проверить', 'text')], steps: [task('inner', [field('mark', 'Оценка', 'number', must)])] });
  const eq = (r: string, v: Json): Filter => all(when(r, 'eq', v));
  const big = await process('Всё сразу', {
    title: 'Заказ на {{data.sum}}',
    form: [field('sum', 'Сумма', 'money', { currency: 'USD', ...must }), field('of', 'Заказ', 'link', { linkBaseId: orders.id, ...must }), field('day', 'Дата', 'date')],
    steps: [
      { id: 'twice', kind: 'calc', field: field('double', 'Вдвое', 'money', { currency: 'USD' }), expr: '{data.sum} * 2' },
      { id: 'weigh', kind: 'total', baseId: steps.id, filter: everything, op: 'sum', of: steps.f.Вес, field: field('weight', 'Общий вес', 'number') },
      { id: 'write', kind: 'record', op: 'create', baseId: journal.id, target: 'source', filter: everything, set: [{ fieldId: journal.f.Название, value: val('Начато') }, { fieldId: journal.f.Сумма, value: ref('data.sum') }] },
      { id: 'take', kind: 'issue', baseId: goods.id, filter: everything, who: starter, perTake: 2, perDay: null, repeat: 'scoped', scope: ['user'], cooldownDays: null, order: 'old', returnHours: null, short: 'partial', exclusive: true, editable: [] },
      task('one', [field('note', 'Что сделано', 'text', must), field('again', 'Ещё раз?', 'list', { options: [choice('yes', 'Да'), choice('no', 'Нет')], ...must })]),
      { id: 'send', kind: 'http', method: 'POST', url: 'https://example.com/orders', headers: [{ name: 'X-Order', value: '{{req.no}}' }], body: '{"sum": {{data.sum}}, "answer": {{step.paid.url}}}', secret: null, save: [{ path: 'data.id', field: field('outer', 'Номер у сервиса', 'number') }], onError: 'stop' },
      { id: 'fork', kind: 'parallel', join: 'all', branches: [branch('left', 'Склад', null, task('pack')), branch('right', 'Руководитель', null, { id: 'agree', kind: 'approval', who: starter, action: 'согласует', form: [], mode: 'one', due: null, reject: 'one', watchers: [] })] },
      { id: 'reserve', kind: 'tool', connectionId: service.id, tool: 'reserve', inputs: [{ path: 'code', text: 'order-{{data.sum}}' }], save: [{ path: 'text', field: field('reserved', 'Ответ склада', 'text') }], seconds: 10, onError: 'stop' },
      { id: 'asked', kind: 'condition', question: 'Повторить?', branches: [branch('yes', 'Да', eq('data.again', 'yes'), { id: 'loop', kind: 'goto', target: 'one' }), branch('no', 'Нет', null)] },
      { id: 'cost', kind: 'calculator', who: starter, action: 'считает скидку', calculatorId: calculator.id, inputs: [{ key: 'sum', value: ref('data.sum') }, { key: 'percent', field: field('percent', 'Процент', 'number', must) }], outputs: [{ key: 'off', field: field('off', 'Скидка', 'money') }], due: null, late: 'remind', watchers: [] },
      { id: 'code', kind: 'code', inputs: [{ name: 'sum', value: ref('data.sum') }], code: 'return { tail: String(input.sum).length };', outputs: [{ key: 'tail', field: field('tail', 'Знаков в сумме', 'number') }] },
      { id: 'change', kind: 'convert', amount: ref('data.sum'), from: null, to: val('EUR'), rate: { kind: 'set', setId: null }, markup: 1, field: field('euro', 'В евро', 'money', { currency: 'EUR' }), rateField: field('used', 'Курс', 'number') },
      { id: 'bill', kind: 'paper', paperId: paper.id, row: 'data.of', format: 'pdf', field: field('file', 'Счёт', 'file'), rowField: null, consent: null },
      { id: 'paid', kind: 'answer', accept: [{ path: 'status', op: 'eq', value: 'paid' }], save: [{ path: 'amount', field: field('got', 'Получено', 'money', { currency: 'USD' }) }], sign: null, due: { n: 30, unit: 'day' }, branches: [branch('came', 'Ответ пришёл', null), branch('late', 'Не ответили', null, { id: 'sad', kind: 'end', label: 'Не оплатили', outcome: 'fail' })] },
      { id: 'income', kind: 'money', op: 'income', categoryId: cat.id, accountId: account.id, amount: ref('data.euro'), who: null, comment: 'Оплата заказа' },
      { id: 'quality', kind: 'subprocess', processId: inner, wait: true, inputs: [{ fieldId: 'what', value: val('Упаковка') }] },
      { id: 'each', kind: 'each', baseId: steps.id, filter: everything, order: 'old', limit: 100, sum: `step.each.${steps.f.Вес}`, branches: [branch('line', 'С каждой строкой', null, { id: 'mark', kind: 'record', op: 'create', baseId: journal.id, target: 'source', filter: everything, set: [{ fieldId: journal.f.Название, value: ref(`step.each.${steps.f.Название}`) }] })] },
      { id: 'pause', kind: 'wait', mode: 'time', due: { n: 3, unit: 'day' }, until: null, filter: everything },
      { id: 'rate', kind: 'action', action: 'rate.set', title: 'Записать курс', inputs: { setId: val(set.id), currency: val('GBP'), rate: val(1.5) } },
      { id: 'think', kind: 'ai', task: 'Оцени заказ', give: ['data.note'], talk: 0, fill: [field('mood', 'Настроение', 'text')], check: 'always', who: starter, due: null, late: 'remind', watchers: [] },
      { id: 'letter', kind: 'mail', mailboxId: box.id, to: val('client@example.com'), subject: 'Заказ готов', text: 'Сумма {{data.sum}}', files: [] },
      { id: 'tell', kind: 'notify', who: starter, text: 'Заказ на {{data.sum}} готов' },
      { id: 'fine', kind: 'end', label: 'Готово', outcome: 'ok' },
    ],
  });
  const talk = await process('Обращение', {
    title: 'Письмо клиента', start: { kind: 'client', channels: ['mail'], words: [], on: 'any', baseId: null },
    steps: [
      { id: 'ask', kind: 'message', text: 'Здравствуйте! Назовите номер заказа', files: [], wait: true, reply: field('number', 'Номер заказа', 'text'), due: { n: 5, unit: 'day' } },
      task('reply', [field('word', 'Что ответить', 'text', must)]),
      { id: 'thanks', kind: 'message', text: '{{data.word}}', files: [], wait: false, reply: null, due: null },
    ],
  });
  const broken = await process('Спотыкается', { title: 'С ошибкой', steps: [task('try'), { id: 'fall', kind: 'code', inputs: [], code: 'throw new Error("Так задумано");', outputs: [{ key: 'x', field: field('x', 'Икс', 'number') }] }] });

  const story: Story = {
    version, draft: true, logins: ['admin', ...Object.keys(people)], open: {}, ends: {}, stood: [], measure: {} as Measure,
    answers: {
      one: [{ data: { note: 'Первый раз', again: 'yes' } }, { data: { note: 'После отказа', again: 'yes' } }, { data: { note: 'Последний раз', again: 'no' } }],
      agree: [{ ok: false, comment: 'Переделать' }, { ok: true }], cost: [{ data: { percent: 10 } }], think: [{ data: { mood: 'Хорошее' } }], inner: [{ data: { mark: 5 } }], reply: [{ data: { word: 'Спасибо, нашли' } }],
    },
    outside: { paid: { status: 'paid', amount: 100 }, ask: 'Номер 17' },
  };
  const starts: Record<string, () => Promise<string>> = {
    big: async () => (await ask('lead', 'POST', `/processes/${big}/start`, { data: { sum: '100', of: [order], day: '2027-01-15' } })).requestId,
    talk: async () => {
      const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from contacts`;
      await sql.begin((tx) => receive(tx, { channel: 'mail', account: box.id, address: `client${n}@example.com`, name: 'Example GmbH', externalId: `<start-${n}@example.com>`, text: 'Где мой заказ?', meta: { subject: 'Вопрос' } }));
      await drain(sql);
      return (await sql<{ id: string }[]>`select id from requests where process_id = ${talk} order by created_at desc limit 1`)[0].id;
    },
    broken: async () => (await ask('lead', 'POST', `/processes/${broken}/start`, { data: {} })).requestId,
  };
  // Образец: каждый процесс целиком. Сколько действий ему понадобилось, столько и остановок.
  const stops: Record<string, number> = {};
  for (const [name, start] of Object.entries(starts)) {
    const id = await start();
    await settle(s);
    let n = 0;
    while ((await sql<{ status: string }[]>`select status from requests where id = ${id}`)[0].status === 'active' && (await act(s, story, id))) {
      await settle(s);
      if (++n > 40) throw new Error(`Процесс ${name} не заканчивается`);
    }
    stops[name] = n;
    story.ends[name] = await endOf(s, id);
  }
  // Заявки, которые остановились на каждом шаге: одни ждут человека или события, у других следующая работа ещё в очереди сервера.
  const later: [string, string][] = [];
  for (const [name, start] of Object.entries(starts)) for (let k = 0; k <= stops[name]; k++) for (const half of k ? [false, true] : [false]) {
    const id = await start();
    await settle(s);
    for (let i = 0; i < (half ? k - 1 : k); i++) {
      await act(s, story, id);
      await settle(s);
    }
    const [{ no, status }] = await sql<{ no: number; status: string }[]>`select no, status from requests where id = ${id}`;
    if (status !== 'active' && !half) continue;
    story.open[no] = name;
    if (half) later.push([name, id]);
  }
  const cancelled = await starts.big();
  await settle(s);
  await admin('POST', `/requests/${cancelled}/cancel`, { comment: 'Передумали' });

  // Черновики, новая версия процесса поверх начатых заявок, черновик процесса, права, ведомость.
  const draftOf = await starts.big();
  await settle(s);
  const [open] = await sql<{ id: string }[]>`select id from tasks where request_id = ${draftOf} and status = 'open'`;
  await ask('lead', 'PUT', '/drafts', { taskId: open.id, data: { note: 'Не дописал' }, comment: 'вернусь', last: 'note' });
  await ask('lead', 'PUT', '/drafts', { processId: big, data: { sum: '77' }, comment: '', last: 'sum' });
  story.open[(await sql<{ no: number }[]>`select no from requests where id = ${draftOf}`)[0].no] = 'big';
  const p = await admin('GET', `/processes/${big}`);
  const saved = await admin('PUT', `/processes/${big}/draft`, { rev: p.rev, def: { ...p.def, steps: p.def.steps.slice(0, 3) } });
  await admin('POST', `/processes/${big}/publish`, { rev: saved.rev });
  const next = await admin('GET', `/processes/${big}`);
  await admin('PUT', `/processes/${big}/draft`, { rev: next.rev, def: { ...next.def, title: 'Ещё не опубликовано' } });
  const [role] = await sql<{ id: string }[]>`insert into roles (key, name) values ('guest', 'Наблюдатель') returning id`;
  await admin('PUT', '/grants', { roleId: role.id, object: 'base', objectId: orders.id, rights: { ...NO_BASE, view: 'own' } });
  const month = new Date().toISOString().slice(0, 7);
  await admin('POST', '/finance/accruals', { userId: await idOf('junior'), kind: 'bonus', amount: '50', comment: 'За помощь', month });
  await admin('POST', '/finance/payrolls', { month });
  const [payroll] = await sql<{ id: string }[]>`select id from payrolls order by created_at desc limit 1`;
  await admin('POST', `/finance/payrolls/${payroll.id}/review`, {});
  await drain(sql);

  // Последнее действие без единого оборота сервера: работа осталась в очереди, как при внезапной остановке.
  for (const [, id] of later) await act(s, story, id);
  story.stood = (await sql<{ s: string }[]>`select distinct coalesce(t ->> 'wait', 'step') || ':' || (t ->> 'step') as s from requests r, jsonb_array_elements(coalesce(r.state -> 'tokens', '[]')) t where r.status = 'active' order by 1`).map((x) => x.s);
  story.measure = await measure(sql);
  const used = new Set((await sql<{ def: ProcessDef }[]>`select def from process_versions`).flatMap((v) => allSteps(v.def.steps).map((x) => x.kind)));
  const missed = (Object.keys(KIND_NAME) as StepKind[]).filter((k) => !used.has(k));
  if (missed.length) throw new Error(`В снимке нет шагов: ${missed.join(', ')}. Добавьте их в процесс «Всё сразу» в story.ts`);
  return story;
}
