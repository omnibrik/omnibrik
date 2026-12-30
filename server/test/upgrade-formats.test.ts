// Документы прошлых форматов: читаются всегда, в базе не переписываются, документ из будущего отклоняется.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { CONFIG_VERSION, type Obj } from '@crm/shared/config/doc';
import type { TaskStep } from '@crm/shared/process';
import { FORMATS, fromBase, inConfig, upgradeDocument } from '@crm/shared/upgrade/formats';
import { ok, publish, start, testApp, type TestApp } from './bricks-kit.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => t.close());

/** На время проверки выпускает новый формат описания процесса: заголовок заявки переехал в другое место. */
async function newFormat(work: () => Promise<void>): Promise<void> {
  const f = FORMATS.process;
  const was = { now: f.now, steps: f.steps };
  f.now = 3;
  f.steps = { 1: (d) => ({ ...d, title: `${d.title as string}, раз` }), 2: (d) => ({ ...d, title: `${d.title as string}, два` }) };
  try {
    await work();
  } finally {
    Object.assign(f, was);
  }
}
const task = (id: string): TaskStep => ({ id, kind: 'task', who: { kind: 'starter' }, action: 'проверяет', form: [], due: null, late: 'remind', watchers: [] });

test('опубликованный процесс прошлого формата работает, а запись в базе остаётся прежней', async () => {
  const id = await publish(t, { title: 'Проверка', steps: [task('a')] });
  // Описания работающих версий сервер держит в памяти. После обновления он запускается заново, здесь то же даёт версия, которую ещё не читали.
  await t.sql`insert into process_versions (process_id, version, name, def) select process_id, 2, name, def from process_versions where process_id = ${id}`;
  await t.sql`update processes set published = 2 where id = ${id}`;
  const text = async () => (await t.sql<{ x: string }[]>`select def::text as x from process_versions where process_id = ${id} and version = 2`)[0].x;
  const saved = await text();
  await newFormat(async () => {
    const requestId = await start(t.admin, id);
    const [r] = await t.sql<{ title: string }[]>`select title from requests where id = ${requestId}`;
    assert.equal(r.title, 'Проверка, раз, два', 'переходы выполняются по порядку');
    assert.equal(await text(), saved, 'опубликованная версия не переписывается');
    // Черновик, который сохраняют сейчас, ложится уже в новом формате.
    const p = await ok(t.admin.get(`/processes/${id}`));
    await ok(t.admin.put(`/processes/${id}/draft`, { rev: p.rev, def: { ...p.def, title: 'Новое' } }));
    const [d] = await t.sql<{ format: string; title: string }[]>`select draft ->> 'format' as format, draft ->> 'title' as title from processes where id = ${id}`;
    assert.deepEqual({ ...d }, { format: '3', title: 'Новое' });
    assert.equal((await ok(t.admin.get(`/processes/${id}`))).def.title, 'Новое', 'второй раз переход не выполняется');
  });
  await t.sql`update processes set draft = draft - 'format' where id = ${id}`;
});

test('документ более новой версии отклоняется понятным текстом', async () => {
  const id = await publish(t, { title: 'Из будущего', steps: [task('a')] });
  await t.sql`update processes set draft = draft || '{"format": 7}' where id = ${id}`;
  const r = await t.admin.get(`/processes/${id}`);
  assert.equal(r.status, 409);
  assert.match(r.body.error.message, /более новой версией системы \(формат 7, здесь 1\)\. Сначала обновите/);
  // Соединение с базой после этого живо, остальное работает.
  await t.sql`update processes set draft = draft - 'format' where id = ${id}`;
  assert.equal((await t.admin.get(`/processes/${id}`)).status, 200);
  assert.throws(() => upgradeDocument('section', { version: 2, blocks: [] }), /более новой версией/);
});

test('документ настройки несёт внутри те же документы, поэтому его номер растёт вместе с ними', async () => {
  assert.ok(CONFIG_VERSION - 1 >= Object.values(FORMATS).reduce((n, f) => n + f.now - 1, 0), 'Поменялся формат процесса, раздела или отчёта: увеличьте CONFIG_VERSION и добавьте CONFIG_STEPS через inConfig');
  await newFormat(async () => {
    const doc: Obj = { version: 1, parts: { processes: { pay: { name: 'Оплата', def: { start: { kind: 'button' }, form: [], steps: [], title: 'Счёт', teams: null } } } } };
    assert.match(JSON.stringify(inConfig('process', 1)(doc)), /"title":"Счёт, раз"/);
    assert.doesNotMatch(JSON.stringify(doc), /раз/, 'исходный документ не меняется');
  });
});

test('чужие значения за документ не принимаются', () => {
  for (const x of [null, 5, 'текст', [], {}, { steps: { a: 1 } }, { version: 9 }, { blocks: [] }, { format: 9, steps: {} }]) assert.equal(fromBase(x), x);
});
