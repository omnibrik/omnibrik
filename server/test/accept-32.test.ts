// Приёмка, пункт 32. Модуль пишут так, как сказано в docs/ru/modules.md: new, свой код, check, pack, установка файла. Каждое средство из раздела «Код» работает.
// Чего чужой модуль не может: plugins.test.ts и plugins-rules.test.ts. Здесь проверяется, что удаление не трогает данные и процесс, который собрали люди.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { root } from '../src/config.ts';
import { create, pack } from '../src/modules/plugins/cli.ts';
import { publish } from './bricks-kit.ts';
import { done, fails, json, ok, put, runs, serve, testApp, work, type Stub, type TestApp } from './plugins-kit.ts';

let t: TestApp;
let post: Stub;
const KEY = 'delivery-new-32';
const home = mkdtempSync(join(tmpdir(), 'crm-accept-'));
before(async () => {
  t = await testApp();
  post = await serve((req, res) => {
    if (req.headers.authorization !== `Bearer ${KEY}`) return json(res, 401, {});
    const { city, weight } = JSON.parse(req.body || '{}');
    return city === 'Nowhere' ? json(res, 404, {}) : json(res, 200, { price: 100 + weight * 10 });
  });
});
after(async () => {
  await done(t);
  await post.close();
  rmSync(home, { recursive: true, force: true });
});

test('заготовка из инструкции это тот же код, что напечатан в ней, и она ставится и работает сразу', async () => {
  for (const lang of ['ru', 'en']) {
    const guide = readFileSync(resolve(root, `docs/${lang}/modules.md`), 'utf8');
    for (const command of ['new', 'check', 'dev', 'pack']) assert.ok(guide.includes(`npm run module ${command}`), `${lang}: ${command}`);
  }
  const dir = join(home, 'hello');
  await create(dir, 'my.hello');
  const plain = (text: string) => text.replaceAll('\r\n', '\n').replaceAll('"Готово"', "'Готово'");
  const shown = /```ts\n([\s\S]+?)```/.exec(plain(readFileSync(resolve(root, 'docs/ru/modules.md'), 'utf8')))![1];
  assert.ok(plain(readFileSync(join(dir, 'src/main.ts'), 'utf8')).includes(shown.trim()), 'код в инструкции и в заготовке один');
  await put(t, JSON.parse(readFileSync(await pack(dir), 'utf8')));
  const [base] = await t.sql<{ id: string }[]>`select id from bases where name = 'Заметки модуля'`;
  const { fields, titleField } = await ok(t.admin.get(`/bases/${base.id}`));
  const row = (await ok(t.admin.post(`/bases/${base.id}/rows`, { data: { [titleField]: 'Позвонить' } }))).row.id;
  assert.equal((await ok(t.admin.post('/modules/my.hello/buttons/done', { subject: { kind: 'row', id: row } }))).message, 'Готово');
  assert.equal((await ok(t.admin.get(`/rows/${row}`))).row.data[fields.find((f: { name: string }) => f.name === 'Сделано').id], true);
});

