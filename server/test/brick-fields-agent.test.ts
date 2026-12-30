// Те же правила глазами внешней программы, ИИ-агента и документа настройки: описание понятно, обойти их нельзя, на новую систему они переезжают целиком.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ConfigDoc, Plan } from '@crm/shared/config/doc';
import type { FieldDef } from '@crm/shared/fields';
import { agent } from './agent-kit.ts';
import { everythingAllowed, makeKey } from './api-kit.ts';
import { ok } from './bricks-kit.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
let empty: TestApp;
before(async () => {
  t = await testApp();
  empty = await testApp({ empty: true });
});
after(async () => {
  await t?.close();
  await empty?.close();
});
const fieldsOf = async (x: TestApp, base: string): Promise<FieldDef[]> => (await ok(x.admin.get(`/bases/${(await x.sql`select id from bases where name = ${base} and archived_at is null`)[0].id}`))).fields;

test('агент собирает прокат словами: условие, роли, начальные значения и согласие находят свои места', async () => {
  const a = await agent(t, t.admin, { extras: ['roles', 'publish'] });
  assert.match((await a.call('get_guide', { topic: 'values' })).text, /Что можно выбрать и что стоит сразу/);
  await a.ok('apply_config', { doc: { parts: {
    roles: { Мастер: {} }, teams: { Сервис: {} },
    bases: {
      Велосипеды: { fields: { Модель: { type: 'text' }, Статус: { type: 'list', options: ['Свободен', 'Выдан'], initial: 'Свободен' }, Город: { type: 'text' } } },
      Гости: { fields: { Имя: { type: 'text' }, Город: { type: 'text' } } },
      Прокат: { fields: {
        Гость: { type: 'link', base: 'Гости' },
        Велосипед: { type: 'link', base: 'Велосипеды', where: [{ field: 'Статус', op: 'eq', value: 'Свободен' }, { field: 'Город', op: 'eq', value: { ref: 'row.Гость.Город' } }] },
        Мастер: { type: 'user', people: { roles: ['Мастер'], team: 'Сервис' } }, Выдан: { type: 'date', default: 'today' }, Согласен: { type: 'bool', required: true, onlyYes: true },
      } },
    },
  } } });
  const rent = await fieldsOf(t, 'Прокат');
  const [bike, guest, master, day, yes] = ['Велосипед', 'Гость', 'Мастер', 'Выдан', 'Согласен'].map((n) => rent.find((f) => f.name === n)!);
  const [status, city] = ['Статус', 'Город'].map((n) => [n, 0] as const);
  const bikes = await fieldsOf(t, 'Велосипеды');
  const free = bikes.find((f) => f.name === status[0])!;
  const there = (await fieldsOf(t, 'Гости')).find((f) => f.name === city[0])!;
  assert.deepEqual(bike.where!.items.map((c: any) => [c.field, c.value]), [[free.id, free.options![0].id], [bikes.find((f) => f.name === 'Город')!.id, { ref: `row.${guest.id}.${there.id}` }]]);
  assert.deepEqual([free.initial, day.initial, yes.onlyYes], [{ value: free.options![0].id }, { ref: 'today' }, true]);
  assert.deepEqual(master.people, { roles: [await t.id('roles', 'Мастер')], team: await t.id('teams', 'Сервис') });
  // Опечатку агент видит вместе с похожими названиями и чинит сам.
  await a.fails('apply_config', { doc: { parts: { bases: { Прокат: { fields: { Велосипед: { type: 'link', base: 'Велосипеды', where: [{ field: 'Статусы', op: 'eq', value: 'Свободен' }] } } } } } } }, /Поля «Статусы» в базе .* нет\. Похожие: .*Статус/);

  await a.ok('create_process', { name: 'Выдача велосипеда', kind: 'Сервисы и задачи', def: { start: 'button', form: [
    { name: 'Гость', type: 'link', base: 'Гости', required: true },
    { name: 'Велосипед', type: 'link', base: 'Велосипеды', required: true, where: [{ field: 'Статус', value: 'Свободен' }, { field: 'Город', value: { ref: 'data.Гость.Город' } }] },
    { name: 'Мастер', type: 'user', people: 'Мастер' }, { name: 'Согласен с условиями', type: 'bool', required: true, onlyYes: true },
  ], steps: [{ id: 'vydat', kind: 'record', op: 'update', baseId: 'Велосипеды', target: 'ref:data.Велосипед', set: { Статус: 'Выдан' } }] } });
  const [{ draft }] = await t.sql<{ draft: any }[]>`select draft from processes where name = 'Выдача велосипеда'`;
  assert.deepEqual(draft.form[1].where.items.map((c: any) => [c.field, c.value]), [[free.id, free.options![0].id], [bikes.find((f) => f.name === 'Город')!.id, { ref: `data.${draft.form[0].id}.${there.id}` }]]);
  assert.deepEqual(draft.form[2].people, { roles: [await t.id('roles', 'Мастер')] });
  const said = await a.call('simulate_process', { process: 'Выдача велосипеда', answers: { start: { values: { 'Согласен с условиями': false } } } });
  assert.match(said.text, /Подходит только «Да»/);
});

