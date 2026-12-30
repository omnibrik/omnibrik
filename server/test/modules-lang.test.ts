// Модуль приходит на языке компании: её таблицы, процессы и ответы кода. Смена языка и обновление ничего не переименовывают.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Lang } from '@crm/shared/i18n';
import { buildModule } from '../src/modules/plugins/cli.ts';
import { untranslated } from '../src/modules/plugins/words.ts';
import { done, example, file, ok, put, right, testApp, work, type TestApp } from './plugins-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp({ empty: true });
});
after(() => done(t));

const speakTo = (lang: Lang) => ok(t.admin.put('/brand', { lang }));
const RUSSIAN = /[а-яё«»№]/i;
/** Всё, что модули создали, вместе с содержимым: названия, поля, варианты, шаги, блоки. */
async function made(...codes: string[]): Promise<Record<string, unknown>> {
  const { parts } = await ok(t.admin.post('/config/export', {}));
  const objects = await t.sql<{ part: string; key: string }[]>`select o.part, k.key from plugin_objects o join plugins p on p.id = o.plugin_id join config_keys k on k.scope = o.part and k.object_id = o.object_id where p.code = any(${codes}) order by 1, 2`;
  return Object.fromEntries(objects.map((o) => [`${o.part}.${o.key}`, parts[o.part][o.key]]));
}
const nameOf = async (code: string, part: string, local: string) => {
  const [x] = await t.sql<{ part: string; key: string }[]>`select o.part, k.key from plugin_objects o join plugins p on p.id = o.plugin_id join config_keys k on k.scope = o.part and k.object_id = o.object_id where p.code = ${code} and o.part = ${part} and o.local = ${local}`;
  return x.key;
};
const base = async (code: string, local: string): Promise<{ id: string; f: Record<string, string> }> => {
  const [b] = await t.sql<{ id: string }[]>`select o.object_id as id from plugin_objects o join plugins p on p.id = o.plugin_id where p.code = ${code} and o.part = 'bases' and o.local = ${local}`;
  return { id: b.id, f: Object.fromEntries((await t.sql<{ key: string; id: string }[]>`select key, object_id as id from config_keys where scope = ${`bases/${b.id}/fields`}`).map((x) => [x.key, x.id])) };
};
/** Строки ответа, в которых есть русские буквы (или, наоборот, нет ни одной), вместе с местом. */
const strange = (x: unknown, wrong: (s: string) => boolean, at = ''): string[] =>
  typeof x === 'string' ? (wrong(x) ? [`${at}: ${x}`] : []) : typeof x !== 'object' || x === null ? [] : Object.entries(x).flatMap(([k, v]) => strange(v, wrong, `${at}.${k}`));
/** Тексты для людей в настройке: остальное там ключи, типы и ссылки. */
const texts = (x: unknown, key = ''): string[] =>
  typeof x === 'string' ? (['name', 'about', 'label', 'hint', 'text'].includes(key) && x ? [x] : []) : typeof x !== 'object' || x === null ? [] : Object.entries(x).flatMap(([k, v]) => texts(v, k));

/** Склад в работе: кнопка, панель, страница и то, что модуль сам записал в базу. */
async function trade(): Promise<{ answers: unknown; written: string[]; left: number }> {
  const [goods, moves] = [await base('example.stock', 'goods'), await base('example.stock', 'moves')];
  const good = (await ok(t.admin.post(`/bases/${goods.id}/rows`, { data: { [goods.f.name]: 'X-1' } }))).row.id;
  await ok(t.admin.post(`/bases/${moves.id}/rows`, { data: { [moves.f.good]: [good], [moves.f.kind]: 'in', [moves.f.count]: 10 } }));
  await work(t);
  const subject = { kind: 'row', id: good };
  const add = (count: number) => t.admin.post('/modules/example.stock/panels/history', { subject, run: 'add', data: { kind: 'out', count } });
  const answers = [await ok(t.admin.post('/modules/example.stock/buttons/takeOne', { subject })), await ok(add(4)), (await add(400)).body.error.message, (await add(0)).body.error.message];
  const rows = await t.sql<{ data: any }[]>`select data from rows where id = ${good}`;
  const written = await t.sql<{ data: any }[]>`select data from rows where base_id = ${moves.id} and data ->> ${moves.f.note} is not null`;
  return { answers, written: written.map((r) => r.data[moves.f.note]), left: Number(rows[0].data[goods.f.left]) };
}

