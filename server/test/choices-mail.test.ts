// Правила о клиентах: отписка от всех ящиков или от одного, автоответчики, сколько ждать сломанную почту, сколько кодов к документу.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { PaperMade } from '@crm/shared/papers';
import type { MailStep, Step } from '@crm/shared/process';
import { forgetLimits } from '../src/modules/engine/public.ts';
import { publishDef } from './talk-kit.ts';
import { addBox, deliverAll, header, letter, mailServer, receiveAll, type Post } from './mail-kit.ts';
import { makeDoc, ok, papersIdle, publish, savePaper, shop, start, testApp, type Client, type TestApp } from './papers-kit.ts';
import { Browser, fakeSender } from './signin-kit.ts';

let t: TestApp;
let post: Post;
let anna: Client;
let [news, sales] = ['', ''];
const [NEWS, SALES] = ['news@crm.test', 'sales@crm.test'];
const choose = (id: string, value: unknown) => ok(t.admin.put(`/choices/${id}`, { value }));
const usual = async () => { await t.sql`delete from settings where key = 'choices'`; };
const mail = (o: Partial<MailStep> = {}): Step => ({ id: 'mail', kind: 'mail', mailboxId: news, to: { value: 'one@client.test' }, subject: 'Новости', text: 'Здравствуйте', files: [], ...o }) as Step;
const to = (address: string) => post.sent.filter((x) => x.to === address);

before(async () => {
  t = await testApp();
  post = await mailServer();
  [news, sales] = [await addBox(t, post, NEWS), await addBox(t, post, SALES)];
  anna = await t.user({ roles: ['sales'], name: 'Анна' });
});
after(async () => {
  await papersIdle();
  await t.close();
  await post.close();
});

test('отписка действует для всех ящиков, а по решению компании только для того, от которого отписались', async () => {
  const sending = async (address: string) => publish(t, { steps: [mail({ bulk: true, to: { value: address } }), mail({ id: 'other', mailboxId: sales, bulk: true, to: { value: address } })] });
  /** Кому дошло после отписки по ссылке из письма первого ящика. */
  const after = async (address: string) => {
    const p = await sending(address);
    await start(t.admin, p);
    await deliverAll(t);
    assert.equal(to(address).length, 2);
    const link = /<(https?:\/\/[^>]+)>/.exec(header(to(address).find((x) => x.from === NEWS)!.source, 'list-unsubscribe')[0])![1];
    const { pathname, search } = new URL(link);
    const about = async () => (await t.app.inject({ method: 'GET', url: `${pathname}/about${search}` })).json();
    const was = await about();
    assert.equal((await t.app.inject({ method: 'POST', url: `${pathname}${search}` })).statusCode, 200);
    post.sent.length = 0;
    await start(t.admin, p);
    await deliverAll(t);
    return { from: to(address).map((x) => x.from), was, now: await about(), pathname };
  };
  const all = await after('everyone@list.test');
  assert.deepEqual([all.from, all.was, all.now.off], [[], { address: 'e•••@list.test', off: false }, true]);

  assert.equal((await anna.put('/choices/mailOff', { value: 'box' })).status, 403);
  await choose('mailOff', 'box');
  const one = await after('one@list.test');
  assert.deepEqual([one.from, one.was.box, one.now], [[SALES], NEWS, { address: 'o•••@list.test', off: true, box: NEWS }]);
  const list = async () => Object.fromEntries((await ok(t.admin.get('/mail/optouts'))).items.map((x: any) => [x.address, x.boxes]));
  assert.deepEqual(await list(), { 'everyone@list.test': null, 'one@list.test': [NEWS] }, 'кто отписался раньше, остаётся отписанным от всех');
  // Человек может отписаться и от всего сразу.
  assert.equal((await t.app.inject({ method: 'POST', url: one.pathname })).statusCode, 200);
  post.sent.length = 0;
  await start(t.admin, await sending('one@list.test'));
  await deliverAll(t);
  assert.equal(to('one@list.test').length, 0);

  // Правило вернули: отписка от одного ящика снова означает «не писать совсем».
  await after('two@list.test');
  await choose('mailOff', 'all');
  post.sent.length = 0;
  await start(t.admin, await sending('two@list.test'));
  await deliverAll(t);
  assert.equal(to('two@list.test').length, 0);
  await ok(t.admin.post('/mail/optouts/back', { address: 'two@list.test' }));
  await start(t.admin, await sending('two@list.test'));
  await deliverAll(t);
  assert.equal(to('two@list.test').length, 2);
  await usual();
});

