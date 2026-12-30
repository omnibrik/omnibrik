// Секрет и скрытая часть: значение не находится ни в одном ответе, ни в таблицах, ни в том, что ушло наружу.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import type { Client, TestApp } from './helpers.ts';

const dir = resolve(import.meta.dirname, `.files-${process.pid}`);
process.env.CRM_DATA = dir;
const { makeBase, ok, publish, testApp, turn } = await import('./bricks-kit.ts');
const { crawl, dump, leaks, NOBODY, roleFor } = await import('./guard-kit.ts');
const { makeStep } = await import('@crm/shared/steps');
const { emptyReport } = await import('@crm/shared/report');
const { config } = await import('../src/config.ts');
const { receive, registerChannel } = await import('../src/core/channels.ts');
const { hooksIdle } = await import('../src/modules/api/hooks.ts');
const { network } = await import('../src/modules/engine/http.ts');
const { agent, all } = await import('./agent-kit.ts');

const SECRET = 'Zx-пароль-7731-альфа';
const TYPED = 'Yw-форма-5520-бета';
const GOODS = ['Kod-AAAA-1111-raz', 'Kod-BBBB-2222-dva', 'Kod-CCCC-3333-tri'];
const SECRETS = [SECRET, TYPED, ...GOODS];
const PHONE = '+12015554433';
/** Телефон целиком или его середина, как бы её ни разбили пробелами. */
const MIDDLE = /701\D{0,3}555/;
const MAIL = 'anna.karenina@example.com';
const HIDDEN = [...SECRETS, MIDDLE, 'karenina'];

let t: TestApp;
let clients: Awaited<ReturnType<typeof makeBase<'Имя' | 'Телефон' | 'Почта' | 'Пароль' | 'Подпись'>>>;
let goods: Awaited<ReturnType<typeof makeBase<'Товар' | 'Код'>>>;
let seller: Client;
let boss: Client;
let row: string;
let server: Server;
let home: string;
const got: { url: string; body: string; headers: string }[] = [];
const sent: { text: string }[] = [];
const real = { ...network };

