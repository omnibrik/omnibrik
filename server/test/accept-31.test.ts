// Приёмка, пункт 31. Процесс меняют в пробной копии, проходят его там под тремя ролями и внедряют. Пока шла проба, наружу не ушёл ни один запрос.
// Чужой сервер настоящий: после внедрения рабочая система пишет ему сама, значит, молчание копии не случайность.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import type { ProcessDef } from '@crm/shared/process';
import { ok, publish, when } from './bricks-kit.ts';
import { json, serve, type Stub } from './connections-kit.ts';
import type { Client } from './helpers.ts';
import { copyApp, type CopyApp, type Tab } from './sandbox-kit.ts';
import { httpIdle, network } from '../src/modules/engine/http.ts';

let t: CopyApp;
let a: Tab;
let shop: Stub;
let process: string;
let [seller, lead, boss]: Client[] = [];
const wait = async <T>(what: string, look: () => Promise<T | null | undefined | false>): Promise<T> => {
  for (let i = 0; i < 100; i++) { const x = await look(); if (x) return x; await sleep(100); }
  return assert.fail(`не дождались: ${what}`);
};
const see = (rest: string, who: Record<string, string>) => ({ who: Object.entries(who).map(([k, show]) => ({ who: k, show })), rest });

const real = { ...network };
before(async () => {
  // Чужой сервис стоит на этом же компьютере, поэтому его адрес разрешён, остальная внутренняя сеть закрыта, как всегда.
  network.isInternal = (ip) => ip !== '127.0.0.1' && real.isInternal(ip);
  shop = await serve((_q, res) => json(res, 200, { ok: true }));
  t = await copyApp();
  a = t.tab(t.admin.cookie);
  seller = await t.user({ roles: ['sales'], team: 'Команда 1', name: 'Продавец Настоящий' });
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Тимлид Настоящий' });
  boss = await t.user({ roles: ['findir'], team: 'Команда 2', name: 'Финдиректор Настоящий' });
  await ok(t.admin.patch(`/teams/${await t.id('teams', 'Команда 1')}`, { leadId: lead.id }));
  process = await publish(t, {
    title: 'Скидка {{data.what}}', form: [{ id: 'what', name: 'Кому', type: 'text', required: true }, { id: 'sum', name: 'Сумма скидки', type: 'number', required: true }],
    steps: [
      { id: 'one', kind: 'approval', who: { kind: 'role', roleId: await t.id('roles', 'lead'), team: 'request' }, action: 'разрешает скидку', form: [], mode: 'one', due: null, reject: null, watchers: [] },
      { id: 'tell', kind: 'http', method: 'POST', url: `${shop.url}/discount`, headers: [], body: '{"who":"{{data.what}}","sum":{{data.sum}}}', secret: null, save: [], onError: 'stop' },
    ] as never,
  });
  await ok(t.admin.put('/grants', { roleId: await t.id('roles', 'sales'), object: 'process', objectId: process, rights: { start: true, watch: 'own', edit: false } }));
  await t.settle();
  const s = await t.make(a, { rows: 'example', limit: 5 });
  assert.deepEqual([s.status, s.error, s.notes], ['ready', null, []]);
});
after(async () => { Object.assign(network, real); await t.close(); await shop.close(); });

