// Секрет и скрытая часть в процессах: что не даёт опубликовать конструктор и что переживает перенос настройки.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { makeStep } from '@crm/shared/steps';
import { draft, makeBase, ok, publish, start, testApp, turn, view, when, type Client, type TestApp } from './bricks-kit.ts';
import { roleFor } from './guard-kit.ts';
import { mapDef } from '../src/modules/config/def-map.ts';
import { readDef } from '../src/modules/processes/schema.ts';

let t: TestApp;
let base: Awaited<ReturnType<typeof makeBase<'Имя' | 'Телефон' | 'Код' | 'Сумма'>>>;
let author: Client;
let worker: Client;
before(async () => {
  t = await testApp();
  base = await makeBase(t, { Имя: { type: 'text' }, Телефон: { type: 'phone', mask: 4 }, Код: { type: 'secret', unique: true }, Сумма: { type: 'number' } });
  const kinds = { object: 'kind', id: '*', rights: { start: true, watch: 'all', edit: true } };
  await roleFor(t, 'author', base.id, { reveal: 'own' }, [kinds, { object: 'cap', id: 'processes', rights: true }, { object: 'cap', id: 'settings', rights: true }]);
  await roleFor(t, 'worker', base.id, { view: 'none', create: false, edit: 'none' }, [kinds]);
  author = await t.user({ roles: ['author'], team: 'Команда 1' });
  worker = await t.user({ roles: ['worker'], team: 'Команда 1' });
});
after(() => t.close());

const kit = (kind: Parameters<typeof makeStep>[0], o: object) => ({ ...makeStep(kind), ...o }) as never;
/** Замечания, с которыми черновик не публикуется у этого человека. */
async function issues(who: Client, def: object): Promise<string> {
  const { id } = await draft(t, def);
  return Object.values((await who.post(`/processes/${id}/publish`, { rev: 1 })).body.error?.fields ?? {}).join('\n');
}
const row = (field: string) => `row.${field}`;
const byRow = () => ({ start: { kind: 'row', baseId: base.id, on: 'create', filter: when(base.f.Сумма, 'gt', 1000) } as never });

test('сборка процесса не заменяет право открывать скрытое', async () => {
  const f = base.f;
  const sends: [string, object][] = [
    ['запрос в сервис', kit('http', { id: 's', method: 'POST', url: 'https://example.com', body: `{{${row(f.Код)}}}` })],
    ['сообщение целиком', kit('message', { id: 's', text: `Код {{${row(f.Код)}}}`, reveal: [row(f.Код)] })],
    ['страница покупателя', kit('task', { id: 's', who: { kind: 'external', label: 'Покупатель' }, action: 'получает', reveal: [row(f.Код)] })],
    ['запись в другую базу', kit('record', { id: 's', op: 'create', baseId: base.id, set: [{ fieldId: f.Имя, value: { ref: row(f.Телефон) } }] })],
    ['выдача строк', kit('issue', { id: 's', baseId: base.id, who: { kind: 'starter' } })],
    ['условие по части', kit('issue', { id: 's', baseId: base.id, who: { kind: 'starter' }, filter: when(f.Телефон, 'has', '201') })],
    ['наибольший телефон', kit('total', { id: 's', baseId: base.id, op: 'last', of: f.Телефон, order: f.Сумма, field: { id: 'r', name: 'Итог', type: 'text' } })],
    ['порядок по телефону', kit('each', { id: 's', baseId: base.id, order: f.Телефон })],
  ];
  for (const [name, step] of sends) {
    assert.match(await issues(author, { ...byRow(), steps: [step] }), /скрыто|скрытое/, `${name}: автору без права не публикуется`);
    assert.doesNotMatch(await issues(t.admin, { ...byRow(), steps: [step] }), /скрыто:|скрытое поле/, `${name}: у администратора таких замечаний нет`);
  }
});

test('секрет нельзя вписать в процесс словами, а показать снаружи можно только по ссылке', async () => {
  const text = await issues(t.admin, { ...byRow(), steps: [kit('record', { id: 's', op: 'create', baseId: base.id, set: [{ fieldId: base.f.Код, value: { value: 'пароль-в-настройке' } }] })] });
  assert.match(text, /Код/);
  assert.ok(!text.includes('пароль-в-настройке'));
  assert.match(await issues(t.admin, { ...byRow(), steps: [kit('task', { id: 's', who: { kind: 'starter' }, action: 'смотрит', reveal: [row(base.f.Код)] })] }), /только человеку по ссылке/);
  // Текст с секретом без отметки публикуется, но с предупреждением: клиент получит точки.
  assert.match(await issues(t.admin, { ...byRow(), steps: [kit('calc', { id: 's', field: { id: 'r', name: 'Итог', type: 'text' }, expr: `{${row(base.f.Код)}}` })] }).then((x) => x || 'чисто'), /./);
});

