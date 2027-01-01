// Форма и чат на сайте, запись на время в кабинете и перенос настройки.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import { newPortalProcess, siteOrigin } from '@crm/shared/portal';
import { pagePolicy } from '../src/core/security.ts';
import { newSlot, type SlotRules } from '@crm/shared/slots';
import { Browser, edit, enter, fails, fakeSender, forgetLimits, kit, makeBase, nextIp, ok, publish, step, testApp, turn, until, type TestApp } from './portal-kit.ts';

let t: TestApp;
let k: Awaited<ReturnType<typeof kit>>;
before(async () => {
  t = await testApp();
  fakeSender('email', 'email');
  k = await kit(t);
  await k.save();
  await k.invite(k.anna, k.boris, k.vera);
});
after(() => t.close());

const SITE = 'https://shop.example.com';
/** Посетитель на сайте: свой адрес и метка, которую хранит страница. */
class Visitor extends Browser {
  site = SITE;
  token = '';
  ask = (method: 'GET' | 'POST', url: string, body?: unknown) => this.send(method, url, body, { 'x-site': this.site, ...(this.token ? { 'x-visitor': this.token } : {}) });
}
const visitor = (site = SITE) => Object.assign(new Visitor(t, { ip: nextIp() }), { site });
const daily = (o: Partial<SlotRules> = {}): SlotRules => ({ ...newSlot(), hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '12:00' }], holidays: false, notice: 0, ...o });
const day = (n: number) => addDays(ourToday(), n);

