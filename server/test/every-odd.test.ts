// Что нашёл прогон странных данных (every-fuzz.test.ts): каждая находка записана здесь одним понятным случаем.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { describe } from '../src/core/read.ts';
import { emptyReport } from '@crm/shared/report';
import { NOWHERE, untranslated } from './every-kit.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => void (t = await testApp()));
after(() => t.close());
const ok = async (r: Promise<{ status: number; body: any }>) => {
  const x = await r;
  assert.ok(x.status < 300, `${x.status} ${JSON.stringify(x.body).slice(0, 500)}`);
  return x.body;
};

test('нулевой знак и половина эмодзи в тексте: остальной текст сохраняется', async () => {
  const { id } = await ok(t.admin.post('/bases', { name: 'Пись\u0000ма' }));
  assert.equal((await ok(t.admin.get(`/bases/${id}`))).name, 'Письма');
  const [field] = (await ok(t.admin.get(`/bases/${id}`))).fields;
  // Настоящая обратная черта перед u0000 это уже текст, а не знак.
  const { row } = await ok(t.admin.post(`/bases/${id}/rows`, { data: { [field.id]: 'а\u0000б \ud83d в \\u0000 👍' } }));
  assert.equal((await ok(t.admin.get(`/rows/${row.id}`))).row.data[field.id], 'аб \ufffd в \\u0000 👍');
  const found = await ok(t.admin.get(`/bases/${id}/lookup?q=${encodeURIComponent('а\u0000б')}`));
  assert.equal(JSON.stringify(found).includes(row.id), true, 'поиск с таким знаком тоже работает');
});

test('нулевой знак в номере, число и дата не по размеру базы: отказ с причиной, а не поломка', async () => {
  const report = NOWHERE;
  for (const [method, url, body] of [
    ['put', '/grants', { roleId: 'a\u0000b', object: 'report', objectId: report, rights: { view: true } }],
    ['put', '/grants', { roleId: 'x'.repeat(5000), object: 'report', objectId: report, rights: { view: true } }],
    ['get', '/rows/a%00b', undefined],
    ['post', '/secrets/delete', { name: 'a\u0000b' }],
    ['get', '/shifts?from=9999-12-31&to=9999-12-31', undefined],
    ['get', '/audit?to=9999-12-31', undefined],
  ] as const) {
    const r = await t.admin[method](url, body);
    assert.ok(r.status >= 400 && r.status < 500, `${url}: ${r.status}`);
    assert.match(r.body.error.message, /[а-яё]/i);
  }
  // Последняя защита: то, что пропустили проверки полей, база отвергает, а человек читает, что исправить.
  for (const bad of [t.sql`select ${'99999999999999999999'}::int`, t.sql`select ${'2027-02-30'}::date`, t.sql`select ${'0'}::timestamptz`]) {
    const e = await bad.then(() => null, (x: unknown) => describe(x));
    assert.equal(e?.status, 400);
    assert.match(e!.message, /Проверьте значения/);
  }
});