for (const [lang, stock, rooms, wrong] of [
  ['en', 'Goods in stock', 'Book a room', (s: string) => RUSSIAN.test(s)],
  ['ru', 'Товары на складе', 'Забронировать переговорную', (s: string) => /[a-z]{3}/i.test(s.replace(/\{\{[^{}]*\}\}/g, ''))],
] as const) test(`«Склад» и «Переговорки» в компании на языке ${lang}: ни одного слова на чужом`, async (x) => {
  await speakTo(lang);
  // Ставит человек, который сам читает по-другому: названия всё равно на языке компании.
  const other = lang === 'en' ? 'ru' : 'en';
  const seen = await t.app.inject({ method: 'POST', url: '/api/modules', headers: { cookie: t.admin.cookie, 'x-crm': '1', 'x-lang': other }, payload: { file: await example('stock'), consent: true } });
  assert.equal(seen.statusCode, 200, seen.body);
  await put(t, await example('rooms'));
  x.after(async () => {
    for (const code of ['example.stock', 'example.rooms']) await ok(t.admin.del(`/modules/${code}`, { bases: (await ok(t.admin.get(`/modules/${code}/removal`))).stays.map((b: any) => b.path) }));
    // Вид процессов человек убрал в архив: следующая установка вернёт его уже на нынешнем языке.
    const [kind] = await t.sql<{ id: string }[]>`select object_id as id from config_keys where scope = 'kinds' and key = 'office'`;
    await ok(t.admin.patch(`/kinds/${kind.id}`, { archived: true }));
  });
  const all = await made('example.stock', 'example.rooms');
  assert.ok(Object.keys(all).length >= 10, Object.keys(all).join());
  const words = texts(all);
  assert.ok(words.includes(stock) && words.includes(rooms), words.join());
  assert.deepEqual(words.filter(wrong), []);
  assert.deepEqual(strange((await ok(t.admin.get('/modules/example.stock'))).objects.map((o: any) => o.name), wrong), []);
  assert.deepEqual((await t.sql<{ name: string }[]>`select u.name from users u join plugins p on p.user_id = u.id where p.state = 'on' union all select r.name from roles r join plugins p on p.role_id = r.id where p.state = 'on'`).map((u) => u.name.replace(/^Модуль /, '')).filter(lang === 'en' ? wrong : (s) => /[a-z]/i.test(s)), []);
  // В компании уже есть база с таким же ключом (во второй раз это прошлая, из архива): модуль получает свою, и форма процесса смотрит на неё.
  const [book, bookings] = [await nameOf('example.rooms', 'processes', 'book'), await nameOf('example.rooms', 'bases', 'bookings')];
  assert.equal(bookings, lang === 'en' ? 'bookings' : 'bookings_2');
  assert.equal((all[`processes.${book}`] as any).def.form.find((f: any) => f.id === 'start').slot.same, `bases.${bookings}.start`);
  // Подстановки в тексте процесса целы.
  assert.ok(words.some((w) => w.includes('{{data.topic}}') && w.includes('{{data.start}}')), words.join());

  const { answers, written, left } = await trade();
  assert.equal(left, 5);
  assert.deepEqual(strange(answers, (s) => !['in', 'out', 'number', 'numbers', 'text', 'list', 'form', 'table', 'date', 'kind', 'count', 'note', 'good', 'bad', 'add', 'at'].includes(s) && !/^\d{4}-/.test(s) && wrong(s)), []);
  assert.equal(written.length, 2);
  assert.deepEqual(written.filter(wrong), []);
});

