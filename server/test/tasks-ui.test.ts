// То, на что опираются экраны задач: валюта на внешней странице, выданные строки, решения списком, черновики, «Не получается».
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { everything, type FieldDef } from '@crm/shared/fields';
import { emptyDef, type ApprovalStep, type IssueStep, type ProcessDef, type TaskStep } from '@crm/shared/process';
import type { DraftCard, ExternalPage, RequestDetail, SavedDraft, TaskCard, TaskDetail } from '@crm/shared/runtime';
import { emit } from '../src/core/events.ts';

let t: TestApp;
let kind: string;
before(async () => {
  t = await testApp();
  kind = await t.id('process_kinds', 'services');
});
after(() => t.close());

let n = 0;
async function publish(def: Partial<ProcessDef>): Promise<string> {
  const full = { ...emptyDef(), ...def };
  const name = `Экран ${++n}`;
  const [p] = await t.sql<{ id: string }[]>`insert into processes (kind_id, name, draft, published) values (${kind}, ${name}, ${t.sql.json(full as never)}, 1) returning id`;
  await t.sql`insert into process_versions (process_id, version, name, def) values (${p.id}, 1, ${name}, ${t.sql.json(full as never)})`;
  await emit(t.sql, 'process_published', { processId: p.id });
  await t.settle();
  return p.id;
}
const task = (o: Partial<TaskStep> & { id: string }): TaskStep => ({ kind: 'task', who: { kind: 'starter' }, action: 'делает работу', form: [], due: null, late: 'remind', watchers: [], ...o });
const start = async (u: Client, processId: string, data = {}) => {
  const r = await u.post(`/processes/${processId}/start`, { data });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as { requestId: string; taskId: string };
};
const link = async (requestId: string) => (await t.admin.get<RequestDetail>(`/requests/${requestId}`)).body.now[0].link!.split('/x/')[1];

test('внешняя страница называет валюту, выбранную на другом шаге, и сумма сохраняется с её точностью', async () => {
  const lead = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const code: FieldDef = { id: 'code', name: 'Валюта', type: 'currency', required: true };
  const p = await publish({
    form: [code],
    steps: [task({ id: 'pay', who: { kind: 'external', label: 'Покупатель' }, form: [{ id: 'paid', name: 'Сколько перевели', type: 'money', currencyField: 'code', required: true }] }), task({ id: 'check' })],
  });
  const { requestId } = await start(lead, p, { code: 'USDT' });
  const url = `/api/x/${await link(requestId)}`;
  const page = (await t.app.inject({ method: 'GET', url })).json() as ExternalPage;
  assert.equal(page.form[0].currency, 'USDT');
  assert.equal(page.form[0].currencyField, undefined, 'поля с валютой на странице нет, ссылаться не на что');
  assert.ok(page.currencies.some((c) => c.code === 'USDT' && c.digits === 6));
  assert.equal((await t.app.inject({ method: 'POST', url, payload: { data: { paid: '10,123456' } } })).statusCode, 200);
  assert.equal((await t.admin.get<RequestDetail>(`/requests/${requestId}`)).body.data.paid, 10_123_456);
});

test('сумма с личной валютой не показывается тому, кому личные данные закрыты', async () => {
  const lead = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const p = await publish({
    form: [{ id: 'cur', name: 'Валюта ставки', type: 'currency', personal: true }, { id: 'rate', name: 'Ставка', type: 'money', currencyField: 'cur' }, { id: 'job', name: 'Должность', type: 'text' }],
    steps: [task({ id: 'x' })],
  });
  const { requestId, taskId } = await start(lead, p, { cur: 'USDT', rate: '100', job: 'Дизайнер' });
  assert.deepEqual((await lead.get<RequestDetail>(`/requests/${requestId}`)).body.fields.map((f) => f.id), ['job']);
  assert.deepEqual((await lead.get<TaskDetail>(`/tasks/${taskId}`)).body.context.map((c) => c.field.id), ['job']);
  assert.deepEqual((await t.admin.get<RequestDetail>(`/requests/${requestId}`)).body.fields.map((f) => f.id), ['cur', 'rate', 'job']);
});

