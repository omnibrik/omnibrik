// Чаты, объявления, «Кто есть кто»: кто что видит, а главное, чего не видит.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ChatCard, ChatHit, NewsItem } from '@crm/shared/company';
import type { Step } from '@crm/shared/process';
import { databaseUrl } from '../src/config.ts';
import { runTicks } from '../src/core/events.ts';
import { connect } from '../src/db.ts';
import { newsTick } from '../src/modules/company/news.ts';
import { forget } from '../src/modules/company/settings.ts';
import { publishDef, testApp, upload, type Client, type TestApp } from './talk-kit.ts';

let t: TestApp;
let anna: Client;
let boris: Client;
let lead: Client;
let other: Client;
const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const x = await r;
  assert.equal(x.status, 200, JSON.stringify(x.body));
  return x.body;
};
const teamChat = async (who: Client, team: string) => (await ok<ChatCard[]>(who.get('/chats'))).find((c) => c.kind === 'team' && c.name === team);
const say = async (who: Client, chat: string, text: string, files: string[] = []) => (await ok(who.post(`/talk/chats/${chat}`, { text, files }))).id as string;
const direct = async (from: Client, to: Client) => (await ok(from.post('/chats/direct', { userId: to.id }))).id as string;
const all = { everyone: true, roles: [], teams: [] };

before(async () => {
  t = await testApp();
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Тимлид' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  anna = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' });
  boris = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Борис' });
  other = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Вера' });
});
after(() => t?.close());

test('перешёл в другую команду: старый чат закрылся вместе с файлами и поиском, новый открылся', async () => {
  const one = (await teamChat(anna, 'Команда 1'))!;
  const two = (await teamChat(other, 'Команда 2'))!;
  const [file1, file2] = [await upload(t, boris, 'план.png', 'image/png'), await upload(t, other, 'смета.png', 'image/png')];
  await say(boris, one.id, 'Пароль от витрины сменили', [file1]);
  const secret = await say(other, two.id, 'Смета на ремонт готова', [file2]);
  const find = async (who: Client, q: string) => (await ok<ChatHit[]>(who.get(`/chats/search?q=${encodeURIComponent(q)}`))).length;

  assert.deepEqual([(await anna.get(`/talk/chats/${one.id}`)).status, (await anna.get(`/files/${file1}`)).status, await find(anna, 'витрины')], [200, 200, 1]);
  for (const call of [() => anna.get(`/talk/chats/${two.id}`), () => anna.get(`/chats/${two.id}`), () => anna.get(`/files/${file2}`), () => anna.put(`/talk/messages/${secret}/reactions`, { kind: 'like', on: true })]) assert.equal((await call()).status, 404);
  assert.equal(await find(anna, 'смета'), 0);

  await ok(t.admin.patch(`/users/${anna.id}`, { teamId: await t.id('teams', 'Команда 2') }));
  for (const call of [() => anna.get(`/talk/chats/${one.id}`), () => anna.post(`/talk/chats/${one.id}`, { text: 'Я ещё тут' }), () => anna.get(`/talk/chats/${one.id}/people`), () => anna.post(`/talk/chats/${one.id}/seen`), () => anna.get(`/files/${file1}`), () => anna.get(`/chats/${one.id}`)]) assert.equal((await call()).status, 404);
  assert.deepEqual([(await anna.get(`/talk/chats/${two.id}`)).status, (await anna.get(`/files/${file2}`)).status, await find(anna, 'витрины'), await find(anna, 'смета')], [200, 200, 0, 1]);
  const group = (await ok(anna.get(`/search?q=${encodeURIComponent('витрины')}`))).find((g: { kind: string }) => g.kind === 'chats');
  assert.equal(group, undefined, 'общий поиск тоже закрыт');
  assert.equal(await teamChat(anna, 'Команда 1'), undefined);
  await ok(t.admin.patch(`/users/${anna.id}`, { teamId: await t.id('teams', 'Команда 1') }));
});