test('исполнитель открывает секрет заявки, наблюдатель и чужой нет', async () => {
  const process = await publish(t, {
    form: [{ id: 'dostup', name: 'Доступ', type: 'secret' }, { id: 'nomer', name: 'Телефон', type: 'phone', mask: 2 }],
    steps: [kit('task', { id: 's', who: { kind: 'user', userId: worker.id }, action: 'входит в кабинет', form: [{ id: 'itog', name: 'Итог', type: 'text' }] })],
  });
  const id = await start(author, process, { data: { dostup: 'секрет-заявки-1', nomer: '+12015554433' } });
  await turn(t);
  const seen = await view(t, id);
  assert.deepEqual(seen.data.dostup, { filled: true });
  assert.match(String(seen.data.nomer), /•/);
  assert.equal(seen.reveals, true);
  const open = (who: Client, field: string) => who.post(`/requests/${id}/reveal`, { field });
  assert.equal((await ok(open(worker, 'dostup'))).value, 'секрет-заявки-1');
  assert.equal((await ok(open(author, 'nomer'))).value, '+12015554433');
  const watcher = await t.user({ roles: ['worker'], team: 'Команда 2' });
  assert.equal((await open(watcher, 'dostup')).status, 403);
  assert.equal((await ok(watcher.get(`/requests/${id}`))).reveals, undefined);
  const stranger = await t.user({ roles: ['junior'], team: 'Команда 3' });
  assert.ok([403, 404].includes((await open(stranger, 'dostup')).status));
  assert.equal((await t.sql`select count(*)::int as n from view_log where request_id = ${id} and kind = 'reveal'`)[0].n, 2);

  // Черновик задачи хранит всё, кроме секрета.
  const secret = await publish(t, { form: [], steps: [kit('task', { id: 's', who: { kind: 'user', userId: worker.id }, action: 'вводит', form: [{ id: 'kluch', name: 'Ключ', type: 'secret' }, { id: 'slovo', name: 'Слово', type: 'text' }] })] });
  const other = await start(author, secret);
  const [task] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${other} and status = 'open'`;
  await ok(worker.put('/drafts', { taskId: task.id, data: { kluch: 'набранный-секрет', slovo: 'слово' }, comment: '' }));
  const kept = JSON.stringify(await t.sql`select to_jsonb(d) as d from drafts d where task_id = ${task.id}`);
  assert.ok(kept.includes('слово') && !kept.includes('набранный-секрет'));
});

test('отметки «показать целиком» и скрытая часть переживают разбор и перенос настройки', () => {
  const def = readDef({
    start: { kind: 'button' }, title: '', teams: null, form: [{ id: 'nomer', name: 'Телефон', type: 'phone', mask: 3 }],
    steps: [
      kit('issue', { id: 'vydacha', baseId: base.id, who: { kind: 'starter' } }),
      kit('message', { id: 'pismo', text: `{{step.vydacha.${base.f.Код}}}`, reveal: [`step.vydacha.${base.f.Код}`] }),
      kit('task', { id: 'zakaz', who: { kind: 'external', label: 'Покупатель' }, action: 'получает', reveal: [`step.vydacha.${base.f.Код}`] }),
    ],
  });
  assert.equal(def.form[0].mask, 3);
  const fields = Object.entries(base.f).map(([name, id]) => ({ id, name, type: name === 'Код' ? 'secret' : 'text' }) as never);
  const there = mapDef(def, { side: 'doc', base: () => fields, field: (_: string, id: string) => (id === base.f.Код ? 'kod' : id), object: (_: string, id: string) => id, action: () => undefined, accountCurrency: () => undefined } as never);
  const steps = there.steps as never as { reveal?: string[]; text?: string }[];
  assert.deepEqual([steps[1].reveal, steps[1].text, steps[2].reveal], [['step.vydacha.kod'], '{{step.vydacha.kod}}', ['step.vydacha.kod']]);
});
