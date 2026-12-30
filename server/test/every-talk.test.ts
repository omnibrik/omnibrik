// Переписка, новости, база знаний, почта, показы и отчёты: адреса, которые раньше не вызывала ни одна проверка. Дело, без прав, негодное, повтор, чужой номер.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { receive, registerChannel } from '../src/core/channels.ts';
import { makeBase, publish } from './bricks-kit.ts';
import { NOWHERE } from './every-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { fails, ok } from './signin-kit.ts';
import { upload } from './talk-kit.ts';

registerChannel({ id: 'every', name: 'Проверочный', icon: 'mail', address: 'id', limits: { text: 4000, files: 5, fileBytes: 1e6 } as never, send: async () => ({ externalId: 'x' }) as never });
let t: TestApp;
let a: Client;
let junior: Client;
let ann: Client;
before(async () => {
  t = await testApp();
  a = t.admin;
  ann = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Анна' });
});
beforeEach(async () => void (junior = await t.user({ roles: ['junior'], team: 'Команда 2' })));
after(() => t.close());
/** Закрыто: сказать «нельзя» и «такого нет» одинаково правильно, показать или сделать нельзя. */
const shut = async (r: Promise<{ status: number; body: any }>) => {
  const x = await r;
  assert.ok([403, 404].includes(x.status), `${x.status} ${JSON.stringify(x.body).slice(0, 200)}`);
};
const gone = async (table: string, id: string) => (await t.sql`select archived_at from ${t.sql(table)} where id = ${id}`)[0].archived_at !== null;

test('обсуждение заявки, строки и новости: прочитано, подписка, кого позвать', async () => {
  const base = await makeBase(t, { Имя: { type: 'text' } });
  const row = await base.add({ Имя: 'Закрытая строка' });
  const process = await publish(t, { title: 'Дело', steps: [{ id: 's1', kind: 'task', who: { kind: 'user', userId: a.id }, action: 'делает', form: [], due: null, late: 'remind', watchers: [] }] as never });
  await ok(a.post(`/processes/${process}/start`, { data: {} }));
  const [{ id: request }] = await t.sql`select id from requests where process_id = ${process}`;
  const news = (await ok(a.post('/news', { title: 'Только своим', text: 'Текст', audience: { everyone: false, roles: [], teams: [await t.id('teams', 'Команда 1')] }, when: 'now' }))).id;
  await t.settle();
  const places = [
    { seen: `/talk/rows/${row}/seen`, follow: `/talk/rows/${row}/follow`, people: `/talk/rows/${row}/people`, talk: `/talk/rows/${row}` },
    { seen: `/talk/requests/${request}/seen`, follow: `/talk/requests/${request}/follow`, people: `/talk/requests/${request}/people`, talk: `/talk/requests/${request}` },
    { seen: `/talk/news/${news}/seen`, follow: `/talk/news/${news}/follow`, people: `/talk/news/${news}/people`, talk: `/talk/news/${news}` },
  ];
  // Адреса целиком: POST '/talk/rows/:id/seen', '/talk/requests/:id/seen', '/talk/news/:id/seen'.
  for (const p of places) {
    await ok(a.post(p.talk, { text: 'Первое' }));
    await ok(a.post(p.seen, {}));
    await ok(a.post(p.seen, {}));
    assert.equal((await ok(a.get(p.talk))).unread, 0, p.talk);
    for (const on of [false, true, true]) {
      await ok(a.put(p.follow, { on }));
      assert.equal((await ok(a.get(p.talk))).follows, on, p.follow);
    }
    await fails(a.put(p.follow, { on: 'да' }), 400);
    assert.ok(Array.isArray(await ok(a.get(p.people))));
    for (const [method, url] of [['post', p.seen], ['put', p.follow], ['get', p.people]] as const) {
      const r = await junior[method](url, method === 'get' ? undefined : { on: true });
      assert.ok([403, 404].includes(r.status), `${method} ${url} без доступа: ${r.status}`);
      const lost = await a[method](url.replace(/[0-9a-f-]{36}/, NOWHERE), method === 'get' ? undefined : { on: true });
      assert.equal(lost.status, 404, url);
    }
  }
  assert.equal((await t.sql`select count(*)::int as n from talk_state where user_id = ${junior.id}`)[0].n, 0);
});

