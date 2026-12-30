// Автор процесса не может опубликовать то, чего сам не видит, как бы он ни записал ссылку на поле.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FieldDef } from '@crm/shared/fields';
import { emptyDef, type Operand, type ProcessDef, type Step } from '@crm/shared/process';
import { checkDef, type PublishWorld } from '@crm/shared/publish';
import { NO_BASE } from '@crm/shared/rights';

const BASE: FieldDef[] = [
  { id: 'f_name', name: 'Название', type: 'text' },
  { id: 'f_price', name: 'Закупка', type: 'text' },
  { id: 'f_home', name: 'Адрес', type: 'text', personal: true },
  { id: 'f_phone', name: 'Телефон', type: 'phone', mask: 4 },
];
/** Собирает процессы, видит все строки базы, но не закупку, не личное и не скрытую часть телефона. */
const world: PublishWorld = {
  access: { userId: 'u', teamId: null, roles: [{ roleId: 'r', admin: false, caps: ['processes'], bases: { '*': { ...NO_BASE, view: 'all', create: true, edit: 'all', hidden: ['f_price'] } }, kinds: { '*': { start: true, watch: 'all', edit: true } }, processes: {}, sections: {}, reports: {} }] },
  base: (id) => (id === 'base' ? BASE : undefined), role: () => true, user: () => true, team: () => true, process: () => true, category: () => true, account: () => true, secret: () => true, action: () => undefined,
  form: () => [], mayStart: () => true, processName: () => '', baseName: () => 'База', actionCap: () => undefined, accountCurrency: () => 'USD',
};
const task = (action: string): Step => ({ id: 'work', kind: 'task', who: { kind: 'starter' }, action, due: null, late: 'remind', watchers: [], form: [] });
const def = (steps: Step[]): ProcessDef => ({ ...emptyDef(), form: [{ id: 'client', name: 'Клиент', type: 'link', linkBaseId: 'base' }], steps });
const issues = (steps: Step[]) => checkDef(def(steps), world).issues.map((i) => i.text);
const copy = (value: Operand): Step => ({ id: 'copy', kind: 'record', op: 'create', baseId: 'base', target: '', filter: { match: 'all', items: [] }, set: [{ fieldId: 'f_name', value }] }) as unknown as Step;
const http = (url: string, body = ''): Step => ({ id: 'ask', kind: 'http', method: 'POST', url, headers: [], body, save: [] }) as unknown as Step;

/** Как можно записать одну и ту же ссылку: движок пробелы вокруг неё не замечает. */
const SPACES = ['', ' ', '  ', '\t', '\n', '\u00a0', '\u2003', '\ufeff'];
const spelled = (ref: string) => SPACES.flatMap((s) => [ref + s, s + ref, s + ref + s]);

test('открытое поле в тексте шага публикуется', () => assert.deepEqual(issues([task('Позвоните: {{data.client.f_name }}')]), []));
for (const [id, name] of [['f_price', 'скрытое ролью'], ['f_home', 'личное']]) test(`${name} поле не прочитать ни в какой записи`, () => {
  for (const ref of spelled(`data.client.${id}`)) {
    const seen = (steps: Step[]) => issues(steps).some((x) => x.startsWith('Вам не видно поле'));
    assert.ok(seen([task(`Позвоните: {{${ref}}}`)]), `текст ${JSON.stringify(ref)}`);
    assert.ok(seen([copy({ expr: `{${ref}} + ""` })]), `формула ${JSON.stringify(ref)}`);
    assert.ok(seen([copy({ ref })]), `ссылка ${JSON.stringify(ref)}`);
  }
});
test('закрытую часть телефона не передать дальше ни в какой записи', () => {
  for (const ref of spelled('data.client.f_phone')) {
    const seen = (steps: Step[]) => issues(steps).some((x) => x.startsWith('Шаг передаёт дальше скрытое поле'));
    assert.ok(seen([copy({ ref })]), `ссылка ${JSON.stringify(ref)}`);
    assert.ok(seen([copy({ expr: `{${ref}}` })]), `формула ${JSON.stringify(ref)}`);
    assert.ok(seen([http(`https://example.com/?q={{${ref}}}`)]), `адрес ${JSON.stringify(ref)}`);
    assert.ok(seen([http('https://example.com/', `{"q":"{{${ref}}}"}`)]), `тело ${JSON.stringify(ref)}`);
  }
});
test('условие «содержит» по закрытому телефону не пройдёт с пробелом в ссылке', () => {
  for (const field of spelled('data.client.f_phone')) {
    const step = { id: 'if', kind: 'condition', question: 'Наш?', branches: [{ id: 'yes', label: 'Да', rule: { match: 'all', items: [{ id: 'c', field, op: 'contains', value: '555' }] }, steps: [] }, { id: 'no', label: 'Нет', rule: null, steps: [] }] } as unknown as Step;
    assert.ok(issues([step]).some((x) => x.includes('скрыто: сравнить его по части')), JSON.stringify(field));
  }
});
test('служебные поля чужой строки читает только тот, кому открыта вся её база', () => {
  const own = (view: 'own' | 'all'): PublishWorld => ({ ...world, access: { ...world.access, roles: [{ ...world.access.roles[0], bases: { '*': { ...NO_BASE, view, create: true } } }] } });
  const seen = (view: 'own' | 'all', steps: Step[]) => checkDef(def(steps), own(view)).issues.some((i) => i.text.startsWith('Нужно право видеть все строки'));
  for (const name of ['@owner', '@team', '@author', '@created', '@updated']) for (const ref of spelled(`data.client.${name}`)) {
    assert.ok(seen('own', [task(`Кто отвечает: {{${ref}}}`)]), `текст ${JSON.stringify(ref)}`);
    assert.ok(seen('own', [copy({ ref })]), `ссылка ${JSON.stringify(ref)}`);
    assert.ok(!seen('all', [task(`Кто отвечает: {{${ref}}}`)]), `открытая база ${JSON.stringify(ref)}`);
  }
  // Номер чужой строки люди видят и так, а строку, которую процесс создал сам, он знает целиком.
  assert.ok(!seen('own', [task('Клиент {{data.client.@no}}')]));
  assert.ok(!seen('own', [copy({ value: 'Имя' }), task('Отвечает {{step.copy.@owner}}')]));
});
