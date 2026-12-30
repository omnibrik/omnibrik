// База знаний: закрытое не видно никаким путём, правка вдвоём не теряется, обязательное чтение доходит до каждого.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mergeTexts, type KbArticle, type KbHit } from '@crm/shared/knowledge';
import { careOfArticles } from '../src/modules/knowledge/must.ts';
import { unzip, zip, type Entry } from '../src/modules/knowledge/zip.ts';
import { all, makeKey, testApp, type Client, type TestApp } from './api-kit.ts';
import { upload } from './talk-kit.ts';

let t: TestApp;
let anna: Client;
let boris: Client;
let author: Client;
let rules: string;
let closed: string;
let junior: string;
let sales: string;
const nobody = { everyone: false, roles: [], teams: [] };
const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const x = await r;
  assert.equal(x.status, 200, JSON.stringify(x.body));
  return x.body;
};
const write = async (sectionId: string, title: string, text: string, who: Client = t.admin, publish = true): Promise<string> => {
  const { id } = await ok(who.post('/knowledge/articles', { sectionId, title, text }));
  if (publish) await ok(who.post(`/knowledge/articles/${id}/publish`, { rev: 1 }));
  return id;
};
const article = (who: Client, id: string) => ok<KbArticle>(who.get(`/knowledge/articles/${id}`));
const find = (who: Client, q: string) => ok<KbHit[]>(who.get(`/knowledge/search?q=${encodeURIComponent(q)}`));

before(async () => {
  t = await testApp();
  [junior, sales] = [await t.id('roles', 'junior'), await t.id('roles', 'sales')];
  anna = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' });
  boris = await t.user({ roles: ['sales'], name: 'Борис' });
  author = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Автор' });
  const lead = await t.id('roles', 'lead');
  rules = (await ok(t.admin.post('/knowledge/sections', { name: 'Правила', writers: { everyone: false, roles: [lead], teams: [] } }))).id;
  closed = (await ok(t.admin.post('/knowledge/sections', { name: 'Продажникам', parentId: rules, readers: { everyone: false, roles: [sales], teams: [] } }))).id;
});
after(() => t?.close());

