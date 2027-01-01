// Что не утекает и что не теряется на экране: имя вместо телефона в заготовке, журнал действий, согласие по чату, давние сообщения длинной переписки.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ClientMessage, DialogDetail, InboxList } from '@crm/shared/talk';
import { contactText } from '../src/modules/papers/consent.ts';
import { makeKey } from './api-kit.ts';
import { connectOne, net, ok, says, settle, world, type World } from './channels-kit.ts';
import type { TestApp } from './talk-kit.ts';

let w: World;
let t: TestApp;
let own: string;
before(async () => {
  w = await world();
  t = w.t;
  own = await connectOne(t, 'own', 'Отдел продаж');
});
after(() => t.close());

const open = (id: string, who = w.seller) => ok<DialogDetail>(who.get(`/inbox/${id}`));
const why = (r: { body: any }): string => r.body.error.message;
const mask = (n: number | null) => ok(t.admin.patch(`/fields/${w.F.phone}`, { mask: n }));

test('заготовка с именем: вместо телефона, ника и номера остаётся место, а текст со скобками клиенту не уходит', async () => {
  const { id: reply } = await ok(t.admin.post('/inbox/replies', { name: 'Приветствие', text: 'Здравствуйте, {{name}}! Меня зовут {{me}}' }));
  const fill = async (dialogId: string) => (await ok<{ text: string }>(w.seller.post(`/inbox/replies/${reply}/fill`, { dialogId }))).text;
  const d = await says(t, { channel: 'own', account: own, address: '12025550707@s', externalId: 'fill-1', name: '', label: '+12025550707' });
  await mask(4);
  try {
    // Телефон скрыт: раньше заготовка вписывала его целиком.
    const text = await fill(d.dialogId);
    assert.equal(text, 'Здравствуйте, {{имя клиента}}! Меня зовут Анна');
    // Автор ответа имени не вписал: клиент скобок не увидит.
    const r = await w.seller.post(`/inbox/${d.dialogId}/messages`, { text });
    assert.equal(r.status, 400);
    assert.match(why(await w.seller.post(`/inbox/${d.dialogId}/messages`, { templateId: reply })), /Как зовут клиента, неизвестно/);
    // Имя с телефоном внутри закрыто наполовину: и такое обращение не подставляем.
    const e = await says(t, { channel: 'own', account: own, address: 'fill-2', externalId: 'fill-2', name: 'Глеб +1 202 555-07-08' });
    assert.ok(!(await fill(e.dialogId)).includes('555'));
  } finally {
    await mask(null);
  }
  // Телефон открыт, но обращаться к человеку по номеру всё равно нельзя. Ник и внутренний номер канала тоже не имя.
  assert.match(await fill(d.dialogId), /\{\{имя клиента\}\}/);
  const nick = await says(t, { channel: 'own', account: own, address: 'fill-3', externalId: 'fill-3', name: '', label: '@maria_l' });
  assert.match(await fill(nick.dialogId), /\{\{имя клиента\}\}/);
  net.sent.length = 0;
  const known = await says(t, { channel: 'own', account: own, address: 'fill-4', externalId: 'fill-4', name: 'Мария' });
  assert.equal(await fill(known.dialogId), 'Здравствуйте, Мария! Меня зовут Анна');
  await ok(w.seller.post(`/inbox/${known.dialogId}/messages`, { templateId: reply }));
  await settle(t);
  assert.deepEqual(net.sent.map((m) => m.text), ['Здравствуйте, Мария! Меня зовут Анна']);
});