/** Модуль с базой, списком и процессом: next меняет в нём по одному слову в каждом. */
const shop = (version: string, next = false) => file({
  id: 'test.shop', version, rights: [right('bases', 'write', 'own')], name: { ru: 'Лавка', en: 'Shop' }, settings: [{ id: 'hello', name: 'Приветствие', kind: 'text', default: { ru: 'Здравствуйте', en: 'Hello' } }],
  config: {
    kinds: { shop: { name: { ru: 'Лавка', en: 'Shop' } } },
    bases: {
      wares: {
        name: { ru: 'Товары', en: 'Goods' }, title: 'name',
        fields: {
          name: { name: { ru: 'Название', en: 'Name' }, type: 'text', required: true }, price: { name: { ru: 'Цена', en: 'Price' }, type: 'number' },
          state: { name: { ru: 'Состояние', en: 'State' }, type: 'list', options: [{ id: 'new', label: { ru: 'Новый', en: 'New' } }, ...(next ? [{ id: 'old', label: { ru: 'Старый', en: 'Old' } }] : [])] },
          ...(next ? { weight: { name: { ru: 'Вес', en: 'Weight' }, type: 'number' } } : {}),
        },
      },
      ...(next ? { shelves: { name: { ru: 'Полки', en: 'Shelves' }, title: 'name', fields: { name: { name: { ru: 'Название', en: 'Name' }, type: 'text' } } } } : {}),
    },
    processes: { sell: { name: { ru: 'Продажа', en: 'Sale' }, kind: 'kinds.shop', published: true, def: { start: { kind: 'button' }, form: [{ id: 'n', name: { ru: 'Сколько', en: 'How many' }, type: 'number' }], title: { ru: 'Продажа {{data.n}}', en: 'Sale {{data.n}}' }, teams: null, steps: [
      { id: 'say', kind: 'notify', who: { kind: 'starter' }, text: { ru: 'Продано: {{data.n}}', en: 'Sold: {{data.n}}' } }, ...(next ? [{ id: 'more', kind: 'notify', who: { kind: 'starter' }, text: { ru: 'Спасибо', en: 'Thanks' } }] : []),
    ] } } },
  },
});
const names = async () => {
  const all = await made('test.shop') as Record<string, any>;
  const wares = all['bases.wares'];
  return { base: wares.name, fields: Object.values(wares.fields).map((f: any) => f.name), options: wares.fields.state.options.map((o: any) => o.label), shelves: all['bases.shelves']?.name, process: all['processes.sell'].name, steps: all['processes.sell'].def.steps.map((s: any) => s.text) };
};

test('компания сменила язык: обновление не переименовывает её таблицы и не выдаёт их за правки людей', async () => {
  await speakTo('ru');
  await put(t, shop('1.0.0'));
  const before = await names();
  assert.deepEqual(before, { base: 'Товары', fields: ['Название', 'Цена', 'Состояние'], options: ['Новый'], shelves: undefined, process: 'Продажа', steps: ['Продано: {{data.n}}'] });
  assert.equal((await ok(t.admin.get('/modules/test.shop'))).settings[0].value, 'Здравствуйте');
  const people = () => t.sql`select u.name, r.name as role from plugins p join users u on u.id = p.user_id join roles r on r.id = p.role_id where p.code = 'test.shop'`.then((x) => ({ ...x[0] }));
  const who = await people();

  await speakTo('en');
  // Автор ничего не менял: меняться нечему и здесь.
  const same = await ok(t.admin.post('/modules/preview', { file: shop('1.0.1') }));
  assert.deepEqual([same.changes, same.kept, same.problems], [[], [], []]);
  // Обновили на новую версию: добавленное к прежнему на прежнем языке, новая таблица на нынешнем.
  const p = await put(t, shop('1.1.0', true));
  assert.deepEqual(p.kept, []);
  assert.deepEqual(await names(), { base: 'Товары', fields: ['Название', 'Цена', 'Состояние', 'Вес'], options: ['Новый', 'Старый'], shelves: 'Shelves', process: 'Продажа', steps: ['Продано: {{data.n}}', 'Спасибо'] });
  assert.deepEqual(await people(), who, 'роль и сотрудник модуля тоже');
  // И назад, на прошлую версию.
  const back = await ok(t.admin.post('/modules/test.shop/revert', { version: '1.0.0', dry: true }));
  assert.deepEqual(back.preview.kept, []);
});

