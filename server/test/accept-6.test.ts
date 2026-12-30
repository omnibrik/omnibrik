// Приёмка, пункт 6. Процесс меняют, пока есть открытые заявки: старые заканчиваются по старой версии, новые идут по новой.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { approval, card, decide, end, fork, hire, lead, mine, ok, only, publish, republish, request, start, starter, task, testApp, when, work, type Person, type TestApp } from './accept-kit.ts';

let t: TestApp;
let [boss, author, clerk]: Person[] = [];
let p = '';
/** Заявки, которые встали на каждом шаге старой версии до того, как процесс переделали. */
const old = {} as Record<'form' | 'check' | 'small' | 'late', string>;
before(async () => {
  t = await testApp();
  [boss, author, clerk] = [await hire(t, 'Руководитель', ['lead'], 'Команда 1'), await hire(t, 'Автор', ['lead'], 'Команда 1'), await hire(t, 'Исполнитель', ['junior'], 'Команда 1')];
  await lead(t, 'Команда 1', boss);
  p = await publish(t, 'Закупка', await t.id('process_kinds', 'services'), {
    form: [{ id: 'what', name: 'Что купить', type: 'text', required: true }], title: 'Закупка: {{data.what}}',
    steps: [
      task('choose', { kind: 'user', userId: clerk.id }, 'выбирает поставщика', { form: [{ id: 'price', name: 'Цена', type: 'number', required: true }] }),
      approval('agree', { kind: 'lead' }, 'согласует цену', 'choose'),
      fork('big', 'Дорого?', ['Да', when('data.price', 'gt', 1000), [task('extra', starter, 'пишет обоснование')]], ['Нет', null, []]),
      end('done', 'Куплено по старому порядку'),
    ],
  });
  for (const k of ['form', 'check', 'small', 'late'] as const) old[k] = await start(author, p, { what: k });
  await work(t, clerk, old.check, { price: 5000 });
  await work(t, clerk, old.small, { price: 10 });
});
after(() => t.close());

test('процесс переделали целиком: шаг удалили, порог сменили, поле переименовали и добавили новое', async () => {
  const version = await republish(t, p, () => ({
    form: [{ id: 'what', name: 'Что нужно', type: 'text', required: true }, { id: 'why', name: 'Зачем', type: 'text', required: true }],
    steps: [
      task('choose', starter, 'сам выбирает поставщика', { form: [{ id: 'price', name: 'Цена', type: 'number', required: true }, { id: 'site', name: 'Сайт', type: 'text', required: true }] }),
      fork('big', 'Дорого?', ['Да', when('data.price', 'gt', 100_000), [task('extra', { kind: 'lead' }, 'спорит о цене')]], ['Нет', null, []]),
      end('done', 'Куплено по новому порядку'),
    ],
  }));
  assert.equal(version, 2);
  const open = (await ok(author.get('/requests?status=active'))).items;
  assert.equal(open.filter((x: any) => Object.values(old).includes(x.id)).length, 4, 'открытые заявки никуда не делись');
});

test('старая заявка на первом шаге: прежний исполнитель, прежняя форма, прежнее согласование', async () => {
  assert.equal((await mine(author, old.form)).length, 0, 'новый исполнитель шага старую заявку не получил');
  const seen = await card(clerk, (await only(t, clerk, old.form)).id);
  assert.deepEqual(seen.form.map((f: any) => f.name), ['Цена']);
  await work(t, clerk, old.form, { price: 2000 });
  await decide(t, boss, old.form, false, 'Поищите ещё');
  await work(t, clerk, old.form, { price: 1500 });
  await decide(t, boss, old.form, true);
  await work(t, author, old.form);
  const r = await request(author, old.form);
  assert.deepEqual([r.status, r.result, r.process.version], ['done', 'Куплено по старому порядку', 1]);
  assert.deepEqual(r.fields.map((f) => f.name), ['Что купить', 'Цена'], 'названия полей остались из своей версии');
});

test('старая заявка на шаге, которого больше нет, и на старом пороге', async () => {
  await decide(t, boss, old.check, true);
  await work(t, author, old.check);
  await decide(t, boss, old.small, true);
  for (const k of ['check', 'small'] as const) assert.equal((await request(author, old[k])).result, 'Куплено по старому порядку', k);
});

test('новая заявка идёт только по новому порядку', async () => {
  const refused = await author.post(`/processes/${p}/start`, { data: { what: 'Стол' } });
  assert.deepEqual([refused.status, Object.keys(refused.body.error.fields)], [400, ['why']], 'новое поле обязательно');
  const id = await start(author, p, { what: 'Стол', why: 'Сломался' });
  await work(t, author, id, { price: 5000, site: 'example.com' });
  const r = await request(author, id);
  assert.deepEqual([r.status, r.result, r.process.version, (await mine(boss, id)).length], ['done', 'Куплено по новому порядку', 2, 0]);
});

test('вернулись к первой версии: новые снова по ней, а начатая по второй и последняя старая заканчиваются по своим', async () => {
  const second = await start(author, p, { what: 'Лампа', why: 'Темно' });
  const { rev } = await ok(t.admin.get(`/processes/${p}`));
  await ok(t.admin.post(`/processes/${p}/versions/1/restore`, { rev }));
  assert.equal((await request(author, await start(author, p, { what: 'Пока черновик', why: 'Проверка' }))).process.version, 2, 'возврат кладёт версию в черновик, работает прежняя');
  const back = await ok(t.admin.get(`/processes/${p}`));
  await ok(t.admin.post(`/processes/${p}/publish`, { rev: back.rev }));
  await t.settle();
  const third = await start(author, p, { what: 'Стул' });
  await work(t, clerk, third, { price: 1 });
  await decide(t, boss, third, true);
  await work(t, author, second, { price: 1, site: 'example.com' });
  await work(t, clerk, old.late, { price: 1 });
  await decide(t, boss, old.late, true);
  assert.deepEqual(await Promise.all([third, second, old.late].map(async (x) => (await request(author, x)).result)), ['Куплено по старому порядку', 'Куплено по новому порядку', 'Куплено по старому порядку']);
});