test('свой модуль: шаг процесса спрашивает чужой сервис, событие и отложенная работа считают, ошибка видна словами, удаление оставляет данные', async () => {
  const dir = join(home, 'delivery');
  await create(dir, 'my.delivery');
  const about = JSON.parse(readFileSync(join(dir, 'module.json'), 'utf8'));
  Object.assign(about, {
    name: { ru: 'Доставка', en: 'Delivery' },
    rights: [{ scope: 'bases', level: 'write', of: 'own', why: { ru: 'Записывать расчёты в свою базу', en: 'Keep quotes in its own base' } }],
    hosts: [{ host: post.host, why: { ru: 'Служба доставки: город и вес', en: 'Delivery service: city and weight' } }],
    settings: [{ id: 'extra', name: { ru: 'Наценка', en: 'Extra' }, kind: 'number', default: 5 }, { id: 'key', name: { ru: 'Ключ службы', en: 'Service key' }, kind: 'secret', required: true, host: post.host }],
    config: { bases: { quotes: { name: 'Расчёты доставки', icon: 'package', title: 'city', fields: { city: { name: 'Город', type: 'text', required: true }, price: { name: 'Цена', type: 'number' } } } } },
    buttons: [], events: [{ on: 'row.created', run: { fn: 'counted' }, bases: ['bases.quotes'] }],
    steps: [{ id: 'price', name: { ru: 'Цена доставки', en: 'Delivery price' }, inputs: [{ id: 'city', name: 'Город', type: 'text', required: true }, { id: 'weight', name: 'Вес', type: 'number', required: true }], outputs: [{ id: 'price', name: 'Цена', type: 'number', required: true }], run: { fn: 'price' } }],
  });
  writeFileSync(join(dir, 'module.json'), JSON.stringify(about, null, 2));
  writeFileSync(join(dir, 'src/main.ts'), `const { quotes } = crm.bases;

export async function price({ city, weight }: { city: string; weight: number }) {
  const r = await crm.fetch('${post.url}/quote', { method: 'POST', headers: { authorization: \`Bearer \${crm.secrets.use('key')}\` }, body: JSON.stringify({ city, weight }) });
  if (r.status === 404) throw new Error('Такого города у службы нет');
  if (!r.ok) throw new Error('Служба доставки не приняла ключ');
  const price = (r.json() as { price: number }).price + Number(crm.settings.extra);
  await crm.call('rows.create', { base: quotes.id, items: [{ fields: { [quotes.fields.city]: city, [quotes.fields.price]: price } }] });
  return { price };
}

export async function counted({ id }: EventInput) {
  await crm.later('add', { id });
}
/** Событие может прийти дважды, поэтому считаются сами строки, а не их число. */
export async function add({ id }: { id: string }) {
  const seen = (await crm.store.get<string[]>('seen')) ?? [];
  if (!seen.includes(id)) await crm.store.set('seen', [...seen, id]);
}
`);
  const built = JSON.parse(readFileSync(await pack(dir), 'utf8'));
  const p = await ok(t.admin.post('/modules/preview', { file: built }));
  // Администратор до установки видит всё, на что соглашается.
  assert.deepEqual([p.rights.length, p.hosts.map((h: { host: string }) => h.host), p.problems], [1, [post.host], []]);
  await fails(t.admin.post('/modules', { file: built, stamp: p.stamp, consent: false }), 409);
  await put(t, built);
  await ok(t.admin.put('/modules/my.delivery/settings', { secrets: { key: 'delivery-old-31' } }));

  // Процесс с этим шагом человек собирает в обычном конструкторе.
  const process = await publish(t, {
    title: 'Доставка', form: [{ id: 'city', name: 'Куда', type: 'text', required: true }, { id: 'weight', name: 'Вес', type: 'number', required: true }],
    steps: [{ id: 'cost', kind: 'action', action: 'my.delivery:price', title: 'считает доставку', inputs: { city: { ref: 'data.city' }, weight: { ref: 'data.weight' } } }, { id: 'say', kind: 'notify', who: { kind: 'starter' }, text: 'Доставка стоит {{step.cost.price}}' }] as never,
  });
  const start = async (city: string) => { const { requestId } = await ok(t.admin.post(`/processes/${process}/start`, { data: { city, weight: 3 } })); await work(t); return ok(t.admin.get(`/requests/${requestId}`)); };
  const closed = await start('Riga');
  assert.match(closed.error, /Служба доставки не приняла ключ/, 'ключ из настроек уходит, но не тот');
  await ok(t.admin.put('/modules/my.delivery/settings', { secrets: { key: KEY } }));
  await ok(t.admin.post(`/requests/${closed.id}/retry`));
  await work(t);
  assert.equal((await ok(t.admin.get(`/requests/${closed.id}`))).status, 'done', 'после «Повторить» заявка идёт дальше');
  assert.equal((await start('Riga')).status, 'done');
  assert.match((await start('Nowhere')).error, /Такого города у службы нет/);
  assert.match(JSON.stringify(await ok(t.admin.get('/notifications'))), /Доставка стоит 135/, '100 + 3 × 10 + наценка 5');
  // Строку добавил человек: событие, потом отложенная работа. О своих строках модуль событий не получает, иначе он ходил бы по кругу.
  const [quotes] = await t.sql<{ id: string }[]>`select id from bases where name = 'Расчёты доставки'`;
  const { titleField } = await ok(t.admin.get(`/bases/${quotes.id}`));
  const { id: byHand } = (await ok(t.admin.post(`/bases/${quotes.id}/rows`, { data: { [titleField]: 'Oslo' } }))).row;
  await work(t);
  assert.deepEqual((await runs(t, 'my.delivery')).map((r) => r.kind).sort(), ['event', 'later', 'step', 'step', 'step', 'step'], 'каждый запуск виден в журнале модуля');
  const [{ value }] = await t.sql<{ value: string[] }[]>`select s.value from plugin_store s join plugins p on p.id = s.plugin_id where p.code = 'my.delivery' and s.key = 'seen'`;
  assert.deepEqual(value, [byHand]);
  for (const url of ['/modules/my.delivery', '/modules/my.delivery/runs']) assert.ok(!JSON.stringify((await t.admin.get(url)).body).includes(KEY), 'ключа нет ни в карточке, ни в журнале');

  // Удаление: строки и процесс людей на месте, о шаге модуля сказано словами.
  await ok(t.admin.del('/modules/my.delivery', { bases: [] }));
  assert.equal((await ok(t.admin.post(`/bases/${quotes.id}/query`, {}))).rows.length, 3);
  assert.equal((await ok(t.admin.get(`/processes/${process}`))).def.steps.length, 2);
  const gone = await start('Riga');
  assert.equal(gone.status, 'error');
  assert.match(gone.error, /модул/i);
  assert.equal(post.seen.length, 4, 'после удаления к сервису никто не ходил');
});
