// «Сообщение клиенту» и «Отправить письмо»: кому писать и что делать, когда отправить не вышло.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ConfigDoc } from '@crm/shared/config/doc';
import { advance, choices, startRun, type RunWorld } from '@crm/shared/dry-run';
import { everything, type RowData } from '@crm/shared/fields';
import { emptyDef, type Branch, type MailStep, type MessageStep, type NotifyStep, type ProcessDef, type Step } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { processValues } from '@crm/shared/values';
import { agent } from './agent-kit.ts';
import { draft, each, finished, makeBase, ok, publish, start, testApp, turn, until, type Client, type TestApp } from './bricks-kit.ts';
import { loadUser } from '../src/core/access.ts';
import { ChannelError, receive, registerChannel } from '../src/core/channels.ts';
import { exprEnv } from '../src/core/rates.ts';
import { channelsNow } from '../src/modules/talk/ready.ts';
import { PROCESS_ABOUT } from '../src/modules/config/schema.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { addBox, mailServer } from './mail-kit.ts';

let t: TestApp;
let seller: Client;
let ready = true;
let n = 0;
const sent: { address: string; text: string }[] = [];
let people: Awaited<ReturnType<typeof makeBase<'Имя' | 'Телефон'>>>;
let deals: Awaited<ReturnType<typeof makeBase<'Имя' | 'Клиент'>>>;
let anna: string;
let nobody: string;
let lost: string;

before(async () => {
  t = await testApp();
  registerChannel({
    id: 'probe', name: 'Проверочный канал', icon: 'phone', address: 'phone', first: true, limits: { text: 1000, files: 0, fileSize: 0 }, ready: async () => ready,
    send: async (m: { address: string; text: string }) => {
      if (m.address.endsWith('666')) throw new ChannelError('номер не обслуживается', { fatal: true });
      sent.push({ address: m.address, text: m.text });
      return { externalId: `out-${++n}` };
    },
  } as never);
  seller = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Вера' });
  people = await makeBase(t, { Имя: { type: 'text' }, Телефон: { type: 'phone' } });
  deals = await makeBase(t, { Имя: { type: 'text' }, Клиент: { type: 'link', linkBaseId: people.id } });
  await ok(t.admin.put('/inbox/settings', { ...(await ok(t.admin.get('/inbox/settings'))), baseId: people.id, phoneField: people.f.Телефон, emailField: null, nickField: null, nameField: people.f.Имя }));
  [anna, nobody, lost] = [await people.add({ Имя: 'Анна', Телефон: '+12010000001' }), await people.add({ Имя: 'Без телефона' }), await people.add({ Имя: 'Глухой', Телефон: '+12010000666' })];
});
after(() => t?.close());

const note = (id: string): NotifyStep => ({ id, kind: 'notify', who: { kind: 'starter' }, text: id });
const fork = (yes: Step[] = [note('went')], no: Step[] = [note('lost')]): Branch[] => [{ id: 'yes', label: 'Отправлено', rule: null, steps: yes }, { id: 'no', label: 'Не вышло', rule: null, steps: no }];
const write = (o: Partial<MessageStep> = {}): MessageStep => ({ id: 'say', kind: 'message', text: 'Готово', files: [], wait: false, reply: null, due: null, ...o });
const mail = (o: Partial<MailStep> = {}): MailStep => ({ id: 'mail', kind: 'mail', mailboxId: null, to: { value: 'anna@client.test' }, subject: 'Заказ', text: 'Здравствуйте', files: [], ...o });
const FORM = [{ id: 'client', name: 'Клиент', type: 'link' as const, linkBaseId: '' }];
const form = () => FORM.map((f) => ({ ...f, linkBaseId: people.id }));
const steps = async (requestId: string) => (await t.sql<{ step_id: string }[]>`select step_id from request_log where request_id = ${requestId} and step_id is not null order by id`).map((x) => x.step_id);
const log = async (requestId: string) => (await t.sql<{ text: string }[]>`select text from request_log where request_id = ${requestId} order by id`).map((x) => x.text).join('\n');
const status = async (requestId: string) => (await t.sql<{ status: string }[]>`select status from requests where id = ${requestId}`)[0].status;
const settled = (requestId: string) => until(t, 'заявка закончилась или встала', async () => (await status(requestId)) !== 'active');