test('выданные строки: правка, готово, возврат и задача после них', async () => {
  const base = await t.id('bases', 'accounts');
  for (let i = 0; i < 3; i++) assert.equal((await t.admin.post(`/bases/${base}/rows`, { data: { acc_name: `Аккаунт ${i}`, acc_status: 'active' } })).status, 200);
  const junior = await t.user({ roles: ['junior'], team: 'Команда 1' });
  const other = await t.user({ roles: ['junior'], team: 'Команда 1' });
  const give: IssueStep = { id: 'give', kind: 'issue', baseId: base, filter: everything, who: { kind: 'starter' }, perTake: 3, perDay: null, repeat: 'once', scope: [], cooldownDays: null, order: 'old', returnHours: 5, short: 'partial', exclusive: true, editable: ['acc_note'] };
  const p = await publish({ steps: [give, task({ id: 'do' }), task({ id: 'end' })] });
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'process', ${p}, ${t.sql.json({ start: true, watch: 'own', edit: false })} from roles where key = 'junior'`;
  const { taskId } = await start(junior, p);
  const rows = async () => (await junior.get<TaskDetail>(`/tasks/${taskId}`)).body.issued[0].rows;
  const [a, b, c] = await rows();
  assert.ok(a.returnAt);
  assert.equal((await junior.patch(`/issued/${a.id}`, { data: { acc_note: 'проверен' } })).body.data.acc_note, 'проверен');
  assert.equal((await junior.patch(`/issued/${a.id}`, { data: { acc_name: 'чужое' } })).status, 403);
  assert.equal((await other.patch(`/issued/${a.id}`, { data: { acc_note: 'не моё' } })).status, 404);
  assert.equal((await junior.post(`/issued/${a.id}/done`)).status, 200);
  assert.equal((await junior.post(`/issued/${b.id}/return`)).status, 200);
  assert.equal((await junior.post(`/issued/${a.id}/done`)).status, 409, 'готовую строку второй раз не отмечают');
  const now = await rows();
  assert.deepEqual(now.map((r) => r.status), ['done', 'returned', 'active']);
  assert.deepEqual(now[1].data, {}, 'возвращённую строку сотрудник больше не видит');
  assert.equal(now[2].id, c.id);
  const next = await junior.post(`/tasks/${taskId}/complete`, { data: {} });
  assert.ok(next.body.taskId, 'следующая задача открывается сразу');
});

test('решение списком: у одной задачи не заполнена форма, остальные приняты', async () => {
  const lead = await t.user({ roles: ['lead'], team: 'Команда 2' });
  const ask = (form: FieldDef[]): ApprovalStep => ({ id: 'ok', kind: 'approval', who: { kind: 'starter' }, action: 'подтверждает', form, mode: 'one', due: null, reject: null, watchers: [] });
  const [easy, strict] = [await publish({ steps: [ask([])] }), await publish({ steps: [ask([{ id: 'why', name: 'Основание', type: 'text', required: true }])] })];
  const first = await start(lead, easy);
  const second = await start(lead, strict);
  const cards = (await lead.get<TaskCard[]>('/tasks')).body;
  assert.deepEqual(new Set(cards.map((c) => c.kind)), new Set(['approval']));
  assert.equal((await lead.post('/tasks/decide', { ids: cards.map((c) => c.id), ok: false, comment: '' })).status, 400, 'отказ без причины не принимается');
  const r = (await lead.post('/tasks/decide', { ids: cards.map((c) => c.id), ok: true })).body;
  assert.deepEqual(r.done, [first.taskId]);
  assert.deepEqual(r.failed.map((f: { id: string }) => f.id), [second.taskId]);
  assert.deepEqual((await lead.get<TaskCard[]>('/tasks')).body.map((c) => c.id), [second.taskId]);
});

const letJunior = (p: string) => t.sql`insert into grants (role_id, object, object_id, rights) select id, 'process', ${p}, ${t.sql.json({ start: true, watch: 'own', edit: false })} from roles where key = 'junior'`;
const draftOf = async (u: Client, place: string) => (await u.get<{ draft: SavedDraft | null }>(`/drafts/one?${place}`)).body.draft;

test('черновик задачи: хранится как набрали, виден только автору и исчезает вместе с задачей', async () => {
  const [one, two, lead] = [await t.user({ roles: ['junior'], team: 'Команда 1' }), await t.user({ roles: ['junior'], team: 'Команда 1' }), await t.user({ roles: ['lead'], team: 'Команда 1' })];
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  const p = await publish({ steps: [task({ id: 'x', form: [{ id: 'sum', name: 'Сумма', type: 'money', required: true }, { id: 'note', name: 'Итог', type: 'long', required: true }] })] });
  await letJunior(p);
  const { taskId, requestId } = await start(one, p);
  const at = `taskId=${taskId}`;
  // Незаконченная сумма и пустое обязательное поле для черновика не ошибка. Незнакомое поле отбрасывается.
  assert.equal((await one.put('/drafts', { taskId, data: { sum: '1500,', чужое: 1 }, last: 'sum' })).status, 200);
  assert.deepEqual((await draftOf(one, at))?.data, { sum: '1500,' });
  const [card] = (await one.get<DraftCard[]>('/drafts')).body;
  assert.deepEqual([card.kind, card.taskId, card.filled, card.total, card.last], ['task', taskId, 1, 2, 'Сумма']);
  for (const other of [two, lead, t.admin]) {
    assert.equal((await other.get(`/drafts/one?${at}`)).status, 404, 'чужой черновик не открывает никто, даже администратор');
    assert.equal((await other.put('/drafts', { taskId, data: { note: 'подмена' } })).status, 404);
    assert.ok(!(await other.get<DraftCard[]>('/drafts')).body.some((d) => d.taskId === taskId));
  }
  // Задачу передали: новый исполнитель начинает с чистой формы.
  assert.equal((await lead.post(`/tasks/${taskId}/reassign`, { userId: two.id })).status, 200);
  assert.equal(await draftOf(two, at), null);
  assert.equal((await two.put('/drafts', { taskId, data: { note: 'почти' } })).status, 200);
  assert.equal((await two.post(`/tasks/${taskId}/complete`, { data: { sum: '10', note: 'всё' } })).status, 200);
  assert.equal((await t.sql`select 1 from drafts where task_id = ${taskId}`).length, 0, 'с задачей ушли черновики обоих');
  assert.equal((await two.put('/drafts', { taskId, data: { note: 'поздно' } })).status, 409);
  assert.equal((await t.admin.get<RequestDetail>(`/requests/${requestId}`)).body.status, 'done');
});

test('черновик запуска: закрытую строку в него не вписать, запуск его удаляет', async () => {
  const junior = await t.user({ roles: ['junior'], team: 'Команда 1' });
  const base = await t.id('bases', 'partners');
  const row = (await t.admin.post(`/bases/${base}/rows`, { data: { pt_name: 'Тайный партнёр' } })).body;
  const rowId = row.id ?? row.row.id;
  const p = await publish({ form: [{ id: 'who', name: 'Партнёр', type: 'link', linkBaseId: base }, { id: 'text', name: 'Что нужно', type: 'text', required: true }], steps: [task({ id: 'x' })] });
  assert.equal((await junior.put('/drafts', { processId: p, data: { text: 'а' } })).status, 404, 'без права на запуск нет и черновика');
  await letJunior(p);
  assert.equal((await junior.put('/drafts', { processId: p, data: { who: [rowId] } })).status, 400);
  assert.equal(await draftOf(junior, `processId=${p}`), null);
  assert.equal((await junior.put('/drafts', { processId: p, data: { text: 'Договор' }, last: 'text' })).status, 200);
  assert.equal((await junior.put('/drafts', { processId: p, data: { text: 'Договор и счёт' }, last: 'text' })).status, 200);
  const cards = (await junior.get<DraftCard[]>('/drafts')).body;
  assert.deepEqual(cards.map((c) => [c.kind, c.processId, c.filled, c.total]), [['start', p, 1, 2]]);
  assert.equal((await junior.post(`/processes/${p}/start`, { data: {} })).status, 400);
  assert.equal((await draftOf(junior, `processId=${p}`))?.data.text, 'Договор и счёт', 'неудачный запуск черновик не трогает');
  await start(junior, p, { text: 'Договор и счёт' });
  assert.deepEqual((await junior.get<DraftCard[]>('/drafts')).body, []);
});

test('«Продолжить» показывает начатые строки, а убранное возвращается только с новой работой', async () => {
  const base = await t.id('bases', 'accounts');
  for (let i = 0; i < 2; i++) await t.admin.post(`/bases/${base}/rows`, { data: { acc_name: `Для продолжения ${i}`, acc_status: 'check' } });
  const junior = await t.user({ roles: ['junior'], team: 'Команда 1' });
  const filter = { match: 'all' as const, items: [{ id: 'c', field: 'acc_status', op: 'eq' as const, value: 'check' }] };
  const p = await publish({ steps: [{ id: 'give', kind: 'issue', baseId: base, filter, who: { kind: 'starter' }, perTake: 2, perDay: null, repeat: 'free', scope: [], cooldownDays: null, order: 'old', returnHours: null, short: 'partial', exclusive: true, editable: ['acc_note'] }, task({ id: 'do' })] });
  await letJunior(p);
  const { taskId } = await start(junior, p);
  const cards = async () => (await junior.get<DraftCard[]>('/drafts')).body.map((c) => [c.rowsDone, c.rowsTotal]);
  assert.deepEqual(await cards(), [], 'к задаче ещё не приступали');
  const rows = (await junior.get<TaskDetail>(`/tasks/${taskId}`)).body.issued[0].rows;
  await junior.post(`/issued/${rows[0].id}/done`);
  assert.deepEqual(await cards(), [[1, 2]]);
  assert.equal((await junior.del(`/drafts?taskId=${taskId}`)).status, 200);
  assert.deepEqual(await cards(), []);
  await junior.post(`/issued/${rows[1].id}/done`);
  assert.deepEqual(await cards(), [[2, 2]]);
});

test('«Не получается»: сообщение, метка и история, а работа её снимает', async () => {
  const [junior, lead, owner] = [await t.user({ roles: ['junior'], team: 'Команда 3', name: 'Айдар' }), await t.user({ roles: ['lead'], team: 'Команда 3' }), await t.user({ roles: ['tester'] })];
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 3'`;
  const p = await publish({ steps: [task({ id: 'x', form: [{ id: 'note', name: 'Итог', type: 'long' }] })] });
  await t.sql`update processes set owner_ids = ${[owner.id]}::uuid[] where id = ${p}`;
  await letJunior(p);
  const { taskId, requestId } = await start(junior, p);
  await junior.put('/drafts', { taskId, data: { note: 'начал' } });
  assert.equal((await lead.post(`/tasks/${taskId}/stuck`, { note: 'за него' })).status, 404);
  assert.equal((await junior.post(`/tasks/${taskId}/stuck`, { note: ' ' })).status, 400);
  // Два нажатия сразу дают одно сообщение.
  const twice = await Promise.all([1, 2].map(() => junior.post(`/tasks/${taskId}/stuck`, { note: 'Сайт не открывается', pass: true })));
  assert.deepEqual(twice.map((r) => r.status).sort(), [200, 409]);
  await t.settle();
  const told = await t.sql<{ user_id: string }[]>`select user_id from notifications where kind = 'stuck' and link = ${`/requests/${requestId}`}`;
  assert.deepEqual(new Set(told.map((x) => x.user_id)), new Set([lead.id, owner.id]));
  assert.equal(told.length, 2);
  const mark = async () => (await junior.get<TaskCard[]>('/tasks')).body.find((c) => c.id === taskId)?.blocked ?? null;
  assert.deepEqual([(await mark())?.note, (await mark())?.pass], ['Сайт не открывается', true]);
  const seen = (await lead.get<RequestDetail>(`/requests/${requestId}`)).body;
  assert.equal(seen.now[0].blocked?.note, 'Сайт не открывается');
  assert.equal(seen.log.find((l) => l.kind === 'stuck')?.comment, 'Сайт не открывается');
  await junior.put('/drafts', { taskId, data: { note: 'начал' } });
  assert.ok(await mark(), 'повтор того же черновика это ещё не работа');
  assert.equal((await junior.put('/drafts', { taskId, data: { note: 'начал, сайт ожил' } })).body.resumed, true);
  assert.equal(await mark(), null);
  await junior.post(`/tasks/${taskId}/stuck`, { note: 'Снова упал' });
  await junior.post(`/tasks/${taskId}/complete`, { data: { note: 'готово' } });
  const [row] = await t.sql`select blocked_at, blocked_note from tasks where id = ${taskId}`;
  assert.deepEqual([row.blocked_at, row.blocked_note], [null, null]);
});

test('название заявки дополняется, когда на шаге заполнили поле, из которого оно состоит', async () => {
  const lead = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const p = await publish({ title: 'Платёж: {{data.what}}', steps: [task({ id: 'ask', form: [{ id: 'what', name: 'За что платим', type: 'text', required: true }] }), task({ id: 'pay' })] });
  const { taskId } = await start(lead, p);
  const next = (await lead.post(`/tasks/${taskId}/complete`, { data: { what: 'Аренда' } })).body.taskId;
  assert.equal((await lead.get<TaskCard[]>('/tasks')).body.find((c) => c.id === next)?.requestTitle, 'Платёж: Аренда');
});