test('человек переименовал: правка остаётся, а остальное обновляется', async () => {
  await speakTo('en');
  const { id, f } = await base('test.shop', 'wares');
  await ok(t.admin.patch(`/bases/${id}`, { name: 'Мой товар' }));
  await ok(t.admin.patch(`/fields/${f.price}`, { name: 'Почём' }));
  const next = shop('1.2.0', true) as any;
  next.config.bases.wares.name = { ru: 'Изделия', en: 'Products' };
  next.config.bases.wares.fields.price.name = { ru: 'Стоимость', en: 'Cost' };
  next.config.bases.wares.fields.weight.name = { ru: 'Масса', en: 'Mass' };
  const p = await put(t, next);
  assert.deepEqual(p.kept.map((k: any) => [k.path, k.lines.length]), [['bases.wares', 2]]);
  const now = await names();
  assert.deepEqual([now.base, now.fields], ['Мой товар', ['Название', 'Почём', 'Состояние', 'Масса']]);
  // Правка держится и дальше, когда автор эти слова больше не трогает.
  const last = structuredClone(next);
  last.version = '1.3.0';
  assert.deepEqual((await put(t, last)).changes, []);
  assert.equal((await names()).base, 'Мой товар');
});

test('модуль на одном языке обзавёлся вторым: английская компания получает английские названия, русская остаётся при своих', async () => {
  const one = (version: string, name: unknown, field: unknown) => file({ id: 'test.first', version, config: { bases: { first: { name, title: 'name', fields: { name: { name: field, type: 'text' } } } } } });
  const now = async () => { const x = (await made('test.first') as any)[`bases.${await nameOf('test.first', 'bases', 'first')}`]; return [x.name, x.fields.name.name]; };
  await speakTo('en');
  await put(t, one('1.0.0', 'Первая', 'Имя'));
  assert.deepEqual(await now(), ['Первая', 'Имя']);
  await put(t, one('1.1.0', { ru: 'Первая', en: 'First' }, { ru: 'Имя', en: 'Name' }));
  assert.deepEqual(await now(), ['First', 'Name']);
  // Нужного языка в модуле нет: берётся английский, нет и его: какой есть.
  await speakTo('ru');
  await put(t, { ...one('1.0.0', { en: 'Second' }, { ru: 'Имя' }), id: 'test.second' });
  const key = await nameOf('test.second', 'bases', 'first');
  const second = (await made('test.second') as any)[`bases.${key}`];
  assert.deepEqual([second.name, second.fields.name.name], ['Second', 'Имя']);
});

test('проверка файла называет тексты без перевода, а в примерах их нет', async () => {
  for (const name of ['rooms', 'stock', 'requisites', 'messenger']) assert.deepEqual([...untranslated(await buildModule(new URL(`../../examples/modules/${name}`, import.meta.url).pathname.replace(/^\/(\w:)/, '$1')))], [], name);
  const f = structuredClone(await example('stock')) as any;
  f.config.bases.goods.fields.sku.name = 'Артикул';
  delete f.config.bases.moves.fields.kind.options[1].label.en;
  f.buttons[0].confirm = 'Record one item?';
  assert.deepEqual([...untranslated(f)], [['ru', ['buttons.takeOne.confirm']], ['en', ['bases.goods.fields.sku', 'bases.moves.fields.kind.options.out']]]);
  // Модуль на одном языке это не ошибка.
  assert.deepEqual([...untranslated(file({ config: { bases: { a: { name: 'Одна', title: 'name', fields: { name: { name: 'Имя', type: 'text' } } } } } }))], []);
});