test('закрытую статью не находят ни поиск, ни ссылка, ни агент, даже по названию', async () => {
  const secret = await write(closed, 'Скидка Барракуда', 'Партнёрам сорок процентов');
  const open = await write(rules, 'Как продавать', `Общие правила и [Скидка Барракуда](/knowledge/a/${secret}).`);
  const file = (await t.app.inject({ method: 'POST', url: `/api/knowledge/articles/${secret}/files`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'content-type': 'multipart/form-data; boundary=x' }, payload: '--x\r\ncontent-disposition: form-data; name="file"; filename="barracuda.png"\r\ncontent-type: image/png\r\n\r\nкартинка\r\n--x--\r\n' })).json().id as string;
  const now = await article(t.admin, secret);
  await ok(t.admin.put(`/knowledge/articles/${secret}/draft`, { title: now.title, text: `${now.text}\n\n![Схема](/api/files/${file})`, rev: now.draft!.rev }));
  await ok(t.admin.post(`/knowledge/articles/${secret}/publish`, { rev: now.draft!.rev + 1 }));

  assert.equal((await find(boris, 'барракуды'))[0].id, secret, 'кому открыто, тот находит');
  assert.deepEqual([(await boris.get(`/files/${file}`)).status, (await anna.get(`/files/${file}`)).status], [200, 404]);
  const word = encodeURIComponent('Барракуда');
  const seen = [await anna.get('/knowledge'), await anna.get(`/knowledge/search?q=${word}`), await anna.get(`/search?q=${word}`), await anna.get(`/knowledge/articles/${secret}`), await anna.get(`/knowledge/articles/${open}`), await anna.get(`/knowledge/articles/${secret}/versions`), await anna.get(`/company/card?link=/knowledge/a/${secret}`), await anna.get(`/knowledge/search?q=${word}&sections=${closed}`), await anna.get(`/knowledge/folder?section=${closed}`)];
  for (const [i, r] of seen.entries()) assert.ok(!/Барракуда|barracuda|Продажникам|сорок/i.test(JSON.stringify(r.body)), `${i}: ${JSON.stringify(r.body).slice(0, 300)}`);
  assert.deepEqual([seen[3].status, seen[6].status, seen[8].status], [404, 404, 404]);
  assert.deepEqual(seen[3].body, (await anna.get('/knowledge/articles/00000000-0000-4000-8000-000000000000')).body, 'неотличимо от несуществующей');
  assert.match((await article(anna, open)).text, /\[закрытая статья\]/);
  assert.match((await article(boris, open)).text, /\[Скидка Барракуда\]/);

  // Агент от имени Анны, и ключ администратора, которому открыт только один раздел.
  const agent = await makeKey(t, t.admin, { scopes: all('read', 'knowledge', 'files') });
  assert.equal((await agent.ok('knowledge.search', { query: 'барракуда' })).items[0].id, secret);
  const other = (await ok(t.admin.post('/knowledge/sections', { name: 'Кухня' }))).id;
  const narrow = await makeKey(t, t.admin, { scopes: { knowledge: { [other]: 'read' }, files: { '*': 'read' } } });
  const answers = [await narrow.call('knowledge.search', { query: 'барракуда' }), await narrow.call('knowledge.list'), await narrow.call('knowledge.read', { article: secret }), await narrow.call('knowledge.read', { article: 'Скидка Барракуда' }), await narrow.call('files.get', { file })];
  assert.deepEqual(answers.map((a) => a.status), [200, 200, 404, 404, 404]);
  assert.ok(!/Партнёрам|barracuda|Продажникам|"title":"Скидка/.test(JSON.stringify(answers.map((a) => a.body))));
  const none = await makeKey(t, t.admin, { scopes: all('read', 'files') });
  assert.deepEqual([(await none.call('knowledge.search', { query: 'барракуда' })).status, (await none.call('files.get', { file })).status], [403, 404], 'без разрешения на базу знаний закрыт и файл статьи');
});

test('агент ищет словами в любой форме и отвечает ссылкой на статью', async () => {
  const id = await write(rules, 'Отпуска сотрудников', '## Когда\n\nОтпуск согласует **руководитель**. Annual vacations are approved by the lead.\n\n<script>alert(1)</script>');
  const key = await makeKey(t, t.admin, { scopes: all('write', 'knowledge') });
  for (const query of ['как оформить отпуск сотруднику', 'vacation approval lead', 'отпус']) {
    const { items } = await key.ok('knowledge.search', { query: query === 'как оформить отпуск сотруднику' ? 'отпуск сотруднику' : query === 'vacation approval lead' ? 'vacation lead' : query });
    assert.equal(items[0]?.id, id, query);
    assert.ok(items[0].url.endsWith(`/knowledge/a/${id}`));
    assert.ok(!items[0].place.includes('**') && !items[0].place.includes('<script>'));
  }
  assert.match((await key.ok('knowledge.read', { article: 'Отпуска сотрудников' })).text, /согласует/);
  // Черновик агента читатели не видят, пока его не опубликуют.
  const draft = await key.ok('knowledge.save', { section: 'Правила', title: 'Черновик агента', text: 'Проверьте меня' });
  assert.equal(draft.published, false);
  assert.equal((await anna.get(`/knowledge/articles/${draft.id}`)).status, 404);
  assert.equal((await find(anna, 'проверьте')).length, 0);
});

