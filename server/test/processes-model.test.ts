// Логика конструктора и пробного запуска: файлы интерфейса без браузера.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FieldDef, Filter } from '@crm/shared/fields';
import { findRate, setCurrencies, type RateBook } from '@crm/shared/money';
import { emptyDef, type ProcessDef, type Step, type StepKind } from '@crm/shared/process';
import { checkDef, type PublishWorld } from '@crm/shared/publish';
import { bestKind, findKinds, KIND_GROUPS } from '@crm/shared/steps';
import { allSteps, insertStep, locate, moveStep, removeStep } from '@crm/shared/tree';
import { processValues } from '@crm/shared/values';
import { cannotSee } from '../../web/src/pages/processes/model/access.ts';
import { cloneStep, extractBlock, makeStep, matchInputs, patchField } from '../../web/src/pages/processes/model/edit.ts';
import { advance, decide, isAuto, startRun, type RunWorld } from '../../web/src/pages/processes/model/run.ts';

const BASE: FieldDef[] = [
  { id: 'b_status', name: 'Статус', type: 'list', options: [{ id: 'ok', label: 'Готов' }] },
  { id: 'b_price', name: 'Цена', type: 'money', currencyField: 'b_cur' },
  { id: 'b_cur', name: 'Валюта', type: 'currency' },
];
const world: PublishWorld = {
  access: { userId: 'u', teamId: null, roles: [{ roleId: 'r', admin: true, caps: [], bases: {}, kinds: {}, processes: {}, sections: {}, reports: {} }] },
  base: (id) => (id === 'base' ? BASE : undefined), role: () => true, user: () => true, team: () => true, process: () => true, category: () => true, account: () => true, secret: () => true, action: () => undefined,
  form: () => [], mayStart: () => true, processName: () => '', baseName: () => 'База', actionCap: () => undefined, accountCurrency: () => 'USD',
};
const is = (field: string, op: string, value?: unknown): Filter => ({ match: 'all', items: [{ id: 'c', field, op, value } as never] });
const check = (def: ProcessDef) => checkDef(def, world).issues.map((i) => i.text);

const request: Step = { id: 'request', kind: 'task', who: { kind: 'starter' }, action: 'заполняет заявку', due: null, late: 'remind', watchers: [], form: [{ id: 'sum', name: 'Сумма', type: 'number' }] };
const approve: Step = { id: 'approve', kind: 'approval', who: { kind: 'lead' }, action: 'подтверждает', form: [], mode: 'one', due: null, reject: 'request', watchers: [] };
const big: Step = { id: 'big', kind: 'condition', question: 'Много?', branches: [{ id: 'yes', label: 'Да', rule: is('data.sum', 'gt', 100_000), steps: [approve] }, { id: 'no', label: 'Нет', rule: null, steps: [] }] };
const pay: Step = { id: 'pay', kind: 'task', who: { kind: 'lead' }, action: 'оплачивает', due: null, late: 'remind', watchers: [], form: [] };
const back: Step = { id: 'back', kind: 'condition', question: 'Ещё раз?', branches: [{ id: 'again', label: 'Да', rule: is('data.sum', 'empty'), steps: [{ id: 'goto', kind: 'goto', target: 'request' }] }, { id: 'fine', label: 'Нет', rule: null, steps: [] }] };
const def: ProcessDef = { ...emptyDef(), steps: [request, big, pay, back] };
const ids = (steps: Step[]) => allSteps(steps).map((s) => s.id);
const running = (d: ProcessDef, env = {}): RunWorld => ({ def: d, values: processValues(d, world), env, show: (_f, v) => String(v) });

test('шаг находится и по чужому названию, а точное название важнее', () => {
  const find = (text: string) => bestKind(findKinds(KIND_GROUPS, text), text)?.kind;
  assert.deepEqual(['если', 'пауза', 'API', 'счёт', 'счет', 'усл', 'письмо', 'зовётся иначе'].map(find), ['condition', 'wait', 'http', 'paper', 'paper', 'condition', 'mail', undefined]);
  assert.equal(findKinds(KIND_GROUPS, '  ').length, KIND_GROUPS.length, 'пока ничего не набрано, видны все');
});

