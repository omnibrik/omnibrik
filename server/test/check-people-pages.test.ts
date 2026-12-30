// Объявления, чаты и база знаний, когда человек ушёл, лишился прав или ему закрыли раздел.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { newsTick } from '../src/modules/company/news.ts';
import { careOfArticles } from '../src/modules/knowledge/must.ts';
import type { Client } from './helpers.ts';
import { ok } from './shifts-kit.ts';
import { testApp, type TestApp } from './talk-kit.ts';

let t: TestApp;
let seen = new Map<string, number>();
const told = async (u: Client): Promise<string[]> => {
  const all = (await t.sql<{ text: string; link: string | null }[]>`select text, link from notifications where user_id = ${u.id} order by created_at, id`).map((n) => `${n.text} → ${n.link}`);
  const from = seen.get(u.id) ?? 0;
  seen = new Map(seen).set(u.id, all.length);
  return all.slice(from);
};
before(async () => { t = await testApp(); });
after(() => t.close());

test('запланированное объявление бывшего руководителя: само не выходит, и об этом знает тот, кто ведёт объявления', async () => {
  const [lead, member] = [await t.user({ roles: ['lead'], team: 'Команда 2', name: 'Лида' }), await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Пётр' })];
  const team = await t.id('teams', 'Команда 2');
  ok(await t.admin.patch(`/teams/${team}`, { leadId: lead.id }));
  const plan = async (title: string) => ok(await lead.post('/news', { title, text: 'Текст', audience: { teams: [team] }, when: new Date(Date.now() + 3_600_000).toISOString() })).id as string;
  const due = (id: string) => t.sql`update news set publish_at = now() - interval '1 minute' where id = ${id}`;
  const good = await plan('Пока руковожу');
  await due(good);
  await newsTick(t.sql);
  assert.deepEqual(await told(member), [`Объявление: «Пока руковожу» → /company/news/${good}`]);

  const late = await plan('После перевода');
  ok(await t.admin.patch(`/teams/${team}`, { leadId: null }));
  await told(t.admin);
  await due(late);
  await newsTick(t.sql);
  assert.deepEqual(await told(member), []);
  assert.deepEqual(await told(t.admin), [`Объявление «После перевода» не вышло: его автор больше не пишет этим людям. Проверьте и опубликуйте сами → /company/news/${late}`]);
  const n = ok(await t.admin.get(`/news/${late}`));
  assert.equal(n.state, 'draft');
  ok(await t.admin.patch(`/news/${late}`, { title: n.title, text: n.text, audience: n.audience, rev: n.rev, when: 'now' }));
  assert.equal((await told(member)).length, 1, 'после проверки его публикуют');
});

test('личный чат: вход закрыли на время, и это не то же самое, что уволили', async () => {
  const [ann, bob] = [await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' }), await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Борис' })];
  const { id } = ok(await ann.post('/chats/direct', { userId: bob.id }));
  const why = async () => (await ann.post(`/talk/chats/${id}`, { text: 'Ты здесь?' })).body?.error?.message ?? '';
  assert.equal(await why(), '');
  ok(await t.admin.post(`/users/${bob.id}/block`));
  assert.match(await why(), /Вход этому человеку сейчас закрыт/);
  ok(await t.admin.post(`/users/${bob.id}/dismiss`));
  assert.match(await why(), /больше не работает в компании/);
});

test('обязательная статья в разделе, который человеку закрыли: срок прошёл, но её название ему не приходит', async () => {
  const [junior, tester] = [await t.id('roles', 'junior'), await t.id('roles', 'tester')];
  const [ann, tim] = [await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Аня' }), await t.user({ roles: ['tester'], team: 'Команда 1', name: 'Тим' })];
  const section = ok(await t.admin.post('/knowledge/sections', { name: 'Правила', readers: { roles: [junior, tester] }, writers: {} })).id;
  const article = ok(await t.admin.post('/knowledge/articles', { sectionId: section, title: 'Секретный план' })).id;
  const { rev } = ok(await t.admin.get(`/knowledge/articles/${article}?draft=1`)).draft ?? { rev: 0 };
  const saved = await t.admin.put(`/knowledge/articles/${article}/draft`, { title: 'Секретный план', text: 'Текст', rev });
  assert.ok(saved.status < 300 || saved.status === 409, JSON.stringify(saved.body));
  const out = await t.admin.post(`/knowledge/articles/${article}/publish`, { rev: saved.body.rev ?? rev });
  assert.ok(out.status < 300, JSON.stringify(out.body));
  ok(await t.admin.put(`/knowledge/articles/${article}/musts`, { musts: [{ roleId: junior, days: 3 }, { roleId: tester, days: 3 }] }));
  for (const x of [ann, tim]) assert.equal((await told(x)).length, 1);
  ok(await t.admin.patch(`/knowledge/sections/${section}`, { readers: { roles: [tester] } }));
  await t.sql`update kb_duties set due_on = current_date - 5`;
  await careOfArticles(t.sql);
  assert.deepEqual(await told(ann), []);
  assert.match((await told(tim))[0], /Срок прошёл/);
});