test('клиент из поля: связь формы, связь строки запуска, на одну глубже и строка шага', async () => {
  sent.length = 0;
  const byForm = await publish(t, { form: form(), steps: [write({ to: 'data.client', text: 'Форма' })] });
  const first = await start(t.admin, byForm, { data: { client: [anna] } });
  await finished(t, first);
  assert.deepEqual(sent, [{ address: '12010000001', text: 'Форма' }]);
  assert.ok((await t.sql`select dialog_id from requests where id = ${first}`)[0].dialog_id, 'своего клиента у заявки не было: переписка с этим видна в ней самой');

  const byRow = await publish(t, { start: { kind: 'row', baseId: deals.id, on: 'create', filter: everything }, steps: [write({ to: `row.${deals.f.Клиент}`, text: 'Строка' })] });
  const deal = await deals.add({ Имя: 'Сделка', Клиент: [anna] });
  await until(t, 'сообщение по связи строки', async () => sent.some((x) => x.text === 'Строка'));
  await t.sql`update processes set archived_at = now() where id = ${byRow}`;

  const deep = await publish(t, { form: [{ id: 'deal', name: 'Сделка', type: 'link', linkBaseId: deals.id }], steps: [write({ to: `data.deal.${deals.f.Клиент}`, text: 'Глубже' })] });
  await finished(t, await start(t.admin, deep, { data: { deal: [deal] } }));
  const made = await publish(t, { steps: [{ id: 'new', kind: 'record', op: 'create', baseId: people.id, target: 'filter', filter: everything, set: [{ fieldId: people.f.Имя, value: { value: 'Новый' } }, { fieldId: people.f.Телефон, value: { value: '+12010000009' } }] }, write({ to: 'step.new.rowId', text: 'Шаг' })] });
  await finished(t, await start(t.admin, made));
  assert.deepEqual(sent.slice(2), [{ address: '12010000001', text: 'Глубже' }, { address: '12010000009', text: 'Шаг' }]);
});

test('писать некуда: без ветки заявка встаёт как раньше, с веткой идёт по «Не вышло»', async () => {
  const plain = await start(t.admin, await publish(t, { form: form(), steps: [write({ to: 'data.client' }), note('tail')] }), { data: { client: [nobody] } });
  await settled(plain);
  assert.equal(await status(plain), 'error');
  assert.match(await log(plain), /Писать некуда/);

  const id = await publish(t, { form: form(), steps: [write({ to: 'data.client', branches: fork() }), note('tail')] });
  const [bad, empty, deaf, good] = [await start(t.admin, id, { data: { client: [nobody] } }), await start(t.admin, id), await start(t.admin, id, { data: { client: [lost] } }), await start(t.admin, id, { data: { client: [anna] } })];
  for (const x of [bad, empty, deaf, good]) await finished(t, x);
  for (const x of [bad, empty, deaf]) {
    const way = await steps(x);
    assert.ok(way.includes('lost') && !way.includes('went') && way.includes('tail'), `${way}`);
  }
  assert.match(await log(empty), /в поле «Клиент» никто не выбран/);
  assert.match(await log(deaf), /номер не обслуживается/);
  assert.ok((await steps(good)).includes('went') && !(await steps(good)).includes('lost'));
  assert.deepEqual((await t.sql`select data from requests where id = ${bad}`).length, 1);

  // Канал отключили: заявка тоже не встаёт, а публикация только предупреждает.
  ready = false;
  try {
    const off = await start(t.admin, id, { data: { client: [lost] } });
    await finished(t, off);
    assert.ok((await steps(off)).includes('lost'));
    const w = await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access);
    assert.equal(w.talkReady, (await t.sql`select 1 from mailboxes limit 1`).length > 0);
    const say = (s: Step) => checkDef({ ...emptyDef(), form: form(), steps: [s] }, { ...w, talkReady: false }).issues;
    assert.ok(!say(write({ to: 'data.client' })).some((x) => /первыми пока нечем/.test(x.text)), 'у шага без ветки замечаний не прибавилось');
    assert.match(say(write({ to: 'data.client', branches: fork() })).map((x) => `${x.warn}: ${x.text}`).join(), /true: .*по ветке «Не вышло»/);
  } finally {
    ready = true;
  }
});