test('перенос шага: вниз, в ветку и запрет переноса в самого себя', () => {
  assert.deepEqual(check(def), []);
  const down = moveStep(def.steps, 'request', { branch: null, index: 3 });
  assert.deepEqual(down.map((s) => s.id), ['big', 'pay', 'request', 'back']);
  const inside = moveStep(def.steps, 'pay', { branch: 'no', index: 0 });
  assert.equal(locate(inside, 'pay')!.branch, 'no');
  assert.equal(ids(inside).length, ids(def.steps).length);
  assert.equal(moveStep(def.steps, 'big', { branch: 'yes', index: 0 }), def.steps);
});

test('копия получает новые id, а ссылки внутри неё ведут на её же шаги', () => {
  const found: Step = { id: 'found', kind: 'record', op: 'find', baseId: 'base', target: 'source', filter: is('b_status', 'eq', 'ok'), set: [] };
  const update: Step = { id: 'update', kind: 'record', op: 'update', baseId: 'base', target: 'step:found', filter: { match: 'all', items: [] }, set: [{ fieldId: 'b_price', value: { ref: 'step.found.b_price' } }] };
  const source: Step = { id: 'both', kind: 'parallel', join: 'all', branches: [{ id: 'one', label: '1', rule: null, steps: [found, update, { ...approve, id: 'inner', reject: 'request' }] }, { id: 'two', label: '2', rule: null, steps: [{ ...pay, id: 'work' }, { ...approve, id: 'sign', reject: 'work' }] }] };
  const copy = cloneStep(source);
  const all = allSteps([copy]);
  assert.equal(ids([copy]).some((id) => ids([source]).includes(id)), false);
  const by = (n: number) => all[n] as any;
  assert.equal(by(2).target, `step:${by(1).id}`);
  assert.equal(by(2).set[0].value.ref, `step.${by(1).id}.b_price`);
  assert.equal(by(3).reject, 'request', 'возврат наружу остаётся');
  assert.equal(by(5).reject, by(4).id, 'возврат внутри копии ведёт на копию');
});

test('удалённая цель возврата и пустые шаги видны проверке', () => {
  const broken = { ...def, steps: removeStep(def.steps, 'request') };
  assert.equal(check(broken).filter((x) => x.includes('удалён')).length, 2);
  const kinds: StepKind[] = ['task', 'approval', 'issue', 'record', 'money', 'calc', 'convert', 'http', 'condition', 'parallel', 'notify', 'subprocess', 'action', 'goto'];
  for (const kind of kinds) assert.ok(check({ ...def, steps: insertStep(def.steps, makeStep(kind), { branch: null, index: 0 }) }).length > 0, kind);
});

test('число, набранное с пробелами, становится числом, а мусор попадает в замечания', () => {
  const typed = (value: string) => ({ ...def, steps: [request, { ...big, branches: [{ ...(big as any).branches[0], rule: is('data.sum', 'gt', value) }, (big as any).branches[1]] } as Step] });
  const good = checkDef(typed('100 000'), world);
  assert.deepEqual([good.issues, (good.def.steps[1] as any).branches[0].rule.items[0].value], [[], 100_000]);
  assert.match(check(typed('много'))[0], /нужно число/);
});

