// Разделы, статьи и «Жизнь компании» в документе настройки: переносятся на пустую систему, повтор ничего не меняет.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { testApp, upload, type TestApp } from './talk-kit.ts';

let a: TestApp;
let b: TestApp;
before(async () => {
  a = await testApp();
  b = await testApp({ empty: true });
});
after(async () => {
  await a?.close();
  await b?.close();
});
const ok = <T = any>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 1500));
  return r.body;
};
const PARTS = ['knowledge', 'articles', 'company'];
const read = async (t: TestApp) => { const { parts } = ok(await t.admin.post('/config/export')); return Object.fromEntries(PARTS.map((k) => [k, parts[k]])); };
const plan = async (t: TestApp, body: object) => ok(await t.admin.post('/config/plan', body));

test('в документ попадает только выбранное, null возвращает значение по умолчанию', async () => {
  const first = { contacts: {}, birthdays: true, common: true, keepMonths: null, taskProcess: null };
  assert.deepEqual((await read(a)).company, first);
  const set = async (company: object) => {
    const body = { doc: { version: 1, parts: { company } } };
    const p = await plan(a, body);
    assert.deepEqual(p.problems ?? [], []);
    ok(await a.admin.post('/config/apply', { ...body, stamp: p.stamp }));
    return ok(await a.admin.get('/settings/company')).settings;
  };
  const task = await a.id('processes', 'assignment');
  const s = await set({ contacts: { st_phone: 'all', st_job: 'off' }, taskProcess: 'none' });
  assert.deepEqual([s.contacts.st_phone, s.contacts.st_job, s.taskProcessId], ['all', 'off', null]);
  assert.deepEqual((await read(a)).company, { ...first, contacts: { st_job: 'off', st_phone: 'all' }, taskProcess: 'none' });
  const back = await set({ contacts: { st_phone: null, st_job: null }, taskProcess: null });
  assert.deepEqual([back.contacts.st_phone, back.contacts.st_job, back.taskProcessId], ['own', 'all', task]);
  assert.deepEqual((await read(a)).company, first);
});

test('база знаний и настройка компании переносятся целиком, люди и файлы нет', async () => {
  const [junior, sales] = [await a.id('roles', 'junior'), await a.id('roles', 'sales')];
  const team = await a.id('teams', 'Команда 1');
  const c = a.admin;
  const top = ok(await c.post('/knowledge/sections', { name: 'Правила' })).id;
  const inner = ok(await c.post('/knowledge/sections', { name: 'Продажи', parentId: top, readers: { everyone: false, roles: [sales], teams: [team] }, writers: { everyone: false, roles: [junior], teams: [] } })).id;
  const one = ok(await c.post('/knowledge/articles', { sectionId: top, title: 'Первая' })).id;
  const two = ok(await c.post('/knowledge/articles', { sectionId: inner, title: 'Вторая', text: `Назад к [первой](/knowledge/a/${one})` })).id;
  const file = await upload(a, c, 'схема (1).png', 'image/png', `/knowledge/articles/${one}/files`);
  // Статьи ссылаются друг на друга: по кругу их не создать за один проход.
  const { rev } = ok(await c.put(`/knowledge/articles/${one}/draft`, { title: 'Первая', text: `## Начало\n\n![Схема](/api/files/${file})\n\nДальше [вторая](/knowledge/a/${two})`, rev: 1 }));
  ok(await c.post(`/knowledge/articles/${one}/publish`, { rev }));
  ok(await c.post(`/knowledge/articles/${two}/publish`, { rev: 1 }));
  ok(await c.post('/knowledge/articles', { sectionId: top, title: 'Недописанная' }));
  ok(await c.patch(`/knowledge/articles/${one}`, { reviewMonths: 6 }));
  const anna = await a.user({ roles: ['junior'] });
  ok(await c.put(`/knowledge/articles/${one}/musts`, { musts: [{ roleId: junior, days: 5 }, { userId: anna.id, days: 2 }] }));
  const { settings } = ok(await c.get('/settings/company'));
  ok(await c.put('/settings/company', { ...settings, contacts: { st_phone: 'all' }, birthdays: false, common: false, keepMonths: 12 }));

  const from = await read(a);
  const text = JSON.stringify(from);
  assert.ok(![one, two, file, junior, anna.id, 'Недописанная'].some((x) => text.includes(x)), 'ни id, ни людей, ни черновиков');
  assert.equal(from.articles.pervaya.text, '## Начало\n\n![Схема](files/%D1%81%D1%85%D0%B5%D0%BC%D0%B0%20%281%29.png)\n\nДальше [вторая](articles.vtoraya)');
  assert.deepEqual([from.articles.pervaya.must, from.articles.pervaya.review, from.knowledge.prodazhi.parent, from.company.keepMonths, from.company.contacts], [[{ role: 'roles.junior', days: 5 }], 6, 'knowledge.pravila', 12, { st_phone: 'all' }]);

  const doc = ok(await c.post('/config/export'));
  const body = { doc, publish: Object.keys(doc.parts.processes).map((k) => `processes.${k}`) };
  const p = await plan(b, body);
  assert.deepEqual(p.problems ?? [], []);
  assert.ok(p.warnings.some((w: { text: string }) => /картинки и файлы не переносятся/.test(w.text)));
  ok(await b.admin.post('/config/apply', { ...body, stamp: p.stamp }));
  assert.deepEqual(await read(b), from);
  assert.deepEqual((await plan(b, body)).changes.filter((x: { part: string }) => PARTS.includes(x.part)), []);
  const tree = ok(await b.admin.get('/knowledge'));
  const page = ok(await b.admin.get(`/knowledge/articles/${tree.articles.find((x: { title: string }) => x.title === 'Первая').id}`));
  assert.match(page.text, /\[вторая\]\(\/knowledge\/a\/[0-9a-f-]{36}\)/);
  assert.equal(page.version, 1);

  // Новый текст из документа не стирает чужой черновик, а назначенный поимённо остаётся.
  const edit = { doc: { version: doc.version, parts: { articles: { pervaya: { text: 'Коротко', must: [{ role: null, days: 9 }] } } } } };
  const q = await plan(a, edit);
  ok(await c.post('/config/apply', { ...edit, stamp: q.stamp }));
  assert.equal(ok(await c.get(`/knowledge/articles/${one}`)).text, 'Коротко');
  assert.deepEqual(ok(await c.get(`/knowledge/articles/${one}/readers`)).musts.map((m: { userId: string | null; days: number }) => [m.userId, m.days]), [[anna.id, 2], [null, 9]]);
});
