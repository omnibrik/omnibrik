// Правила модулей: чьи можно ставить, кому доверено ставить, что видно из личного и скрытого, пределы, обновления и перенос в документе.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { NO_BASE } from '@crm/shared/rights';
import { USUAL_VOICE, type ChannelView } from '@crm/shared/talk';
import { newAuthor, signFile } from '../src/modules/plugins/sign.ts';
import { checkUpdates } from '../src/modules/plugins/updates.ts';
import { makeBase } from './bricks-kit.ts';
import { done, fails, file, json, ok, put, right, runs, serve, testApp, type TestApp } from './plugins-kit.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => done(t));
const CLOSED = 'Открывать секреты и скрытые значения этому модулю не разрешили. Это решает администратор на странице модуля, «Доступ»';
const rules = (b: object) => ok(t.admin.put('/modules/rules', b));
const choose = (id: string, value: unknown) => ok(t.admin.put(`/choices/${id}`, { value }));
const button = (fn: string, code: string, more: object = {}) => file({ buttons: [{ id: 'go', name: 'Пуск', place: 'row', run: { fn } }], code, ...more });

test('чьи модули можно ставить: любые, подписанные, только от авторов из списка', async () => {
  const [mine, other] = [newAuthor(), newAuthor()];
  const plain = file({ id: 'test.plain' });
  const signed = (id: string, a: typeof mine) => signFile(file({ id }) as never, a) as unknown as Record<string, unknown>;
  assert.equal((await ok(t.admin.post('/modules/preview', { file: plain }))).sign, 'none');
  await choose('moduleAuthors', 'signed');
  await fails(t.admin.post('/modules/preview', { file: plain }), 403, /подписи/);
  await put(t, signed('test.signed', mine));
  await choose('moduleAuthors', 'known');
  await rules({ known: [{ name: 'Наш автор', key: mine.key }] });
  await fails(t.admin.post('/modules', { file: signed('test.other', other), consent: true }), 403, /списке/);
  await put(t, signed('test.known', mine));
  assert.ok((await ok(t.admin.get('/modules'))).items.some((m: any) => m.id === 'test.signed' && m.state === 'on'), 'стоящее от смены правила не выключается');
  await choose('moduleAuthors', 'any');
  await rules({ known: [] });
});

test('модули доверили роли: ставит в пределах своих прав, а правила доверия меняет администратор', async () => {
  const { id: base } = await makeBase(t, { Имя: { type: 'text' } });
  const roles = [];
  for (const [key, name] of [['keeper', 'Ставит модули'], ['stranger', 'Обычный']]) roles.push((await t.sql<{ id: string }[]>`insert into roles (key, name) values (${key}, ${name}) returning id`)[0].id);
  for (const [object, id, value] of [['cap', 'modules', true], ['base', base, { ...NO_BASE, view: 'all' }]] as const) await t.sql`insert into grants (role_id, object, object_id, rights) values (${roles[0]}, ${object}, ${id}, ${t.sql.json(value as never)})`;
  const [keeper, stranger] = [await t.user({ roles: ['keeper'] }), await t.user({ roles: ['stranger'] })];
  await fails(stranger.post('/modules/preview', { file: file({ id: 'test.small' }) }), 403);
  await put(t, file({ id: 'test.small' }), {}, keeper);
  const big = file({ id: 'test.big', rights: [right('bases', 'write')] });
  assert.match((await ok(keeper.post('/modules/preview', { file: big }))).problems[0], /больше прав/);
  await fails(keeper.post('/modules', { file: big, consent: true }), 422, /больше прав/);
  await put(t, big);
  await ok(t.admin.post('/modules/test.big/switch', { on: false }));
  await fails(keeper.post('/modules/test.big/switch', { on: true }), 403, /больше прав/);
  await fails(keeper.put('/modules/rules', { covered: 'open' }), 403, /администратор/);
  await ok(keeper.put('/modules/rules/test.small', { limits: { rate: 100 } }));
  assert.equal((await ok(keeper.get('/modules/test.small'))).rules.limits.rate, 100);
});

test('личное, скрытое и отдельные поля: модуль видит ровно столько, сколько говорит правило', async () => {
  const { f, add } = await makeBase(t, { Имя: { type: 'text' }, Паспорт: { type: 'text', personal: true }, Код: { type: 'secret' }, Скидка: { type: 'number' } });
  const row = await add({ Имя: 'Ольга', Паспорт: 'AB 1', Код: 'тайна-77', Скидка: 5 });
  await put(t, button('look', `export async function look({ id }) {
    const r = await crm.call('rows.get', { row: id });
    const code = await crm.call('rows.reveal', { row: id, field: 'Код' }).then((x) => x.value, (e) => e.message);
    return { message: JSON.stringify([Object.keys(r.fields).sort(), code]) };
  }`, { id: 'test.sees', rights: [right('bases', 'read'), right('personal', 'read')] }));
  const sees = async () => JSON.parse((await ok(t.admin.post('/modules/test.sees/buttons/go', { subject: { kind: 'row', id: row } }))).message);
  assert.deepEqual(await sees(), [['Имя', 'Код', 'Паспорт', 'Скидка'], CLOSED]);
  await rules({ personal: 'none' });
  assert.deepEqual(await sees(), [['Имя', 'Код', 'Скидка'], CLOSED], 'одобрено, но правило компании сильнее');
  await ok(t.admin.put('/modules/rules/test.sees', { personal: 'asked', covered: 'open', hide: [f.Скидка] }));
  assert.deepEqual(await sees(), [['Имя', 'Код', 'Паспорт'], 'тайна-77'], 'у этого модуля своё правило');
  assert.equal((await t.sql`select 1 from view_log l join plugins p on p.user_id = l.user_id where l.row_id = ${row} and l.kind = 'reveal' and p.code = 'test.sees'`).length, 1, 'открытие записано на имя модуля');
  // Документ называет поле адресом, а в файл для другой системы личные правила модуля не попадают.
  assert.equal((await ok(t.admin.post('/config/export', { pick: ['modules'] }))).parts.modules.own, undefined);
  await rules({ personal: 'asked', own: {} });
  assert.deepEqual(await sees(), [['Имя', 'Код', 'Паспорт', 'Скидка'], CLOSED]);
});

