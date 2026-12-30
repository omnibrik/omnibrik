// Что и кому видно в кабинете, решает администратор: каждое правило меняет ответ сервера, а не только экран.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { newPortalProcess, type PortalProcess } from '@crm/shared/portal';
import { setMailCarrier } from '../src/core/mailer.ts';
import { Browser, enter, fails, fakeSender, forgetLimits, kit, makeBase, nextIp, ok, publish, step, testApp, turn, when, type TestApp } from './portal-kit.ts';

let t: TestApp;
let k: Awaited<ReturnType<typeof kit>>;
let anna: Browser;
let boris: Browser;
before(async () => {
  t = await testApp();
  setMailCarrier({ ready: async () => true, send: async () => {} });
  fakeSender('email', 'email');
  k = await kit(t);
  await k.save();
  await k.invite(k.anna, k.boris);
  anna = await enter(t, 'anna@example.com');
  boris = await enter(t, 'boris@example.com');
});
after(() => t.close());

/** Меняет правила основного процесса. */
const rule = (patch: Partial<PortalProcess>) => k.save({ processes: k.settings.processes.map((p, i) => (i ? p : { ...p, ...patch })) });
const begin = async (what: string): Promise<string> => (await ok(anna.post(`/portal/processes/${k.process}`, { data: { what } }))).id;
const seen = (id: string, b = anna) => ok(b.get(`/portal/requests/${id}`));

test('Поле видно целиком, точками или не видно, а состояние читается так, как выбрал администратор', async () => {
  const id = await begin('Не греет, хозяин сердится');
  const show = async (value: 'full' | 'dots') => { await rule({ fields: [{ id: 'what', name: 'Поломка', show: value }] }); return (await seen(id)).fields; };
  assert.equal((await show('full'))[0].text, 'Не греет, хозяин сердится');
  const [dots] = await show('dots');
  assert.ok(dots.text.includes('•') && !dots.text.includes('греет'), dots.text);
  assert.equal((await ok(anna.get('/portal/requests'))).items[0].about, '', 'в списке закрытое точками тоже не показано');
  await rule({ fields: [] });
  assert.ok(!JSON.stringify(await seen(id)).includes('греет'));

  const state = async (stateWords: PortalProcess['stateWords']) => { await rule({ stateWords }); const r = await seen(id); return [r.state, r.tone]; };
  assert.deepEqual([await state('words'), await state('simple'), await state('steps'), await state('none')], [['Мастер смотрит', 'work'], ['В работе', 'work'], ['Мастер смотрит', 'work'], ['', 'work']]);
  await rule({ stateWords: 'steps', states: [] });
  assert.equal((await seen(id)).state, 'Внутренний осмотр', 'без своих слов стоит название шага');
  await k.save({ numbers: false });
  assert.deepEqual([(await seen(id)).no, (await ok(anna.get('/portal/requests'))).items[0].no], [null, null]);
  await k.save({ numbers: true });
  await rule({ stateWords: 'words' });
});

test('Отмена разрешена только на выбранных шагах, причина видна по разрешению, закрытая заявка живёт в кабинете сколько сказано', async () => {
  const id = await begin('Отменяемая');
  await rule({ cancelSteps: ['agree'] });
  assert.equal((await seen(id)).cancel, false);
  await fails(anna.post(`/portal/requests/${id}/cancel`), 400);
  await rule({ cancelSteps: ['inner'] });
  assert.equal((await seen(id)).cancel, true);
  assert.match((await t.admin.put('/settings/portal', { ...k.settings, processes: [{ ...k.settings.processes[0], cancelSteps: ['исчез'] }] })).body.error.message, /больше нет/, 'исчезнувший шаг не разрешает отмену везде');

  await ok(t.admin.post(`/requests/${id}/cancel`, { comment: 'Клиент не платит' }));
  assert.equal((await seen(id)).reason, null);
  await rule({ reason: true });
  assert.equal((await seen(id)).reason, 'Клиент не платит');
  await rule({ closedDays: 0 });
  await fails(anna.get(`/portal/requests/${id}`), 404);
  await rule({ closedDays: 5 });
  await seen(id);
  await t.sql`update requests set finished_at = now() - interval '6 days' where id = ${id}`;
  await fails(anna.get(`/portal/requests/${id}`), 404);
  await rule({ closedDays: null, reason: false, cancelSteps: [] });
  await seen(id);
});

