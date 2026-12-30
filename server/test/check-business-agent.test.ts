// Агент собирает незнакомое дело с нуля: всё, на чём он спотыкался, руководство рассказывает заранее, а ошибка объясняет словами.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { z } from 'zod';
import { inputError } from '../src/core/read.ts';
import { startShapes } from '../src/modules/agent/friendly.ts';
import { agent, testApp, type AgentClient, type TestApp } from './agent-kit.ts';

let t: TestApp;
let a: AgentClient;
before(async () => {
  t = await testApp({ empty: true });
  a = await agent(t, t.admin, { full: { ask: [], trust: true, until: null } });
  await a.ok('apply_config', { doc: { parts: {
    roles: { Оператор: {} },
    bases: {
      Покупатели: { icon: 'users', title: 'Имя', fields: { Имя: { type: 'text' }, 'День рождения': { type: 'date' } } },
      Встречи: { icon: 'calendar', title: 'Кто', fields: { Кто: { type: 'text' }, Время: { type: 'datetime', slot: { minutes: 30 } } } },
    },
  } } });
});
after(() => t.close());
const step = { id: 'zvonok', kind: 'task', who: 'Оператор', action: 'звонит' };
const make = (name: string, def: object) => ({ name, kind: 'Работа', new_kind: true, def: { steps: [step], ...def } });

test('руководство называет свойства каждого вида запуска и каждое свойство поля формы', async () => {
  const start = String(await a.ok('get_guide', { topic: 'steps', name: 'start' }));
  for (const kind of startShapes().keys()) assert.match(start, new RegExp(`kind "${kind}"`));
  assert.match(start, /shift\*: \{…\}\. За сколько до даты/);
  assert.match(String(await a.ok('get_guide', { topic: 'steps' })), /name: "start"/);
  const values = String(await a.ok('get_guide', { topic: 'values' }));
  for (const word of ['linkBaseId', 'currencyField', 'requiredWhen', 'slot', 'same']) assert.match(values, new RegExp(`\\n +${word}|\\n${word}`), word);
});

test('связь с базой в форме можно назвать так же, как в настройке', async () => {
  for (const key of ['linkBaseId', 'base', 'baseId']) {
    const made = await a.ok('create_process', make(`Заявка ${key}`, { start: { kind: 'button' }, form: [{ name: 'Покупатель', type: 'link', [key]: 'Покупатели' }, { name: 'Когда', type: 'datetime', slot: { same: 'Встречи.Время' } }] }));
    assert.deepEqual(made.issues, []);
    const { def } = await a.ok('get_process', { process: made.key });
    assert.equal(def.form[0].linkBaseId, 'bases.pokupateli');
    assert.equal(def.form[1].slot.same, 'bases.vstrechi.vremya');
  }
});

test('лишнее свойство запуска, поля и времени записи не пропадает молча', async () => {
  const said = await a.fails('create_process', make('Напоминание', {
    start: { kind: 'date', baseId: 'Покупатели', field: 'День рождения', time: '10:00', shift: { n: 0, unit: 'day', dir: 'before' }, daysBefore: 1 },
    form: [{ name: 'Когда', type: 'datetime', slot: { field: 'Встречи.Время' }, table: 'Встречи' }],
  }), /У запуска date нет свойства «daysBefore»\. Есть: .*shift/);
  assert.match(said, /У поля формы нет свойства «table»\. Есть: .*linkBaseId/);
  assert.match(said, /У поля формы нет свойства «slot\.field»\. Есть: .*same/);
  await a.fails('create_process', make('Напоминание', { start: { kind: 'timer' } }), /Вида запуска «timer» нет\. Есть: .*schedule/);
});

test('ключ не той азбукой: ошибка говорит, как его писать', async () => {
  await a.fails('create_process', make('Проверка', { steps: [{ ...step, id: 'звонок' }] }), /id «звонок» не подходит: латинские буквы, цифры, «_» и «-»/);
  await a.fails('create_process', make('Проверка', { form: [{ id: 'имя клиента', name: 'Имя' }] }), /id «имя клиента» не подходит/);
});

test('создание процесса отвечает предупреждениями, а не только замечаниями', async () => {
  const made = await a.ok('create_process', make('С предупреждениями', {}));
  assert.ok(Array.isArray(made.warnings));
});

test('прогон не принимает ответы мимо values: иначе он молча придумал бы свои', async () => {
  const { key } = await a.ok('create_process', make('Прогон', { form: [{ name: 'Сумма', type: 'number' }], steps: [step] }));
  await a.fails('simulate_process', { process: key, answers: { start: { Сумма: 5000 } } }, /В ответе шага «start» лишнее: Сумма\. Значения полей пишутся внутри values/);
  assert.equal((await a.ok('simulate_process', { process: key, answers: { start: { values: { Сумма: 5000 } } } })).values['Сумма'], '5000');
});

test('условие повышения без процесса заводит готовый «Повышение»: в пустой системе его ещё нет', async () => {
  const { key } = await a.ok('create_process', make('Сделка', { form: [{ name: 'Сумма', type: 'number' }] }));
  await a.ok('publish_process', { process: key, rev: (await a.ok('get_process', { process: key })).rev });
  const doc = { parts: {
    gradeLines: { lineika: { name: 'Операторы' } }, grades: { pervyi: { name: 'Первый', line: 'gradeLines.lineika' }, vtoroi: { name: 'Второй', line: 'gradeLines.lineika' } },
    promotionRules: { vyshe: { name: 'Выше', from: 'grades.pervyi', to: 'grades.vtoroi', active: true, items: [{ metric: 'closed', value: 1, processes: [`processes.${key}`] }] } },
  } };
  const plan = await a.ok('apply_config', { doc, dry_run: true });
  assert.match(JSON.stringify(plan.warnings), /готовый процесс «Повышение»/);
  await a.ok('apply_config', { doc });
  const [p] = await t.sql`select p.published, r.active, k.name as kind from promotion_rules r join processes p on p.id = r.process_id join process_kinds k on k.id = p.kind_id where p.key = 'promotion'`;
  // В чужом виде процесс получил бы права этого вида: повышение запускал бы каждый, кто ведёт сделки.
  assert.deepEqual({ ...p }, { published: 1, active: true, kind: 'Кадры' });
});

test('раздел вместо главной работает и при обычном меню', async () => {
  const doc = { parts: { sections: { smena: { name: 'Моя смена', blocks: [{ id: 't', kind: 'text', text: 'Привет' }] } }, menu: { homes: [{ roleId: 'roles.operator', sectionId: 'sections.smena' }] } } };
  const plan = await a.ok('apply_config', { doc, dry_run: true });
  const lines = plan.changes.find((x: any) => x.path === 'menu').details;
  assert.deepEqual(lines, ['Меняется, чем заменена главная']);
  await a.ok('apply_config', { doc });
  const { config } = (await t.admin.get('/menu')).body;
  assert.equal(config.homes.length, 1);
  assert.ok(JSON.stringify(config.items).includes('"page":"tasks"') && JSON.stringify(config.items).includes(config.homes[0].sectionId), 'обычные пункты и новый раздел на месте');
  assert.deepEqual((await a.ok('apply_config', { doc, dry_run: true })).changes, []);
});

test('непереданный выбор: ошибка перечисляет, из чего выбирать', () => {
  const said = z.object({ op: z.enum(['income', 'expense']), name: z.string() }).safeParse({}, { error: inputError }).error!.issues.map((i) => i.message);
  assert.deepEqual(said, ['Нужно передать одно из: income, expense', 'Нужно передать']);
});