test('API описывает правила, показывает подходящие строки и отказывает с понятной причиной', async () => {
  const key = await makeKey(t, t.admin, everythingAllowed);
  const about = await key.ok('bases.get', { base: 'Прокат' });
  const f = (name: string) => about.fields.find((x: any) => x.name === name);
  assert.match(f('Велосипед').choice, /Подходят не все строки/);
  assert.equal(f('Мастер').choice, 'Роли Мастер из команды «Сервис»');
  assert.deepEqual([f('Согласен').onlyYes, f('Выдан').initial], [true, 'Сегодня']);
  await key.ok('rows.create', { base: 'Гости', items: [{ fields: { Имя: 'Анна', Город: 'Париж' } }] });
  const made = await key.ok('rows.create', { base: 'Велосипеды', items: [{ fields: { Модель: 'Парижский', Город: 'Париж' } }, { fields: { Модель: 'Лондонский', Город: 'Лондон' } }] });
  assert.equal(made.items[0].fields.Статус, 'Свободен', 'начальное значение поставила система');
  assert.match((await key.ok('rows.choices', { base: 'Прокат', field: 'Велосипед' })).why, /Сначала заполните «Гость»/);
  assert.deepEqual((await key.ok('rows.choices', { base: 'Прокат', field: 'Велосипед', fields: { Гость: 'Анна' } })).items.map((x: any) => x.name), ['Парижский']);
  const create = (fields: object) => key.call('rows.create', { base: 'Прокат', items: [{ fields: { Гость: 'Анна', Согласен: true, ...fields } }] });
  const wrong = await create({ Велосипед: 'Лондонский' });
  assert.deepEqual([wrong.status, wrong.body.error.fields], [400, { Велосипед: 'Эта строка не подходит. Выберите другую из списка' }]);
  assert.match(JSON.stringify((await create({ Велосипед: 'Парижский', Согласен: false })).body.error.fields), /Подходит только «Да»/);

  const [{ id, rev }] = await t.sql<{ id: string; rev: number }[]>`select id, draft_rev as rev from processes where name = 'Выдача велосипеда'`;
  await ok(t.admin.post(`/processes/${id}/publish`, { rev }));
  assert.match((await key.ok('processes.get', { process: 'Выдача велосипеда' })).form[1].choice, /Подходят не все строки/);
  assert.deepEqual((await key.ok('processes.choices', { process: 'Выдача велосипеда', field: 'Велосипед', fields: { Гость: 'Анна' } })).items.map((x: any) => x.name), ['Парижский']);
  const start = () => key.call('requests.start', { process: 'Выдача велосипеда', fields: { Гость: 'Анна', Велосипед: 'Парижский', 'Согласен с условиями': true } });
  const replies = [await start(), await start()];
  assert.deepEqual(replies.map((r) => r.status), [200, 400]);
  assert.deepEqual([replies[1].body.error.code, replies[1].body.error.fields.Велосипед], ['taken', 'Эту строку только что заняли. Выберите другую']);
});

test('документ настройки переносит все пять кирпичей на пустую систему без потерь', async () => {
  const doc: ConfigDoc = await ok(t.admin.post('/config/export', {}));
  const mine = Object.values(doc.parts.bases as Record<string, any>).find((b) => b.name === 'Прокат');
  assert.ok(mine.fields && JSON.stringify(mine).includes('row.'), JSON.stringify(mine));
  const plan = await ok<Plan>(empty.admin.post('/config/plan', { doc, publish: true }));
  assert.deepEqual([plan.problems, plan.warnings.filter((w) => w.kind === 'loss')], [[], []]);
  await ok(empty.admin.post('/config/apply', { doc, publish: true, stamp: plan.stamp }));
  const again: ConfigDoc = await ok(empty.admin.post('/config/export', {}));
  assert.deepEqual([again.parts.bases, again.parts.processes], [doc.parts.bases, doc.parts.processes]);
  const bike = (await fieldsOf(empty, 'Прокат')).find((f) => f.name === 'Велосипед')!;
  assert.equal(bike.where!.items.length, 2);
});