test('Коллега по фирме видит и делает только разрешённое, а купленное ему по умолчанию закрыто', async () => {
  const lead = (await ok(t.admin.post(`/bases/${k.base.id}/fields`, { name: 'Старший', type: 'bool' }))).id;
  const goods = await makeBase(t, { Товар: { type: 'text' }, Код: { type: 'secret' } });
  await goods.add({ Товар: 'Лицензия', Код: 'KEY-AAA' });
  const shop = await publish(t, {
    start: { kind: 'button' }, title: 'Покупка', teams: null, form: [],
    steps: [step('record', { id: 'found', op: 'find', baseId: goods.id, filter: when(goods.f.Товар, 'eq', 'Лицензия') }), step('task', { id: 'give', title: 'Ваш ключ', who: { kind: 'external', label: 'Покупатель' }, action: 'получает', form: [], reveal: [`step.found.${goods.f.Код}`] })],
  });
  await k.save({ firmField: k.base.f.Фирма, processes: [...k.settings.processes, { ...newPortalProcess(shop), name: 'Ключи', answers: ['give'] }] });
  const { id } = await ok(anna.post(`/portal/processes/${shop}`, { data: {} }));
  const [good] = (await seen(id)).goods;
  const open = (b: Browser) => b.post(`/portal/tasks/${good.task}/reveal`, { n: good.n });
  assert.equal((await ok(open(anna))).value, 'KEY-AAA');
  const theirs = await seen(id, boris);
  assert.deepEqual([theirs.goods, theirs.tasks.length, theirs.talk], [[], 1, 'read']);
  await fails(open(boris), 404);
  const { firm } = k.settings;
  await k.save({ firm: { ...firm, act: false, goods: true, talk: 'none' } });
  const now = await seen(id, boris);
  assert.deepEqual([now.goods.length, now.tasks, now.state, now.talk], [1, [], 'В работе', 'none']);
  assert.equal((await ok(open(boris))).value, 'KEY-AAA');
  await fails(boris.post(`/portal/tasks/${good.task}`, { data: {} }), 404);
  await fails(boris.get(`/portal/messages?request=${id}`), 404);
  await k.save({ firm: { ...firm, talk: 'write' } });
  await ok(boris.post('/portal/messages', { request: id, text: 'Я коллега' }));
  assert.deepEqual((await ok(anna.get(`/portal/messages?request=${id}`))).messages.map((m: any) => [m.mine, m.who, m.text]), [[false, 'Борис', 'Я коллега']]);
  assert.equal((await seen(id, boris)).owner, 'Анна', 'написав в чужой заявке, коллега не стал её хозяином');

  // Старший видит чужое, остальные только своё.
  await k.save({ firm, firmLead: lead });
  await fails(boris.get(`/portal/requests/${id}`), 404);
  await t.sql`update rows set data = data || jsonb_build_object(${lead}::text, true) where id = ${k.boris}`;
  await seen(id, boris);
  assert.match((await t.admin.put('/settings/portal', { ...k.settings, profile: [...k.settings.profile, { id: lead, name: '', show: 'same', edit: true }] })).body.error.message, /менять не может/, 'назначить себя старшим нельзя');

  // Купленное можно открывать только до ответа.
  await ok(anna.post(`/portal/tasks/${good.task}`, { data: {} }));
  await ok(open(anna));
  await k.save({ processes: k.settings.processes.map((p) => (p.id === shop ? { ...p, goods: 'step' as const } : p)) });
  assert.deepEqual((await seen(id)).goods, []);
  await fails(open(anna), 404);
  await k.save({ firmField: null, firmLead: null });
});