test('скрытый телефон не виден в журнале действий, в поиске по журналу и в согласии с документом', async () => {
  const [a, b] = ['12025550601', '12025550602'];
  const d = await says(t, { channel: 'own', account: own, address: a, externalId: 'log-1', name: '', label: `+${a}` });
  const e = await says(t, { channel: 'own', account: own, address: b, externalId: 'log-2', name: '', label: `+${b}` });
  await ok(t.admin.post(`/inbox/${d.dialogId}/merge`, { dialogId: e.dialogId }));
  const second = (await open(d.dialogId)).contacts.find((c) => c.label === `+${b}`)!;
  await ok(t.admin.post(`/inbox/${d.dialogId}/split`, { contactId: second.id }));
  const journal = async (search = '') => JSON.stringify((await ok(t.admin.get(`/audit?entity=dialog&search=${encodeURIComponent(search)}`))).items);
  assert.ok((await journal()).includes(a) && (await journal()).includes(b), 'пока телефон открыт, журнал понятен');
  assert.ok((await journal('5550601')).includes(a));
  assert.ok((await contactText(t.sql, { way: 'chat', address: second.id, covered: false }, true)).includes(b));
  await mask(4);
  try {
    const all = await journal();
    assert.ok(all.includes('merge') && all.includes('split'));
    for (const x of [a, b, a.slice(1), b.slice(1)]) assert.ok(!all.includes(x), x);
    assert.equal(await journal('5550601'), '[]', 'по части номера запись не найти');
    const shown = await contactText(t.sql, { way: 'chat', address: second.id, covered: false }, true);
    assert.ok(!shown.includes(b.slice(1)), shown);
  } finally {
    await mask(null);
  }
});

test('длинная переписка: найденное давнее сообщение открывается вместе с соседями, дальше можно идти в обе стороны', async () => {
  const d = await says(t, { channel: 'own', account: own, address: 'long-1', externalId: 'long-0', text: 'Самое первое' });
  const [c] = await t.sql<{ id: string }[]>`select id from contacts where address = 'long-1'`;
  await t.sql`insert into client_messages (dialog_id, contact_id, incoming, text, external_id, status, at)
    select ${d.dialogId}, ${c.id}, true, case when n = 100 then 'Договорились на синий диван' else 'Сообщение ' || n end, 'long-' || n, 'received', now() - interval '1 day' + make_interval(secs => n) from generate_series(1, 2400) n`;
  await t.sql`update client_messages set at = now() - interval '2 days' where id = ${d.messageId}`;
  const [{ id: old }] = await t.sql<{ id: string }[]>`select id from client_messages where external_id = 'long-100'`;
  const list = await ok<InboxList>(w.seller.get(`/inbox?tab=all&search=${encodeURIComponent('синий диван')}`));
  assert.equal(list.items[0].id, d.dialogId);
  type Page = { messages: ClientMessage[]; more: boolean; newer?: boolean };
  const ask = (q: string, who = w.seller) => who.get(`/inbox/${d.dialogId}/messages?${q}`);
  const at = (p: Page, text: string) => p.messages.findIndex((m) => m.text === text);
  const near = await ok<Page>(ask(`to=${old}`));
  assert.ok(near.messages.length <= 200 && at(near, 'Договорились на синий диван') > 0, 'сообщение на экране, и страница небольшая');
  assert.deepEqual([near.more, near.newer], [true, true]);
  assert.ok(at(near, 'Сообщение 99') === at(near, 'Договорились на синий диван') - 1 && at(near, 'Сообщение 101') === at(near, 'Договорились на синий диван') + 1, 'порядок без дыр');
  // Вперёд до самого конца: ни одно сообщение не пропало и не удвоилось.
  const seen = near.messages.map((m) => m.id);
  let end = near.newer;
  for (let i = 0; end && i < 100; i++) {
    const p = await ok<Page>(ask(`after=${seen.at(-1)}`));
    seen.push(...p.messages.map((m) => m.id));
    end = p.newer;
  }
  assert.equal(end, false);
  for (let back = near.more; back; ) {
    const p = await ok<Page>(ask(`before=${seen[0]}`));
    seen.unshift(...p.messages.map((m) => m.id));
    back = p.more;
  }
  assert.deepEqual([new Set(seen).size, seen.length], [2401, 2401]);
  // Недавнее открывается как раньше: одной страницей до конца.
  const [{ id: recent }] = await t.sql<{ id: string }[]>`select id from client_messages where external_id = 'long-2300'`;
  const fresh = await ok<Page>(ask(`to=${recent}`));
  assert.ok(at(fresh, 'Сообщение 2400') > 0 && !fresh.newer);
  // Чужое, несуществующее и лишнее.
  assert.equal((await ask('')).status, 400);
  assert.equal((await ask(`after=${old}&before=${old}`)).status, 400);
  const other = await says(t, { channel: 'own', account: own, address: 'long-2', externalId: 'long-x' });
  for (const q of [`to=${other.messageId}`, `after=${other.messageId}`]) { const r = await ask(q); assert.ok(r.status !== 200 || !JSON.stringify(r.body).includes(other.messageId), q); }
  const stranger = await t.user({ roles: [], team: 'Команда 2', name: 'Чужой' });
  assert.ok([403, 404].includes((await ask(`to=${old}`, stranger)).status));
  // То же самое у ИИ-агента: найти, потом открыть место.
  const key = await makeKey(t, t.admin, { scopes: { inbox: { '*': 'read' }, messengers: { '*': 'read' } } });
  const found = (await key.call('dialogs.find', { search: 'синий диван', tab: 'any' })).body;
  const hit = found.items.find((x: { id: string }) => x.id === d.dialogId);
  assert.equal(hit.found.id, old, JSON.stringify(hit));
  const spot = (await key.call('dialogs.get', { dialog: d.dialogId, to: old })).body;
  assert.ok(spot.messages.some((m: { id: string }) => m.id === old) && spot.messages.length <= 200);
});