/** Тот же запрос, но человек читает по-английски. */
const inEnglish = async (method: 'POST' | 'PATCH' | 'PUT', url: string, payload: object) => {
  const r = await t.app.inject({ method, url: `/api${url}`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'x-lang': 'en' }, payload });
  return { status: r.statusCode, body: r.json(), text: r.body };
};
test('вместо файла модуля прислали что-то другое: причина словами, а не поломка сервера', async () => {
  for (const file of ['<script>alert(1)</script>', 'NaN', '', '   ', '{"format":', '[]', 'null', '"текст"', '👍']) for (const url of ['/modules/preview', '/modules']) {
    const r = await t.admin.post(url, { file });
    assert.equal(r.status, 400, `${url} ${file}: ${r.status}`);
    assert.match(r.body.error.message, /не файл модуля|Проверьте заполнение/);
  }
});
test('по-английски переведены и причины внутри причин: файл модуля, блок страницы, список строк', async () => {
  const wrong = await inEnglish('POST', '/modules/preview', { file: { format: 1, id: 'test.odd', name: 'Test', about: 'Test', version: 'one', author: { name: 'Me' }, crm: '0.1.0' } });
  assert.equal(wrong.status, 400);
  assert.doesNotMatch(wrong.text, /[а-яё]/i);
  const { id } = await ok(t.admin.post('/sections', { name: 'Page', icon: 'users' }));
  const block = await inEnglish('PATCH', `/sections/${id}`, { blocks: [{ id: 'b!', kind: 'text', width: 'full', title: 'Text', text: 'x' }] });
  assert.equal(block.status, 400);
  assert.doesNotMatch(block.text, /[а-яё]/i);
  const plan = await inEnglish('POST', '/config/plan', { doc: { version: 1, parts: { workdays: { days: [9], from: 'x', to: '1' } } } });
  assert.doesNotMatch(plan.text, /[а-яё]/i, plan.text.slice(0, 400));
  // Много строк разом: у каждой неудачи своя причина, и она тоже на языке того, кто нажал.
  const base = (await ok(t.admin.post('/bases', { name: 'Rows' }))).id;
  const process = (await t.sql`select id from processes where published is not null limit 1`)[0]?.id ?? NOWHERE;
  for (const [url, body] of [
    [`/bases/${base}/bulk`, { ids: [NOWHERE], action: 'delete' }],
    [`/processes/${process}/start-many`, { rowIds: [NOWHERE], data: {} }],
    ['/watch/remind', { tasks: [NOWHERE] }],
    ['/tasks/decide', { ids: [NOWHERE], decision: 'approve' }],
  ] as const) {
    const r = await inEnglish('POST', url, body);
    assert.deepEqual(untranslated(r.body), [], url);
    for (const x of [r.body.failed ?? []].flat()) assert.doesNotMatch(String(x.message ?? ''), /[а-яё]/i, url);
  }
});

test('документ настройки: повтор в шаблоне Word без строк отклоняется, а не роняет проверку', async () => {
  const paper = { name: 'Договор', source: { kind: 'process', processId: null }, number: null, title: 'Договор', formats: ['word'], word: { name: 'a.docx', tags: [], loops: [{ name: 'строки', rows: null, tags: [] }] } };
  const r = await t.admin.post('/config/plan', { doc: { version: 1, parts: { papers: { dogovor: paper } } } });
  assert.ok(r.status < 500, JSON.stringify(r.body));
  assert.match(JSON.stringify(r.body), /loops/);
});

test('отчёт по источнику, которого больше нет, не закрывает выгрузку всей настройки', async () => {
  const { id } = await ok(t.admin.post('/sections', { name: 'Старый отчёт', icon: 'users' }));
  const config = { ...emptyReport('gone'), source: 'gone', groups: [{ field: 'x' }], filter: { match: 'all', items: [{ id: 'c', field: 'x', op: 'eq', value: 1 }] } };
  await t.sql`update sections set layout = ${t.sql.json({ version: 1, blocks: [{ id: 'r1', kind: 'report', width: 'full', title: 'Отчёт', reportId: null, config }] } as never)} where id = ${id}`;
  await t.sql`insert into reports (name, config) values ('По удалённому модулю', ${t.sql.json(config as never)})`;
  const { parts } = await ok(t.admin.post('/config/export', {}));
  assert.ok(Object.keys(parts.bases).length > 0 && JSON.stringify(parts.reports).includes('По удалённому модулю'));
  assert.equal((await t.admin.get(`/sections/${id}`)).status, 200);
  assert.equal((await t.admin.get('/reports')).status, 200);
  await t.sql`delete from reports where name = 'По удалённому модулю'`;
  await ok(t.admin.del(`/sections/${id}`));
});