test('Письма, срок входа и доступ сотрудников меняются настройкой, а опасное просит подтвердить, что это вы', async () => {
  await ok(anna.post('/portal/messages', { text: 'Есть кто?' }));
  const [d] = await t.sql<{ id: string }[]>`select d.id from dialogs d join contacts c on c.dialog_id = d.id where c.channel = 'portal' and c.address = ${k.anna}`;
  const letters = async (reply: 'off' | 'link' | 'text', text: string) => {
    await k.save({ letters: { ...k.settings.letters, reply, minutes: 0 } });
    await t.sql`delete from mail_jobs`;
    await t.sql`update portal_sessions set seen_at = now() - interval '1 hour'`;
    await ok(t.admin.post(`/inbox/${d.id}/messages`, { text }));
    for (let i = 0; i < 4; i++) await turn(t);
    return JSON.stringify(await t.sql`select letter from mail_jobs where address = 'anna@example.com'`);
  };
  assert.equal(await letters('off', 'первый ответ'), '[]');
  assert.match(await letters('link', 'второй ответ'), /новое сообщение/);
  assert.match(await letters('text', 'третий ответ'), /третий ответ/);

  await k.save({ sessionDays: 2 });
  await t.sql`update portal_sessions set seen_at = now() - interval '3 days' where row_id = ${k.boris}`;
  await fails(boris.get('/portal/me'), 401);
  await ok(anna.get('/portal/me'));

  await k.save({ openBy: 'settings' });
  const lead = await t.user({ roles: ['lead'] });
  assert.equal((await lead.post(`/portal-clients/${k.boris}/invite`, {})).status, 403);

  // Вошли давно: обычное сохраняется, а новое рискованное требует входа заново.
  await t.sql`update sessions set proved_at = now() - interval '1 day'`;
  await ok(t.admin.put('/settings/portal', { ...k.settings, title: 'Другое название' }));
  const risky = { ...k.settings, lookBy: 'edit' };
  assert.deepEqual([(await t.admin.put('/settings/portal', risky)).body.error.code], ['prove']);
  await t.sql`update sessions set proved_at = now()`;
  await ok(t.admin.put('/settings/portal', risky));
});

test('Чат: контакт до первого сообщения, файлы и срок прежней переписки', async () => {
  const SITE = 'https://shop.example.com';
  const site = (patch: object) => k.save({ site: { ...k.settings.site, chat: true, sites: [SITE], ...patch } });
  const ask = async (method: 'GET' | 'POST', url: string, body?: object, token = '') => { forgetLimits(); const r = await t.app.inject({ method, url: `/api${url}`, remoteAddress: nextIp(), headers: { 'x-crm': '1', 'x-site': SITE, ...(token ? { 'x-visitor': token } : {}) }, ...(body ? { payload: body } : {}) }); return { status: r.statusCode, body: r.json() }; };
  await site({ contact: 'before', files: false });
  const look = await ok(ask('GET', '/site/look'));
  assert.deepEqual([look.contact, look.files], ['before', false]);
  await t.sql`select pg_sleep(1.6)`;
  await fails(ask('POST', '/site/messages', { text: 'Здравствуйте', check: look.check }), 400);
  const { visitor, messages } = await ok(ask('POST', '/site/messages', { text: 'Здравствуйте', name: 'Гость', contact: 'guest@example.com', check: look.check }));
  assert.deepEqual(messages.map((m: any) => m.text), ['Здравствуйте', 'Мой контакт: Гость, guest@example.com']);
  await fails(ask('POST', '/site/files', {}, visitor), 404);
  assert.equal((await ok(ask('GET', '/site/messages', undefined, visitor))).messages.length, 2);
  await t.sql`update site_visitors set seen_at = now() - interval '91 days'`;
  assert.deepEqual((await ok(ask('GET', '/site/messages', undefined, visitor))).messages, [], 'через три месяца прежний разговор за этим компьютером не открыть');
  await site({ contact: 'off' });
  await fails(ask('POST', '/site/contact', { contact: 'guest@example.com' }), 404);
});

test('Правила видимости целиком проходят через документ настройки', async () => {
  const { version, parts } = await ok(t.admin.post('/config/export', {}));
  const { portal } = parts;
  assert.deepEqual([portal.sessionDays, portal.openBy, portal.firmSees.talk, portal.processes[0].stateWords, portal.site.contact], [2, 'settings', 'read', 'words', 'off']);
  const team = Object.keys(parts.teams)[0];
  const next = { ...portal, signupTeam: `teams.${team}`, firmSees: { ...portal.firmSees, documents: false }, processes: portal.processes.map((p: any) => ({ ...p, closedDays: 30, fields: [{ id: 'what', name: '', show: 'dots' }] })).slice(0, 1) };
  const plan = await ok(t.admin.post('/config/plan', { doc: { version, parts: { portal: next } } }));
  assert.deepEqual(plan.problems, []);
  await ok(t.admin.post('/config/apply', { doc: { version, parts: { portal: next } }, stamp: plan.stamp }));
  assert.deepEqual((await ok(t.admin.post('/config/export', {}))).parts.portal, next);
});