test('пробный запуск: ветка по данным, отказ возвращает, вторая попытка идёт заново', () => {
  const w = running(def);
  const condition = big as Extract<Step, { kind: 'condition' }>;
  assert.equal(decide(condition, { 'data.sum': 150_000 })!.id, 'yes');
  assert.equal(decide(condition, { 'data.sum': 100_000 })!.id, 'no');
  assert.equal(decide(condition, {}), null, 'без суммы ветку выбирает человек');
  assert.equal(isAuto(w, condition, {}), false);
  let run = advance(startRun(w), w, { values: { 'data.sum': 150_000 } });
  run = advance(run, w);
  assert.equal(run.current, 'approve');
  run = advance(run, w, { reject: true });
  assert.deepEqual([run.current, run.visited.includes('big')], ['request', false]);
  run = advance(advance(run, w, { values: { 'data.sum': 40_000 } }), w);
  assert.deepEqual([run.current, run.visited.includes('approve'), run.log.length], ['pay', false, 5]);
  run = advance(advance(run, w), w);
  assert.equal(run.current, null);
});

test('пробный запуск считает валюты с их точностью по настоящему курсу', () => {
  setCurrencies([{ code: 'USD', name: '', symbol: '', digits: 2 }, { code: 'USDT', name: '', symbol: '', digits: 6 }, { code: 'KZT', name: '', symbol: '', digits: 2 }], 'USD');
  const book: RateBook = { main: 'USD', sets: [{ id: 'm', key: 'main', name: 'Основной' }], rates: { m: { USDT: 1, KZT: 0.002 } }, at: {} };
  const d: ProcessDef = {
    ...emptyDef(),
    form: [{ id: 'from', name: 'Из', type: 'currency' }, { id: 'to', name: 'В', type: 'currency' }, { id: 'amount', name: 'Сумма', type: 'money', currencyField: 'from' }],
    steps: [
      { id: 'conv', kind: 'convert', amount: { ref: 'data.amount' }, from: null, to: { ref: 'data.to' }, rate: { kind: 'set', setId: null }, markup: 10, field: { id: 'total', name: 'Итог', type: 'money', currencyField: 'to' }, rateField: { id: 'rate', name: 'Курс', type: 'number' } },
      { id: 'fee', kind: 'calc', field: { id: 'fee', name: 'Комиссия', type: 'money', currencyField: 'to' }, expr: '{data.total} * 1%' },
    ],
  };
  assert.deepEqual(check(d), []);
  const w = running(d, { rate: (a: string, b: string, s?: string | null) => findRate(book, a, b, s) });
  let run = startRun(w);
  assert.equal(run.current, 'start');
  run = advance(run, w, { values: { 'data.from': 'USDT', 'data.to': 'KZT', 'data.amount': 2_500_000 } }); // 2,5 USDT
  run = advance(advance(run, w), w);
  assert.deepEqual([run.values['data.total'], run.values['data.fee'], run.values['data.rate']], [137_500, 1375, 550]);
  const missing = advance(advance(startRun(w), w, { values: { 'data.from': 'EUR', 'data.to': 'KZT', 'data.amount': 100 } }), w);
  assert.match(missing.log[0].note!, /нет курса EUR к KZT/);
});

