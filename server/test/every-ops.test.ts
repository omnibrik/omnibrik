// Операции API и ИИ-агента, которых не называл ни один тест. У каждой: успех, чужой ключ, негодный ввод, несуществующий номер и повтор.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { everything } from '@crm/shared/fields';
import { EXTRA_IDS } from '@crm/shared/operations';
import type { Step } from '@crm/shared/process';
import { addDays } from '@crm/shared/report';
import { emptyCommission } from '@crm/shared/motivation';
import { FULL_BASE } from '@crm/shared/rights';
import { newSlot } from '@crm/shared/slots';
import { config } from '../src/config.ts';
import { listOperations, listScopes } from '../src/core/operations.ts';
import { systemIdle } from '../src/modules/system/tick.ts';
import { ownVersion } from '../src/modules/system/version.ts';
import { makeKey, makeRole, type Key } from './api-kit.ts';
import { NOWHERE } from './every-kit.ts';
import { closeSandbox } from '../src/modules/engine/code/sandbox.ts';
import { roleFor } from './guard-kit.ts';
import { draft, each, finished, makeBase, ok, papersIdle, publish, savePaper, shop, start, testApp, turn, until, type Client, type TestApp } from './papers-kit.ts';
import { example, put } from './plugins-kit.ts';
import { body, monday, put as shifts, today, workdays } from './shifts-kit.ts';
import * as deals from './motivation-kit.ts';
import { fakeSender } from './signin-kit.ts';
import * as tele from './telegram-kit.ts';
import { ai, connect, fakeService, type FakeService } from './connections-kit.ts';

