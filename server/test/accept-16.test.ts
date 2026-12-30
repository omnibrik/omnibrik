// Приёмка, пункт 16. Застрявшая заявка видна в «Присмотре» с причиной, ответственный получил одно предупреждение.
// Начатая форма открывается с того же места на другом устройстве.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { checkCases } from '../src/modules/watch/check.ts';
import { tellCases } from '../src/modules/watch/tell.ts';
import { device, end, hire, lead, ok, only, publish, request, start, starter, task, testApp, work, type Client, type Person, type TestApp } from './accept-kit.ts';

let t: TestApp;
let [owner, boss, worker, other]: Person[] = [];
let p = '';
before(async () => {
  t = await testApp();
  [owner, boss, worker, other] = [await hire(t, 'Ответственный', ['tester'], 'Команда 3'), await hire(t, 'Тимлид', ['lead'], 'Команда 1'), await hire(t, 'Исполнитель', ['junior'], 'Команда 1'), await hire(t, 'Чужой', ['junior'], 'Команда 2')];
  await lead(t, 'Команда 1', boss);
  p = await publish(t, 'Подключение клиента', await t.id('process_kinds', 'sales'), {
    form: [{ id: 'who', name: 'Клиент', type: 'text' }], title: 'Подключение: {{data.who}}',
    steps: [
      task('fill', { kind: 'user', userId: worker.id }, 'заполняет анкету клиента', { form: [{ id: 'name', name: 'Название', type: 'text', required: true }, { id: 'sum', name: 'Сумма', type: 'money', required: true }, { id: 'note', name: 'Заметка', type: 'long' }] }),
      task('check', starter, 'проверяет анкету'), end('e', 'Подключён'),
    ],
  });
  await ok(t.admin.patch(`/processes/${p}`, { ownerIds: [owner.id] }));
});
after(() => t.close());

const told = async (who: Client, id: string) => (await ok(who.get('/notifications'))).filter((n: any) => n.link?.includes(id));
/** То, что сервер делает сам по времени. */
const look = async () => { await checkCases(t.sql); await tellCases(t.sql); };
const stuck = async (who: Client) => (await ok(who.get(`/watch/requests?process=${p}`))).items;

test('заявка стоит: в «Присмотре» видно где, почему и у кого, предупреждение одно', async () => {
  const id = await start(boss, p, { who: 'Ромашка' });
  await look();
  assert.deepEqual(await stuck(owner), [], 'только что пришедшая заявка не застряла');
  // Ждать десять дней проверка не может, поэтому назад сдвинуто время прихода на шаг.
  await t.sql`update request_stays set came_at = came_at - interval '10 days', from_at = from_at - interval '10 days' where request_id = ${id} and left_at is null`;
  const before = await told(owner, id);
  for (let i = 0; i < 4; i++) await look();
  await Promise.all([look(), look()]);
  const [x, ...more] = await stuck(owner);
  assert.deepEqual([more.length, x.requestId, x.why, x.step], [0, id, 'slow', 'Заполняет анкету клиента']);
  assert.match(x.text, /\d/, 'причина словами: сколько стоит');
  assert.equal(x.tasks[0].userId, worker.id, 'видно, у кого');
  assert.equal((await told(owner, id)).length - before.length, 1, 'после шести проверок одно сообщение');
  assert.match((await told(owner, id))[0].text, /Заполняет анкету клиента/);
  assert.equal((await told(other, id)).length, 0);
  assert.deepEqual((await ok(other.get('/watch/requests'))).items ?? [], [], 'постороннему ничего не видно');

  // Сдвинулась: из «Присмотра» ушла сама.
  await work(t, worker, id, { name: 'Ромашка', sum: '10' });
  await look();
  assert.deepEqual((await stuck(owner)).filter((i: any) => i.stepId === 'fill'), []);
});

test('ошибка шага видна сразу и с настоящей причиной', async () => {
  const bad = await publish(t, 'Деление', await t.id('process_kinds', 'sales'), { form: [{ id: 'n', name: 'Число', type: 'number' }], steps: [{ id: 'c', kind: 'calc', field: { id: 'x', name: 'Итог', type: 'number' }, expr: '100 / {data.n}' }, end('e', 'Готово')] });
  await ok(t.admin.patch(`/processes/${bad}`, { ownerIds: [owner.id] }));
  const id = await start(boss, bad, { n: 0 });
  for (let i = 0; i < 3; i++) await look();
  const { items } = await ok(owner.get(`/watch/requests?process=${bad}`));
  assert.deepEqual([items.length, items[0].why], [1, 'error']);
  assert.match(JSON.stringify(items[0]), /Деление на ноль/);
  assert.equal((await told(owner, id)).length, 1, JSON.stringify(await told(owner, id)));
});

test('форму начали на компьютере, продолжили с телефона с того же места', async () => {
  const id = await start(boss, p, { who: 'Василёк' });
  const { id: taskId } = await only(t, worker, id);
  await ok(worker.put('/drafts', { taskId, data: { name: 'Василёк и партнёры', sum: '1500,' }, comment: 'Осталась сумма', last: 'sum' }));

  const phone = await device(t, worker);
  const [card] = (await ok(phone.get('/drafts'))).filter((d: any) => d.taskId === taskId);
  assert.deepEqual([card.kind, card.filled, card.total, card.last], ['task', 2, 3, 'Сумма'], '«Продолжить» называет поле, на котором остановились');
  const { draft } = await ok(phone.get(`/drafts/one?taskId=${taskId}`));
  assert.deepEqual([draft.data, draft.comment, draft.last], [{ name: 'Василёк и партнёры', sum: '1500,' }, 'Осталась сумма', 'sum'], 'набранное как есть, даже незаконченная сумма');

  await ok(phone.put('/drafts', { taskId, data: { ...draft.data, sum: '1500,50' }, comment: '', last: 'note' }));
  assert.equal((await ok(worker.get(`/drafts/one?taskId=${taskId}`))).draft.data.sum, '1500,50', 'и обратно на компьютер');
  await ok(phone.post(`/tasks/${taskId}/complete`, { data: { name: 'Василёк и партнёры', sum: '1500,50' } }));
  assert.ok(!(await ok(worker.get('/drafts'))).some((d: any) => d.taskId === taskId), 'отправили, и черновика больше нет нигде');
  assert.equal((await request(boss, id)).data.name, 'Василёк и партнёры');
  const foreign = await start(boss, p, { who: 'Другая' });
  const next = await only(t, worker, foreign);
  assert.equal((await other.get(`/drafts/one?taskId=${next.id}`)).status, 404, 'чужой черновик не открыть');
});
