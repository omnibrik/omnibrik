// То, что раньше проверяли только чтением: согласие «подходит только „Да“» в боте и в шаге «ИИ», отбор поля «к кому» у времени для записи.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import type { FieldDef } from '@crm/shared/fields';
import { addDays } from '@crm/shared/report';
import type { FormField, TaskStep } from '@crm/shared/process';
import { newSlot } from '@crm/shared/slots';
import { config } from '../src/config.ts';
import { makeBase, publish, start } from './bricks-kit.ts';
import { ai, claudeOn, fakeAi, letter, rest, taskOf, type FakeAi } from './connections-kit.ts';
import { workdays } from './shifts-kit.ts';
import { calm, connect, link, ok, telegram, testApp, type Client, type FakeBot, type Phone, type Telegram, type TestApp } from './telegram-kit.ts';

let t: TestApp;
let tg: Telegram;
let bot: FakeBot;
let anna: Client;
let a: Phone;
let m: FakeAi;
const url = config.publicUrl;
const consent: FormField = { id: 'agree', name: 'Согласен с правилами', type: 'bool', required: true, onlyYes: true };
before(async () => {
  config.publicUrl = 'https://crm.example.com';
  tg = await telegram();
  t = await testApp();
  m = await fakeAi();
  bot = tg.bot(7001, 'team_bot');
  await connect(t, bot);
  anna = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Анна' });
  a = await link(t, tg, anna, bot, 101);
});
after(async () => {
  await t.close();
  await tg.close();
  await m.close();
  config.publicUrl = url;
});

test('бот не принимает «Нет» ни кнопкой, ни словом, а «Да» доводит задачу до конца', async () => {
  const step: TaskStep = { id: 'work', kind: 'task', who: { kind: 'user', userId: anna.id }, action: 'подписывает правила', form: [consent, { id: 'news', name: 'Присылать новости', type: 'bool' }], due: null, late: 'remind', watchers: [] };
  const r = await start(t.admin, await publish(t, { steps: [step] }));
  const wait = () => calm(t, tg);
  await wait();
  a.press('Готово');
  await wait();
  assert.match(a.last.text, /Вопрос 1 из 2\. Согласен с правилами/);
  for (const say of [() => a.press('Нет'), () => a.say('нет')]) {
    say();
    await wait();
    assert.match(a.last.text, /подходит только «Да»/);
    assert.match(a.last.text, /Вопрос 1 из 2/, 'вопрос тот же');
  }
  a.press('Да');
  await wait();
  // У обычного вопроса «Нет» это такой же ответ.
  assert.match(a.last.text, /Вопрос 2 из 2\. Присылать новости/);
  a.press('Нет');
  await wait();
  assert.match(a.last.text, /Согласен с правилами: Да\nПрисылать новости: Нет/);
  a.press('Отправить');
  await wait();
  const [x] = await t.sql`select status, data from requests where id = ${r}`;
  assert.deepEqual([x.status, x.data], ['done', { agree: true, news: false }]);
});

test('ИИ ответил «Нет» на согласие: шаг уходит человеку, и человеку тоже нужно «Да»; без проверки заявка останавливается с причиной', async () => {
  await claudeOn(t);
  m.answer = () => ({ values: { field_1: 'нет' }, why: 'Клиент не согласен', sure: true });
  const p = await publish(t, { form: letter, steps: [ai({ id: 'x', fill: [consent] })] });
  const r = await start(t.admin, p, { data: { letter: 'Я против' } });
  const waits = await rest(t, r);
  assert.deepEqual([waits.status, waits.wait, waits.data.agree], ['active', ['task'], undefined]);
  assert.match(waits.steps.x.why, /«Согласен с правилами»: подходит только «Да»/);
  const id = await taskOf(t, r);
  const no = await t.admin.post(`/tasks/${id}/complete`, { data: { agree: false } });
  assert.equal(no.status, 400);
  assert.match(JSON.stringify(no.body), /одходит только «Да»/);
  await ok(t.admin.post(`/tasks/${id}/complete`, { data: { agree: true } }));
  assert.deepEqual([(await rest(t, r)).status, (await rest(t, r)).data.agree], ['done', true]);

  const alone = await start(t.admin, await publish(t, { form: letter, steps: [ai({ id: 'x', fill: [consent], check: 'never', who: null })] }), { data: { letter: 'Я против' } });
  const stopped = await rest(t, alone);
  assert.notEqual(stopped.status, 'done');
  assert.match(stopped.error!, /«Согласен с правилами»: подходит только «Да»/);

  m.answer = () => ({ values: { field_1: 'да' }, why: 'Согласен', sure: true });
  const yes = await rest(t, await start(t.admin, p, { data: { letter: 'Да, согласен' } }));
  assert.deepEqual([yes.status, yes.data.agree], ['done', true]);
});

test('к кому записаться: клиент видит только подходящих под отбор, а чужой id не проходит', async () => {
  const day = addDays(ourToday(), 3);
  const box = await makeBase(t, { Кресло: { type: 'text' }, Открыто: { type: 'bool' }, С: { type: 'date' } });
  const [first, later, shut] = [await box.add({ Кресло: 'Первое', Открыто: true, С: '2026-01-01' }), await box.add({ Кресло: 'Второе', Открыто: true, С: '2099-01-01' }), await box.add({ Кресло: 'Закрытое', Открыто: false, С: '2026-01-01' })];
  const lead = await t.id('roles', 'lead');
  const slot = (by: string) => ({ ...newSlot(), hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '12:00' }], holidays: false, notice: 0, by });
  const book = async (form: FieldDef[]) => {
    const id = await publish(t, { start: { kind: 'link' }, form, steps: [{ id: 'meet', kind: 'task', who: { kind: 'user', userId: t.admin.id }, action: 'встречает клиента', form: [], due: null, late: 'remind', watchers: [] }] });
    const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${id}`;
    return {
      spots: async () => (await t.app.inject({ url: `/api/start/${token}/slots?field=at&from=${day}` })).json().spots.map((s: { name: string }) => s.name) as string[],
      send: async (value: string, data: object = {}) => { const r = await t.app.inject({ method: 'POST', url: `/api/start/${token}`, payload: { data: { at: value, ...data } } }); return [r.statusCode, r.json().error?.fields?.at ?? r.json().error?.message ?? null]; },
    };
  };
  const at = (hour: string) => `${day}T${hour}:00:00.000Z`;
  await workdays(t, 'UTC');

  const where = { match: 'all' as const, items: [{ id: 'c', field: box.f.Открыто, op: 'eq' as const, value: true }, { id: 'd', field: box.f.С, op: 'lte' as const, value: { ref: 'today' } }] };
  const chairs = await book([{ id: 'chair', name: 'Кресло', type: 'link', linkBaseId: box.id, where }, { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: slot('chair') }]);
  assert.deepEqual(await chairs.spots(), ['Первое']);
  for (const id of [shut, later]) assert.equal((await chairs.send(`${at('09')}|${id}`))[0], 400, 'неподходящее кресло не назначить, даже зная его id');
  assert.deepEqual(await chairs.send(`${at('09')}|${first}`), [200, null]);

  await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Борис' });
  const people = await book([{ id: 'who', name: 'Мастер', type: 'user', people: { roles: [lead] } }, { id: 'at', name: 'Когда', type: 'datetime', required: true, slot: slot('who') }] as FieldDef[]);
  assert.deepEqual(await people.spots(), ['Анна']);
  assert.equal((await people.send(`${at('09')}|${t.admin.id}`))[0], 400);
  assert.deepEqual(await people.send(`${at('09')}|${anna.id}`), [200, null]);
});