test('«Клиент написал»: канал не подключён, и заявки оттуда не начнутся. Это замечание, а публиковать можно', async () => {
  const access = (await loadUser(t.sql, t.admin.id))!.access;
  const from = (channels: string[]): ProcessDef => ({ ...emptyDef(), start: { kind: 'client', channels, words: [], on: 'first', baseId: null }, steps: [note('hello')] });
  const said = async (channels: string[]) => {
    const list = await channelsNow(t.sql);
    return checkDef(from(channels), { ...(await loadWorld(t.sql, access)), channel: (id) => list.find((c) => c.id === id) }).issues;
  };
  assert.deepEqual([await said([]), await said(['probe'])], [[], []], 'готовые процессы каналов не называют, а рабочий канал молчит');
  const two = await said(['whatsapp', 'whatsapp_bridge', 'нет такого']);
  assert.deepEqual(two.map((x) => [x.stepId, x.warn]), [['start', true], ['start', true], ['start', true]]);
  assert.match(two.map((x) => x.text).join('\n'), /«WhatsApp»[^\n]*\n[^\n]*«WhatsApp, неофициально»[^\n]*\n[^\n]*«нет такого»/, 'официальный и обычный названы по-разному');
  await publish(t, from(['whatsapp']));
  const [a] = await t.sql<{ id: string }[]>`insert into channel_accounts (channel, account, name) values ('whatsapp_bridge', 'start-1', 'Отдел продаж') returning id`;
  try {
    assert.equal((await said(['whatsapp_bridge'])).length, 1, 'номер завели, но ещё не вошли');
    await t.sql`insert into messenger_accounts (account_id, net, state, own) values (${a.id}, 'wa', 'on', '1')`;
    assert.deepEqual(await said(['whatsapp_bridge']), []);
  } finally {
    await t.sql`delete from channel_accounts where id = ${a.id}`;
  }
  // ИИ-агенту и тому, кто пишет файл настройки, подсказаны настоящие id: по «заявки из WhatsApp» легко вписать официальный, которого здесь нет.
  for (const id of ['telegram', 'whatsapp_bridge', 'telegram_bridge', 'instagram_bridge', 'messengers.list']) assert.ok(PROCESS_ABOUT['client.channels'].includes(id), id);
  // Проверка на экране каналов может ещё не знать: тогда она о них молчит.
  assert.deepEqual(checkDef(from(['whatsapp']), { ...(await loadWorld(t.sql, access)), channel: undefined }).issues, []);
});

test('ответа ждут от того, кому написали, и ветки не мешают ожиданию', async () => {
  const reply = { id: 'answer', name: 'Ответ', type: 'text' as const };
  const id = await publish(t, { form: form(), steps: [write({ id: 'ask', to: 'data.client', text: 'Ждём ответа', wait: true, reply, branches: fork() })] });
  const request = await start(t.admin, id, { data: { client: [anna] } });
  for (let i = 0; i < 3; i++) await turn(t);
  assert.equal(await status(request), 'active');
  await t.sql.begin((tx) => receive(tx, { channel: 'probe', account: '', address: '12010000009', name: 'Чужой', externalId: 'alien', text: 'Это не вам' } as never));
  await turn(t);
  assert.equal(await status(request), 'active', 'чужой ответ заявку не двигает');
  await t.sql.begin((tx) => receive(tx, { channel: 'probe', account: '', address: '12010000001', name: 'Анна', externalId: 'own', text: 'Да, беру' } as never));
  await finished(t, request);
  assert.equal((await t.sql<{ data: RowData }[]>`select data from requests where id = ${request}`)[0].data.answer, 'Да, беру');
  assert.ok((await steps(request)).includes('went'));
});

