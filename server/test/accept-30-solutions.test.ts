// Приёмка, пункт 30: «к работающей системе можно добавить готовые решения». Каждое решение ставится поверх каждой готовой компании, одно за другим.
// То, что компания уже назвала и настроила, остаётся: ни одна роль не переименована и не потеряла права, «Входящие» смотрят в прежнюю базу клиентов.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import { registerChannel } from '../src/core/channels.ts';
import { BUILTIN } from '../src/modules/config/templates/index.ts';
import { finished, ok, start, testApp, turn, type TestApp } from './bricks-kit.ts';

const SOLUTIONS = ['stock', 'subscriptions', 'newsletter', 'documents', 'payouts'];
const COMPANIES = BUILTIN.map((b) => b.id).filter((id) => !SOLUTIONS.includes(id));
const plan = (t: TestApp, templateId: string) => ok<Plan>(t.admin.post('/config/plan', { templateId, publish: true }));
async function install(t: TestApp, templateId: string): Promise<Plan> {
  const p = await plan(t, templateId);
  assert.deepEqual(p.problems, [], templateId);
  await ok(t.admin.post('/config/apply', { templateId, publish: true, stamp: p.stamp }));
  return p;
}
const all = (t: TestApp) => ok<ConfigDoc>(t.admin.post('/config/export', {}));

test('любое готовое решение ложится на любую компанию и ничего у неё не отнимает', { concurrency: 3 }, async (x) => {
  assert.ok(COMPANIES.length >= 6);
  await Promise.all(COMPANIES.map((company) => x.test(company, async () => {
    const t = await testApp({ empty: true });
    try {
      await install(t, company);
      // Компания поработала с системой: переименовала роль и поменяла описание базы.
      const { parts } = await all(t);
      const [key] = Object.keys(parts.roles as object).filter((k) => k !== 'admin');
      if (key) await ok(t.admin.patch(`/roles/${await t.id('roles', key)}`, { name: 'Наше название' }));
      const before = (await all(t)).parts as Record<string, Record<string, any>>;
      for (const id of SOLUTIONS) {
        const p = await install(t, id);
        const lost = p.changes.flatMap((c) => c.lines.map((line) => `${id}, ${c.title}: ${line}`)).filter((line) => /Лишится|Больше не|Название:/.test(line));
        assert.deepEqual(lost, [], company);
        assert.deepEqual((await plan(t, id)).changes, [], `${id}: второй раз добавлять нечего`);
      }
      const after = (await all(t)).parts as Record<string, Record<string, any>>;
      for (const part of ['roles', 'teams', 'accounts', 'sections', 'reports']) for (const [k, v] of Object.entries(before[part] ?? {})) assert.deepEqual(after[part][k], v, `${company}: ${part}.${k}`);
      for (const [k, b] of Object.entries(before.bases)) for (const [f, v] of Object.entries(b.fields)) assert.deepEqual(after.bases[k].fields[f], v, `${company}: поле ${k}.${f}`);
      for (const [k, p] of Object.entries(before.processes ?? {})) assert.deepEqual(after.processes[k].def, p.def, `${company}: процесс ${k}`);
    } finally {
      await t.close();
    }
  })));
});

test('подписки и рассылка работают в компании, у которой уже есть своя база клиентов: каждому пишут по адресу из его строки', async () => {
  const mails: string[] = [];
  registerChannel({ id: 'probe', name: 'Проверочный канал', icon: 'mail', address: 'email', first: true, limits: { text: 5000, files: 0, fileSize: 0 }, send: async (m: { address: string }) => { mails.push(m.address); } } as never);
  const t = await testApp({ empty: true });
  try {
    await install(t, 'shop');
    const { inbox: _, ...clients } = { inbox: 0, base: await t.id('bases', 'clients') };
    const email = (await ok(t.admin.get(`/bases/${clients.base}`))).fields.find((f: { type: string }) => f.type === 'email')?.id ?? (await ok(t.admin.post(`/bases/${clients.base}/fields`, { name: 'Почта', type: 'email' }))).id;
    const settings = async () => (await t.sql<{ value: { baseId: string } }[]>`select value from settings where key = 'inbox'`)[0]?.value.baseId;
    await ok(t.admin.put('/inbox/settings', { baseId: clients.base, emailField: email, assign: { mode: 'manual' } }));
    assert.equal(await settings(), clients.base);
    for (const id of ['subscriptions', 'newsletter']) await install(t, id);
    await turn(t);
    assert.equal(await settings(), clients.base, '«Входящие» узнают клиентов магазина, как и раньше');

    const add = async (base: string, data: object) => ok(t.admin.post(`/bases/${await t.id('bases', base)}/rows`, { data }));
    for (const [rd_name, rd_email] of [['Анна', 'anna@mail.test'], ['Борис', 'boris@mail.test']]) await add('readers', { rd_name, rd_email, rd_agree: true, rd_topics: ['news'] });
    const id = await start(t.admin, await t.id('processes', 'newsletter'), { data: { nl_name: 'Весна', nl_topic: 'news', nl_text: 'Мы открылись' } });
    const [task] = await ok(t.admin.get('/tasks?tab=approvals'));
    await ok(t.admin.post(`/tasks/${task.id}/decide`, { data: {}, ok: true }));
    await finished(t, id);
    assert.deepEqual(mails.sort(), ['anna@mail.test', 'boris@mail.test']);
  } finally {
    await t.close();
  }
});
