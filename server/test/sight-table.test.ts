// Таблица «Кто что видит»: после нажатия клетка показывает то, что выбрали, остальные участники не меняются.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyDef, type FormField, type ProcessDef } from '@crm/shared/process';
import { blindEyes, cellChoices, cellShow, putCell, putRule, ruled, showFor, showOf, viewersOf, type FieldSight, type Show } from '@crm/shared/sight';
import { makeStep } from '@crm/shared/steps';
import { readDef } from '../src/modules/processes/schema.ts';

const names = { role: (id: string) => id, step: (s: { id: string }) => s.id };
const eyes = { personal: true, openWho: 'works', openHow: 'usual' } as const;
const step = (kind: Parameters<typeof makeStep>[0], o: object) => ({ ...makeStep(kind), ...o }) as never;
const def = (see?: FieldSight): ProcessDef => ({
  ...emptyDef(), form: [{ id: 'karta', name: 'Номер карты', type: 'text', ...(see ? { see } : {}) } as FormField, { id: 'imya', name: 'Имя', type: 'text' }],
  steps: [
    step('task', { id: 'platit', who: { kind: 'role', roleId: 'r1', team: 'any' }, action: 'платит', form: [{ id: 'chek', name: 'Чек', type: 'text' }] }),
    step('task', { id: 'ssylka', who: { kind: 'external', label: 'Клиент' }, action: 'отвечает', form: [{ id: 'otvet', name: 'Ответ', type: 'text' }] }),
    step('approval', { id: 'reshaet', who: { kind: 'role', roleId: 'r2', team: 'any' } }),
  ],
});
const row = (d: ProcessDef, id: string) => {
  const f = ruled(d).fields.find((x) => x.id === id)!;
  return Object.fromEntries(viewersOf(d, names, { client: true }).map((c) => [c.id, cellShow(f, c.id, d, eyes)]));
};

test('каждая клетка таблицы ставится в любое значение и не меняет соседние', () => {
  const rules: (FieldSight | undefined)[] = [undefined, { who: [{ who: 'doers', show: 'full' }], rest: 'none' }, { who: [{ who: 'starter', show: 'full' }, { who: 'step:reshaet', show: 'filled' }], rest: 'dots' }];
  for (const see of rules) {
    const start = def(see);
    const was = row(start, 'karta');
    for (const column of Object.keys(was)) for (const show of cellChoices('karta', column as never, start)) {
      const next = putCell(start, 'karta', column as never, show);
      const now = row(next, 'karta');
      assert.equal(now[column], show, `${JSON.stringify(see)}: ${column} → ${show}`);
      for (const other of Object.keys(was)) if (other !== column && !related(other, column)) assert.equal(now[other], was[other], `${JSON.stringify(see)}: ${column} → ${show}, а поменялся ${other}`);
      assert.deepEqual(row(next, 'imya'), row(start, 'imya'));
      assert.deepEqual(readDef(next), next);
    }
  }
});
/** Все, кто не назван, и исполнители вместе зависят от своих строк по смыслу. */
const related = (a: string, b: string) => [a, b].some((x) => x === 'rest' || x === 'doers' || x === 'filler') || (a.startsWith('step:') !== b.startsWith('step:') && [a, b].some((x) => x.startsWith('role:')));

test('страница по ссылке показывает чужое поле, только если автор разрешил его открыть', () => {
  const start = def();
  assert.equal(row(start, 'karta')['step:ssylka'], 'none');
  assert.equal(row(start, 'otvet')['step:ssylka'], 'full');
  const open = putCell(start, 'karta', 'step:ssylka', 'dots');
  const link = (d: ProcessDef) => d.steps.find((s) => s.id === 'ssylka') as { reveal?: string[] };
  assert.deepEqual(link(open).reveal, ['data.karta']);
  const shut = putCell(open, 'karta', 'step:ssylka', 'none');
  assert.equal(link(shut).reveal, undefined);
  assert.equal(shut.form[0].see, undefined, 'правило, которое ничего не меняет, не остаётся');
});

test('администратору закрыто не больше, чем остальным, а закрытое от всех он видит точками', () => {
  const f = (see: FieldSight) => ({ id: 'x', name: 'Телефон', type: 'text', see }) as FormField;
  const admin = blindEyes({ admin: true, touches: new Set(['watch'] as const) });
  assert.equal(showOf(f({ who: [{ who: 'watch', show: 'dots' }], rest: 'full' }), admin), 'full');
  assert.equal(showOf(f({ who: [], rest: 'none' }), admin), 'dots');
});

test('правку клетки можно отменить целиком, а правило снять', () => {
  const start = def({ who: [], rest: 'dots' });
  const before = structuredClone(start);
  putCell(start, 'karta', 'starter', 'none');
  assert.deepEqual(start, before, 'прежнее описание не портится: отмена вернёт его как было');
  const off = putRule(start, 'karta', undefined);
  assert.ok(!('see' in off.form[0]) || off.form[0].see === undefined);
  assert.equal(showFor({ who: [{ who: 'starter', show: 'dots' as Show }, { who: 'doers', show: 'full' }], rest: 'none' }, new Set(['starter', 'doers'] as const)), 'full', 'из двух строк берётся более широкая');
});