let t: TestApp;
let boss: Key;
let nobody: Key;
let ann: Client;
let bob: Client;
let lead: Client;
let [annKey, bobKey]: Key[] = [];
let dir: string;
let service: FakeService;
const was = { systemDir: config.systemDir, dataDir: config.dataDir };
const whole = () => ({ scopes: Object.fromEntries(listScopes().map((s) => [s.id, { '*': 'remove' as const }])) });
before(async () => {
  t = await testApp();
  await makeRole(t, 'Ключи', []);
  boss = await makeKey(t, t.admin, { ...whole(), extras: [...EXTRA_IDS] });
  nobody = await makeKey(t, await t.user({ roles: ['Ключи'], name: 'Посторонний' }), whole());
  lead = await t.user({ roles: ['lead', 'Ключи'], team: 'Команда 1', name: 'Лида' });
  ann = await t.user({ roles: ['sales', 'Ключи'], team: 'Команда 1', name: 'Анна' });
  bob = await t.user({ roles: ['sales', 'Ключи'], team: 'Команда 1', name: 'Боб' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  annKey = await makeKey(t, ann, whole());
  bobKey = await makeKey(t, bob, whole());
  await workdays(t);
});
after(async () => {
  await papersIdle();
  await systemIdle();
  Object.assign(config, was);
  await t.close();
  await closeSandbox();
  await service?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const seen = new Set<string>();
/** Отказы, одинаковые для всех операций: лишнее поле, несуществующий номер и чужой ключ. gone: какие поля подменить. */
async function refuses(op: string, good: Record<string, unknown>, gone: Record<string, unknown> = {}, closed = true): Promise<void> {
  seen.add(op);
  const said = async (key: Key, input: object, codes: number[], what: string) => {
    const r = await key.call(op, input);
    assert.ok(codes.includes(r.status), `${op}, ${what}: ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
    assert.match(r.body.error.message, /[а-яё]/i, `${op}, ${what}`);
  };
  await said(boss, { ...good, лишнее: 1 }, [400], 'лишнее поле');
  for (const name of listOperations().find((o) => o.id === op)!.input.keyof().options as string[]) if (name in good) await said(boss, { ...good, [name]: [[]] }, [400], `${name} не того вида`);
  if (Object.keys(gone).length) await said(boss, { ...good, ...gone }, [400, 403, 404, 409, 422], 'несуществующий номер');
  if (closed) await said(nobody, good, [403, 404], 'чужой ключ');
}
const again = async (key: Key, op: string, input: object, codes: number[]) => {
  const r = await key.call(op, input);
  assert.ok(codes.includes(r.status), `${op}, повтор: ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
};
const openTask = async (request: string): Promise<string> => (await t.sql`select id from tasks where request_id = ${request} and status = 'open' order by created_at desc limit 1`)[0].id;
const work = (id: string, who: Client, more: object = {}): Step => ({ id, kind: 'task', who: { kind: 'user', userId: who.id }, action: 'проверяет', form: [], due: null, late: 'remind', watchers: [], ...more }) as Step;

test('задача: прочитать инструкцию, решить, открыть скрытое, снять помеху', async () => {
  const guide = { show: true, blocks: [{ id: 'b1', kind: 'text', text: 'Откройте договор' }], checks: [], must: true, rev: 1 };
  const p = await publish(t, { form: [{ id: 'phone', name: 'Телефон', type: 'phone', mask: 4 }], steps: [
    work('one', ann, { guide, form: [{ id: 'note', name: 'Заметка', type: 'text' }] }),
    { ...work('two', ann), kind: 'approval', mode: 'one', reject: null } as unknown as Step,
  ] } as never);
  const request = await start(t.admin, p, { data: { phone: '+12025550123' } });
  const task = await openTask(request);
  await refuses('tasks.learn', { task }, { task: NOWHERE });
  await again(bobKey, 'tasks.learn', { task }, [403, 404]);
  assert.deepEqual([await annKey.ok('tasks.learn', { task }), await annKey.ok('tasks.learn', { task })], [{ read: 1 }, { read: 0 }]);

  await annKey.ok('tasks.stuck', { task, note: 'Нет договора' });
  await refuses('tasks.resume', { task }, { task: NOWHERE });
  assert.equal((await annKey.ok('tasks.resume', { task })).id, task);
  await again(annKey, 'tasks.resume', { task }, [200, 409]);

  await refuses('requests.reveal', { request, field: 'Телефон' }, { request: NOWHERE });
  assert.equal((await boss.ok('requests.reveal', { request, field: 'Телефон' })).value, '+12025550123');
  await again(boss, 'requests.reveal', { request, field: 'Нет такого' }, [400, 404]);
  await again(boss, 'requests.reveal', { field: 'Телефон' }, [400]);
  await refuses('messages.request', { request }, { request: NOWHERE });
  assert.deepEqual((await boss.ok('messages.request', { request })).messages, []);

  await annKey.ok('tasks.complete', { task, fields: { Заметка: 'Готово' } });
  const next = await openTask(request);
  await refuses('tasks.decide', { task: next, approve: true }, { task: NOWHERE });
  await again(annKey, 'tasks.decide', { task: next, approve: false }, [400]);
  assert.deepEqual(await annKey.ok('tasks.decide', { task: next, approve: true }), { request, next: null });
  await again(annKey, 'tasks.decide', { task: next, approve: true }, [403, 404, 409]);
});

test('выданная строка, остановка обработки строк и повтор упавшего шага', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' }, Почта: { type: 'text' }, Итог: { type: 'email' } });
  for (const x of ['Вера', 'Глеб', 'Дина']) await b.add({ Имя: x, Почта: 'не почта' });
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'base', ${b.id}, ${t.sql.json(FULL_BASE as never)} from roles where key = 'sales'`;
  const give = await publish(t, { steps: [{ id: 'give', kind: 'issue', baseId: b.id, filter: everything, who: { kind: 'user', userId: ann.id }, perTake: 1, perDay: null, repeat: 'once', scope: [], cooldownDays: null, order: 'old', returnHours: null, short: 'partial', exclusive: true, editable: [b.f.Имя] }, work('then', ann)] } as never);
  await start(t.admin, give);
  await turn(t);
  const taken = async () => (await t.sql`select id::int as id, row_id, status from issued_rows where user_id = ${ann.id} order by id`).at(-1)!;
  const row = await taken();
  await refuses('tasks.row', { issued: row.id, fields: { Имя: 'Вера Иванова' } }, { issued: 999_999 });
  await again(bobKey, 'tasks.row', { issued: row.id, state: 'done' }, [403, 404]);
  await again(annKey, 'tasks.row', { issued: row.id, fields: { Имя: 'Вера' }, state: 'returned' }, [400]);
  assert.deepEqual(await annKey.ok('tasks.row', { issued: row.id, fields: { Имя: 'Вера Иванова' }, state: 'done' }), { issued: row.id, state: 'done' });
  assert.deepEqual([(await taken()).status, (await b.row(row.row_id)).Имя], ['done', 'Вера Иванова']);
  await again(annKey, 'tasks.row', { issued: row.id, state: 'done' }, [200, 403, 404, 409]);

  const child = await publish(t, { start: { kind: 'row', baseId: b.id, on: 'create', filter: { match: 'all', items: [{ id: 'c', field: b.f.Имя, op: 'eq', value: 'никогда' }] } }, steps: [work('look', ann)] } as never);
  const many = await publish(t, { steps: [each({ id: 'all', baseId: b.id, steps: [{ id: 'ask', kind: 'subprocess', processId: child, wait: true, inputs: [] }] })] } as never);
  const request = await start(t.admin, many);
  for (let i = 0; i < 3; i++) await turn(t);
  await refuses('requests.stop.rows', { request }, { request: NOWHERE });
  assert.deepEqual(await boss.ok('requests.stop.rows', { request }), { id: request, skipped: 3 });
  await again(boss, 'requests.stop.rows', { request }, [409]);

  // Шаг пишет в поле «Почта» не почту и падает. Исправили данные: повтор идёт дальше.
  const broken = await publish(t, { form: [{ id: 'mail', name: 'Почта', type: 'text' }], steps: [{ id: 'save', kind: 'record', op: 'create', baseId: b.id, target: 'source', filter: everything, set: [{ fieldId: b.f.Итог, value: { ref: 'data.mail' } }] }] } as never);
  const failed = await start(t.admin, broken, { data: { mail: 'не почта' } });
  await turn(t);
  await refuses('requests.retry', { request: failed }, { request: NOWHERE });
  await t.sql`update requests set data = data || ${t.sql.json({ mail: 'client@example.com' })} where id = ${failed}`;
  assert.equal((await boss.ok('requests.retry', { request: failed })).id, failed);
  await finished(t, failed);
  await again(boss, 'requests.retry', { request: failed }, [409]);
});

test('документ: найти, посмотреть, попросить согласие и отозвать просьбу', async () => {
  const s = await shop(t);
  await s.item('Стол', 1, 100);
  fakeSender('email', 'email');
  await savePaper(t, s.invoice(), 'Договор проверки');
  const row = s.order;
  await refuses('documents.find', { row }, { row: NOWHERE });
  await again(boss, 'documents.find', {}, [400]);
  await again(boss, 'documents.find', { row, request: NOWHERE }, [400]);
  assert.ok((await boss.ok('documents.find', { row })).templates.some((x: any) => x.name === 'Договор проверки'));
  const { id: document } = await boss.ok('documents.create', { template: 'Договор проверки', row });
  const ready = () => until(t, 'документ готов', async () => (await boss.ok('documents.get', { document })).status === 'ready');
  await ready();
  await refuses('documents.get', { document }, { document: NOWHERE });
  assert.equal((await boss.ok('documents.get', { document })).status, 'ready');
  // Готовый документ собирать заново незачем.
  await refuses('documents.retry', { document }, { document: NOWHERE });
  await again(boss, 'documents.retry', { document }, [409]);
  await t.sql`update documents set status = 'failed', error = 'Проверка' where id = ${document}`;
  assert.equal((await boss.ok('documents.retry', { document })).id, document);
  await ready();

  await refuses('documents.consent', { document, address: 'client@example.com' }, { document: NOWHERE });
  await again(boss, 'documents.consent', { document, address: 'не почта' }, [400]);
  const asked = await boss.ok('documents.consent', { document, address: 'client@example.com' });
  assert.equal(asked.state, 'open');
  const days = async (id: string) => Math.round((await t.sql`select extract(epoch from expires_at - created_at) / 86400 as n from document_consents where id = ${id}`)[0].n);
  assert.notEqual(await days(asked.id), 3);
  await refuses('documents.recall', { consent: asked.id }, { consent: NOWHERE });
  assert.deepEqual(await boss.ok('documents.recall', { consent: asked.id }), { ok: true });
  await again(boss, 'documents.recall', { consent: asked.id }, [200, 409]);
  assert.equal((await boss.ok('documents.get', { document })).consents[0].state, 'closed');
  // Сколько живёт ссылка, решает компания.
  await ok(t.admin.put('/choices/consentDays', { value: 3 }));
  assert.equal(await days((await boss.ok('documents.consent', { document, address: 'client@example.com' })).id), 3);
});

test('смены за себя: свои, свободная и обмен', async () => {
  const day = addDays(monday(), 1);
  const [free, mine] = [(await shifts(lead, { ...body(null, day, '09:00', '18:00'), teamId: (await t.sql`select id from teams where name = 'Команда 1'`)[0].id }))[0], (await shifts(lead, body(ann.id, addDays(day, 1), '09:00', '18:00')))[0]];
  const period = { from: day, to: addDays(day, 6) };
  await refuses('schedule.mine', period, {}, false);
  await again(annKey, 'schedule.mine', { from: period.to, to: period.from }, [400]);
  const got = await annKey.ok('schedule.mine', period);
  assert.deepEqual([got.shifts.map((x: any) => x.id), got.free.map((x: any) => x.id)], [[mine], [free]]);
  assert.deepEqual((await nobody.ok('schedule.mine', period)).shifts, []);
  await refuses('schedule.take', { shift: free }, { shift: NOWHERE }, false);
  await again(nobody, 'schedule.take', { shift: free }, [400, 403, 404]);
  assert.equal(typeof (await annKey.ok('schedule.take', { shift: free })).asked, 'boolean');
  await again(annKey, 'schedule.take', { shift: free }, [403, 404, 409]);
  await refuses('schedule.swap', { shift: mine, to: 'Боб' }, { shift: NOWHERE });
  await again(bobKey, 'schedule.swap', { shift: mine }, [403, 404]);
  await again(annKey, 'schedule.swap', { shift: mine, to: 'Никто' }, [400, 404, 409]);
  const { ask } = await annKey.ok('schedule.swap', { shift: mine, to: 'Боб', note: 'К врачу' });
  assert.ok(ask);
  await again(annKey, 'schedule.swap', { shift: mine, to: 'Боб' }, [409]);
  assert.ok((await bobKey.ok('schedule.mine', period)).asks.some((x: any) => x.id === ask));
  assert.ok(today());
});

test('люди и деньги: предел, сигнал, первый уровень, комиссия', async () => {
  const b = await makeBase(t, { Имя: { type: 'text' } });
  const rows = [await b.add({ Имя: 'Анна' }), await b.add({ Имя: 'Борис' })];
  await roleFor(t, 'every_ops_limit', b.id, { view: 'all', limits: { card: { day: 1 } } });
  const u = await t.user({ roles: ['every_ops_limit'] });
  await ok(u.get(`/rows/${rows[0]}`));
  assert.equal((await u.get(`/rows/${rows[1]}`)).status, 429);
  await t.settle();
  const [{ id: limit }] = await t.sql`select id from view_limits where user_id = ${u.id}`;
  await refuses('guard.raise', { limit, extra: 1 }, { limit: NOWHERE });
  await again(boss, 'guard.raise', { limit, extra: 0 }, [400]);
  assert.equal((await boss.ok('guard.raise', { limit, extra: 1 })).id, limit);
  await ok(u.get(`/rows/${rows[1]}`));
  const [{ id }] = await t.sql`insert into view_alerts (user_id, day, reasons) values (${u.id}, current_date, '[]') returning id`;
  await refuses('guard.seen', { alert: id }, { alert: NOWHERE });
  assert.equal((await boss.ok('guard.seen', { alert: id })).id, id);
  assert.ok((await t.sql`select seen_at from view_alerts where id = ${id}`)[0].seen_at);

  const role = (await t.sql`select id from roles where key = 'sales'`)[0].id;
  const line = (await ok(t.admin.post('/motivation/lines', { name: 'Проверка уровней', roleId: role }))).id;
  await ok(t.admin.post('/motivation/grades', { lineId: line, name: 'Первый' }));
  await refuses('motivation.fill', { line: 'Проверка уровней' }, { line: 'Нет такой' });
  assert.ok((await boss.ok('motivation.fill', { line: 'Проверка уровней' })).people >= 2);
  assert.equal((await boss.ok('motivation.fill', { line })).people, 0, 'второй раз ставить некому');

  const deal = await deals.publish(t, 'Сделка с комиссией', deals.DEAL);
  const rule = (await ok(t.admin.post('/motivation/rules', { name: 'За сделку', def: { ...emptyCommission(), processes: [deal], who: 'starter', how: 'percent', of: ['data.sum'], rate: 5 } }))).id;
  await ok(t.admin.post(`/motivation/rules/${rule}/on`));
  const closed = await deals.close(t, ann, deal, { cur: 'USD', sum: '100' });
  const [{ id: commission }] = await deals.rowsOf(t, closed);
  await refuses('motivation.commission', { commission, action: 'reverse', reason: 'Возврат' }, { commission: NOWHERE });
  await again(boss, 'motivation.commission', { commission, action: 'reverse' }, [400]);
  await again(boss, 'motivation.commission', { commission, action: 'retry' }, [409]);
  assert.equal((await boss.ok('motivation.commission', { commission, action: 'reverse', reason: 'Возврат' })).id, commission);
  await again(boss, 'motivation.commission', { commission, action: 'reverse', reason: 'Возврат' }, [409]);
});

test('объявление и статья возвращаются автору, сервис и личные данные', async () => {
  for (const [id, value] of [['newsLead', 'check'], ['kbCheck', true]]) await ok(t.admin.put(`/choices/${id}`, { value }));
  const news = await ok(lead.post('/news', { title: 'Проверка возврата', text: 'Собираемся в пятницу', audience: { everyone: false, roles: [], teams: [await t.id('teams', 'Команда 1')] }, pinned: false, must: false, reactions: true, comments: true, when: 'now' }));
  assert.equal(news.asked, true);
  await refuses('news.return', { news: news.id, comment: 'Уточните дату' }, { news: NOWHERE });
  assert.equal((await boss.ok('news.return', { news: news.id, comment: 'Уточните дату' })).id, news.id);
  await again(boss, 'news.return', { news: news.id, comment: 'Уточните дату' }, [409]);

  const section = (await ok(t.admin.post('/knowledge/sections', { name: 'Проверка', writers: { everyone: true } }))).id;
  const article = (await ok(ann.post('/knowledge/articles', { sectionId: section, title: 'Проверка возврата' }))).id;
  const { rev } = await ok(ann.put(`/knowledge/articles/${article}/draft`, { title: 'Проверка возврата', text: 'Как мы работаем', rev: (await ok(ann.get(`/knowledge/articles/${article}`))).draft.rev, over: false }));
  assert.equal((await ok(ann.post(`/knowledge/articles/${article}/publish`, { rev, again: false }))).asked, true);
  await refuses('knowledge.return', { article, comment: 'Добавьте пример' }, { article: NOWHERE });
  assert.equal((await boss.ok('knowledge.return', { article, comment: 'Добавьте пример' })).id, article);
  await again(boss, 'knowledge.return', { article, comment: 'Добавьте пример' }, [409]);

  service = await fakeService([{ name: 'find', title: 'Поиск', description: 'Ищет', schema: { type: 'object', properties: { q: { type: 'string', title: 'Что' } }, required: ['q'] } } as never]);
  const connected = await connect(t, service, ['find']);
  const name = (await t.sql`select name from connections where id = ${connected}`)[0].name;
  await refuses('services.list', { search: name }, {});
  assert.deepEqual((await boss.ok('services.list', { search: name })).services.map((x: any) => x.id), [connected]);
  assert.deepEqual((await boss.ok('services.list', { search: 'такого нет' })).services, []);
  await refuses('services.check', { service: name }, { service: 'Нет такого' });
  assert.equal((await boss.ok('services.check', { service: name })).id, connected);

  const { id: process } = await draft(t, { form: [{ id: 'pass', name: 'Паспорт', type: 'text', personal: true }], steps: [ai({ id: 'x', give: ['data.pass'], fill: [{ id: 'topic', name: 'Тема', type: 'text' }] })] } as never);
  const permit = { process, target: 'ai', ref: 'data.pass', allow: true };
  await refuses('services.permit', permit, { process: 'Нет такого' });
  await again(boss, 'services.permit', { ...permit, ref: 'data.нет' }, [400, 404, 409]);
  assert.equal((await boss.ok('services.permit', permit)).id, process);
  assert.equal((await boss.ok('services.permits')).items?.length ?? 1, 1);
  await boss.ok('services.permit', { ...permit, allow: false });
});

test('обзор: каналы, ящики, отчёты, состояние сервера, свободное время', async () => {
  // Имена каналов видны любому ключу с разрешением «Диалоги», переписки в них нет.
  await refuses('channels.list', {}, {}, false);
  assert.ok((await boss.ok('channels.list')).items.every((x: any) => x.id && x.name));
  await refuses('mail.boxes', {}, {}, false);
  assert.deepEqual((await boss.ok('mail.boxes')).items, []);
  await refuses('reports.list', {}, {}, false);
  assert.ok(Array.isArray((await boss.ok('reports.list')).items));
  assert.deepEqual((await nobody.ok('reports.list')).items, []);
  await refuses('server.state', {}, {});
  assert.ok((await boss.ok('server.state')).database.connections > 0);
  // Поломки программы агент читает вместе с состоянием, а очищает отдельной просьбой.
  await t.sql`insert into crashes (place, reason, source, version, user_id) values ('GET /api/ai', 'нет таблицы', 'server/src/app.ts:1', '1.0.1', ${t.admin.id}), ('Почта', 'обрыв', '', '1.0.1', null)`;
  assert.deepEqual((await boss.ok('server.state')).crashes.map((c: { place: string; times: number }) => [c.place, c.times]).sort(), [['GET /api/ai', 1], ['Почта', 1]]);
  await refuses('server.forget', {}, {});
  assert.deepEqual([await boss.ok('server.forget'), (await boss.ok('server.state')).crashes], [{ count: 2 }, []]);
  // Состояние сообщения сообщает сам модуль: обычному ключу, даже полному, эта операция закрыта.
  seen.add('channels.status');
  for (const key of [boss, nobody]) await again(key, 'channels.status', { channel: 'chat', id: 'm-1', status: 'read' }, [403]);

  const b = await makeBase(t, { Имя: { type: 'text' }, Время: { type: 'datetime', slot: { minutes: 60, gap: 0, hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '12:00' }], off: [], holidays: false, notice: 0, ahead: 30, cancel: 1, choose: true } } } as never);
  await refuses('slots.free', { base: b.id, field: 'Время' }, { base: NOWHERE });
  await again(boss, 'slots.free', { base: b.id, field: 'Имя' }, [400, 404]);
  const { days } = await boss.ok('slots.free', { base: b.id, field: 'Время' });
  assert.ok(days.length > 0 && days.every((d: any) => d.times.length <= 3), JSON.stringify(days).slice(0, 300));
  // Время берут из графика смен, а день просят такой, до которого запись не доходит.
  const duty = await makeBase(t, { Время: { type: 'datetime', slot: { ...newSlot(), when: 'shift', roles: [await t.id('roles', 'lead')], holidays: false, notice: 0 } } } as never);
  for (const base of [b, duty]) {
    assert.deepEqual([(await boss.ok('slots.free', { base: base.id, field: 'Время', from: '9999-12-31' })).days, (await boss.ok('slots.free', { base: base.id, field: 'Время', from: '0001-01-01' })).next !== undefined], [[], true]);
    await again(boss, 'slots.free', { base: base.id, field: 'Время', from: '2027-99-99' }, [400]);
    const late = await t.admin.post(`/bases/${base.id}/rows`, { data: { [base.f['Время' as never]]: '9999-12-31T23:59:59Z' } });
    assert.equal(late.status, 400, JSON.stringify(late.body));
  }
});

test('обновления системы: состояние, новости, просьбы и отмена', async () => {
  dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  for (const x of ['state', 'data']) mkdirSync(resolve(dir, x));
  Object.assign(config, { systemDir: resolve(dir, 'state'), dataDir: resolve(dir, 'data') });
  const now = new Date().toISOString();
  const copy = { id: '20270105-030000-daily', at: now, version: ownVersion().version, kind: 'daily', bytes: 1000, tried: null, away: null };
  writeFileSync(resolve(dir, 'state/state.json'), JSON.stringify({ version: ownVersion().version, since: now, seenAt: now, previous: { version: '0.9.0', backup: copy.id }, job: null }));
  writeFileSync(resolve(dir, 'state/backups.json'), JSON.stringify([copy]));
  for (const op of ['system.state', 'system.news', 'system.rehearsal', 'system.backups']) await refuses(op, {}, {});
  assert.equal((await boss.ok('system.state')).version, ownVersion().version);
  assert.deepEqual(await boss.ok('system.news'), { version: null, care: false, versions: [] });
  assert.deepEqual(await boss.ok('system.rehearsal'), { last: null });
  assert.deepEqual((await boss.ok('system.backups')).items.map((x: any) => x.id), [copy.id]);
  // Новой версии нет, поэтому репетировать и ставить нечего. Вернуть прежнюю можно, пока служба не начала.
  for (const op of ['system.rehearse', 'system.update']) {
    await refuses(op, { version: '9.9.9' }, {});
    await again(boss, op, { version: '9.9.9' }, [400, 404, 409]);
    await again(boss, op, { version: 'что угодно' }, [400]);
  }
  await refuses('system.look', {}, {});
  await again(boss, 'system.look', {}, [200, 400, 409]);
  await refuses('system.back', {}, {});
  const { id } = await boss.ok('system.back');
  await again(boss, 'system.back', {}, [409]);
  await refuses('system.restore', { backup: copy.id }, { backup: '20200101-000000-daily' });
  await again(boss, 'system.restore', { backup: copy.id }, [409]);
  await refuses('system.cancel', { id }, { id: NOWHERE });
  assert.deepEqual(await boss.ok('system.cancel', { id }), { id });
  await again(boss, 'system.cancel', { id }, [404, 409]);
  // Просьбы, которым новая версия не нужна: копия и восстановление.
  for (const [op, input] of [['system.backup', {}], ['system.restore', { backup: copy.id }]] as const) {
    const asked = await boss.ok(op, input);
    assert.deepEqual((await boss.ok('system.state')).waiting.map((x: any) => x.id), [asked.id], op);
    await again(boss, op, input, [409]);
    await boss.ok('system.cancel', { id: asked.id });
  }
});

test('модуль: журнал, секрет, проверка связи, повтор, что останется, удаление', async () => {
  const stock = await example('stock');
  await put(t, stock);
  const module = stock.id as string;
  await refuses('modules.log', { module }, { module: 'нет.такого' });
  assert.ok(Array.isArray((await boss.ok('modules.log', { module, failed: true })).items));
  await refuses('modules.test', { module }, { module: 'нет.такого' });
  assert.equal(typeof (await boss.ok('modules.test', { module })).ok, 'boolean');
  await refuses('modules.secret', { module, setting: 'нет', value: 'x' }, { module: 'нет.такого' });
  await again(boss, 'modules.secret', { module, setting: 'нет такой настройки', value: 'x' }, [400, 404]);
  await refuses('modules.retry', { module, run: NOWHERE }, { module: 'нет.такого' });
  await again(boss, 'modules.retry', { module, run: NOWHERE }, [400]);
  await refuses('modules.removal', { module }, { module: 'нет.такого' });
  const plan = await boss.ok('modules.removal', { module });
  assert.ok(plan.stays.length > 0, 'базы модуля остаются');
  await refuses('modules.remove', { module }, { module: 'нет.такого' });
  await boss.ok('modules.remove', { module });
  await again(boss, 'modules.remove', { module }, [404]);
  await refuses('modules.save', { id: 'test.mine', name: 'Моё', about: 'Проверка', author: 'Автор', pick: ['bases.accounts'] }, { pick: ['bases.net'] });
  assert.equal((await boss.ok('modules.save', { id: 'test.mine', name: 'Моё', about: 'Проверка', author: 'Автор', pick: ['bases.accounts'] })).file.id, 'test.mine');
});

test('обрезанный эмодзи в запросе операции: поиск отвечает, а не падает', async () => {
  for (const query of ['a\ud83d', 'a\u0000b']) for (const [op, input] of [['knowledge.search', { query }], ['reports.list', {}], ['people.list', { search: query }], ['news.create', { title: query, text: 'Текст', draft: true }]] as const) {
    const r = await boss.call(op, input);
    assert.ok(r.status < 500, `${op}: ${JSON.stringify(r.body)}`);
  }
});

test('бот: подключить токеном, проверить, отвязать сотрудника', async () => {
  const url = config.publicUrl;
  config.publicUrl = 'https://crm.example.com';
  const tg = await tele.telegram();
  try {
    const bot = tg.bot(7001, 'team_bot');
    await refuses('telegram.connect', { value: bot.token, kind: 'staff' }, { value: 'не токен' });
    const { id } = await boss.ok('telegram.connect', { value: bot.token, kind: 'staff', name: 'Бот команды' });
    await again(boss, 'telegram.connect', { value: bot.token, kind: 'staff' }, [400, 409]);
    await refuses('telegram.check', { bot: id }, { bot: NOWHERE });
    assert.deepEqual(await boss.ok('telegram.check', { bot: id }), { ok: true, error: null });
    await tele.link(t, tg, ann, bot, 101);
    await refuses('telegram.unlink', { person: ann.id }, { person: NOWHERE });
    await boss.ok('telegram.unlink', { person: ann.id });
    assert.equal((await ok(ann.get('/telegram/mine'))).link, null);
    await again(boss, 'telegram.unlink', { person: ann.id }, [200, 404, 409]);
  } finally {
    config.publicUrl = url;
    await tg.close();
  }
});