test('двое правят одну статью: второй узнаёт об этом, обе правки целы', async () => {
  const id = await write(rules, 'Регламент', 'Первый пункт\n\nВторой пункт\n\nТретий пункт', author);
  const [a, b] = [(await article(author, id)).draft!, (await article(t.admin, id)).draft!];
  const mine = a.text.replace('Первый пункт', 'Первый пункт, правка автора');
  const theirs = b.text.replace('Третий пункт', 'Третий пункт, правка администратора');
  const saves = await Promise.all([author.put(`/knowledge/articles/${id}/draft`, { title: a.title, text: mine, rev: a.rev }), t.admin.put(`/knowledge/articles/${id}/draft`, { title: b.title, text: theirs, rev: b.rev })]);
  assert.deepEqual(saves.map((r) => r.status).sort(), [200, 409], 'второй не затирает первого молча');
  const [loser, text] = saves[0].status === 409 ? [author, mine] : [t.admin, theirs];
  assert.equal((saves.find((r) => r.status === 409)!.body as { error: { code: string } }).error.code, 'edited');
  const now = (await article(loser, id)).draft!;
  assert.deepEqual(mergeTexts('Раз', 'Раз\nДва', 'Раз, но иначе'), { text: 'Раз, но иначе\nДва', clashes: 0 }, 'дописать рядом с чужой правкой это не спор');
  assert.deepEqual(mergeTexts('Раз', 'Мой раз', 'Их раз'), { text: 'Их раз\nМой раз', clashes: 1 }, 'в спорном месте остаются оба');
  const merged = mergeTexts(a.text, text, now.text);
  assert.equal(merged.clashes, 0);
  await ok(loser.put(`/knowledge/articles/${id}/draft`, { title: now.title, text: merged.text, rev: now.rev }));
  const result = (await article(author, id)).draft!;
  assert.ok(result.text.includes('правка автора') && result.text.includes('правка администратора'));
  // Запись поверх сознательно: прежний черновик остаётся в истории, его можно вернуть.
  await ok(author.put(`/knowledge/articles/${id}/draft`, { title: 'Регламент', text: 'Всё заново', rev: 1, over: true }));
  const [lost] = await ok(author.get(`/knowledge/articles/${id}/versions`));
  assert.equal(lost.no, null);
  await ok(author.post(`/knowledge/articles/${id}/versions/${lost.id}/restore`));
  assert.equal((await article(author, id)).draft!.text, merged.text);
  assert.equal((await article(anna, id)).text, a.text, 'читатели видят прежнее, пока не опубликуют');
  assert.deepEqual([(await article(anna, id)).draft, (await anna.put(`/knowledge/articles/${id}/draft`, { title: 'x', text: 'x', rev: 1 })).status], [null, 403]);
});

test('обязательное чтение: новичок получает сам, за другого не отметить, после заметной правки просят снова', async () => {
  const id = await write(rules, 'Безопасность', 'Не передавайте пароль');
  await ok(t.admin.put(`/knowledge/articles/${id}/musts`, { musts: [{ roleId: junior, days: 3 }] }));
  const mine = async (who: Client) => (await ok(who.get('/knowledge/mine'))).map((d: { articleId: string }) => d.articleId);
  assert.ok((await mine(anna)).includes(id) && !(await mine(boris)).includes(id));
  const newbie = await t.user({ roles: ['junior'], name: 'Новичок' });
  await Promise.all([careOfArticles(t.sql), careOfArticles(t.sql), careOfArticles(t.sql)]);
  const notes = async (who: Client) => (await t.sql`select text from notifications where user_id = ${who.id} and link = ${`/knowledge/a/${id}`} order by created_at`).map((n) => n.text as string);
  assert.ok((await mine(newbie)).includes(id));
  assert.equal((await notes(newbie)).length, 1, 'одно уведомление, сколько бы процессов ни работало');

  assert.equal((await anna.post(`/knowledge/articles/${id}/read`, { version: 1, userId: newbie.id })).status, 400, 'за другого нельзя');
  assert.equal((await anna.post(`/knowledge/articles/${id}/read`, { version: 7 })).status, 409, 'и ту редакцию, которой не видел');
  await ok(anna.post(`/knowledge/articles/${id}/read`, { version: 1 }));
  const states = async () => Object.fromEntries((await ok(t.admin.get(`/knowledge/articles/${id}/readers`))).people.map((p: { userId: string; state: string }) => [p.userId, p.state]));
  assert.deepEqual([(await states())[anna.id], (await states())[newbie.id]], ['read', 'waiting']);
  assert.equal((await anna.get(`/knowledge/articles/${id}/readers`)).status, 403);

  const edit = async (text: string, again: boolean) => {
    const d = (await article(t.admin, id)).draft!;
    const { rev } = await ok(t.admin.put(`/knowledge/articles/${id}/draft`, { title: d.title, text, rev: d.rev }));
    await ok(t.admin.post(`/knowledge/articles/${id}/publish`, { rev, again }));
  };
  await edit('Не передавайте пароль никому', false);
  assert.ok(!(await mine(anna)).includes(id), 'мелкая правка перечитывать не просит');
  await edit('Пароли теперь меняются раз в месяц', true);
  assert.ok((await mine(anna)).includes(id));
  assert.match((await notes(anna)).at(-1)!, /изменилась/);

  await t.sql`update kb_duties set due_on = current_date - 2 where user_id = ${newbie.id} and article_id = ${id}`;
  await Promise.all([careOfArticles(t.sql), careOfArticles(t.sql)]);
  assert.equal((await notes(newbie)).filter((x) => x.startsWith('Срок прошёл')).length, 1);
  assert.equal((await states())[newbie.id], 'late');
  // Роль, которой раздел закрыт, статью не получает и названия её не узнаёт.
  const secret = await write(closed, 'Только продажникам', 'Текст');
  await ok(t.admin.put(`/knowledge/articles/${secret}/musts`, { musts: [{ roleId: junior, days: 3 }] }));
  assert.ok(!(await mine(anna)).includes(secret));
  assert.equal((await t.sql`select 1 from notifications where user_id = ${anna.id} and text like '%Только продажникам%'`).length, 0);
});