test('поле скрыто от одной роли: телефон безымянного клиента ей не виден нигде, остальным виден', async () => {
  const phone = '12025550909';
  const d = await says(t, { channel: 'own', account: own, address: phone, externalId: 'role-1', name: '', label: `+${phone}` });
  const rights = { view: 'all', create: true, edit: 'all', remove: 'none', import: false, export: false, hidden: [] as string[], readonly: [] };
  const grant = (hidden: string[]) => ok(t.admin.put('/grants', { roleId: w.sales, object: 'base', objectId: w.clients, rights: { ...rights, hidden } }));
  const seenBy = async (who: typeof w.seller) => JSON.stringify([await ok(who.get('/inbox?tab=all')), await open(d.dialogId, who), await ok(who.get(`/inbox/alerts/${d.messageId}`))]);
  assert.ok((await seenBy(w.seller)).includes(phone));
  await grant([w.F.phone]);
  try {
    const all = await seenBy(w.seller);
    assert.ok(!all.includes('5550909') && !all.includes('555-09-09'), /.{60}5550909.{20}/.exec(all)?.[0] ?? '');
    const card = await open(d.dialogId);
    assert.match(card.name, /^Диалог № \d+$/, 'вместо телефона номер диалога');
    assert.deepEqual((await ok<InboxList>(w.seller.get('/inbox?tab=any&search=5550909'))).items, [], 'и подобрать его поиском нельзя');
    // Той роли, которой поле открыто, ничего не закрыли.
    assert.ok((await seenBy(w.other)).includes(phone));
    assert.ok((await seenBy(t.admin)).includes(phone));
  } finally {
    await grant([]);
  }
});

test('база клиентов закрыта роли целиком: телефон во «Входящих» виден или скрыт по правилу компании', async () => {
  const phone = '12025550808';
  const d = await says(t, { channel: 'own', account: own, address: phone, externalId: 'shut-1', name: '', label: `+${phone}` });
  const none = { view: 'none', create: false, edit: 'none', remove: 'none', import: false, export: false, hidden: [], readonly: [] };
  const full = { ...none, view: 'all', create: true, edit: 'all' };
  const grant = (rights: object) => ok(t.admin.put('/grants', { roleId: w.sales, object: 'base', objectId: w.clients, rights }));
  const rule = (value: boolean) => ok(t.admin.put('/choices/inboxContacts', { value }));
  const seen = async (who: typeof w.seller) => JSON.stringify([await ok(who.get('/inbox?tab=all')), await open(d.dialogId, who), await ok(who.get(`/inbox/alerts/${d.messageId}`))]).includes('5550808');
  await grant(none);
  try {
    assert.equal(await seen(w.seller), true, 'обычный ответ оставляет всё как было');
    await rule(false);
    assert.equal(await seen(w.seller), false);
    assert.deepEqual((await ok<InboxList>(w.seller.get('/inbox?tab=any&search=5550808'))).items, [], 'и поиском не подобрать');
    assert.equal(await seen(t.admin), true);
  } finally {
    await rule(true);
    await grant(full);
  }
});
