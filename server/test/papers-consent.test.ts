// Согласие с документом по личной ссылке: код, отпечаток файла, один ответ и заявка, которая его ждёт.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import type { ConsentPage, PaperMade, PapersOf } from '@crm/shared/papers';
import type { PaperStep, Step } from '@crm/shared/process';
import { forgetLimits } from '../src/modules/engine/public.ts';
import { fileOf, makeDoc, ok, papersIdle, pathOf, pdfText, publish, savePaper, shop, start, testApp, turn, until, type Shop, type TestApp } from './papers-kit.ts';
import { Browser, codeFor, fakeSender, sent } from './signin-kit.ts';

let t: TestApp;
let s: Shop;
let paperId: string;
before(async () => {
  t = await testApp();
  s = await shop(t);
  await s.item('Стол', 1, 1_250_050);
  fakeSender('email', 'email');
  fakeSender('sms', 'phone');
  paperId = await savePaper(t, s.invoice(), 'Договор');
});
beforeEach(() => forgetLimits());
after(async () => {
  await papersIdle();
  await t.close();
});

const client = () => new Browser(t, { ip: '203.0.113.7', agent: 'Телефон клиента' });
const linkOf = (d: PaperMade) => new URL(d.consents[0].link!).pathname.replace('/agree/', '');
async function asked(to: object): Promise<{ d: PaperMade; link: string }> {
  const { id } = await makeDoc(t.admin, { paperId, rowId: s.order });
  await ok(t.admin.post(`/documents/${id}/consent`, to));
  const d = await ok<PaperMade>(t.admin.get(`/documents/${id}`));
  return { d, link: linkOf(d) };
}

test('без кода, с чужим кодом и во второй раз согласиться нельзя, а отметка печатается отдельным листом', async () => {
  const at = await makeDoc(t.admin, { paperId, rowId: s.order });
  const { contacts } = await ok<PapersOf>(t.admin.get(`/papers/for?rowId=${s.order}`));
  // У самого заказа почты и телефона нет, их подсказывает клиент. Скрытая почта и здесь остаётся за точками.
  assert.deepEqual(contacts.map((x) => [x.name, x.shown]), [['Клиент: Почта', 'cl•••@example.com'], ['Клиент: Телефон', '+12015551234']]);
  const { d, link } = await asked({ address: 'Client@Example.com' });
  assert.notEqual(d.id, at.id);
  const before = await fileOf(t, d.pdf);
  const c = client();
  const page = await ok<ConsentPage>(c.get(`/agree/${link}`));
  assert.equal(page.state, 'open');
  assert.ok(page.contact.includes('•') && !page.contact.includes('client@'), page.contact);
  assert.equal(page.print, d.print);
  assert.equal((await c.get(`/agree/${link}/file`)).status, 200);

  assert.equal((await c.post(`/agree/${link}`, { agree: true })).status, 400);
  assert.equal((await c.post(`/agree/${link}`, { agree: true, code: '123456' })).status, 400);
  await ok(c.post(`/agree/${link}/code`));
  assert.equal((await c.post(`/agree/${link}/code`)).status, 429, 'новый код сразу не присылается');
  const code = await codeFor('client@example.com');
  assert.equal((await c.post(`/agree/${link}`, { agree: true, code: code === '000000' ? '111111' : '000000' })).status, 400);
  // Два нажатия сразу: согласие записывается один раз.
  const both = await Promise.all([1, 2].map(() => c.post(`/agree/${link}`, { agree: true, code })));
  assert.deepEqual(both.map((x) => x.status === 200).sort(), [false, true]);
  assert.equal((await c.post(`/agree/${link}`, { agree: true, code })).status, 409);
  assert.equal((await c.post(`/agree/${link}`, { agree: false })).status, 409);

  const [done] = (await ok<PaperMade>(t.admin.get(`/documents/${d.id}`))).consents;
  assert.deepEqual([done.state, done.ip, done.link], ['agreed', '203.0.113.7', null]);
  const sheet = pdfText(await fileOf(t, done.sheet));
  for (const part of [d.title, 'client@example.com', '203.0.113.7', 'Телефон клиента', 'простое подтверждение, а не усиленная электронная подпись']) assert.ok(sheet.includes(part), `нет «${part}» в\n${sheet}`);
  assert.ok(sheet.replaceAll(' ', '').includes(d.print!), 'отпечаток файла на листе');
  assert.deepEqual(await fileOf(t, d.pdf), before, 'сам документ не изменился');
  assert.equal((await ok<ConsentPage>(c.get(`/agree/${link}`))).state, 'agreed');
  assert.equal((await c.get(`/agree/${link}/sheet`)).status, 200, 'отметку клиент скачивает сам');
  assert.equal((await t.admin.post(`/documents/${d.id}/consent`, { address: 'client@example.com' })).status, 400, 'согласие уже есть');
});