test('клиент раньше только звонил: пишем на адрес из его строки в тот же диалог', async () => {
  const rows: string[] = [];
  const caller = async (phone: string, id: string) => {
    const row = await people.add({ Имя: 'Звонил', Телефон: `+${phone}` });
    rows.push(row);
    const { dialogId } = (await t.sql.begin((tx) => receive(tx, { channel: 'phone', account: '', address: phone, name: 'Звонил', externalId: id, text: '', call: { state: 'ended', userIds: [t.admin.id] } } as never))) as { dialogId: string };
    await ok(t.admin.post(`/inbox/${dialogId}/row`, { rowId: row }));
    return { row, dialog: dialogId };
  };
  sent.length = 0;
  const one = await caller('12010000021', 'call-21');
  const reply = { id: 'answer', name: 'Ответ', type: 'text' as const };
  const id = await publish(t, { form: form(), steps: [write({ to: 'data.client', text: 'После звонка', wait: true, reply, branches: fork() })] });
  const request = await start(t.admin, id, { data: { client: [one.row] } });
  for (let i = 0; i < 3; i++) await turn(t);
  assert.deepEqual(sent, [{ address: '12010000021', text: 'После звонка' }]);
  assert.deepEqual((await t.sql<{ channel: string }[]>`select channel from contacts where dialog_id = ${one.dialog} order by channel`).map((x) => x.channel), ['phone', 'probe'], 'переписка продолжает тот же диалог');
  await t.sql.begin((tx) => receive(tx, { channel: 'probe', account: '', address: '12010000021', name: 'Звонил', externalId: 'reply-21', text: 'Беру' } as never));
  await finished(t, request);
  assert.equal((await t.sql<{ data: RowData }[]>`select data from requests where id = ${request}`)[0].data.answer, 'Беру');

  // Заявка началась с самого звонка, а «Кому» не выбрано: своему клиенту она тоже пишет, и ответа ждёт от него.
  const two = await caller('12010000022', 'call-22');
  const plain = await publish(t, { steps: [write({ text: 'Вы звонили', wait: true, reply })] });
  const own = (await ok(t.admin.post(`/inbox/${two.dialog}/requests`, { processId: plain }))).requestId;
  for (let i = 0; i < 3; i++) await turn(t);
  assert.ok(sent.some((x) => x.address === '12010000022' && x.text === 'Вы звонили'), JSON.stringify(sent));
  await t.sql.begin((tx) => receive(tx, { channel: 'probe', account: '', address: '12010000022', name: 'Звонил', externalId: 'reply-22', text: 'Да' } as never));
  await finished(t, own);
  assert.equal((await t.sql<{ data: RowData }[]>`select data from requests where id = ${own}`)[0].data.answer, 'Да');

  // Писать по-прежнему некуда: звонок был, а канала для этого номера нет.
  const deaf = await caller('12010000023', 'call-23');
  ready = false;
  try {
    const none = await start(t.admin, id, { data: { client: [deaf.row] } });
    await finished(t, none);
    assert.ok((await steps(none)).includes('lost'));
  } finally {
    ready = true;
    for (const row of rows) await ok(t.admin.del(`/rows/${row}`));
  }
});