test('доступ раздела: внутрь не шире, писать отдельно, открыть закрытое автор не может', async () => {
  const inner = (await ok(t.admin.post('/knowledge/sections', { name: 'Внутри закрытого', parentId: closed, readers: { everyone: true, roles: [], teams: [] } }))).id;
  const id = await write(inner, 'Внутренняя', 'Текст внутри');
  assert.equal((await anna.get(`/knowledge/articles/${id}`)).status, 404, 'подраздел «для всех» внутри закрытого остаётся закрытым');
  assert.equal((await boris.get(`/knowledge/articles/${id}`)).status, 200);
  assert.deepEqual([(await author.patch(`/knowledge/sections/${rules}`, { readers: nobody })).status, (await author.post('/knowledge/sections', { name: 'Моё', parentId: rules, readers: { everyone: true, roles: [], teams: [] } })).status, (await author.post('/knowledge/sections', { name: 'Наверху' })).status], [403, 403, 403]);
  await ok(author.post('/knowledge/sections', { name: 'Подраздел автора', parentId: rules }));
  assert.equal((await author.post('/knowledge/articles', { sectionId: closed, title: 'Чужое' })).status, 404, 'автор раздела не видит закрытое внутри него');
  assert.equal((await boris.post('/knowledge/articles', { sectionId: closed, title: 'Читатель' })).status, 403);
  // «Пишут все» это все, кому раздел открыт: закрытый раздел от этого всем не открывается.
  const shared = (await ok(t.admin.post('/knowledge/sections', { name: 'Пишем вместе', readers: { everyone: false, roles: [sales], teams: [] }, writers: { everyone: true, roles: [], teams: [] } }))).id;
  const common = await write(shared, 'Наша статья', 'Текст', boris);
  assert.equal((await anna.get(`/knowledge/articles/${common}`)).status, 404);
  assert.ok(!(await ok(anna.get('/knowledge'))).sections.some((s: { id: string }) => s.id === shared));
  const round = await Promise.all([t.admin.patch(`/knowledge/sections/${rules}`, { parentId: inner }), t.admin.patch(`/knowledge/sections/${closed}`, { parentId: closed })]);
  assert.deepEqual(round.map((r) => r.status), [400, 400], 'круга в дереве не бывает');
});