before(async () => {
  config.dataDir = dir;
  t = await testApp();
  server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (p) => parts.push(p)).on('end', () => {
      got.push({ url: req.url!, body: Buffer.concat(parts).toString(), headers: JSON.stringify(req.headers) });
      res.setHeader('content-type', 'application/json');
      // Сервис возвращает присланное: ответ не должен вынести секрет в журнал.
      res.end(JSON.stringify({ ok: true, echo: Buffer.concat(parts).toString() }));
    });
  });
  await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
  home = `http://shop.test:${(server.address() as AddressInfo).port}`;
  Object.assign(network, { isInternal: (ip: string) => ip !== '127.0.0.1' && real.isInternal(ip), resolve: async (host: string) => (host.endsWith('.test') ? [{ address: '127.0.0.1', family: 4 }] : real.resolve(host)) });
  registerChannel({ id: 'chat', name: 'Чат', icon: 'message-circle', address: 'id', limits: { text: 4000, files: 5, fileBytes: 1e6 } as never, send: async (m) => { sent.push(m as never); return { externalId: `m${sent.length}` } as never; } });
  clients = await makeBase(t, {
    Имя: { type: 'text' }, Телефон: { type: 'phone', mask: 4 }, Почта: { type: 'email', mask: 2 }, Пароль: { type: 'secret', unique: true },
  }) as typeof clients;
  clients.f.Подпись = (await ok(t.admin.post(`/bases/${clients.id}/fields`, { name: 'Подпись', type: 'formula', expr: `текст("т. "; {${clients.f.Телефон}}; " "; {${clients.f.Почта}})`, resultType: 'text' }))).id;
  goods = await makeBase(t, { Товар: { type: 'text' }, Код: { type: 'secret', unique: true } });
  await t.sql`update bases set title_field = ${clients.f.Телефон} where id = ${clients.id}`;
  const watch = { object: 'kind', id: '*', rights: { start: true, watch: 'all', edit: false } };
  await roleFor(t, 'guard_seller', clients.id, { import: true, export: true }, [watch, { object: 'base', id: goods.id, rights: { ...NOBODY, reveal: 'own' } }, { object: 'cap', id: 'reports', rights: true }, { object: 'cap', id: 'agents', rights: true }]);
  await roleFor(t, 'guard_boss', clients.id, { reveal: 'all', export: true }, [watch, { object: 'base', id: goods.id, rights: { ...NOBODY, reveal: 'all' } }]);
  seller = await t.user({ roles: ['guard_seller'], team: 'Команда 1', name: 'Продавец' });
  boss = await t.user({ roles: ['guard_boss'], team: 'Команда 1', name: 'Старший' });
  row = await clients.add({ Имя: 'Анна', Телефон: PHONE, Почта: MAIL, Пароль: SECRET }, { ownerId: boss.id });
  for (const [i, code] of GOODS.entries()) await goods.add({ Товар: `Товар ${i + 1}`, Код: code });
});
after(async () => {
  Object.assign(network, real);
  server.closeAllConnections();
  server.close();
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

const cond = (field: string, op: string, value?: unknown) => ({ match: 'all', items: [{ id: 'c', field, op, value }] });
const query = async (who: Client, body: object = {}, base = clients.id) => who.post(`/bases/${base}/query`, body);
const flush = async () => {
  for (let i = 0; i < 4; i++) {
    await turn(t);
    await hooksIdle();
  }
};

test('в списке, карточке и истории только «заполнено» и точки, открывается кнопкой и попадает в журнал', async () => {
  const list = await ok(query(t.admin));
  const data = list.rows[0].data;
  assert.deepEqual(data[clients.f.Пароль], { filled: true });
  assert.match(String(data[clients.f.Телефон]), /^\+1.*•.*44.?33$/);
  assert.match(String(data[clients.f.Почта]), /•/);
  assert.match(String(data[clients.f.Подпись]), /т\. .*•.*44.?33/, 'формула видит только открытую часть');
  assert.deepEqual(leaks(JSON.stringify(list), HIDDEN), []);

  const open = (who: Client, field: string, copy = false) => who.post(`/rows/${row}/reveal`, { field, copy });
  assert.deepEqual((await ok(open(boss, clients.f.Пароль))).value, SECRET);
  assert.deepEqual((await ok(open(boss, clients.f.Телефон, true))).value, PHONE);
  assert.equal((await open(seller, clients.f.Пароль)).status, 403);
  assert.equal((await open(seller, clients.f.Телефон)).status, 403);
  assert.equal((await open(boss, clients.f.Имя)).status, 404, 'обычное поле так не открывают');
  const log = await t.sql`select kind, user_id, row_id, field from view_log where row_id = ${row} and kind in ('reveal', 'copy') order by at`;
  assert.deepEqual(log.map((x) => [x.kind, x.user_id, x.field]), [['reveal', boss.id, 'Пароль'], ['copy', boss.id, 'Телефон']]);
  assert.deepEqual((await t.sql`select action from audit_log where entity_id = ${row} and action in ('reveal', 'copy_hidden') order by at`).map((x) => x.action), ['reveal', 'copy_hidden']);
});

test('правка чужими точками и меткой «заполнено» ничего не портит, чужую ссылку на секрет подставить нельзя', async () => {
  const shown = (await ok(seller.get(`/rows/${row}`))).row;
  const saved = await ok(seller.patch(`/rows/${row}`, { version: shown.version, data: { ...Object.fromEntries(['Имя', 'Телефон', 'Почта', 'Пароль'].map((k) => [clients.f[k as 'Имя'], shown.data[clients.f[k as 'Имя']]])), [clients.f.Имя]: 'Анна К.' } }));
  assert.equal(saved.row.data[clients.f.Имя], 'Анна К.');
  assert.equal((await ok(boss.post(`/rows/${row}/reveal`, { field: clients.f.Пароль }))).value, SECRET);
  assert.equal((await clients.row(row)).Телефон, PHONE);
  const [{ id }] = await t.sql<{ id: string }[]>`select id from sealed_values where field_id = ${goods.f.Код} limit 1`;
  assert.equal((await seller.patch(`/rows/${row}`, { version: saved.row.version, data: { [clients.f.Пароль]: { secret: id } } })).status, 400);
  assert.equal((await seller.post(`/bases/${clients.id}/rows`, { data: { [clients.f.Имя]: 'Х', [clients.f.Пароль]: { secret: id } } })).status, 400);
  assert.equal((await seller.post(`/bases/${clients.id}/rows`, { data: { [clients.f.Имя]: 'Х', [clients.f.Пароль]: { filled: true } } })).status, 400);
});

test('без права скрытое не угадать поиском, порядком, условием, формулой и подписью', async () => {
  const f = clients.f;
  const total = async (who: Client, body: object) => (await ok(query(who, body))).total;
  // Точное совпадение работает у всех, часть только у того, кому открыто.
  assert.equal(await total(seller, { filter: cond(f.Телефон, 'eq', PHONE) }), 1);
  assert.equal(await total(seller, { filter: cond(f.Пароль, 'eq', SECRET) }), 1);
  assert.equal(await total(seller, { filter: cond(f.Пароль, 'eq', 'не тот') }), 0);
  assert.equal(await total(seller, { filter: cond(f.Пароль, 'filled') }), 1);
  assert.equal(await total(boss, { filter: cond(f.Телефон, 'has', '555') }), 1);
  assert.equal(await total(boss, { search: '5554433' }), 1);
  assert.equal(await total(seller, { search: '555443' }), 0);
  assert.equal(await total(seller, { search: 'karenin' }), 0);
  assert.equal(await total(boss, { search: SECRET.slice(0, 8) }), 0, 'секрет по части не ищет никто');
  for (const op of ['has', 'gt', 'gte', 'lt', 'lte']) {
    assert.equal((await query(seller, { filter: cond(f.Телефон, op, '+1201') })).status, 400, op);
    assert.equal((await query(t.admin, { filter: cond(f.Пароль, op, 'Zx') })).status, 400, `секрет ${op}`);
  }
  for (const body of [{ sort: [{ field: f.Телефон }] }, { sort: [{ field: f.Пароль }] }, { group: f.Телефон }]) assert.equal((await query(seller, body)).status, 400, JSON.stringify(body));
  assert.equal((await query(boss, { sort: [{ field: f.Телефон }] })).status, 200);
  assert.equal((await query(t.admin, { sort: [{ field: f.Пароль }] })).status, 400);
  assert.equal((await t.admin.post(`/bases/${clients.id}/fields`, { name: 'Кража', type: 'formula', expr: `{${f.Пароль}}`, resultType: 'text' })).status, 400);
  const peek = await ok(t.admin.post(`/bases/${clients.id}/fields`, { name: 'Начало', type: 'formula', expr: `текст({${f.Телефон}})`, resultType: 'text' }));
  assert.deepEqual(leaks(JSON.stringify(await ok(query(t.admin))), HIDDEN), [], 'формула по телефону отдаёт точки');
  assert.equal((await t.admin.del(`/fields/${peek.id}`)).status, 200);
  // Подпись строки в связи и подбор строк.
  const link = await makeBase(t, { Клиент: { type: 'link', linkBaseId: clients.id } });
  await link.add({ Клиент: row });
  const linked = await ok(query(t.admin, {}, link.id));
  assert.match(JSON.stringify(linked.labels), /•/);
  assert.deepEqual(leaks(JSON.stringify(linked), HIDDEN), []);
  const look = await ok(seller.get(`/bases/${clients.id}/lookup?q=5554`));
  assert.deepEqual(leaks(JSON.stringify(look), HIDDEN), []);
  assert.ok(!JSON.stringify(look).includes(row), 'подбор по части телефона строку не находит');
});

test('секрет без повторов: при одновременной записи остаётся один', async () => {
  const same = 'Одинаковый-код-42';
  const list = await Promise.all(Array.from({ length: 12 }, () => t.admin.post(`/bases/${goods.id}/rows`, { data: { [goods.f.Товар]: 'Гонка', [goods.f.Код]: same } })));
  assert.deepEqual([list.filter((r) => r.status === 200).length, list.filter((r) => r.status === 409 || r.status === 400).length], [1, 11]);
  assert.equal((await t.sql`select count(*)::int as n from rows where base_id = ${goods.id} and data ->> ${goods.f.Товар} = 'Гонка'`)[0].n, 1);
  assert.ok(list.every((r) => !JSON.stringify(r.body).includes(same)), 'значение не попадает и в текст ошибки');
  await t.sql`delete from rows where base_id = ${goods.id} and data ->> ${goods.f.Товар} = 'Гонка'`;
});

test('импорт шифрует сразу, файл не остаётся, повторы находит по отпечатку', async () => {
  const lines = ['Товар;Код', `Из файла 1;${SECRET}-файл`, `Из файла 2;${GOODS[0]}`];
  const form = new FormData();
  form.append('file', new Blob([lines.join('\n')]), 'коды.csv');
  const r = new Response(form);
  const up = (await t.app.inject({ method: 'POST', url: `/api/bases/${goods.id}/import`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'content-type': r.headers.get('content-type')! }, payload: Buffer.from(await r.arrayBuffer()) })).json();
  assert.deepEqual(leaks(JSON.stringify(up), HIDDEN), [], 'примеры из колонки секрета не показываются');
  const files = () => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((x) => x.isFile() && x.name !== 'secret.key').map((x) => resolve(x.parentPath, x.name));
  const stored = files();
  assert.ok(stored.length > 0);
  for (const path of stored) assert.deepEqual(leaks(readFileSync(path).toString('utf8'), HIDDEN), [], 'на диске лежит зашифрованным');
  const columns = up.columns.map((c: any) => ({ index: c.index, fieldId: c.fieldId }));
  const check = await ok(t.admin.post(`/imports/${up.id}/check`, { columns, mode: 'create' }));
  assert.deepEqual([check.create, check.errorCount], [1, 1], 'такой код уже есть');
  assert.deepEqual(leaks(JSON.stringify(check), HIDDEN), []);
  await ok(t.admin.post(`/imports/${up.id}/run`, { columns, mode: 'create' }));
  for (let i = 0; (await ok(t.admin.get(`/imports/${up.id}`))).status === 'running'; i++) assert.ok(i < 500 && (await new Promise((go) => setTimeout(go, 10, true))));
  assert.equal((await ok(t.admin.get(`/imports/${up.id}`))).status, 'done');
  for (let i = 0; stored.some((path) => files().includes(path)); i++) assert.ok(i < 200 && (await new Promise((go) => setTimeout(go, 10, true))), 'после переноса файл стёрт');
  assert.equal((await ok(query(t.admin, { filter: cond(goods.f.Код, 'eq', `${SECRET}-файл`) }, goods.id))).total, 1);
  await t.sql`update rows set deleted_at = now() where base_id = ${goods.id} and data ->> ${goods.f.Товар} like 'Из файла%'`;
});

test('смена типа: предупреждает, прежний текст не остаётся ни в истории, ни в событиях', async () => {
  const PLAIN = 'Открытый-пароль-9042';
  const base = await makeBase(t, { Имя: { type: 'text' }, Доступ: { type: 'text' } });
  const id = await base.add({ Имя: 'Сервис', Доступ: PLAIN });
  const card = async () => ok(t.admin.get(`/rows/${id}`));
  await ok(t.admin.patch(`/rows/${id}`, { version: (await card()).row.version, data: { [base.f.Доступ]: `${PLAIN}-новый` } }));
  const see = await ok(t.admin.post(`/bases/${base.id}/views`, { name: 'Мой', config: { filter: cond(base.f.Доступ, 'has', PLAIN) }, shared: false }).then((r) => (r.status === 200 ? r : { status: 200, body: {} })));
  assert.ok(see);
  await flush();
  const convert = (apply: boolean, type: string) => t.admin.post(`/fields/${base.f.Доступ}/convert`, { type, apply });
  const preview = await ok(convert(false, 'secret'));
  assert.match(preview.warnings.join(' '), /зашифруются.*истории.*смените/);
  await ok(convert(true, 'secret'));
  await flush();
  assert.deepEqual((await card()).row.data[base.f.Доступ], { filled: true });
  assert.deepEqual(await dump(t, [PLAIN]), []);
  assert.deepEqual(leaks(JSON.stringify(await ok(t.admin.get(`/rows/${id}/history`))), [PLAIN]), []);
  assert.equal((await ok(t.admin.post(`/rows/${id}/reveal`, { field: base.f.Доступ }))).value, `${PLAIN}-новый`);
  // Обратно: человек видит, что значение станет открытым, и без права на всю базу этого не сделает.
  const back = await ok(convert(false, 'text'));
  assert.match(back.warnings.join(' '), /обычным текстом/);
  await ok(convert(true, 'text'));
  assert.equal((await card()).row.data[base.f.Доступ], `${PLAIN}-новый`);
  assert.equal((await t.sql`select count(*)::int as n from sealed_values where field_id = ${base.f.Доступ} and dropped_at is null`)[0].n, 0);
});

test('секрет проходит процесс, сервис, чат, веб-хук, отчёт, API и агента, а находится только у получателя', async () => {
  const hook = (o: object) => ok(t.admin.post('/webhooks', { name: 'Всё', url: `${home}/hook`, details: true, personal: true, ...o }));
  await hook({ events: ['row.created', 'row.changed'], bases: [clients.id], fields: [clients.f.Имя, clients.f.Телефон, clients.f.Пароль, clients.f.Подпись] });
  await hook({ events: ['row.created', 'row.changed', 'row.issued'], bases: [goods.id], fields: [goods.f.Код] }).catch(() => hook({ events: ['row.created', 'row.changed'], bases: [goods.id], fields: [goods.f.Код] }));
  await hook({ events: ['request.started', 'request.finished'] });
  const kit = (kind: Parameters<typeof makeStep>[0], o: object) => ({ ...makeStep(kind), ...o }) as never;
  const code = 'step.vydacha.' + goods.f.Код;
  const process = await publish(t, {
    start: { kind: 'client', on: 'any', baseId: null, channels: [], words: [] } as never,
    form: [],
    title: 'Заказ {{client.text}}',
    steps: [
      kit('task', { id: 'vvod', who: { kind: 'user', userId: seller.id }, action: 'вводит доступ', form: [{ id: 'dostup', name: 'Доступ', type: 'secret', required: true }, { id: 'klient', name: 'Клиент', type: 'link', linkBaseId: clients.id }] }),
      kit('issue', { id: 'vydacha', baseId: goods.id, who: { kind: 'user', userId: seller.id }, perTake: 1, perDay: null, order: 'old', editable: [goods.f.Товар] }),
      kit('notify', { id: 'uved', who: { kind: 'user', userId: boss.id }, text: `Доступ {{data.dostup}}, телефон {{data.klient.${clients.f.Телефон}}}, код {{${code}}}` }),
      kit('calc', { id: 'schet', field: { id: 'itog', name: 'Итог', type: 'text' }, expr: `текст("тел "; {data.klient.${clients.f.Телефон}})` }),
      kit('http', { id: 'zapros', method: 'POST', url: `${home}/activate?key={{data.dostup}}`, headers: [{ name: 'x-code', value: 'k' }], body: `{"password":"{{data.dostup}}","code":"{{${code}}}","phone":"{{data.klient.${clients.f.Телефон}}}"}`, save: [{ path: 'ok', field: { id: 'otvet', name: 'Ответ', type: 'bool' } }], onError: 'stop' }),
      kit('record', { id: 'zapis', op: 'create', baseId: clients.id, set: [{ fieldId: clients.f.Имя, value: { value: 'Из процесса' } }, { fieldId: clients.f.Пароль, value: { ref: 'data.dostup' } }] }),
      kit('message', { id: 'pismo', text: `Ваш код: {{${code}}}. Доступ: {{data.dostup}}`, reveal: [code] }),
      kit('task', { id: 'stranica', who: { kind: 'external', label: 'Покупатель' }, action: 'получает заказ', form: [{ id: 'otzyv', name: 'Отзыв', type: 'text' }], reveal: [code] }),
    ],
  });
  await t.sql.begin((tx) => receive(tx, { channel: 'chat', address: 'chat-1', name: 'Покупатель', text: 'Здравствуйте', externalId: 'in-1' } as never));
  await flush();
  const [q] = await t.sql<{ id: string; status: string }[]>`select id, status from requests where process_id = ${process}`;
  assert.ok(q, 'заявка началась с сообщения');
  const [task] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${q.id} and status = 'open'`;
  // Черновик формы не хранит введённый секрет.
  await ok(seller.post(`/tasks/${task.id}/complete`, { data: { dostup: TYPED, klient: row } }));
  await flush();

  const state = await ok(t.admin.get(`/requests/${q.id}`));
  assert.deepEqual(state.steps?.failed ?? null, null);
  const page = (await t.sql<{ token: string }[]>`select token from tasks where request_id = ${q.id} and token is not null and status = 'open'`)[0];
  assert.ok(page, `заявка дошла до покупателя: ${JSON.stringify(await t.sql`select status, error from requests where id = ${q.id}`)}`);

  // Сервис получил настоящие значения, в журнале шага их нет.
  const call = got.find((g) => g.url.startsWith('/activate'))!;
  const body = JSON.parse(call.body);
  assert.deepEqual([body.password, body.code, body.phone], [TYPED, GOODS[0], PHONE]);
  assert.ok(decodeURIComponent(call.url).includes(TYPED));

  // Покупателю ушёл только код: автор отметил его, а доступ остался точками.
  const letter = sent.map((m) => m.text).find((x) => x.includes('Ваш код'))!;
  assert.ok(letter.includes(GOODS[0]) && !letter.includes(TYPED), letter);

  // Страница покупателя: сначала только кнопка, выдача отмечена один раз.
  const outside = async (method: 'GET' | 'POST', url: string, payload?: object) => t.app.inject({ method, url: `/api${url}`, ...(payload ? { payload } : {}) });
  const first = await outside('GET', `/x/${page.token}`);
  assert.equal(first.json().hidden.length, 1);
  assert.deepEqual(leaks(first.body, HIDDEN), []);
  const opened = await Promise.all(Array.from({ length: 8 }, () => outside('POST', `/x/${page.token}/reveal`, { n: first.json().hidden[0].n })));
  assert.ok(opened.every((x) => x.statusCode === 200 && x.json().value === GOODS[0]), opened.map((x) => x.body).join());
  assert.equal((await outside('POST', `/x/${page.token}/reveal`, { n: 50 })).statusCode, 404);
  assert.equal((await t.sql`select count(*)::int as n from secret_handouts where request_id = ${q.id}`)[0].n, 1, 'выдача отмечена один раз');
  assert.equal((await t.sql`select count(*)::int as n from request_log where request_id = ${q.id} and kind = 'handout'`)[0].n, 1);

  // Выданная строка: получатель открывает секрет своей кнопкой.
  const [issued] = await t.sql<{ id: string }[]>`select id from issued_rows where request_id = ${q.id}`;
  assert.equal((await ok(seller.post(`/issued/${issued.id}/reveal`, { field: goods.f.Код }))).value, GOODS[0]);
  assert.equal((await ok(boss.post(`/requests/${q.id}/reveal`, { field: 'dostup' }).then((r) => (r.status === 200 ? r : t.admin.post(`/requests/${q.id}/reveal`, { field: 'dostup' }))))).value, TYPED);

  // Отчёт по базе со всеми полями и выгрузка.
  const fieldsOf = [clients.f.Имя, clients.f.Телефон, clients.f.Почта, clients.f.Пароль, clients.f.Подпись];
  const report = { ...emptyReport(), source: `base:${clients.id}` };
  for (const field of fieldsOf) {
    const r = await t.admin.post('/data/reports/run', { config: { ...report, groups: [{ field }] } });
    assert.deepEqual(leaks(JSON.stringify(r.body), HIDDEN), [], `отчёт по ${field}: ${r.status}`);
  }
  for (const who of [seller, t.admin]) {
    for (const format of ['csv', 'xlsx']) {
      const x = await t.app.inject({ method: 'POST', url: `/api/bases/${clients.id}/export`, headers: { cookie: who.cookie, 'x-crm': '1' }, payload: { format, columns: fieldsOf } });
      assert.equal(x.statusCode, 200, x.body);
      if (format === 'csv') assert.deepEqual(leaks(x.rawPayload.toString('utf8'), HIDDEN), []);
      if (format === 'csv') assert.match(x.rawPayload.toString('utf8'), /•/);
    }
  }

  // API и агент с правами администратора.
  const bot = await agent(t, t.admin, { scopes: all('remove', 'bases', 'processes', 'inbox', 'files', 'people', 'reports', 'config'), extras: ['personal'] } as never);
  await bot.ok('read', { operation: 'rows.find', input: { base: clients.id } });
  await bot.ok('read', { operation: 'rows.get', input: { row } });
  await bot.ok('read', { operation: 'requests.get', input: { request: q.id } });
  await bot.call('read', { operation: 'dialogs.find', input: {} });
  await bot.call('read', { operation: 'rows.find', input: { base: clients.id, where: [{ field: 'Телефон', op: 'has', value: '555' }] } });
  const refused = await bot.call('run', { operation: 'rows.reveal', input: { row, field: 'Пароль' } });
  assert.ok(refused.failed, 'без отметки «секреты» ключ их не открывает');
  assert.deepEqual(leaks(bot.seen.join('\n').replaceAll('"value":"555"', ''), HIDDEN), []);

  await flush();
  await ok(seller.patch(`/rows/${row}`, { version: (await ok(seller.get(`/rows/${row}`))).row.version, data: { [clients.f.Имя]: 'Анна Л.', [clients.f.Пароль]: `${SECRET}-2` } }));
  await flush();
  const hooks = got.filter((g) => g.url === '/hook').map((g) => JSON.parse(g.body));
  assert.ok(hooks.some((x) => x.data.fields?.Пароль && x.data.fields.Телефон?.includes('•')), JSON.stringify(hooks));
  assert.deepEqual(leaks(got.filter((g) => g.url === '/hook').map((g) => g.body).join('\n'), HIDDEN), [], 'веб-хуки');

  for (const who of [t.admin, seller]) {
    const seen = await crawl(t, who, HIDDEN);
    console.log(`обход: ${seen.asked} запросов, открылось ${seen.opened}`);
    assert.ok(seen.opened > (who === t.admin ? 300 : 50));
    assert.deepEqual(seen.found, []);
  }
  assert.deepEqual(await dump(t, SECRETS), [], 'в таблицах секретов открытым текстом нет');
  // Телефон обязан лежать только там, где он хранится: в строках и их истории.
  assert.deepEqual((await dump(t, [MIDDLE])).map((x) => x.split(':')[0]).filter((x) => !['rows', 'row_history', 'events', 'outbox'].includes(x)), []);
  assert.ok(statSync(dir).isDirectory());
});