test('новость: удалить и вернуть может автор, файл прикладывает тот, кто пишет новости', async () => {
  const id = (await ok(a.post('/news', { title: 'Всем', text: 'Текст', audience: { everyone: true, roles: [], teams: [] }, when: 'now' }))).id;
  assert.ok((await ok(junior.get('/news/home'))).some((x: any) => x.id === id));
  await shut(junior.del(`/news/${id}`));
  await ok(a.del(`/news/${id}`));
  await ok(a.del(`/news/${id}`));
  assert.equal(await gone('news', id), true);
  assert.equal((await ok(junior.get('/news/home'))).some((x: any) => x.id === id), false);
  await shut(junior.post(`/news/${id}/restore`, {}));
  await ok(a.post(`/news/${id}/restore`, {}));
  assert.equal(await gone('news', id), false);
  await fails(a.del(`/news/${NOWHERE}`), 404);
  await fails(a.post(`/news/${NOWHERE}/restore`, {}), 404);
  assert.equal((await ok(junior.get('/news/scope'))).all, false);
  assert.equal((await ok(a.get('/news/scope'))).all, true);
  assert.ok(await upload(t, a, 'план.txt', 'text/plain', '/news/files'));
  await assert.rejects(upload(t, junior, 'чужое.txt', 'text/plain', '/news/files'));
  const card = await ok(junior.get('/company/me'));
  assert.ok(card);
});

test('база знаний: удалить и вернуть раздел и статью, порядок статей, прошлая версия', async () => {
  const section = (await ok(a.post('/knowledge/sections', { name: 'Правила' }))).id;
  const article = async (title: string) => (await ok(a.post('/knowledge/articles', { sectionId: section, title, text: 'Первый текст' }))).id as string;
  const [one, two] = [await article('Отпуск'), await article('Больничный')];
  await ok(a.post(`/knowledge/articles/${one}/publish`, { rev: 1 }));
  await ok(a.put(`/knowledge/sections/${section}/articles`, { ids: [two, one] }));
  const order = async () => (await t.sql<{ id: string }[]>`select id from kb_articles where section_id = ${section} order by position`).map((x) => x.id);
  assert.deepEqual(await order(), [two, one]);
  await shut(junior.put(`/knowledge/sections/${section}/articles`, { ids: [one, two] }));
  await fails(a.put(`/knowledge/sections/${section}/articles`, { ids: 'все' }), 400);
  await fails(a.put(`/knowledge/sections/${NOWHERE}/articles`, { ids: [] }), 404);
  assert.deepEqual(await order(), [two, one]);
  const [version] = await t.sql`select id from kb_versions where article_id = ${one}`;
  assert.match(JSON.stringify(await ok(a.get(`/knowledge/articles/${one}/versions/${version.id}`))), /Первый текст/);
  await fails(a.get(`/knowledge/articles/${two}/versions/${version.id}`), 404);
  // Раздел со статьями не удаляется, пустой удаляется и возвращается.
  await fails(a.del(`/knowledge/sections/${section}`), 409);
  for (const id of [one, two]) {
    await shut(junior.del(`/knowledge/articles/${id}`));
    await ok(a.del(`/knowledge/articles/${id}`));
    assert.equal(await gone('kb_articles', id), true);
  }
  await ok(a.del(`/knowledge/sections/${section}`));
  await fails(a.del(`/knowledge/sections/${section}`), 404);
  const early = await a.post(`/knowledge/articles/${one}/restore`, {});
  assert.ok(early.status < 500, `статья из удалённого раздела: ${early.status}`);
  await fails(junior.post(`/knowledge/sections/${section}/restore`, {}), 403);
  await ok(a.post(`/knowledge/sections/${section}/restore`, {}));
  await ok(a.post(`/knowledge/sections/${section}/restore`, {}));
  assert.equal(await gone('kb_sections', section), false);
  await fails(a.post(`/knowledge/sections/${NOWHERE}/restore`, {}), 404);
  await ok(a.post(`/knowledge/articles/${two}/restore`, {}));
  assert.equal(await gone('kb_articles', two), false);
  await fails(a.post(`/knowledge/articles/${NOWHERE}/restore`, {}), 404);
});