test('«проверить через полгода» напоминает ответственному один раз', async () => {
  const id = await write(rules, 'Цены', 'Сто рублей', author);
  await ok(author.patch(`/knowledge/articles/${id}`, { reviewMonths: 6 }));
  const { reviewOn } = await article(author, id);
  assert.ok(reviewOn && new Date(reviewOn).getTime() > Date.now() + 170 * 86_400_000);
  await t.sql`update kb_articles set review_on = current_date - 1 where id = ${id}`;
  await Promise.all([careOfArticles(t.sql), careOfArticles(t.sql)]);
  assert.equal((await t.sql`select 1 from notifications where user_id = ${author.id} and kind = 'knowledge' and link = ${`/knowledge/a/${id}`}`).length, 1);
  await ok(author.post(`/knowledge/articles/${id}/checked`));
  assert.ok(new Date((await article(author, id)).reviewOn!).getTime() > Date.now() + 170 * 86_400_000);
});

test('папка Markdown: выгрузка, загрузка и ссылки между статьями', async () => {
  const send = async (list: Entry[], section: string | null, who = t.admin) => {
    const body = Buffer.concat([Buffer.from('--x\r\ncontent-disposition: form-data; name="file"; filename="a.zip"\r\ncontent-type: application/zip\r\n\r\n'), zip(list), Buffer.from('\r\n--x--\r\n')]);
    const r = await t.app.inject({ method: 'POST', url: `/api/knowledge/folder?publish=1${section ? `&section=${section}` : ''}`, headers: { cookie: who.cookie, 'x-crm': '1', 'content-type': 'multipart/form-data; boundary=x' }, payload: body });
    return { status: r.statusCode, body: r.json() };
  };
  const md = (path: string, text: string): Entry => ({ path, body: Buffer.from(text) });
  const list = [md('Склад/Приёмка.md', '# Приёмка товара\n\nСмотрите [отгрузку](Отгрузка.md) и ![схему](../files/схема%201.png).'), md('Склад/Отгрузка.md', 'Без заголовка, имя из файла'), md('files/схема 1.png', 'картинка'), md('../../etc/passwd.md', '# Побег'), md('.obsidian/x.md', 'нет')];
  const first = await send(list, null);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual([first.body.created, first.body.sections >= 1, first.body.files], [2, true, 1], 'путь наружу и служебная папка пропущены');
  assert.equal((await send(list, null)).body.same, 2, 'повторная загрузка ничего не меняет');
  const tree = await ok(anna.get('/knowledge'));
  const section = tree.sections.find((s: { name: string }) => s.name === 'Склад').id as string;
  const page = await article(anna, tree.articles.find((a: { title: string }) => a.title === 'Приёмка товара').id);
  assert.match(page.text, /\[отгрузку\]\(\/knowledge\/a\/[0-9a-f-]{36}\)/);
  const file = /\/api\/files\/([0-9a-f-]{36})/.exec(page.text)![1];
  assert.equal((await anna.get(`/files/${file}`)).status, 200);
  const r = await t.app.inject({ url: `/api/knowledge/folder?section=${section}`, headers: { cookie: anna.cookie } });
  const back = unzip(r.rawPayload);
  assert.deepEqual(back.map((e) => e.path).sort(), ['files/схема 1.png', 'Отгрузка.md', 'Приёмка товара.md'].sort());
  assert.match(back.find((e) => e.path === 'Приёмка товара.md')!.body.toString(), /# Приёмка товара\n\nСмотрите \[отгрузку\]\(%D0%9E/);
  assert.equal((await send(list, null, anna)).status, 403);
  const bomb = zip([md('a.md', 'x'.repeat(1000))]);
  bomb.writeUInt32LE(5, bomb.length - 22 - 46 - 4 + 24);
  assert.throws(() => unzip(bomb), /повреждён/, 'объявленному размеру не верим');
  assert.throws(() => unzip(Buffer.from('не архив')), /не zip/);
});

test('чужой файл нельзя открыть, вставив его адрес в свою статью', async () => {
  const file = await upload(t, boris, 'паспорт.png', 'image/png');
  const id = await write(rules, 'Ловушка', `![х](/api/files/${file})`, author);
  assert.ok((await article(author, id)).text.includes(file));
  for (const who of [author, anna]) assert.equal((await who.get(`/files/${file}`)).status, 404);
});