test('администратор не получает личную переписку ни одним маршрутом', async () => {
  const chat = await direct(anna, other);
  assert.equal(await direct(other, anna), chat, 'чат на двоих один');
  const file = await upload(t, anna, 'справка-личная.png', 'image/png');
  const message = await say(anna, chat, 'СЕКРЕТНОЕСЛОВО только тебе', [file]);
  await ok(other.post(`/talk/chats/${chat}`, { text: 'СЕКРЕТНЫЙОТВЕТ', replyTo: message }));
  await t.settle();
  const [{ id: any }] = await t.sql<{ id: string }[]>`select id from users where name = 'Вера'`;

  // Все адреса чтения, какие есть в системе. На место любого параметра ставим всё, что могло бы привести к переписке.
  const urls = new Set<string>();
  const routes = t.app.printRoutes({ commonPrefix: false, includeHooks: false });
  const stack: string[] = [];
  for (const line of routes.split('\n')) {
    const m = /^([│ ]*)(?:├──|└──) (.*?)(?: \((.*)\))?$/.exec(line);
    if (!m) continue;
    const depth = m[1].length / 4;
    stack.length = depth;
    stack[depth] = m[2];
    if (m[3]?.split(', ').includes('GET')) urls.add(stack.join(''));
  }
  const paths = [...urls].filter((u) => u.startsWith('/api/') && !u.includes('*') && !u.endsWith('/stream')).map((u) => u.slice(4));
  assert.ok(paths.length > 100 && paths.includes('/talk/chats/:id') && paths.includes('/files/:id'), `адресов ${paths.length}`);
  const query = `q=${encodeURIComponent('СЕКРЕТНОЕСЛОВО')}&search=${encodeURIComponent('СЕКРЕТНОЕСЛОВО')}&chat=${chat}`;
  const leaked: string[] = [];
  for (const p of paths) {
    for (const id of p.includes(':') ? [chat, message, file, any] : ['']) {
      for (const tail of ['', `?${query}`]) {
        const r = await t.admin.get(p.replace(/:\w+/g, id) + tail);
        if (/СЕКРЕТН|справка-личная/.test(typeof r.body === 'string' ? r.body : JSON.stringify(r.body))) leaked.push(p);
        if (p === '/files/:id' && id === file) assert.equal(r.status, 404, 'и сам файл закрыт');
      }
    }
  }
  assert.deepEqual([...new Set(leaked)], []);

  // Войти в чужой личный чат нельзя ни одним действием.
  for (const call of [() => t.admin.post(`/chats/${chat}/members`, { userIds: [t.admin.id] }), () => t.admin.post(`/talk/chats/${chat}`, { text: 'Проверка' }), () => t.admin.patch(`/talk/messages/${message}`, { text: 'х' }), () => t.admin.del(`/talk/messages/${message}`), () => t.admin.put(`/talk/messages/${message}/reactions`, { kind: 'like', on: true }), () => t.admin.put(`/talk/chats/${chat}/follow`, { on: true })]) assert.equal((await call()).status, 404);
  assert.equal((await t.sql`select 1 from audit_log where data::text like '%СЕКРЕТН%' or title like '%СЕКРЕТН%'`).length, 0, 'и в журнале текста нет');
  const [note] = await t.sql`select text, link from notifications where user_id = ${other.id} and kind = 'chat'`;
  assert.deepEqual([note.text, note.link], ['Анна пишет вам', `/company/chats/${chat}`]);
});

test('уволенный теряет доступ сразу, а его сообщения остаются под его именем', async () => {
  const gone = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Глеб' });
  const chat = await direct(gone, anna);
  await say(gone, chat, 'До встречи');
  const { id: group } = await ok(gone.post('/chats', { name: 'Обед', userIds: [anna.id, boris.id] }));
  await ok(t.admin.post(`/users/${gone.id}/dismiss`));
  assert.equal((await gone.get('/chats')).status, 401);
  const talk = await ok(anna.get(`/talk/chats/${chat}`));
  assert.deepEqual([talk.messages[0].userId, talk.messages[0].text], [gone.id, 'До встречи']);
  assert.ok(talk.closed, 'писать уволенному нельзя');
  assert.equal((await anna.post(`/talk/chats/${chat}`, { text: 'Привет' })).status, 409);
  const g = await ok(anna.get(`/chats/${group}`));
  assert.ok(!g.members.some((m: { userId: string }) => m.userId === gone.id));
  assert.equal(g.manages, true, 'группа не осталась без хозяина');
});

test('группу ведёт тот, кто её создал, а чужой в неё не попадёт', async () => {
  const { id } = await ok(anna.post('/chats', { name: 'Поход', userIds: [boris.id] }));
  assert.equal((await other.post(`/chats/${id}/members`, { userIds: [other.id] })).status, 404);
  assert.equal((await boris.patch(`/chats/${id}`, { name: 'Другое' })).status, 403);
  assert.equal((await boris.del(`/chats/${id}/members/${anna.id}`)).status, 403);
  await ok(boris.post(`/chats/${id}/members`, { userIds: [other.id] }));
  await ok(boris.del(`/chats/${id}/members/${boris.id}`));
  assert.equal((await boris.get(`/talk/chats/${id}`)).status, 404, 'вышел сам');
  const team = (await teamChat(anna, 'Команда 1'))!;
  assert.equal((await anna.post(`/chats/${team.id}/members`, { userIds: [other.id] })).status, 403, 'состав чата команды даёт сама команда');
  // Одновременно открытый личный чат остаётся одним.
  const ids = await Promise.all(Array.from({ length: 6 }, (_, i) => direct(i % 2 ? boris : other, i % 2 ? other : boris)));
  assert.equal(new Set(ids).size, 1);
});