test('автоответчик: после скольких писем за час процессы перестают на него отвечать', async () => {
  const p = await publishDef(t, [mail({ mailboxId: sales, to: { ref: 'client.address' } as never, subject: 'Приняли' })], { start: { kind: 'mail', mailboxId: sales, filter: { match: 'all', items: [] }, on: 'each', robots: false, baseId: null } as never });
  const runs = async (from: string, letters: number) => {
    for (let i = 0; i < letters; i++) {
      post.put(SALES, letter({ from, to: SALES, subject: 'Вопрос', text: `Письмо ${i}` }));
      await receiveAll(t, sales);
      await deliverAll(t);
    }
    return (await t.sql`select count(*)::int as n from requests r join dialogs d on d.id = r.dialog_id join contacts c on c.dialog_id = d.id where r.process_id = ${p} and c.address = ${from}`)[0].n;
  };
  assert.equal(await runs('usual@robot.test', 5), 5);
  await choose('mailLoop', 3);
  assert.equal(await runs('strict@robot.test', 5), 3);
  await choose('mailLoop', null);
  assert.equal(await runs('never@robot.test', 12), 12);
  assert.equal((await anna.put('/choices/mailLoop', { value: null })).status, 403);
  await usual();
});

test('сломанная почта: сообщение ждёт столько часов, сколько решила компания', async () => {
  const p = await publish(t, { steps: [mail({ to: { value: 'wait@client.test' } })] });
  const sent = async (hoursAgo: number) => {
    await start(t.admin, p);
    // Первая попытка идёт в фоне: пока она не кончилась, письмо «отправляется», а не «ждёт».
    await deliverAll(t);
    const [m] = await t.sql`update client_messages m set created_at = now() - make_interval(hours => ${hoursAgo}) from contacts c where c.id = m.contact_id and c.address = 'wait@client.test' and m.status = 'queued' returning m.id`;
    await t.sql`update client_messages set next_at = now() where id = ${m.id}`;
    await deliverAll(t);
    const [now] = await t.sql`select status from client_messages where id = ${m.id}`;
    await t.sql`update client_messages set status = 'failed' where id = ${m.id}`;
    return now.status;
  };
  const right = post.password;
  post.password = 'сменили-пароль';
  try {
    assert.deepEqual([await sent(23), await sent(25)], ['queued', 'failed']);
    await choose('holdHours', 48);
    assert.deepEqual([await sent(25), await sent(49)], ['queued', 'failed']);
    assert.equal((await anna.put('/choices/holdHours', { value: 168 })).status, 403);
  } finally {
    post.password = right;
  }
  await usual();
});

test('сколько раз клиент попросит код к одной ссылке на документ', async () => {
  fakeSender('email', 'email');
  const s = await shop(t);
  await s.item('Стол', 1, 1000);
  const paperId = await savePaper(t, s.invoice(), 'Договор');
  const codes = async (n: number) => {
    const { id } = await makeDoc(t.admin, { paperId, rowId: s.order });
    await ok(t.admin.post(`/documents/${id}/consent`, { address: 'client@example.com' }));
    const link = (await ok<PaperMade>(t.admin.get(`/documents/${id}`))).consents[0].link!.split('/').at(-1);
    const c = new Browser(t, { ip: '203.0.113.7', agent: 'Телефон клиента' });
    const got = [];
    for (let i = 0; i < n; i++) {
      forgetLimits();
      got.push((await c.post(`/agree/${link}/code`)).status);
      await t.sql`update document_consents set sent_at = now() - interval '2 minutes'`;
    }
    return got.filter((x) => x === 200).length;
  };
  assert.equal(await codes(12), 10);
  await choose('consentCodes', 2);
  assert.equal(await codes(4), 2);
  assert.equal((await anna.put('/choices/consentCodes', { value: 100 })).status, 403);
  await usual();
});
