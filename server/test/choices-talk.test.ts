// Правила общения: свои и чужие сообщения, чаты, открытые администратору, объявления и статьи на проверке.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ChatCard, NewsItem } from '@crm/shared/company';
import { ok } from './bricks-kit.ts';
import { testApp, upload, type Client, type TestApp } from './talk-kit.ts';

let t: TestApp;
let [lead, ann, bob, press, keeper]: Client[] = [];
const choose = (id: string, value: unknown) => ok(t.admin.put(`/choices/${id}`, { value }));
const usual = async () => { await t.sql`delete from settings where key = 'choices'`; };
const refused = async (who: Client, id: string, value: unknown) => assert.equal((await who.put(`/choices/${id}`, { value })).status, 403, id);
const direct = async (from: Client, to: Client) => (await ok(from.post('/chats/direct', { userId: to.id }))).id as string;
const say = async (who: Client, chat: string, text: string, files: string[] = []) => (await ok(who.post(`/talk/chats/${chat}`, { text, files }))).id as string;
const notes = async (who: Client) => (await t.sql<{ text: string }[]>`select text from notifications where user_id = ${who.id} order by created_at`).map((x) => x.text);

before(async () => {
  t = await testApp();
  lead = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Лида' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 1'`;
  ann = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' });
  bob = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Боб' });
  await t.sql`insert into roles (key, name) values ('press', 'Редактор'), ('keeper', 'Настройщик')`;
  await t.sql`insert into grants (role_id, object, object_id, rights) select r.id, 'cap', x.cap, 'true' from (values ('press', 'news'), ('press', 'knowledge'), ('keeper', 'settings')) x(role, cap) join roles r on r.key = x.role`;
  press = await t.user({ roles: ['press'], name: 'Редактор' });
  keeper = await t.user({ roles: ['keeper'], name: 'Настройщик' });
});
after(() => t?.close());

test('своё сообщение меняют всегда, сутки, час или никогда', async () => {
  const chat = await direct(ann, bob);
  const at = async (hours: number) => { const id = await say(ann, chat, 'Черновик'); await t.sql`update talk_messages set created_at = now() - make_interval(hours => ${hours}) where id = ${id}`; return id; };
  const edit = async (id: string) => (await ann.patch(`/talk/messages/${id}`, { text: 'Готово' })).status;
  const drop = async (id: string) => (await ann.del(`/talk/messages/${id}`)).status;
  assert.deepEqual([await edit(await at(900)), await drop(await at(900))], [200, 200]);
  await choose('ownMessage', 'day');
  assert.deepEqual([await edit(await at(23)), await edit(await at(25)), await drop(await at(25))], [200, 403, 403]);
  await choose('ownMessage', 'hour');
  assert.deepEqual([await edit(await at(0)), await edit(await at(2))], [200, 403]);
  const list = (await ok(ann.get(`/talk/chats/${chat}`))).messages;
  assert.ok(list.some((m: any) => m.mayEdit) && list.some((m: any) => m.userId === ann.id && !m.mayEdit), 'экран не показывает кнопку, которая откажет');
  await choose('ownMessage', 'never');
  assert.deepEqual([await edit(await at(0)), await drop(await at(0))], [403, 403]);
  // Часы базы впереди часов сервера: запрет от этого не слабеет.
  const ahead = await at(0);
  await t.sql`update talk_messages set created_at = now() + interval '1 minute' where id = ${ahead}`;
  assert.deepEqual([await edit(ahead), await drop(ahead)], [403, 403]);
  await t.sql`delete from talk_messages where id = ${ahead}`;
  await refused(ann, 'ownMessage', 'always');
  await usual();
});

test('чужое сообщение не удаляет никто, пока компания не решила иначе', async () => {
  const group = (await ok(lead.post('/chats', { name: 'Поход', userIds: [ann.id, bob.id, t.admin.id] }))).id as string;
  const drop = async (who: Client) => (await who.del(`/talk/messages/${await say(bob, group, 'Лишнее')}`)).status;
  assert.deepEqual([await drop(t.admin), await drop(lead)], [403, 403]);
  await choose('otherMessage', 'admin');
  assert.deepEqual([await drop(t.admin), await drop(lead)], [200, 403]);
  await choose('otherMessage', 'owner');
  assert.deepEqual([await drop(lead), await drop(ann)], [200, 403], 'группу ведёт тот, кто её создал');
  const id = await say(bob, group, 'Спорное');
  await ok(lead.del(`/talk/messages/${id}`));
  assert.equal((await bob.post(`/talk/messages/${id}/restore`)).status, 403, 'убранное другим автор сам не вернёт');
  assert.equal((await t.sql`select count(*)::int as n from audit_log where entity = 'message' and action = 'delete' and user_id = ${lead.id} and entity_id = ${id}`)[0].n, 1);
  await refused(keeper, 'otherMessage', 'owner');
  await usual();
});

test('чаты открываются администратору только вперёд: участники знают, прежнее закрыто, каждое чтение в журнале', async () => {
  const chat = await direct(ann, bob);
  await say(ann, chat, 'СТАРОЕ до правила');
  const open = () => t.admin.get('/chats/open');
  assert.equal((await open()).status, 403);
  await refused(keeper, 'chatsOpen', true);
  await choose('chatsOpen', true);
  await t.settle();
  assert.ok((await notes(ann)).some((x) => /администратор/i.test(x)), 'людям сказали об этом');
  const card = async (who: Client) => ok<ChatCard & { openSince: string | null }>(who.get(`/chats/${chat}`));
  assert.ok((await card(bob)).openSince);
  const file = await upload(t, ann, 'справка.pdf', 'application/pdf');
  await say(ann, chat, 'НОВОЕ после правила', [file]);
  assert.equal((await open()).body.filter((c: any) => c.id === chat).length, 1);
  const read = await ok(t.admin.get(`/chats/open/${chat}`));
  assert.deepEqual(read.messages.map((m: any) => m.text), ['НОВОЕ после правила']);
  assert.equal((await t.admin.get(`/files/${file}`)).status, 404, 'сам файл открывают только участники');
  for (const who of [keeper, lead]) assert.equal((await who.get(`/chats/open/${chat}`)).status, 403);
  assert.equal((await t.sql`select count(*)::int as n from audit_log where action = 'view_chat' and entity_id = ${chat} and user_id = ${t.admin.id}`)[0].n, 1);

  await choose('chatsOpen', false);
  await say(ann, chat, 'ЗАКРЫТОЕ между правилами');
  assert.equal((await t.admin.get(`/chats/open/${chat}`)).status, 403);
  assert.equal((await card(bob)).openSince, null);
  await choose('chatsOpen', true);
  assert.doesNotMatch(JSON.stringify((await t.admin.get(`/chats/open/${chat}`)).body), /ЗАКРЫТОЕ|СТАРОЕ/, 'написанное, пока было закрыто, не откроется никогда');
  await choose('chatsOpen', false);
  await usual();
});

test('объявление руководителя: сам, через проверку или никак', async () => {
  const team = await t.id('teams', 'Команда 1');
  const body = (title: string, when = 'now') => ({ title, text: 'Собираемся в пятницу', audience: { everyone: false, roles: [], teams: [team] }, pinned: false, must: false, reactions: true, comments: true, when });
  const seen = async (id: string) => (await ann.get(`/news/${id}`)).status;
  const free = await ok(lead.post('/news', body('Сразу')));
  assert.deepEqual([free.asked, await seen(free.id)], [false, 200]);

  await choose('newsLead', 'check');
  const made = await ok(lead.post('/news', body('На проверку')));
  assert.deepEqual([made.asked, await seen(made.id)], [true, 404]);
  const asked = async (who: Client) => (await ok<NewsItem>(who.get(`/news/${made.id}`))).asked;
  assert.ok((await asked(press)) && (await asked(lead)));
  assert.equal((await lead.post(`/news/${made.id}/return`, { comment: 'Сам себе' })).status, 403);
  await ok(press.post(`/news/${made.id}/return`, { comment: 'Добавьте время' }));
  assert.ok((await notes(lead)).some((x) => /вернули на доработку: Добавьте время/.test(x)));
  const rev = async () => (await ok<NewsItem>(press.get(`/news/${made.id}`))).rev;
  assert.equal((await ok(lead.patch(`/news/${made.id}`, { ...body('На проверку, в семь'), rev: await rev() }))).asked, true);
  await ok(press.patch(`/news/${made.id}`, { ...body('На проверку, в семь'), rev: await rev() }));
  assert.equal(await seen(made.id), 200);
  assert.equal((await lead.patch(`/news/${made.id}`, { ...body('Переписал'), rev: await rev() })).status, 403, 'вышедшее без проверки не переписать');

  await choose('newsLead', 'no');
  assert.equal((await lead.post('/news', body('Никак'))).status, 403);
  await ok(press.post('/news', body('Редактор пишет всегда')));
  await refused(lead, 'newsLead', 'free');
  await usual();
});

test('статья выходит сразу или после проверки', async () => {
  const section = (await ok(t.admin.post('/knowledge/sections', { name: 'Правила', writers: { everyone: false, roles: [], teams: [await t.id('teams', 'Команда 1')] } }))).id;
  const write = async (title: string) => {
    const { id } = await ok(ann.post('/knowledge/articles', { sectionId: section, title }));
    const a = await ok(ann.get(`/knowledge/articles/${id}`));
    const { rev } = await ok(ann.put(`/knowledge/articles/${id}/draft`, { title, text: 'Как мы работаем', rev: a.draft.rev, over: false }));
    return { id: id as string, rev, publishes: a.publishes as boolean, send: () => ann.post(`/knowledge/articles/${id}/publish`, { rev, again: false }) };
  };
  const first = await write('Сразу');
  assert.deepEqual([first.publishes, (await ok(first.send())).asked], [true, false]);
  await choose('kbCheck', true);
  const next = await write('Через проверку');
  assert.deepEqual([next.publishes, (await ok(next.send())).asked, (await bob.get(`/knowledge/articles/${next.id}`)).body.version ?? null], [false, true, null]);
  assert.deepEqual((await ok(press.get('/knowledge/waiting'))).map((x: any) => x.title), ['Через проверку']);
  assert.deepEqual((await ann.get('/knowledge/waiting')).body.length ?? 0, 0, 'чужой очереди автор не видит');
  await ok(press.post(`/knowledge/articles/${next.id}/return`, { comment: 'Нет примера' }));
  assert.ok((await notes(ann)).some((x) => /вернули на доработку: Нет примера/.test(x)));
  await ok(next.send());
  const { asked } = await ok(press.post(`/knowledge/articles/${next.id}/publish`, { rev: next.rev, again: false }));
  assert.equal(asked, false);
  assert.equal((await ok(bob.get(`/knowledge/articles/${next.id}`))).title, 'Через проверку');
  await refused(ann, 'kbCheck', false);
  await usual();
});