test('блок из шага: значения снаружи становятся формой, при вставке заполняются сами', () => {
  const d: ProcessDef = {
    ...emptyDef(), start: { kind: 'row', baseId: 'base', on: 'create', filter: { match: 'all', items: [] } }, form: [{ id: 'who', name: 'Кому', type: 'user' }],
    steps: [
      { ...request },
      { id: 'group', kind: 'condition', question: 'Готов?', branches: [
        { id: 'g1', label: 'Да', rule: is('row.b_status', 'eq', 'ok'), steps: [
          { id: 'inner', kind: 'task', who: { kind: 'ref', ref: 'data.who' }, action: 'смотрит', due: null, late: 'remind', watchers: [], form: [{ id: 'own', name: 'Своё', type: 'text' }] },
          { id: 'note', kind: 'notify', who: { kind: 'starter' }, text: '{{data.own}} за {{row.b_price}}, {{data.sum}}' },
        ] },
        { id: 'g2', label: 'Нет', rule: null, steps: [] },
      ] },
    ],
  };
  const values = processValues(d, world);
  const block = extractBlock(d.steps[1], d, values);
  const names = block.form.map((f) => f.name);
  assert.deepEqual([...names].sort(), ['Кому', 'База: Валюта', 'База: Статус', 'База: Цена', 'Сумма'].sort());
  assert.deepEqual(check(block), [], 'блок сразу проходит проверку');
  const price = block.form.find((f) => f.name === 'База: Цена')!;
  assert.equal(price.currencyField, block.form.find((f) => f.name === 'База: Валюта')!.id, 'сумма не теряет валюту');
  assert.equal(JSON.stringify(block).includes('row.'), false);
  const refused = extractBlock(big, def, processValues(def, world));
  assert.deepEqual([check(refused), (allSteps(refused.steps)[1] as any).reject], [[], null], 'отказ внутри блока закрывает блок');
  const strict = { ...def, steps: [{ ...request, form: [{ id: 'sum', name: 'Сумма', type: 'number', required: true }] } as Step, big] };
  assert.equal(extractBlock(big, strict, processValues(strict, world)).form[0].required, true, 'обязательное поле остаётся обязательным');
  assert.deepEqual(matchInputs(block.form, values).map((x) => (x.value as { ref: string }).ref).sort(), ['data.sum', 'data.who', 'row.b_cur', 'row.b_price', 'row.b_status']);
});

test('поле, которое заполняют в двух местах, меняется везде', () => {
  const twice = { ...def, steps: [request, { ...pay, form: [{ id: 'sum', name: 'Сумма', type: 'number', required: true }] } as Step] };
  const next = patchField(twice, 'sum', { name: 'Итог' });
  assert.deepEqual(allSteps(next.steps).flatMap((s) => ('form' in s ? s.form.map((f) => [f.name, !!f.required]) : [])), [['Итог', false], ['Итог', true]]);
});

test('подсказка у «Связи с базой» называет тех, кто базу не видит', () => {
  const d = {
    roles: ['admin', 'jun', 'lead', 'hr'].map((id) => ({ id, key: null, name: id, color: 'blue' })),
    teams: [{ id: 't1', name: 'Первая', leadId: 'both', parentId: null }, { id: 't2', name: 'Вторая', leadId: 'blind', parentId: null }],
    users: [{ id: 'both', name: 'Две роли', roleIds: ['jun', 'lead'] }, { id: 'blind', name: 'Без доступа', roleIds: ['jun'] }].map((u) => ({ ...u, teamId: null, active: true })),
  };
  const start = (roleId: string, may: boolean, admin = false) => ({ roleId, admin, own: null, inherited: { start: may, watch: 'none' as const, edit: false } });
  const access = [start('admin', false, true), start('jun', true), start('lead', true), start('hr', false)];
  const rights = (view: 'none' | 'own') => ({ view, create: false, edit: 'none' as const, remove: 'none' as const, import: false, export: false, hidden: [], readonly: [] });
  // У «jun» правило по умолчанию открыто, но своя запись базы его закрывает.
  const grants = [{ roleId: 'jun', objectId: '*', rights: rights('own') }, { roleId: 'jun', objectId: 'base', rights: rights('none') }, { roleId: 'lead', objectId: '*', rights: rights('own') }];
  const who = (w: Parameters<typeof cannotSee>[0], def = emptyDef()) => cannotSee(w, 'base', def, d, access, grants);
  assert.deepEqual(who('start'), ['jun']);
  assert.deepEqual(who({ kind: 'starter' }), ['jun']);
  assert.deepEqual(who({ kind: 'role', roleId: 'hr', team: 'any' }), ['hr']);
  assert.deepEqual(who({ kind: 'role', roleId: 'admin', team: 'any' }), []);
  assert.deepEqual(who({ kind: 'lead' }), ['Без доступа']);
  assert.deepEqual(who({ kind: 'lead' }, { ...emptyDef(), teams: ['t1'] }), []);
  assert.deepEqual(who({ kind: 'external', label: 'Покупатель' }), []);
});