test('входящие: снять связь со строкой, склеить и открыть заново', async () => {
  const from = async (address: string, name: string) => {
    await t.sql.begin((tx) => receive(tx, { channel: 'every', address, name, text: `Привет от ${name}`, externalId: `every-${address}` } as never));
    await t.settle();
    return (await t.sql`select d.id from dialogs d join contacts c on c.dialog_id = d.id where c.address = ${address}`)[0].id as string;
  };
  const [one, two] = [await from('first', 'Первый'), await from('second', 'Второй')];
  assert.ok((await ok(a.get('/inbox/channels'))).length);
  const base = await makeBase(t, { Имя: { type: 'text' } });
  await ok(a.put('/inbox/settings', { baseId: base.id, phoneField: null, emailField: null, nickField: null, assign: { mode: 'manual', roleId: null, rules: [] } }));
  const row = await base.add({ Имя: 'Клиент' });
  await ok(a.post(`/inbox/${one}/row`, { rowId: row }));
  const linked = async () => (await t.sql`select row_id from dialogs where id = ${one}`)[0].row_id;
  assert.equal(await linked(), row);
  assert.deepEqual((await ok(a.get(`/rows/${row}/contact`))).dialogId, one);
  await shut(junior.get(`/rows/${row}/contact`));
  await fails(a.post(`/rows/${row}/contact`, { channel: 'email', text: 'Здравствуйте' }), 400);
  await fails(a.post(`/rows/${row}/contact`, { channel: 'email', text: ' ' }), 400);
  await fails(a.post(`/rows/${NOWHERE}/contact`, { channel: 'email', text: 'Да' }), 404);
  await fails(junior.del(`/inbox/${one}/row`), 403);
  await ok(a.del(`/inbox/${one}/row`));
  assert.equal(await linked(), null);
  await ok(a.del(`/inbox/${one}/row`));
  await fails(a.del(`/inbox/${NOWHERE}/row`), 404);
  await ok(a.post(`/inbox/${one}/close`, {}));
  await fails(junior.post(`/inbox/${one}/reopen`, {}), 403);
  await ok(a.post(`/inbox/${one}/reopen`, {}));
  assert.equal((await t.sql`select status from dialogs where id = ${one}`)[0].status, 'open');
  await fails(a.post(`/inbox/${one}/merge`, { dialogId: one }), 404);
  await fails(a.post(`/inbox/${one}/merge`, { dialogId: NOWHERE }), 404);
  await fails(junior.post(`/inbox/${one}/merge`, { dialogId: two }), 403);
  const last = (await ok(a.get(`/inbox/${one}`))).messages.at(-1).id;
  await ok(a.get(`/inbox/${one}/messages?before=${last}`));
  await fails(a.get(`/inbox/${one}/messages`), 400);
  await ok(a.post(`/inbox/${one}/merge`, { dialogId: two }));
  await fails(a.post(`/inbox/${one}/merge`, { dialogId: two }), 404);
  assert.equal((await t.sql`select count(*)::int as n from client_messages where dialog_id = ${one}`)[0].n >= 2, true, 'переписка цела');
});

test('почта: отписка по ссылке и возврат, отключённый ящик возвращается', async () => {
  await ok(a.post('/mail/optouts', { address: 'client@example.invalid' }));
  await fails(junior.post('/mail/optouts', { address: 'client@example.invalid' }), 403);
  await fails(a.post('/mail/optouts', { address: 'не адрес' }), 400);
  const [{ token }] = await t.sql`select token from mail_people where address = 'client@example.invalid'`;
  const open = async (method: 'GET' | 'POST', url: string) => {
    const r = await t.app.inject({ method, url: `/api${url}`, headers: { 'x-crm': '1' }, ...(method === 'POST' ? { payload: {} } : {}) });
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
  };
  assert.equal((await open('GET', `/mail/unsubscribe/${token}`)).status, 302);
  const about = await ok(open('GET', `/mail/unsubscribe/${token}/about`));
  assert.deepEqual([about.off, about.address.includes('client@')], [true, false], 'адрес целиком не показан');
  await ok(open('POST', `/mail/unsubscribe/${token}/back`));
  assert.equal((await ok(open('GET', `/mail/unsubscribe/${token}/about`))).off, false);
  await ok(open('POST', `/mail/unsubscribe/${token}`));
  await ok(open('POST', `/mail/unsubscribe/${token}`));
  assert.equal((await ok(open('GET', `/mail/unsubscribe/${token}/about`))).off, true);
  for (const bad of ['x', 'a'.repeat(60), '%00']) for (const [m, tail] of [['GET', '/about'], ['POST', ''], ['POST', '/back']] as const) assert.ok([400, 404].includes((await open(m, `/mail/unsubscribe/${bad}${tail}`)).status), bad);
  const [box] = await t.sql`insert into mailboxes (name, address, login, smtp, archived_at) values ('Продажи', 'sales@example.invalid', 'sales', ${t.sql.json({ host: 'smtp.example.invalid', port: 465, tls: 'ssl' })}, now()) returning id`;
  await fails(junior.post(`/mail/boxes/${box.id}/restore`, {}), 403);
  await ok(a.post(`/mail/boxes/${box.id}/restore`, {}));
  assert.equal(await gone('mailboxes', box.id), false);
  await fails(a.post(`/mail/boxes/${box.id}/restore`, {}), 404);
  await ok(a.del(`/mail/boxes/${box.id}`));
  assert.equal(await gone('mailboxes', box.id), true);
  assert.ok(await ok(junior.get('/mail/mine')));
  await fails(a.get(`/mail/letters/${NOWHERE}/body`), 404);
});