test('Форма и чат открываются только на разрешённых сайтах', async () => {
  const lead = await publish(t, { start: { kind: 'link' }, title: '', teams: null, form: [{ id: 'name', name: 'Имя', type: 'text', required: true }], steps: [step('task', { id: 's', who: { kind: 'user', userId: k.master.id }, action: 'звонит' })] });
  // Заявка заканчивается сразу, и автор разрешил показать, чем: на сайте человек прочтёт это, а не «Заявка отправлена».
  const full = await publish(t, { start: { kind: 'link' }, title: '', teams: null, form: [{ id: 'name', name: 'Имя', type: 'text', required: true }], steps: [step('end', { id: 'e', label: 'Мест нет. Вы в листе ожидания', outcome: 'ok', show: true })] });
  const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${lead}`;
  assert.equal((await t.app.inject({ url: `/embed/form/${token}` })).statusCode, 404, 'форму ещё не разрешили ставить на сайт');
  assert.match((await t.admin.put('/settings/portal', { ...k.settings, site: { ...k.settings.site, chat: true } })).body.error.message, /Укажите адрес сайта/);
  await k.save({ site: { ...k.settings.site, chat: true, sites: ['Shop.Example.com/', 'https://*.partner.org'], forms: [lead, full], title: 'Помощь', hello: 'Здравствуйте!' } });
  assert.deepEqual((await ok(t.admin.get('/settings/portal'))).settings.site.sites, [SITE, 'https://*.partner.org']);
  for (const url of ['/embed/chat', `/embed/form/${token}`]) {
    const x = await t.app.inject({ url });
    assert.deepEqual([x.statusCode, x.headers['content-security-policy']], [200, pagePolicy(`'self' ${SITE} https://*.partner.org`)]);
  }
  for (const site of ['https://evil.example', 'https://shop.example.com.evil.example', 'http://shop.example.com', 'https://partner.org', '']) for (const url of ['/site/look', `/site/forms/${token}`]) await fails(visitor(site).ask('GET', url), 403, 'site');
  assert.equal((await ok(visitor('https://a.partner.org').ask('GET', '/site/look'))).title, 'Помощь');
  assert.deepEqual(['*.com', 'javascript:alert(1)', 'https://a.ru/path', 'пример.рф', "x' 'unsafe"].map(siteOrigin), [null, null, null, 'https://xn--e1afmkfd.xn--p1ai', null]);

  // Незаметная проверка: слишком быстро, второй раз тем же пропуском и робот, который заполнил всё подряд.
  const v = visitor();
  const { check, page } = await ok(v.ask('GET', `/site/forms/${token}`));
  assert.deepEqual(page.form.map((f: any) => f.name), ['Имя']);
  const send = (body: object) => v.ask('POST', `/site/forms/${token}`, { data: { name: 'Олег' }, check, ...body });
  const [{ token: other }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${full}`;
  const { check: pass } = await ok(v.ask('GET', `/site/forms/${other}`));
  await fails(send({}), 409, 'check');
  await sleep(1600);
  await fails(send({ data: {} }), 400);
  await ok(send({ trap: 'http://spam' }));
  assert.deepEqual(await ok(send({})), { ok: true }, 'работа ещё идёт, и говорить не о чем');
  assert.deepEqual(await ok(v.ask('POST', `/site/forms/${other}`, { data: { name: 'Олег' }, check: pass })), { ok: true, said: 'Мест нет. Вы в листе ожидания' });
  await fails(send({}), 409, 'check');
  await fails(send({ check: check.replace(/^\d+/, (x: string) => String(Number(x) - 1)) }), 409, 'check');
  assert.equal((await t.sql`select 1 from requests where process_id = ${lead}`).length, 1);
});

test('Чат: диалог во «Входящих», ответ видит только этот посетитель, скрипт в имени безвреден', async () => {
  const v = visitor();
  const { check } = await ok(v.ask('GET', '/site/look'));
  await sleep(1600);
  const first = await ok(v.ask('POST', '/site/messages', { text: 'Сколько стоит доставка?', check }));
  assert.ok(first.visitor.length > 30);
  v.token = first.visitor;
  await ok(v.ask('POST', '/site/contact', { name: '<script>alert(1)</script>', contact: 'anna@example.com' }));
  const [d] = await t.sql<{ id: string; name: string; row_id: string | null }[]>`select d.id, d.name, d.row_id from dialogs d join contacts c on c.dialog_id = d.id where c.channel = 'site'`;
  assert.deepEqual([d.name, d.row_id], ['<script>alert(1)</script>, shop.example.com', null], 'чужая почта в чате не привязывает диалог к клиенту');
  await ok(t.admin.post(`/inbox/${d.id}/messages`, { text: 'Бесплатно' }));
  await until(t, 'ответ дошёл', async () => (await ok(v.ask('GET', '/site/messages'))).messages.length === 3);
  const { messages } = await ok(v.ask('GET', '/site/messages'));
  assert.deepEqual(messages.map((m: any) => [m.mine, m.who]), [[true, ''], [true, ''], [false, 'Поддержка']]);
  assert.deepEqual((await ok(visitor().ask('GET', '/site/messages'))).messages, []);
  assert.deepEqual((await ok(Object.assign(visitor(), { token: 'x'.repeat(43) }).ask('GET', '/site/messages'))).messages, []);
  // Предел частоты.
  let last = 200;
  for (let i = 0; i < 25; i++) last = (await v.ask('POST', '/site/messages', { text: `спам ${i}` })).status;
  assert.equal(last, 429);
  await k.save({ site: { ...k.settings.site, chat: false } });
  await fails(v.ask('GET', '/site/messages'), 404);
  assert.equal((await t.app.inject({ url: '/embed/chat' })).statusCode, 404);
});

test('Запись в кабинете: имён мастеров не видно, отмена по правилам освобождает время и строку, перенос виден клиенту', async () => {
  const visits = await makeBase(t, { Клиент: { type: 'text' }, Мастер: { type: 'user' } });
  const at = (await ok(t.admin.post(`/bases/${visits.id}/fields`, { name: 'Время', type: 'datetime', slot: daily({ by: visits.f.Мастер, cancel: 24 }) }))).id;
  const book = await publish(t, {
    start: { kind: 'button' }, title: 'Запись', teams: null,
    form: [{ id: 'who', name: 'Мастер', type: 'user' }, { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: { ...newSlot(), same: `${visits.id}.${at}`, by: 'who' } }],
    steps: [step('record', { id: 'write', op: 'create', baseId: visits.id, set: [{ fieldId: visits.f.Клиент, value: { value: 'Анна' } }, { fieldId: visits.f.Мастер, value: { ref: 'data.who' } }, { fieldId: at, value: { ref: 'data.at' } }] })],
  });
  await k.save({ processes: [...k.settings.processes, { ...newPortalProcess(book), name: 'Запись к мастеру', cancel: true, fields: [{ id: 'at', name: '', show: 'same' }, { id: 'who', name: '', show: 'same' }] }] });
  forgetLimits();
  const anna = await enter(t, 'anna@example.com');
  const url = `/portal/processes/${book}`;
  const page = await ok(anna.get(url));
  assert.deepEqual([page.title, page.form.map((f: any) => f.id)], ['Запись к мастеру', ['at']]);
  assert.ok(!JSON.stringify(page).includes(visits.id));
  const free = await ok(anna.get(`${url}/slots?field=at&from=${day(3)}`));
  assert.deepEqual([free.spots, free.minutes, free.days[0].times.length], [[], 60, 3], 'сотрудников клиенту не называют, и выбирать из них он не может');
  const time = free.days[0].times[0];
  await fails(anna.post(url, { data: { at: time.replace(':00.000Z', ':07.000Z') } }), 400, 'taken');
  const { id } = await ok(anna.post(url, { data: { at: `${time}|${k.master.id}` } }));
  const seen = await ok(anna.get(`/portal/requests/${id}`));
  assert.deepEqual([seen.closed, seen.bookings.map((b: any) => [b.at, b.minutes, b.who, b.cancel])], [true, [[time, 60, '', true]]]);
  assert.equal((await t.sql`select 1 from slot_bookings`).length, 1, 'заявка и строка держат одно и то же время один раз');
  const [{ row_id: rowId, spot }] = await t.sql<{ row_id: string; spot: string }[]>`select row_id, spot from slot_bookings`;

  // Сотрудник перенёс запись: клиент видит новое время.
  const later = (await ok(anna.get(`${url}/slots?field=at&from=${day(5)}`))).days[0].times[1];
  assert.equal((await edit(t, rowId, { [at]: later })).status, 200);
  assert.deepEqual((await ok(anna.get('/portal/bookings'))).map((b: any) => b.at), [later]);
  assert.equal((await ok(anna.get(`/portal/requests/${id}`))).fields[0].text, later);
  await fails((await enter(t, 'vera@example.com')).post(`/portal/bookings/${seen.bookings[0].id}/cancel`), 404);

  const [b] = await ok(anna.get('/portal/bookings'));
  await ok(anna.post(`/portal/bookings/${b.id}/cancel`));
  assert.equal((await t.sql`select 1 from slot_bookings`).length, 0);
  const gone = await ok(anna.get(`/portal/requests/${id}`));
  assert.deepEqual([gone.state, gone.fields.map((f: any) => f.name)], ['Отменена', ['Мастер']], 'закрытая заявка не обещает время, которого больше нет');
  assert.equal((await visits.row(rowId)).Клиент, 'Анна');
  assert.equal((await t.sql`select data -> ${at} as v from rows where id = ${rowId}`)[0].v, null);
  assert.equal((await t.sql`select 1 from notifications where user_id = ${spot.split(':')[1]} and text like 'Клиент отменил запись%'`).length, 1);
  // Меньше суток до начала: сам клиент уже не отменит.
  const soon = (await ok(anna.get(`${url}/slots?field=at&from=${day(0)}`))).days.flatMap((d: any) => d.times).find((x: string) => new Date(x).getTime() < Date.now() + 23 * 3_600_000);
  if (soon) {
    await ok(anna.post(url, { data: { at: soon } }));
    const [close] = await ok(anna.get('/portal/bookings'));
    assert.equal(close.cancel, false);
    await fails(anna.post(`/portal/bookings/${close.id}/cancel`), 400);
  }
  await turn(t);
});

test('Настройка кабинета целиком меняется документом: агент включает и выключает его сам', async () => {
  const { version, parts } = await ok(t.admin.post('/config/export', {}));
  const { portal } = parts;
  assert.deepEqual([portal.on, portal.email, portal.processes.length, portal.site.sites], [true, 'pochta', 2, [SITE, 'https://*.partner.org']]);
  assert.match(portal.processes[0].process, /^processes\./);
  for (const id of [k.base.id, k.process, k.base.f.Почта]) assert.ok(!JSON.stringify(portal).includes(id));
  const apply = async (doc: object) => {
    const plan = await ok(t.admin.post('/config/plan', { doc }));
    assert.deepEqual(plan.problems, []);
    await ok(t.admin.post('/config/apply', { doc, stamp: plan.stamp }));
    return plan;
  };
  const plan = await apply({ version, parts: { portal: { ...portal, on: false, staff: 'role', processes: [{ ...portal.processes[1], name: 'Визит' }, portal.processes[0]] } } });
  assert.ok(plan.changes.some((c: any) => c.part === 'portal' && c.lines.join('\n').includes('Визит')), JSON.stringify(plan.changes));
  assert.equal((await new Browser(t, { ip: nextIp() }).get('/portal/look')).status, 404);
  await apply({ version, parts: { portal } });
  assert.deepEqual((await ok(t.admin.post('/config/export', {}))).parts.portal, portal);
  const words = await ok(t.admin.get('/config/schema?parts=portal'));
  assert.ok(JSON.stringify(words).includes('Клиент это её строка'));
});
