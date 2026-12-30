// Первый день в незнакомой системе: подсказки там, где человек видит систему впервые, и клиент по ссылке знает, когда приходить.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ExternalPage } from '@crm/shared/runtime';
import { emptyDef } from '@crm/shared/process';
import { emptyPaper, type PaperSource, type PaperWorld } from '@crm/shared/papers';
import { paperSample } from '@crm/shared/paper-samples';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => { t = await testApp({ empty: true }); });
after(() => t.close());
const open = async (url: string) => (await t.app.inject({ method: 'GET', url: `/api${url}` })).json();

test('вход подсказывает, где взять первый пароль, только пока в систему никто не вошёл', async () => {
  await t.sql`update users set must_change_password = true`;
  assert.equal((await open('/signin/options')).first, true);
  await t.sql`update users set must_change_password = false`;
  assert.ok(!('first' in (await open('/signin/options'))), 'пароль сменили, подсказка больше не нужна');
  await t.sql`update users set must_change_password = true`;
  await t.user({ roles: ['admin'] });
  assert.ok(!('first' in (await open('/signin/options'))), 'людей двое: временный пароль выдаёт администратор');
  await t.sql`update users set must_change_password = false`;
});

test('страница по ссылке называет часы компании: по ним клиент придёт', async () => {
  await t.admin.put('/settings', { workdays: { ...(await t.admin.get('/settings')).body.workdays, timezone: 'Europe/London' } });
  await t.settle();
  const kind = await t.admin.post('/kinds', { name: 'Основные', icon: 'workflow', color: 'blue', about: '' });
  const p = await t.admin.post('/processes', { name: 'Запись', kindId: kind.body.id, def: { ...emptyDef(), start: { kind: 'link' }, form: [{ id: 'imya', name: 'Имя', type: 'text', required: true }], steps: [{ id: 'zvonok', kind: 'task', who: { kind: 'starter' }, action: 'звонит', form: [], due: null, late: 'remind', watchers: [] }] } });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  const { rev } = (await t.admin.get(`/processes/${p.body.id}`)).body;
  await t.admin.post(`/processes/${p.body.id}/publish`, { rev });
  const { link } = (await t.admin.post(`/processes/${p.body.id}/link`)).body;
  const page: ExternalPage = await open(new URL(link.url).pathname);
  assert.equal(page.zone, 'Europe/London');
});

test('готовый счёт не печатает длинные заметки о клиенте', () => {
  const source: PaperSource = { ...emptyPaper({ kind: 'base', baseId: 'orders' } as PaperSource).source };
  const fields = { orders: [{ id: 'client', name: 'Клиент', type: 'link', linkBaseId: 'clients' }, { id: 'sum', name: 'Сумма', type: 'money' }], clients: [{ id: 'name', name: 'Имя', type: 'text' }, { id: 'phone', name: 'Телефон', type: 'phone' }, { id: 'note', name: 'Комментарий', type: 'long' }] } as const;
  const world = { bases: () => [], base: (id: string) => fields[id as 'orders'], process: () => undefined, titleField: () => 'name', our: [] } as unknown as PaperWorld;
  const text = JSON.stringify(paperSample('invoice', source, world));
  assert.match(text, /phone/);
  assert.doesNotMatch(text, /note/);
});
