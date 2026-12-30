// То, что считает сам интерфейс: имена для кода, связь калькулятора с заявкой, пробный запуск, выделение блока.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CalculatorDef } from '@crm/shared/calculator';
import { CALCULATOR_SAMPLES, sampleDef } from '@crm/shared/calculator-samples';
import type { FieldDef } from '@crm/shared/fields';
import { setCurrencies } from '@crm/shared/money';
import { emptyDef, type CalculatorStep, type CodeStep, type ProcessDef, type Step, type TaskStep } from '@crm/shared/process';
import { validate } from '@crm/shared/validate';
import { processValues } from '@crm/shared/values';
import { runCode, closeSandbox, fresh } from '../src/modules/engine/code/sandbox.ts';
import { CODE_SAMPLES, codeName } from '../../web/src/pages/processes/builder/code/names.ts';
import { firstWiring, freshWiring, wire } from '../../web/src/pages/processes/builder/code/wire.ts';
import { cloneStep, extractBlock, makeStep, patchField } from '../../web/src/pages/processes/model/edit.ts';
import { advance, asks, codeInput, codeOutputs, isAuto, startRun, type RunWorld } from '../../web/src/pages/processes/model/run.ts';

setCurrencies([{ code: 'USD', name: 'Доллар', symbol: '$', digits: 2 }, { code: 'USDT', name: 'USDT', symbol: '', digits: 6 }, { code: 'KZT', name: 'Тенге', symbol: '₸', digits: 2 }], 'USD');
const world = { base: () => undefined, action: () => undefined, form: () => undefined, processName: () => '', baseName: () => '' };
const running = (def: ProcessDef, more: Partial<RunWorld> = {}): RunWorld => ({
  def, values: processValues(def, world as never), env: { rate: (a, b) => (a === b ? 1 : a === 'USDT' && b === 'KZT' ? 500 : null) }, show: (_f, v) => String(v), ...more,
});
const f = (id: string, name: string, type: FieldDef['type'], more: Partial<FieldDef> = {}) => ({ id, name, type, ...more });
const code = (o: Partial<CodeStep> = {}): CodeStep => ({
  id: 'js', kind: 'code', inputs: [{ name: 'sum', value: { ref: 'data.sum' } }, { name: 'kind', value: { ref: 'data.kind' } }], code: 'return {};',
  outputs: [{ key: 'fee', field: f('fee', 'Комиссия', 'money') }, { key: 'day', field: f('day', 'День', 'date') }], ...o,
});
const form = [f('sum', 'Сумма', 'money'), f('kind', 'Вид', 'list', { options: [{ id: 'a', label: 'Обмен' }] })];

test('имя для кода получается из русского названия и не повторяется', () => {
  assert.deepEqual([codeName('Сумма сделки', []), codeName('Сумма сделки', ['summaSdelki']), codeName('№ 1', []), codeName('2-й платёж', [])], ['summaSdelki', 'summaSdelki2', 'value', 'value']);
});

test('примеры кода работают в настоящей песочнице', async () => {
  const out = new Map<string, unknown>();
  for (const s of CODE_SAMPLES) {
    const r = await runCode(s.code, Object.fromEntries(s.inputs.map((x) => [x.name, x.example])), fresh());
    assert.equal(r.error, null, s.id);
    assert.deepEqual(Object.keys(r.value as object).sort(), s.outputs.map((o) => o.key).sort(), s.id);
    out.set(s.id, r.value);
  }
  await closeSandbox();
  assert.deepEqual(out.get('rating'), { score: 85, level: 'Высокий' });
  assert.deepEqual(out.get('mask'), { masked: '•••• 9010' });
  assert.deepEqual(out.get('workdays'), { date: '2027-01-05' });
  assert.deepEqual(out.get('parse'), { order: '1207', sum: 15_400 });
});

test('пробный запуск: код получает понятные значения, ответ сервера раскладывается по полям', () => {
  const def = { ...emptyDef(), form, steps: [code()] };
  const w = running(def);
  let run = advance(startRun(w), w, { values: { 'data.sum': 150_050, 'data.kind': 'a' } });
  assert.equal(isAuto(w, def.steps[0], run.values), true);
  assert.deepEqual(codeInput(w, run.values, code()), { sum: 1500.5, kind: 'Обмен' });

  const ok = advance(run, w, { code: { value: { fee: 12.5, day: '2026-01-31T00:00:00.000Z', extra: 1 }, error: null, log: ['шаг 1'] } });
  assert.deepEqual([ok.values['data.fee'], ok.values['data.day'], 'data.extra' in ok.values, ok.log[0].output], [1250, '2026-01-31', false, ['шаг 1']]);
  const bad = advance(run, w, { code: { value: null, error: 'Строка 2: нет x', log: ['до ошибки'] } });
  assert.match(bad.log[0].note!, /Строка 2: нет x\. Настоящая заявка здесь остановится/);
  assert.deepEqual([bad.values['data.fee'], bad.log[0].output], [null, ['до ошибки']]);
  const list = advance(run, w, { code: { value: { fee: [1] }, error: null, log: [] } });
  assert.match(list.log[0].note!, /список или объект/);
  // Без права шаг пропускается, а поля остаются неизвестными, а не пустыми.
  run = advance(run, w, { code: { skipped: 'Код пропущен' } });
  assert.deepEqual([run.log[0].note, 'data.fee' in run.values, run.current], ['Код пропущен', false, null]);
  assert.throws(() => codeOutputs(w, {}, code().outputs, 5), /должен вернуть объект/);
});