test('на подменённый, заменённый и просроченный документ согласие не принимается', async () => {
  const swapped = await asked({ address: '+1 201 555 12 34' });
  const c = client();
  await ok(c.post(`/agree/${swapped.link}/code`));
  const code = await codeFor('+12015551234');
  await writeFile(await pathOf(t, swapped.d.pdf), Buffer.concat([await fileOf(t, swapped.d.pdf), Buffer.from('\n')]));
  const refused = await c.post(`/agree/${swapped.link}`, { agree: true, code });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error.message, /изменился/);
  assert.equal((await ok<ConsentPage>(c.get(`/agree/${swapped.link}`))).state, 'open');

  const old = await asked({ address: 'client@example.com' });
  await makeDoc(t.admin, { paperId, before: old.d.id });
  assert.equal((await ok<ConsentPage>(c.get(`/agree/${old.link}`))).state, 'closed');
  assert.equal((await c.get(`/agree/${old.link}/file`)).status, 404);
  assert.equal((await c.post(`/agree/${old.link}/code`)).status, 409);

  const late = await asked({ address: 'client@example.com' });
  await t.sql`update document_consents set expires_at = now() - interval '1 minute' where token = ${late.link}`;
  assert.deepEqual([(await ok<ConsentPage>(c.get(`/agree/${late.link}`))).late, (await c.post(`/agree/${late.link}`, { agree: false })).status], [true, 409]);
  assert.equal((await c.get('/agree/0000000000000000000000000000')).status, 404);
  const stranger = await t.user({ roles: ['junior'] });
  assert.equal((await stranger.post(`/documents/${old.d.id}/consent`, { address: 'me@example.com' })).status, 404);
});

