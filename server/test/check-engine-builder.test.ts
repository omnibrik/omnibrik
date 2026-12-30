// Конструктор процессов без браузера: поле меняется у любого вида шага, а сумма переживает смену валюты.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inWords } from '@crm/shared/cast';
import { calc } from '@crm/shared/expr';
import { setCurrencies } from '@crm/shared/money';
import { emptyDef, type FormField, type Step } from '@crm/shared/process';
import { KIND_GROUPS } from '@crm/shared/steps';
import { fieldsOfStep, requestFields } from '@crm/shared/tree';
import { makeStep, patchField } from '../../web/src/pages/processes/model/edit.ts';

test('правка поля доходит до любого шага, который его заполняет: название, тип и правило видимости', () => {
  const kinds = [...new Set(KIND_GROUPS.flatMap((g) => g.kinds.map((k) => k.kind)))];
  const field = (id: string): FormField => ({ id, name: id, type: 'text' });
  const seen: string[] = [];
  for (const kind of kinds) {
    // Всё, что шаг умеет заполнять, заполнено по одному полю.
    const extra = { form: [field('f1')], fill: [field('f2')], save: [{ path: 'a', field: field('f3') }], outputs: [{ key: 'k', field: field('f4') }], reply: field('f5'), rateField: field('f6') } as Record<string, unknown>;
    const step = makeStep(kind) as Step & Record<string, unknown>;
    for (const key of Object.keys(extra)) if (key in step) (step as Record<string, unknown>)[key] = extra[key];
    if (kind === 'message') (step as Record<string, unknown>).wait = true;
    if (kind === 'paper') (step as Record<string, unknown>).field = field('f7');
    if (kind === 'calculator') (step as Record<string, unknown>).inputs = [{ key: 'q', field: field('f8') }];
    const def = { ...emptyDef(), steps: [step as Step] };
    for (const f of fieldsOfStep(step as Step)) {
      const next = requestFields(patchField(def, f.id, { name: 'Новое', see: { who: [], rest: 'dots' } } as Partial<FormField>)).find((x) => x.id === f.id)!;
      assert.deepEqual([next.name, next.see?.rest], ['Новое', 'dots'], `${kind}: ${f.id}`);
      seen.push(kind);
    }
  }
  for (const kind of ['task', 'approval', 'calc', 'convert', 'http', 'tool', 'ai', 'answer', 'total', 'paper', 'code', 'calculator', 'message']) assert.ok(seen.includes(kind), `не проверен ${kind}`);
});

test('постоянная сумма после публикации переживает смену валюты: меняется запись, а не деньги', () => {
  setCurrencies([{ code: 'USD', digits: 2 }, { code: 'JPY', digits: 0 }, { code: 'USDT', digits: 6 }].map((c) => ({ ...c, name: null, symbol: c.code, used: true })) as never, 'USD');
  assert.deepEqual(inWords({ value: 1050 }, 'USD'), { value: '10.50' });
  assert.deepEqual(inWords({ value: 1000 }, 'USD'), { value: '10' });
  assert.deepEqual(inWords({ value: 1050 }, 'JPY'), { value: '1050' });
  assert.deepEqual(inWords({ value: 1 }, 'USDT'), { value: '0.000001' });
  for (const same of [{ value: '10,5' }, { ref: 'data.sum' }, { expr: '1 + 1' }, null]) assert.deepEqual(inWords(same, 'USD'), same);
});

test('«сегодня» и дни между датами считаются по часам компании, без пояса по UTC', () => {
  const now = new Date('2026-06-15T22:30:00Z');
  assert.equal(calc('сегодня()', () => null, now), '2026-06-15');
  assert.equal(calc('сегодня()', () => null, now, { timezone: 'Asia/Tokyo' }), '2026-06-16');
  assert.equal(calc('плюсдней({t}; 1)', () => '2026-06-15T22:30:00.000Z', now, { timezone: 'Asia/Tokyo' }), '2026-06-17');
  assert.equal(calc('плюсмесяцев("2028-02-29"; 12)', () => null, now), '2029-02-28');
});

