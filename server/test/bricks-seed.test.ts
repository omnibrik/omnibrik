// Готовые процессы проходят так же, как до новых шагов: ход заявки сверяется с записанным раньше.
// Записать заново: BRICKS_RECORD=1 node --test test/bricks-seed.test.ts
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import type { TaskCard } from '@crm/shared/runtime';
import { testApp, type Client, type TestApp } from './helpers.ts';

const FILE = resolve(import.meta.dirname, 'bricks-seed.json');
const RECORD = process.env.BRICKS_RECORD === '1';
const saved: Record<string, unknown> = RECORD ? {} : JSON.parse(readFileSync(FILE, 'utf8'));

let t: TestApp;
const people: Client[] = [];
const who = {} as Record<'lead' | 'junior' | 'tester' | 'sales' | 'finance' | 'findir' | 'hr', Client>;
before(async () => {
  t = await testApp();
  await t.sql`update settings set value = '"USD"' where key = 'currency'`;
  for (const r of ['lead', 'junior', 'tester', 'sales', 'finance', 'findir', 'hr'] as const) people.push((who[r] = await t.user({ roles: [r], team: 'Команда 1', name: `Роль ${r}` })));
  await t.sql`update teams set lead_id = ${who.lead.id} where name = 'Команда 1'`;
  await t.sql`update rows set deleted_at = now()`;
});
after(async () => {
  if (RECORD) writeFileSync(FILE, `${JSON.stringify(saved, null, 1)}\n`);
  await t.close();
});

/** Ответы по шагам. Несколько ответов: первый для первого захода, дальше следующий. */
type Answer = { data?: object; ok?: boolean; comment?: string };
async function walk(requestId: string, answers: Record<string, Answer[]>): Promise<void> {
  const used: Record<string, number> = {};
  for (let i = 0; i < 40; i++) {
    await t.settle();
    const open = await t.sql`select t.id, t.step_id, t.kind, t.token, t.request_id from tasks t where t.status = 'open' and (t.request_id = ${requestId} or t.request_id in (select id from requests where parent_id = ${requestId})) order by t.created_at, t.step_id`;
    if (!open.length) {
      // Ждать дни тест не может: ближайшая пауза заканчивается сразу.
      const woken = await t.sql`update timers set fire_at = now() where done_at is null and kind = 'time' and request_id = ${requestId} returning id`;
      if (!woken.length) return;
      continue;
    }
    for (const task of open) {
      const n = used[task.step_id] ?? 0;
      used[task.step_id] = n + 1;
      const list = answers[task.step_id] ?? [{}];
      const a = list[Math.min(n, list.length - 1)];
      const body = task.kind === 'approval' ? { ok: a.ok ?? true, comment: a.comment ?? '', data: a.data ?? {} } : { data: a.data ?? {}, comment: a.comment ?? '' };
      if (task.token) {
        const r = await t.app.inject({ method: 'POST', url: `/api/x/${task.token}`, payload: body });
        assert.equal(r.statusCode, 200, r.body);
        continue;
      }
      const doer = await finder(task.id);
      const r = await doer.post(`/tasks/${task.id}/${task.kind === 'approval' ? 'decide' : 'complete'}`, body);
      assert.equal(r.status, 200, `${task.step_id}: ${JSON.stringify(r.body)}`);
    }
  }
  throw new Error('Заявка не закончилась');
}
async function finder(taskId: string): Promise<Client> {
  for (const u of [...people, t.admin]) if ((await u.get<TaskCard[]>('/tasks')).body.some((x) => x.id === taskId)) return u;
  throw new Error(`Задача ${taskId} никому не досталась`);
}

/** Всё, что оставила после себя заявка, без номеров и дат. */
async function trace(requestId: string): Promise<unknown> {
  const names = new Map<string, string>();
  const clean = (v: unknown): unknown => JSON.parse(
    JSON.stringify(v ?? null)
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => names.get(id) ?? (names.set(id, `id${names.size + 1}`), names.get(id)!))
      .replace(/№ \d+/g, '№').replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, 'время').replace(/\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}/g, 'время').replace(/[\u00a0\u202f]/g, ' '),
  );
  const requests = await t.sql`select r.id, p.key, r.title, r.status, r.result, r.error, r.data, r.steps from requests r join processes p on p.id = r.process_id where r.id = ${requestId} or r.parent_id = ${requestId} order by r.created_at`;
  const ids = requests.map((r) => r.id as string);
  const out = [];
  for (const { id, ...r } of requests) out.push({ ...r, log: (await t.sql`select l.kind, l.step_id, l.text, u.name from request_log l left join users u on u.id = l.user_id where l.request_id = ${id} order by l.id`).map((l) => [l.kind, l.step_id, l.text, l.name].join(' | ')) });
  return clean({
    requests: out,
    rows: (await t.sql`select b.key, h.event, h.changes from row_history h join rows r on r.id = h.row_id join bases b on b.id = r.base_id where h.request_id = any(${ids}::uuid[]) order by h.id`).map((x) => ({ ...x })),
    issued: (await t.sql`select i.step_id, i.status, count(*) as n from issued_rows i where i.request_id = any(${ids}::uuid[]) group by 1, 2 order by 1, 2`).map((x) => ({ ...x })),
    money: (await t.sql`select o.kind, o.amount, o.comment, c.name from operations o left join categories c on c.id = o.category_id where o.request_id = any(${ids}::uuid[]) order by o.created_at`).map((x) => ({ ...x })),
    accruals: (await t.sql`select kind, amount, comment from accruals where request_id = any(${ids}::uuid[]) order by created_at`).map((x) => ({ ...x })),
    notices: (await t.sql`select u.name, n.text from notifications n join users u on u.id = n.user_id where n.link = any(${ids.map((x) => `/requests/${x}`)}) order by n.created_at, u.name, n.text`).map((x) => `${x.name}: ${x.text}`).sort(),
  });
}
function check(name: string, now: unknown): void {
  if (RECORD) saved[name] = now;
  else assert.deepEqual(now, saved[name], `«${name}» идёт не так, как раньше`);
}
async function start(u: Client, key: string, data: object): Promise<string> {
  const r = await u.post(`/processes/${await t.id('processes', key)}/start`, { data });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.requestId;
}
const add = async (base: string, data: object): Promise<string> => {
  const r = await t.admin.post(`/bases/${await t.id('bases', base)}/rows`, { data });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.row.id;
};