test('часы в «Правилах»: список вместо времени не сохраняется', async () => {
  for (const value of [{ from: ['22:00'], to: '06:00' }, { from: '22:00' }, { from: '25:00', to: '06:00' }, '22:00', null]) assert.equal((await t.admin.put('/choices/updateHours', { value })).status, 400, JSON.stringify(value));
  await ok(t.admin.put('/choices/updateHours', { value: { from: '01:00', to: '04:00' } }));
  await t.sql`delete from settings where key = 'choices'`;
});

test('бот: отказ включить веб-хук не сохраняет и остальную правку', async () => {
  const [bot] = await t.sql`insert into telegram_bots (name, kind) values ('Рабочий', 'staff') returning id`;
  const r = await t.admin.patch(`/telegram/bots/${bot.id}`, { name: 'Другое имя', greeting: 'Здравствуйте', mode: 'hook' });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.deepEqual((await t.sql`select name, greeting, mode from telegram_bots where id = ${bot.id}`).map((x) => [x.name, x.greeting === 'Здравствуйте', x.mode]), [['Рабочий', false, 'poll']]);
  await t.sql`delete from telegram_bots where id = ${bot.id}`;
});

test('деньги: дата с годом 0001 считается обычной старой датой', async () => {
  const zone = await import('@crm/shared/zone');
  for (const tz of ['UTC', 'Europe/London', 'Asia/Tokyo']) {
    assert.match(zone.instant('0026-03-01', '09:00', tz).toISOString(), /^0026-0[23]-/, tz);
    assert.ok(Number.isNaN(zone.instant('2027-99-99', '09:00', tz).getTime()), 'негодный день даёт негодный момент, а не поломку');
  }
  await ok(t.admin.put('/finance/main', { currency: 'EUR' }));
  const account = (await ok(t.admin.post('/finance/accounts', { name: 'Касса', currency: 'USD', opening: 0 }))).id;
  const [category] = await t.sql`select id from categories where kind = 'expense' and archived_at is null limit 1`;
  const r = await t.admin.post('/finance/operations', { kind: 'expense', date: '0001-01-01', accountId: account, categoryId: category?.id, amount: '1', currency: 'USD' });
  assert.ok(r.status < 500, JSON.stringify(r.body));
});

test('блок раздела с негодным номером не сохраняется, а уже сохранённый не закрывает всю страницу', async () => {
  const { id } = await ok(t.admin.post('/sections', { name: 'Кнопки', icon: 'users' }));
  const text = { id: 'b2', kind: 'text', width: 'full', title: 'Привет', text: 'Текст' };
  for (const broken of [{ kind: 'start', processIds: ['не номер'] }, { kind: 'calculator', calculatorId: 'x' }, { kind: 'report', reportId: "'" }, { kind: 'requests', processId: '1' }]) {
    const block = { id: 'b1', width: 'full', title: 'Сломанный', ...broken };
    const r = await t.admin.patch(`/sections/${id}`, { blocks: [block, text] });
    assert.deepEqual([r.status, r.body.error?.message], [400, 'Блок «Сломанный»: такого объекта нет, выберите его заново']);
    // Так мог сохранить агент или прошлая версия: остальное на странице видно, а в правке блок можно убрать.
    await t.sql`update sections set layout = ${t.sql.json({ version: 1, blocks: [block, text] } as never)} where id = ${id}`;
    assert.deepEqual((await ok(t.admin.get(`/sections/${id}`))).blocks.map((b: { id: string }) => b.id), ['b2'], broken.kind);
    assert.equal((await t.admin.get(`/sections/${id}?edit=1`)).status, 200, broken.kind);
  }
  await ok(t.admin.patch(`/sections/${id}`, { blocks: [text] }));
  // Вместо названия объект, вместо блока пустота: отказ, а не поломка.
  for (const block of [{ ...text, title: { a: 'Привет' } }, { ...text, title: null, kind: 7 }, null, 'блок', []]) assert.equal((await t.admin.patch(`/sections/${id}`, { blocks: [block] })).status, 400, JSON.stringify(block));
});