test('калькулятор: валюты связаны с полями заявки, пробный запуск считает, новая версия не ломает настройку', () => {
  const sample = sampleDef(CALCULATOR_SAMPLES.find((s) => s.id === 'exchange')!);
  const first = firstWiring(sample);
  const field = (key: string) => first.inputs.flatMap((x) => (x.key === key && 'field' in x ? [x.field] : []))[0];
  assert.equal(field('sum').currencyField, field('from').id);
  assert.deepEqual(first.outputs.map((x) => [x.key, x.field.currencyField]), [['pay', field('to').id]]);
  assert.deepEqual(field('markup').default, { value: 2 });

  // Валюта берётся из заявки: сумма должна смотреть на поле заявки.
  const fixed = wire(sample, { ...first, inputs: first.inputs.map((x) => (x.key === 'from' ? { key: 'from', value: { ref: 'data.cur' } } : x)) });
  assert.equal(fixed.inputs.flatMap((x) => (x.key === 'sum' && 'field' in x ? [x.field.currencyField] : []))[0], 'cur');

  const step: CalculatorStep = { ...(makeStep('calculator') as CalculatorStep), id: 'calc', who: { kind: 'starter' }, action: 'считает', calculatorId: 'c1', ...first };
  const def = { ...emptyDef(), steps: [step] };
  const w = running(def, { calculator: () => sample });
  let run = startRun(w);
  assert.equal(run.current, 'calc');
  assert.equal(isAuto(w, step, run.values), false);
  assert.deepEqual(asks(w, 'calc').map((x) => x.name), sample.fields.map((x) => x.name));
  const id = (key: string) => `data.${field(key).id}`;
  run = advance(run, w, { values: { [id('from')]: 'USDT', [id('sum')]: 100_000_000, [id('to')]: 'KZT', [id('markup')]: 2 } });
  assert.equal(run.values[`data.${first.outputs[0].field.id}`], 4_900_000, '100 USDT по 490 это 49 000 тенге');

  const next: CalculatorDef = { ...sample, fields: [...sample.fields.filter((x) => x.id !== 'markup'), { id: 'fee', name: 'Сбор', type: 'number', required: true }], lines: [{ id: 'sumOut', name: 'Итог', type: 'number', expr: '{fee}', show: 'big' }] };
  const moved = freshWiring(next, first);
  assert.deepEqual([moved.inputs.map((x) => x.key), moved.outputs], [['from', 'sum', 'to', 'fee'], []]);
});

test('значение и срок, которые ещё не выбрали, не дают опубликовать процесс', () => {
  const texts = (steps: Step[]) => validate({ ...emptyDef(), form, steps }, { ...world, role: () => true, user: () => true, team: () => true, category: () => true, account: () => true, secret: () => true, process: () => true } as never).map((i) => i.text).join('; ');
  const good = code({ code: 'return { fee: 1 };' });
  assert.equal(texts([good]), '');
  assert.match(texts([{ ...good, inputs: [{ name: 'days', value: { ref: '' } }] }]), /Не заполнено: days/);
  assert.match(texts([{ ...(makeStep('task') as TaskStep), who: { kind: 'starter' }, action: 'делает', due: { ref: '' } }]), /Не выбрано поле, из которого взять срок/);
});

test('правка схемы не портит текст кода', () => {
  const text = 'const row = { sum: 1 };\nreturn { fee: row.sum + input.sum };';
  const step = code({ code: text });
  const task: TaskStep = { ...(makeStep('task') as TaskStep), id: 't0', form: [f('x', 'Поле', 'text')] };
  const def: ProcessDef = { ...emptyDef(), form, steps: [task, step] };
  const block = extractBlock(step, def, processValues(def, world as never));
  assert.equal((block.steps[0] as CodeStep).code, text);
  assert.deepEqual(block.form.map((x) => x.id).sort(), ['kind', 'sum']);
  assert.equal((cloneStep(step) as CodeStep).code, text);
  const renamed = patchField(def, 'fee', { name: 'Сбор' });
  assert.equal((renamed.steps[1] as CodeStep).outputs[0].field.name, 'Сбор');
  const kinds: Step['kind'][] = ['code', 'calculator'];
  assert.deepEqual(kinds.map((k) => makeStep(k).kind), kinds);
});