test('клиента удалили, пока заявка шла: сообщение ему не уходит', async () => {
  sent.length = 0;
  const row = await people.add({ Имя: 'Уходит', Телефон: '+12010000031' });
  const wait: Step = { id: 'do', kind: 'task', who: { kind: 'starter' }, action: 'ждёт', form: [], due: null, late: 'remind', watchers: [] };
  const id = await publish(t, { form: form(), steps: [write({ id: 'one', to: 'data.client', text: 'Первое' }), wait, write({ to: 'data.client', text: 'Второе', branches: fork() })] });
  const request = await start(t.admin, id, { data: { client: [row] } });
  await until(t, 'первое сообщение', async () => sent.some((x) => x.text === 'Первое'));
  await ok(t.admin.del(`/rows/${row}`));
  const [task] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${request} and status = 'open'`;
  await ok(t.admin.post(`/tasks/${task.id}/complete`, { data: {} }));
  await finished(t, request);
  assert.deepEqual(sent.map((x) => x.text), ['Первое']);
  assert.match(await log(request), /строка клиента удалена/);
  assert.ok((await steps(request)).includes('lost'));
});

test('внутри «Для каждой строки» неудача одной строки идёт в её ветку', async () => {
  sent.length = 0;
  const mark: Step = { id: 'mark', kind: 'record', op: 'update', baseId: people.id, target: 'step:all', filter: everything, set: [{ fieldId: people.f.Имя, value: { value: 'Не дошло' } }] };
  const id = await publish(t, { steps: [each({ id: 'all', baseId: people.id, steps: [write({ branches: fork([], [mark]) })] })] });
  const request = await start(t.admin, id);
  await finished(t, request);
  assert.deepEqual(sent.map((x) => x.address).sort(), ['12010000001', '12010000009']);
  assert.deepEqual([(await people.row(lost)).Имя, (await people.row(nobody)).Имя, (await people.row(anna)).Имя], ['Не дошло', 'Не дошло', 'Анна']);
});

test('почты нет: шаг с веткой публикуется с предупреждением и идёт по ней, без ветки не публикуется', async () => {
  assert.match(await (await draft(t, { steps: [mail()] })).issues(), /mail: Почта ещё не подключена/);
  assert.match(await (await draft(t, { steps: [mail({ branches: fork([], []) })] })).issues(), /mail: Почта ещё не подключена/, 'ветка «Не вышло» пуста: письма терялись бы молча');
  const id = await publish(t, { steps: [mail({ branches: fork() }), note('tail')] });
  const request = await start(t.admin, id);
  await finished(t, request);
  assert.deepEqual((await steps(request)).filter((x) => x !== 'mail'), ['lost', 'tail']);
  assert.match(await log(request), /[Пп]очт/);
  const sight = await ok(t.admin.get(`/processes/${id}/sight`));
  assert.equal(sight.sends.mail, false, 'о том же конструктор предупредит ещё до публикации');
  assert.equal((await seller.get(`/processes/${id}/sight`)).status === 200, (await ok(seller.get('/processes'))).some((p: any) => p.id === id && p.grant.edit));
});

test('письмо с ветками: ушло, ящик получателя не принял, адрес пустой, ждать судьбы письма не мешает', async () => {
  const post = await mailServer();
  try {
    await addBox(t, post, 'shop@crm.test');
    post.refuse.set('gone@client.test', '550 5.1.1 No such user');
    const id = await publish(t, { form: [{ id: 'to', name: 'Почта', type: 'text' }], steps: [mail({ to: { ref: 'data.to' }, branches: fork() })] });
    const ways: string[][] = [];
    for (const to of ['anna@client.test', 'gone@client.test', undefined, 'не адрес']) {
      const request = await start(t.admin, id, { data: { to } });
      await finished(t, request);
      ways.push((await steps(request)).filter((x) => x === 'went' || x === 'lost'));
    }
    assert.deepEqual(ways, [['went'], ['lost'], ['lost'], ['lost']]);
    assert.equal(post.sent.length, 1);
    // Старый шаг без веток не ждёт судьбы письма, а об отказе остаётся запись.
    const plain = await start(t.admin, await publish(t, { steps: [mail({ to: { value: 'gone@client.test' } })] }));
    await finished(t, plain);
    for (let i = 0; i < 3; i++) await turn(t);
    assert.match(await log(plain), /Письмо не дошло/);
  } finally {
    await post.close();
  }
});

test('права и нелепый выбор: чужая база, не то поле, лишние ветки', async () => {
  const say = async (o: Partial<MessageStep>, extra: Partial<ProcessDef> = {}) => (await draft(t, { form: [...form(), { id: 'word', name: 'Слово', type: 'text' }], ...extra, steps: [write(o)] })).issues();
  assert.match(await say({ to: '' }), /Не выбрано, кому написать/);
  assert.match(await say({ to: 'data.word' }), /а «Слово» другого вида/);
  assert.match(await say({ to: 'data.gone' }), /say: /);
  const full: ProcessDef = { ...emptyDef(), form: form(), steps: [write({ to: 'data.client' })] };
  const blind = await loadWorld(t.sql, (await loadUser(t.sql, seller.id))!.access);
  assert.ok(checkDef(full, blind).issues.some((x) => !x.warn && x.stepId === 'say' && /баз/.test(x.text)), 'писать клиентам базы, которую автор не видит, нельзя');
  const kindId = (await t.sql<{ id: string }[]>`select id from process_kinds limit 1`)[0].id;
  const odd = await t.admin.post('/processes', { kindId, name: 'Три ветки', def: { ...emptyDef(), steps: [write({ branches: [...fork(), { id: 'x', label: 'Лишняя', rule: null, steps: [] }] })] } });
  const issues = odd.status === 200 ? (await t.admin.post(`/processes/${odd.body.id}/publish`, { rev: 1 })) : odd;
  assert.notEqual(issues.status, 200);
});

test('пробный запуск спрашивает, ушло ли, и показывает обе ветки', async () => {
  const def: ProcessDef = { ...emptyDef(), steps: [write({ branches: fork() })] };
  const w = await loadWorld(t.sql, (await loadUser(t.sql, t.admin.id))!.access);
  const world: RunWorld = { def, values: processValues(def, w), env: exprEnv, show: (_f, v) => String(v ?? '') };
  const at = startRun(world);
  assert.equal(at.current, 'say');
  assert.deepEqual(choices(def.steps[0], at.values, world).map((b) => b.id), ['yes', 'no']);
  assert.equal(advance(at, world, { branch: 'no' }).current, 'lost');
  assert.equal(advance(at, world, { branch: 'yes' }).current, 'went');
});

test('файл настройки и ИИ-агент: кому написать и ветка «Не вышло»', async () => {
  await publish(t, { form: form(), steps: [write({ id: 'proverka', to: 'data.client', branches: fork() })] });
  const doc: ConfigDoc = await ok(t.admin.post('/config/export', {}));
  const text = JSON.stringify(Object.values<any>(doc.parts.processes as object).find((p) => JSON.stringify(p.def).includes('proverka')));
  assert.match(text, /"to":"data\.\w+"/);
  assert.match(text, /"label":"Не вышло"/);
  assert.deepEqual((await ok(t.admin.post('/config/plan', { doc, publish: true }))).changes, []);

  const [{ name }] = await t.sql<{ name: string }[]>`select name from bases where id = ${people.id}`;
  const ai = await agent(t, t.admin, {});
  const made = await ai.ok('create_process', { name: 'Напоминание', kind: 'Напоминания', new_kind: true, def: { form: [{ id: 'komu', name: 'Кому', type: 'link', linkBaseId: name }], steps: [{ id: 'napisat', kind: 'message', to: 'data.Кому', text: 'Ждём вас', branches: [{ steps: [] }, { steps: [{ kind: 'notify', who: 'starter', text: 'Не дошло' }] }] }] } });
  assert.deepEqual(made.issues.filter((x: any) => !x.warn && !/предупр/i.test(JSON.stringify(x))), []);
  const { def } = await ai.ok('get_process', { process: made.key });
  assert.deepEqual([def.steps[0].to, def.steps[0].branches.map((b: any) => b.label)], ['data.komu', ['Отправлено', 'Не вышло']]);
  assert.match(String(await ai.ok('get_guide', { topic: 'steps', name: 'message' })), /Не вышло/);
});