test('заявка ждёт ответа: согласие, отказ, срок и закрытая просьба ведут по своим веткам', async () => {
  const end = (id: string, label: string): Step => ({ id, kind: 'end', label, outcome: 'ok' });
  const step: PaperStep = {
    id: 'doc', kind: 'paper', paperId, row: 'data.of', format: 'pdf', field: { id: 'file', name: 'Договор', type: 'file' }, consent: { to: { ref: 'data.to' }, due: { n: 1, unit: 'day' } },
    branches: [{ id: 'yes', label: 'Согласен', rule: null, steps: [end('e1', 'Согласен')] }, { id: 'no', label: 'Не согласился', rule: null, steps: [end('e2', 'Не согласился')] }],
  };
  const processId = await publish(t, { form: [{ id: 'of', name: 'Заказ', type: 'link', linkBaseId: s.orders.id }, { id: 'to', name: 'Куда', type: 'email' }], steps: [step] });
  const run = async (email: string) => {
    const id = await start(t.admin, processId, { data: { of: [s.order], to: email } });
    await until(t, 'заявка ждёт клиента', async () => (await t.sql`select 1 from document_consents c join documents d on d.id = c.document_id where d.request_id = ${id} and c.state = 'open'`).length === 1);
    const { made } = await ok<PapersOf>(t.admin.get(`/papers/for?requestId=${id}`));
    return { id, d: made[0], link: linkOf(made[0]) };
  };
  const result = async (id: string) => (await t.sql`select status, result, steps -> 'doc' ->> 'agreed' as agreed, steps -> 'doc' ->> 'answered' as answered from requests where id = ${id}`)[0];
  const c = client();

  const yes = await run('yes@example.com');
  assert.match((await ok(t.admin.get(`/requests/${yes.id}`))).now[0].text, /согласия клиента/);
  // Письмо со ссылкой система отправляет сама.
  assert.ok((await t.sql`select 1 from mail_jobs where address = 'yes@example.com' and letter::text like ${`%${yes.link}%`}`).length);
  assert.equal((await t.admin.post('/documents', { paperId, before: yes.d.id })).status, 409, 'пока клиент решает, документ не меняют');
  await ok(c.post(`/agree/${yes.link}/code`));
  await ok(c.post(`/agree/${yes.link}`, { agree: true, code: await codeFor('yes@example.com') }));
  assert.deepEqual({ ...(await result(yes.id)) }, { status: 'done', result: 'Согласен', agreed: 'true', answered: 'true' });

  const no = await run('no@example.com');
  await ok(c.post(`/agree/${no.link}`, { agree: false, note: 'Не та сумма' }));
  assert.deepEqual({ ...(await result(no.id)) }, { status: 'done', result: 'Не согласился', agreed: 'false', answered: 'true' });
  assert.equal((await ok<PaperMade>(t.admin.get(`/documents/${no.d.id}`))).consents[0].note, 'Не та сумма');

  const late = await run('late@example.com');
  await t.sql`update timers set fire_at = now() where request_id = ${late.id} and kind = 'consent'`;
  await turn(t);
  // Молчание это не отказ: ветка та же, но заявка их различает.
  assert.deepEqual({ ...(await result(late.id)) }, { status: 'done', result: 'Не согласился', agreed: 'false', answered: 'false' });
  assert.equal((await c.post(`/agree/${late.link}`, { agree: false })).status, 409);

  const closed = await run('closed@example.com');
  await ok(t.admin.post(`/consents/${closed.d.consents[0].id}/close`));
  assert.deepEqual([(await result(closed.id)).result, (await result(closed.id)).answered], ['Не согласился', 'false']);

  // Заявку отменили: ссылка больше не работает, хотя срок ещё не вышел.
  const gone = await run('gone@example.com');
  await ok(t.admin.post(`/requests/${gone.id}/cancel`, { comment: 'Передумали' }));
  assert.equal((await ok<ConsentPage>(c.get(`/agree/${gone.link}`))).state, 'closed');
  assert.ok(!sent.includes('gone@example.com'));
});

test('код в чат: пока туда нельзя писать, попытка не тратится и человеку говорят, что сделать, а код уходит один раз', async () => {
  const got: string[] = [];
  const fakes = await import('../src/core/channels.ts');
  fakes.registerChannel({ id: 'chat-x', name: 'Чат', icon: 'send', address: 'id', limits: { text: 1000, files: 0, fileSize: 1 }, send: async (m) => { got.push(m.text); return { externalId: `x-${got.length}` }; } });
  try {
    const r = await t.sql.begin((tx) => fakes.receive(tx, { channel: 'chat-x', address: 'c-9', name: 'Клиент', externalId: 'c-9', text: 'Жду договор' }));
    const [c] = await t.sql<{ id: string }[]>`select id from contacts where dialog_id = ${r.dialogId}`;
    const { link } = await asked({ address: 'Client@Example.com' });
    await t.sql`update document_consents set way = 'chat', address = ${c.id} where token = ${link}`;
    const b = client();
    const tries = async () => (await t.sql`select sent, sent_at from document_consents where token = ${link}`)[0];
    await t.sql`update contacts set until = now() - interval '1 minute' where id = ${c.id}`;
    const no = await b.post(`/agree/${link}/code`);
    assert.equal(no.status, 409);
    assert.match(no.body.error.message, /сейчас нельзя\. Напишите туда любое сообщение/);
    assert.deepEqual([got, await tries()], [[], { sent: 0, sent_at: null }]);
    // Клиент написал, и срок ответа открылся.
    await t.sql`update contacts set until = null where id = ${c.id}`;
    await ok(b.post(`/agree/${link}/code`));
    assert.equal((await b.post(`/agree/${link}/code`)).status, 429);
    assert.equal(got.length, 1);
    assert.equal((await t.sql`select 1 from client_messages where text like '%Код для согласия%'`).length, 0, 'в переписке кода нет');
    await ok(b.post(`/agree/${link}`, { agree: true, code: /\d{6}/.exec(got[0])![0] }));
  } finally {
    fakes.removeChannel('chat-x');
  }
});