test('показы базы и отчёты: свой меняют и удаляют, чужой нет, удалённый отчёт возвращается', async () => {
  const base = await makeBase(t, { Имя: { type: 'text' }, Статус: { type: 'list', options: [{ id: 'new', label: 'Новый' }] } });
  const [option] = (await ok(a.get(`/bases/${base.id}`))).fields.find((f: any) => f.id === base.f.Статус).options.map((o: any) => o.id);
  await base.add({ Имя: 'Анна', Статус: option });
  const view = (await ok(a.post(`/bases/${base.id}/views`, { name: 'Мой', type: 'table', config: {}, shared: false }))).id;
  assert.ok((await ok(a.get(`/bases/${base.id}/views`))).some((x: any) => x.id === view));
  await shut(junior.get(`/bases/${base.id}/views`));
  assert.equal((await ok(a.patch(`/views/${view}`, { name: 'Новое имя' }))).name, 'Новое имя');
  await fails(a.patch(`/views/${view}`, { name: '' }), 400);
  await fails(ann.patch(`/views/${view}`, { name: 'Чужое' }), 404);
  await fails(ann.del(`/views/${view}`), 404);
  await ok(a.del(`/views/${view}`));
  await fails(a.del(`/views/${view}`), 404);
  assert.deepEqual(await ok(a.get(`/fields/${base.f.Статус}/usage`)), { [option]: 1 });
  assert.deepEqual(await ok(a.get(`/fields/${base.f.Имя}/usage`)), {}, 'значения текста не показываются');
  await fails(junior.get(`/fields/${base.f.Статус}/usage`), 403);
  await fails(a.get('/fields/f_none/usage'), 404);

  const config = { source: 'base', of: base.id, period: { field: null, kind: 'all' }, group: { field: base.f.Статус }, measures: [{ id: 'n', name: 'Строк', fn: 'count' }], view: 'table' };
  assert.ok((await ok(a.get('/reports/sources'))).length);
  await fails(junior.get('/reports/sources'), 403);
  const report = (await ok(a.post('/reports', { name: 'Сколько', config }))).id;
  await ok(a.del(`/reports/${report}`));
  await fails(junior.post(`/reports/${report}/restore`, {}), 403);
  await ok(a.post(`/reports/${report}/restore`, {}));
  await fails(a.post(`/reports/${NOWHERE}/restore`, {}), 404);
  const rows = await ok(a.post('/data/reports/rows', { config, group: option }));
  assert.equal(rows.total ?? rows.rows?.length, 1, JSON.stringify(rows).slice(0, 300));
  await fails(junior.post('/data/reports/rows', { config, group: option }), 403);
  const section = (await ok(a.post('/sections', { name: 'Цифры', icon: 'users' }))).id;
  await ok(a.patch(`/sections/${section}`, { blocks: [{ id: 'b1', kind: 'report', width: 'full', title: '', reportId: null, config }] }));
  assert.equal((await ok(a.post(`/data/sections/${section}/b1/rows`, { group: option }))).total, 1);
  assert.equal((await a.post(`/data/sections/${section}/b1/export`, {})).status, 200);
  await fails(a.post(`/data/sections/${section}/нет/rows`, {}), 404);
  await fails(a.post(`/data/sections/${NOWHERE}/b1/export`, {}), 404);
  for (const tail of ['rows', 'export']) await shut(junior.post(`/data/sections/${section}/b1/${tail}`, {}));
});