test('согласование платежа: отказ, доработка, оплата', async () => {
  const id = await start(who.lead, 'payment', {});
  await walk(id, {
    pay_request: [{ data: { pay_sum: '250 000', pay_what: 'Аренда' } }, { data: { pay_sum: '200 000,50', pay_what: 'Аренда офиса' } }],
    pay_approve: [{ ok: false, comment: 'Дорого' }, { ok: true }],
  });
  check('payment', await trace(id));
  const small = await start(who.lead, 'payment', {});
  await walk(small, { pay_request: [{ data: { pay_sum: '500', pay_what: 'Бумага' } }] });
  check('payment-small', await trace(small));
});

let service = '';
test('тестирование сервиса: ошибки, повторная проверка, запуск', async () => {
  for (let i = 0; i < 8; i++) await add('accounts', { acc_name: `Аккаунт ${i}`, acc_status: 'active', acc_country: 'gb' });
  const id = await start(who.tester, 'service_testing', { sv_title: 'Новый сервис', sv_url: 'example.com', sv_country: 'gb', sv_reward: '15,50' });
  await walk(id, { sv_check: [{ data: { sv_result: 'errors', sv_errors: 'Не входит' } }, { data: { sv_login: true, sv_result: 'works' } }] });
  check('service_testing', await trace(id));
  [{ id: service }] = await t.sql<{ id: string }[]>`select id from rows where data ->> 'srv_name' = 'Новый сервис'`;
});

test('задача по сервису: доработка и начисление', async () => {
  const id = await start(who.junior, 'service_tasks', { jt_service: [service] });
  await walk(id, { jt_do: [{ data: { jt_result: 'Первый раз' } }, { data: { jt_result: 'Второй раз' } }], jt_check: [{ data: { jt_mark: 'redo', jt_notes: 'Не всё' } }, { data: { jt_mark: 'ok' } }] });
  check('service_tasks', await trace(id));
});

test('поручение: возврат и приём', async () => {
  const id = await start(who.lead, 'assignment', { as_who: who.sales.id, as_what: 'Позвонить клиенту' });
  await walk(id, { as_do: [{ data: { as_result: 'Не дозвонился' } }, { data: { as_result: 'Договорился' } }], as_accept: [{ ok: false, comment: 'Ещё раз' }, { ok: true }] });
  check('assignment', await trace(id));
});

test('продажа: оплата не сразу, выдача, доход, возврат денег подпроцессом', async () => {
  await add('goods', { good_name: 'Ключ', good_type: 'key', good_status: 'stock' });
  const order = await add('orders', { ord_buyer: 'Анна', ord_type: 'key', ord_amount: '1 200' });
  await t.settle();
  await t.sql`update rows set data = data || '{"ord_complaint": true}' where id = ${order}`;
  const [{ id }] = await t.sql<{ id: string }[]>`select id from requests where row_id = ${order}`;
  await walk(id, { sl_check: [{ data: { sl_paid: 'no' } }, { data: { sl_paid: 'yes' } }], pay_request: [{ data: { pay_sum: '1 200', pay_what: 'Возврат Анне' } }] });
  check('digital_sale', await trace(id));
});

test('сделка: свой курс, вторая сторона по ссылке, спор', async () => {
  const id = await start(who.lead, 'p2p_deal', { p2_from: 'USD', p2_sum: '100', p2_to: 'USD', p2_rate: 2.5, p2_partner: 'Борис', p2_details: 'Карта 1' });
  await walk(id, { p2_partner_pay: [{ data: { p2_state: 'problem', p2_note: 'Не проходит' } }], p2_verify: [{ data: { p2_got: 'no' } }], p2_judge: [{ data: { p2_verdict: 'go', p2_reason: 'Деньги нашлись' } }] });
  check('p2p_deal', await trace(id));
});

test('приём на работу: согласование, карточка, вход', async () => {
  const [{ id: team }] = await t.sql`select id from teams where name = 'Команда 1'`;
  const [{ id: role }] = await t.sql`select id from roles where key = 'junior'`;
  const id = await start(who.hr, 'hiring', { hr_name: 'Вера Новая', hr_phone: '+1 201 000 00 00', hr_job: 'Джун', hr_team: team, hr_rate: '150 000', hr_date: '2026-01-15', hr_role: role });
  await walk(id, {});
  check('hiring', await trace(id));
});