test('непрочитанное, упоминание и «без звука»', async () => {
  const chat = (await teamChat(boris, 'Команда 1'))!.id;
  await ok(boris.post(`/talk/chats/${chat}/seen`));
  const card = async () => (await teamChat(boris, 'Команда 1'))!;
  const badge = async () => (await ok(boris.get('/company/unread'))).chats as number;
  assert.equal((await card()).unread, 0);
  await ok(boris.put(`/talk/chats/${chat}/follow`, { on: false }));
  const quiet = await badge();
  await say(anna, chat, 'Всем доброе утро');
  assert.deepEqual([(await card()).unread, (await card()).muted, await badge()], [1, true, quiet], 'без звука число в меню не растёт');
  const missed = (await ok(anna.post(`/talk/chats/${chat}`, { text: '@Борис глянь, @Вера не увидит' }))).missed;
  assert.deepEqual(missed, ['Вера']);
  assert.deepEqual([(await card()).called, await badge()], [true, quiet + 1], 'но если позвали, человек узнает');
  assert.equal((await t.sql`select 1 from notifications where user_id = ${boris.id} and kind = 'mention' and link = ${`/company/chats/${chat}`} and read_at is null`).length, 1);
  await ok(boris.post(`/talk/chats/${chat}/seen`));
  assert.equal((await t.sql`select 1 from notifications where user_id = ${boris.id} and link = ${`/company/chats/${chat}`} and read_at is null`).length, 0);
});

test('карточка заявки в чате не раскрывает чужое', async () => {
  const step = { id: 'work', kind: 'task', who: { kind: 'user', userId: anna.id }, action: 'проверяет', form: [], due: null, late: 'remind', watchers: [] } as unknown as Step;
  const process = await publishDef(t, [step], { title: 'Премия директору' });
  const { requestId } = await ok(t.admin.post(`/processes/${process}/start`, { data: {} }));
  const link = `/requests/${requestId}`;
  const chat = (await teamChat(anna, 'Команда 1'))!.id;
  await say(anna, chat, `Посмотрите ${link}`);
  const card = (who: Client) => who.get(`/company/card?link=${encodeURIComponent(link)}`);
  assert.match((await ok(card(anna))).title, /Премия директору/);
  const closed = await card(boris);
  assert.equal(closed.status, 404);
  const seen = JSON.stringify([closed.body, await ok(boris.get(`/talk/chats/${chat}`)), await ok(boris.get('/chats'))]);
  assert.ok(!seen.includes('Премия'), 'название чужой заявки не приходит нигде');
  assert.equal((await boris.get('/company/card?link=/requests/00000000-0000-4000-8000-000000000000')).body.error.message, closed.body.error.message, 'закрытое неотличимо от несуществующего');
});

test('объявление по расписанию выходит один раз при трёх процессах', async () => {
  const at = new Date(Date.now() + 3_600_000).toISOString();
  const { id } = await ok(t.admin.post('/news', { title: 'Планёрка', text: 'В десять', audience: all, when: at }));
  assert.equal((await anna.get(`/news/${id}`)).status, 404, 'раньше времени его никто не видит');
  await newsTick(t.sql);
  assert.equal((await t.sql`select 1 from news where id = ${id} and published_at is null`).length, 1);
  await t.sql`update news set publish_at = now() - interval '1 second' where id = ${id}`;
  // У каждого процесса свои соединения с базой, как у трёх серверов.
  const [{ name }] = await t.sql<{ name: string }[]>`select current_database() as name`;
  const servers = Array.from({ length: 3 }, () => connect(databaseUrl(name), 3));
  await Promise.all(servers.flatMap((s) => [newsTick(s), newsTick(s)]));
  await Promise.all(servers.map((s) => s.end()));
  await runTicks(t.sql);
  const people = (await t.sql`select 1 from users where status = 'active' and kind = 'person'`).length;
  assert.equal((await t.sql`select 1 from notifications where link = ${`/company/news/${id}`}`).length, people - 1, 'каждому, кроме автора, одно уведомление');
  assert.equal((await t.sql`select 1 from audit_log where entity = 'news' and entity_id = ${id} and action = 'publish'`).length, 1);
  assert.equal((await ok<NewsItem>(anna.get(`/news/${id}`))).state, 'published');
});