test('пределы: время, обращения и частота берутся из правил, а не из кода', async () => {
  await put(t, button('go', `export async function go() { const end = Date.now() + 1500; while (Date.now() < end); return { message: 'успел' }; }
    export async function many() { for (let i = 0; i < 12; i++) await crm.call('bases.list', {}); return { message: 'все' }; }`, {
    id: 'test.limits', rights: [right('bases', 'read')], buttons: [{ id: 'go', name: 'Долго', place: 'row', run: { fn: 'go' } }, { id: 'many', name: 'Много', place: 'row', run: { fn: 'many' } }],
  }));
  const row = await (await makeBase(t, { Имя: { type: 'text' } })).add({ Имя: 'Пётр' });
  const press = (id: string) => t.admin.post(`/modules/test.limits/buttons/${id}`, { subject: { kind: 'row', id: row } });
  assert.equal((await ok(press('go'))).message, 'успел');
  assert.equal((await ok(press('many'))).message, 'все');
  await ok(t.admin.put('/modules/rules/test.limits', { limits: { cpu: 1, calls: 10 } }));
  await fails(press('go'), 422, /дольше 1 секунды/);
  await fails(press('many'), 422, /не больше 10/);
  await fails(t.admin.put('/modules/rules/test.limits', { limits: { memory: 4096 } }), 400);
});

test('обновления: вручную никуда не ходит, предлагает или ставит само, а новые права всё равно ждут человека', async (x) => {
  let now = file({ id: 'test.fresh' });
  const shelf = await serve((_req, res) => json(res, 200, now));
  x.after(() => shelf.close());
  const url = `${shelf.url}/one.json`;
  const p = await ok(t.admin.post('/modules/preview', { url }));
  await ok(t.admin.post('/modules', { url, consent: true, stamp: p.stamp }));
  const card = async () => ok(t.admin.get('/modules/test.fresh'));
  const next = async (f: object) => {
    now = { ...now, ...f };
    await t.sql`update plugins set checked_at = null`;
    await checkUpdates(t.app);
    return card();
  };
  const before = shelf.seen.length;
  assert.equal((await next({ version: '1.1.0' })).version, '1.0.0');
  assert.equal(shelf.seen.length, before, 'правило «вручную»: ни одного запроса наружу');
  await rules({ updates: 'offer' });
  const offered = await next({});
  assert.deepEqual([offered.version, offered.pending], ['1.0.0', '1.1.0']);
  await checkUpdates(t.app);
  assert.equal(shelf.seen.length, before + 1, 'второй раз за сутки не спрашивает');
  await ok(t.admin.put('/modules/rules/test.fresh', { updates: 'auto' }));
  assert.equal((await next({ version: '1.2.0' })).version, '1.2.0');
  const wide = await next({ version: '1.3.0', rights: [right('bases', 'write')] });
  assert.deepEqual([wide.version, wide.pending], ['1.2.0', '1.3.0'], 'просит больше: ждёт согласия');
  await next({ id: 'test.swapped', version: '9.0.0' });
  assert.match((await runs(t, 'test.fresh'))[0].error, /другой модуль/);
  await rules({ updates: 'hand', own: {} });
});

test('правила в документе настройки: выгрузка, понятный план, применение', async () => {
  const { limits } = (await ok(t.admin.get('/modules'))).rules;
  await rules({ limits: { ...limits, rate: 50 }, updates: 'offer' });
  const doc = await ok(t.admin.post('/config/export', { pick: ['modules'] }));
  await rules({ limits, updates: 'hand' });
  const plan = await ok(t.admin.post('/config/plan', { doc }));
  assert.deepEqual(plan.problems, []);
  assert.match(plan.changes[0].lines.join('\n'), /Запусков в минуту: 600 → 50/);
  await ok(t.admin.post('/config/apply', { doc, stamp: plan.stamp }));
  const { rules: now } = await ok(t.admin.get('/modules'));
  assert.deepEqual([now.limits.rate, now.updates], [50, 'offer']);
});

test('канал модуля называет вид голосового, а не назвал, остаётся обычный', async () => {
  const send = { fn: 'send' };
  const chat = (id: string, more: object = {}) => ({ id, name: id, address: 'id', files: 1, send, ...more });
  const code = 'export async function send() { return { id: "1" } }';
  await put(t, file({ id: 'test.voices', code, channels: [chat('wavy', { voice: ['audio/wav'] }), chat('plain')] }));
  const list = await ok<ChannelView[]>(t.admin.get('/inbox/channels'));
  const voice = (id: string) => list.find((c) => c.id === `test.voices:${id}`)?.voice;
  assert.deepEqual(voice('wavy'), ['audio/wav']);
  assert.deepEqual(voice('plain'), USUAL_VOICE);
  const wrong = file({ id: 'test.voices2', code, channels: [chat('wavy', { voice: ['audio/midi'] })] });
  assert.equal((await t.admin.post('/modules/preview', { file: wrong })).status, 400);
});