test('в копии добавили финдиректора для больших скидок, прошли процесс тремя ролями, внедрили, и он работает у настоящих людей', { timeout: 120_000 }, async () => {
  // Заявка, начатая до внедрения: ей закончиться по прежней версии.
  const old = (await ok(seller.post(`/processes/${process}/start`, { data: { what: 'Старый клиент', sum: 5000 } }))).requestId;
  await t.settle();

  // ——— В копии ———
  await a.enter();
  const p = await ok(a.get(`/processes/${process}`));
  const [one, tell] = p.def.steps;
  const def: ProcessDef = {
    ...p.def, form: [...p.def.form, { id: 'why', name: 'Почему уступаем', type: 'text', see: see('none', { starter: 'full', doers: 'full' }) }],
    steps: [one, {
      id: 'big', kind: 'condition', question: 'Скидка больше 1000?', branches: [
        { id: 'big_yes', label: 'Да', rule: when('data.sum', 'gt', 1000), steps: [{ ...one, id: 'two', who: { kind: 'role', roleId: await t.id('roles', 'findir'), team: 'any' }, action: 'разрешает большую скидку', reject: 'one' }] },
        { id: 'big_no', label: 'Нет', rule: null, steps: [] },
      ],
    }, tell, { id: 'say', kind: 'notify', who: { kind: 'starter' }, text: 'Скидка одобрена: {{data.sum}}' }] as never,
  };
  const { rev } = await ok(a.put(`/processes/${process}/draft`, { rev: p.rev, def }));
  await ok(a.post(`/processes/${process}/publish`, { rev }));
  const { people } = await ok(a.get('/copy/inside'));
  assert.ok(!JSON.stringify(people).includes('Настоящий'), 'настоящих имён в копии нет');
  await a.leave();
  const as = async <T>(who: Client, work: () => Promise<T>): Promise<T> => { await a.enter(who.id); try { return await work(); } finally { await a.leave(); } };
  const task = (id: string) => wait('задача пришла', async () => (await ok<{ id: string; requestId: string }[]>(a.get('/tasks'))).find((x) => x.requestId === id));
  const none = async (id: string) => assert.ok(!(await ok<{ requestId: string }[]>(a.get('/tasks'))).some((x) => x.requestId === id));

  const start = (sum: number) => as(seller, async () => (await ok(a.post(`/processes/${process}/start`, { data: { what: 'Пробный', sum, why: 'обещали-давно-31' } }))).requestId as string);
  const [big, small] = [await start(5000), await start(10)];
  // Тимлид видит заявку и причину, решает оба раза. Финдиректору маленькая не приходит вовсе.
  await as(lead, async () => {
    for (const id of [big, small]) {
      const x = await task(id);
      assert.match(JSON.stringify(await ok(a.get(`/tasks/${x.id}`))), /обещали-давно-31/);
      await ok(a.post(`/tasks/${x.id}/decide`, { ok: true, comment: '', data: {} }));
    }
  });
  await as(boss, async () => {
    const x = await task(big);
    await none(small);
    await ok(a.post(`/tasks/${x.id}/decide`, { ok: false, comment: 'Дорого', data: {} }));
  });
  await as(lead, async () => { const x = await task(big); await ok(a.post(`/tasks/${x.id}/decide`, { ok: true, comment: '', data: {} })); });
  await as(boss, async () => { const x = await task(big); await ok(a.post(`/tasks/${x.id}/decide`, { ok: true, comment: '', data: {} })); });
  await as(seller, async () => {
    for (const id of [big, small]) await wait('заявка закончилась', async () => (await ok(a.get(`/requests/${id}`))).status === 'done');
    await none(big);
  });
  await a.enter();
  const sent = (await ok(a.get('/copy/sent'))).items as { kind: string; to: string; body: string }[];
  assert.equal(sent.filter((x) => x.kind === 'http' && x.to.includes('/discount')).length, 2, 'видно, что ушло бы в сервис');
  await a.leave();
  assert.equal(shop.seen.length, 0, 'а настоящему серверу не пришло ничего');
  assert.equal((await t.sql`select 1 from requests where process_id = ${process}`).length, 1, 'в рабочей системе только своя заявка');

  // ——— Внедрение ———
  const { changes } = await ok(a.get('/copy/changes'));
  assert.equal(changes.length, 1, JSON.stringify(changes.map((c: { title: string }) => c.title)));
  const [{ path }] = changes;
  const plan = await ok(a.post('/copy/plan', { take: { [path]: 'all' }, publish: [path] }));
  assert.deepEqual(plan.problems, []);
  await ok(a.post('/copy/apply', { take: { [path]: 'all' }, publish: [path], stamp: plan.stamp }));
  await t.settle();

  // ——— Настоящие люди ———
  const mine = async (who: Client, id: string) => { await t.settle(); return (await ok<{ id: string; requestId: string }[]>(who.get('/tasks'))).find((x) => x.requestId === id); };
  const decide = async (who: Client, id: string) => { const x = await mine(who, id); assert.ok(x, 'задачи нет'); await who.post(`/tasks/${x.id}/take`); await ok(who.post(`/tasks/${x.id}/decide`, { ok: true, comment: '', data: {} })); await t.settle(); };
  const fresh = (await ok(seller.post(`/processes/${process}/start`, { data: { what: 'Новый клиент', sum: 5000, why: 'постоянный' } }))).requestId;
  await decide(lead, old);
  assert.equal(await mine(boss, old), undefined, 'старая заявка идёт по прежней версии: финдиректора в ней нет');
  await decide(lead, fresh);
  await decide(boss, fresh);
  const done = (id: string) => wait('заявка закончилась', async () => { await t.settle(); await httpIdle(); const r = await ok(t.admin.get(`/requests/${id}`)); assert.ok(!r.error, r.error); return r.status === 'done'; });
  await done(old);
  await done(fresh);
  assert.deepEqual(shop.seen.map((x) => JSON.parse(x.body).who).sort(), ['Новый клиент', 'Старый клиент'], 'рабочая система сервису пишет, пробных среди них нет');
});