test('объявление видят только те, кому оно, а подтверждает каждый за себя', async () => {
  const two = await t.id('teams', 'Команда 2');
  const { id } = await ok(t.admin.post('/news', { title: 'Переезд второй команды', text: 'Собираем вещи', audience: { everyone: false, roles: [], teams: [two] }, must: true, when: 'now' }));
  assert.equal((await anna.get(`/news/${id}`)).status, 404);
  assert.equal((await anna.get(`/talk/news/${id}`)).status, 404);
  assert.ok(!JSON.stringify(await ok(anna.get('/news'))).includes('Переезд'));
  assert.ok(!JSON.stringify(await ok(anna.get(`/search?q=${encodeURIComponent('Переезд')}`))).includes('Переезд'));
  const n = await ok<NewsItem>(other.get(`/news/${id}`));
  assert.equal((await ok(other.get('/company/unread'))).news, 1);
  assert.equal((await other.post(`/news/${id}/read`, { confirm: true, rev: n.rev, userId: anna.id })).status, 400, 'чужого имени здесь не передать');
  await ok(other.post(`/news/${id}/read`, { confirm: true, rev: n.rev }));
  const readers = (await ok(t.admin.get(`/news/${id}/readers`))).people;
  assert.deepEqual(readers.map((r: { userId: string; confirmedAt: string | null }) => [r.userId, !!r.confirmedAt]), [[other.id, true]]);
  assert.equal((await other.get(`/news/${id}/readers`)).status, 403);
  // Руководитель пишет своей команде, но не чужой и не всем. Рядовой сотрудник не пишет объявлений.
  const one = await t.id('teams', 'Команда 1');
  const send = (who: Client, audience: unknown) => who.post('/news', { title: 'Привет', audience, when: 'now' });
  assert.equal((await send(lead, { everyone: false, roles: [], teams: [one] })).status, 200);
  assert.deepEqual([(await send(lead, all)).status, (await send(lead, { everyone: false, roles: [], teams: [two] })).status, (await send(anna, { everyone: false, roles: [], teams: [one] })).status], [403, 403, 403]);
  // Комментарии и отклики выключаются на сервере, а не только на экране.
  const quiet = await ok(t.admin.post('/news', { title: 'Тихо', audience: all, comments: false, reactions: false, when: 'now' }));
  assert.equal((await anna.post(`/talk/news/${quiet.id}`, { text: 'А почему?' })).status, 404);
  assert.equal((await anna.put(`/news/${quiet.id}/reactions`, { kind: 'like', on: true })).status, 403);
});

test('«Кто есть кто»: телефон открывает сам человек, день рождения без года и по желанию', async () => {
  const staff = await t.id('bases', 'staff');
  await t.sql`insert into rows (base_id, no, data) values (${staff}, 900, ${t.sql.json({ st_name: 'Анна', st_user: anna.id, st_job: 'Тестировщик', st_phone: '+12010001122', st_birth: '1994-03-05', st_rate: 700 })})`;
  const card = async () => (await ok(boris.get('/company/people'))).find((p: { id: string }) => p.id === anna.id);
  let c = await card();
  assert.deepEqual([c.contacts.map((x: { text: string }) => x.text), c.birthday, c.leadId], [['Тестировщик'], '03-05', lead.id]);
  // id убираем: в нём эти цифры могут сложиться случайно.
  const shown = JSON.stringify(c).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '');
  assert.ok(!/1994|7010001122|700/.test(shown), 'года, телефона и ставки в ответе нет');
  await ok(anna.put('/company/me', { field: 'st_phone', shown: true }));
  await ok(anna.put('/company/me', { field: 'birthday', shown: false }));
  c = await card();
  assert.deepEqual([c.contacts.length, c.birthday], [2, null]);
  assert.equal((await anna.put('/company/me', { field: 'st_rate', shown: true })).status, 403, 'открыть ставку нельзя');
});

test('срок хранения удаляет старые сообщения чатов, и только их', async () => {
  const chat = await direct(boris, lead);
  const file = await upload(t, boris, 'старое.png', 'image/png');
  const old = await say(boris, chat, 'Давно', [file]);
  const fresh = await say(boris, chat, 'Недавно');
  await t.sql`update talk_messages set created_at = now() - interval '7 months' where id = ${old}`;
  assert.equal(await forget(t.sql), 0, 'по умолчанию хранится всё');
  const { settings } = await ok(t.admin.get('/settings/company'));
  await ok(t.admin.put('/settings/company', { ...settings, contacts: { st_job: 'all' }, keepMonths: 6 }));
  assert.equal(await forget(t.sql), 1);
  assert.deepEqual((await ok(lead.get(`/talk/chats/${chat}`))).messages.map((m: { id: string }) => m.id), [fresh]);
  assert.equal((await t.sql`select 1 from files where id = ${file} and used_at is null`).length, 1, 'файл уйдёт с обычной уборкой');
  assert.equal((await anna.put('/settings/company', settings)).status, 403);
});
