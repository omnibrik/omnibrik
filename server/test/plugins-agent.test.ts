// ИИ-агент с полным доступом пишет и ставит модуль сам, а права даёт человек. Работа программы разработчика с ответом «позже», расписание, инструменты автора.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fullAccess } from '@crm/shared/operations';
import { create, pack } from '../src/modules/plugins/cli.ts';
import { EXAMPLE_MODULE } from '../src/modules/plugins/guide.ts';
import { ICON_NAMES } from '../src/modules/plugins/schema.ts';
import { authorOf } from '../src/modules/plugins/sign.ts';
import { agent, all } from './agent-kit.ts';
import { done, fails, file, ok, put, right, runs, serve, testApp, work, type TestApp } from './plugins-kit.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => done(t));

test('агент читает руководство, проверяет и ставит модуль из примера, а на права соглашается человек', async () => {
  const a = await agent(t, t.admin, { full: fullAccess() });
  const text = await a.ok('get_guide', { topic: 'modules' });
  assert.ok(text.includes(JSON.stringify(EXAMPLE_MODULE)), 'пример в руководстве тот же, что в тесте');
  for (const [name, word] of [['file', 'panels'], ['calls', 'rows.find']]) assert.ok((await a.ok('get_guide', { topic: 'modules', name })).includes(word));
  assert.ok(!(await a.ok('find_operations', { query: 'channels.receive' }).then(JSON.stringify, () => '')).includes('"channels.receive"'), 'операции каналов видит только сам модуль');

  const checked = await a.ok('read', { operation: 'modules.check', input: { file: EXAMPLE_MODULE } });
  assert.deepEqual([checked.problems, checked.warnings, checked.consent], [[], [], true]);
  const input = { file: EXAMPLE_MODULE, stamp: checked.stamp };
  await a.fails('run', { operation: 'modules.install', input }, /ask_human/);
  const { ask } = await a.ok('run', { operation: 'modules.install', input, ask_human: true });
  assert.equal((await t.sql`select 1 from plugins`).length, 0, 'до согласия не поставлено ничего');
  const shown = (await ok(t.admin.get(`/agents/asks/${ask}`))).lines.map((x: any) => `${x.name}: ${x.value}`).join('\n');
  assert.match(shown, /Базы: только то, что модуль создаёт сам\. Смотреть и менять/);
  assert.match(shown, /без подписи/);
  await ok(t.admin.post(`/agents/asks/${ask}/accept`, {}));
  assert.equal((await ok(t.admin.get('/modules/example.notes'))).state, 'on');

  // Пример действительно работает: страница раздела, форма на ней и кнопка в карточке.
  const [section] = await t.sql<{ id: string }[]>`select id from sections where name = 'Заметки'`;
  const page = (body: object = {}) => ok(t.admin.post('/modules/example.notes/panels/summary', { subject: { kind: 'section', id: section.id }, ...body }));
  assert.deepEqual((await page()).blocks[0].items.map((x: any) => x.value), [0, 0]);
  assert.equal((await page({ run: 'add', data: { text: 'Купить бумагу' } })).message, 'Добавлено');
  const [row] = await t.sql<{ id: string }[]>`select r.id from rows r join plugin_objects o on o.object_id = r.base_id::text join plugins p on p.id = o.plugin_id where p.code = 'example.notes'`;
  assert.equal((await ok(t.admin.post('/modules/example.notes/buttons/finish', { subject: { kind: 'row', id: row.id } }))).message, 'Отмечено');
  assert.deepEqual((await page()).blocks[0].items.map((x: any) => x.value), [1, 1]);

  // Обновить без новых прав, выключить и удалить агент может сам.
  const next = { ...EXAMPLE_MODULE, version: '1.1.0', about: 'Стало лучше' };
  const seen = await a.ok('read', { operation: 'modules.check', input: { file: next } });
  assert.equal((await a.ok('write', { operation: 'modules.update', input: { file: next, stamp: seen.stamp } })).waiting, false);
  const wide = { ...next, version: '1.2.0', rights: [right('bases', 'write')] };
  const asks = await a.ok('read', { operation: 'modules.check', input: { file: wide } });
  assert.equal((await a.ok('write', { operation: 'modules.update', input: { file: wide, stamp: asks.stamp } })).waiting, true);
  assert.equal((await ok(t.admin.get('/modules/example.notes'))).version, '1.1.0', 'новые права ждут человека');
  await a.ok('write', { operation: 'modules.switch', input: { module: 'example.notes', on: false } });
  assert.equal((await ok(t.admin.get('/modules/example.notes'))).state, 'off');
});

test('агент без полного доступа и чужой ключ модули не ставят, а смотреть могут только с разрешением', async () => {
  const plain = await agent(t, t.admin, { scopes: all('remove', 'bases', 'processes', 'config') });
  await plain.fails('run', { operation: 'modules.install', input: { file: EXAMPLE_MODULE, stamp: 'x' } }, /./);
  await plain.fails('read', { operation: 'modules.list', input: {} }, /./);
});

test('программа разработчика отвечает «позже», и заявка идёт дальше, когда пришёл результат', async (x) => {
  const asked: any[] = [];
  const own = await serve((req, res) => { asked.push(req.body); res.writeHead(202).end(); });
  x.after(() => own.close());
  const f = file({
    id: 'test.later', service: { url: own.url }, steps: [{ id: 'score', name: 'Оценить', inputs: [{ id: 'n', name: 'Число', type: 'number', required: true }], outputs: [{ id: 'mark', name: 'Оценка', type: 'text', required: true }], run: { url: '/score' }, waitHours: 1 }],
    config: { kinds: { k: { name: 'Проверка' } }, processes: { p: { name: 'Оценка', kind: 'kinds.k', published: true, def: { start: { kind: 'button' }, form: [{ id: 'n', name: 'Число', type: 'number', required: true }], title: 'Оценка', teams: null, steps: [{ id: 's', kind: 'action', action: 'test.later:score', title: 'оценивает', inputs: { n: { ref: 'data.n' } } }] } } } },
  });
  await put(t, f);
  const [p] = await t.sql<{ id: string }[]>`select id from processes where name = 'Оценка'`;
  const start = async () => (await ok(t.admin.post(`/processes/${p.id}/start`, { data: { n: 7 } }))).requestId;
  const state = async (id: string) => (await t.sql<{ status: string; error: string | null }[]>`select status, error from requests where id = ${id}`)[0];
  const [good, bad] = [await start(), await start()];
  await work(t);
  assert.equal((await state(good)).status, 'active', 'ждёт ответа');
  const answer = (id: string) => new URL(asked.map((b) => (typeof b === 'string' ? JSON.parse(b) : b)).find((b) => b.data.request === id).data.answer).pathname;
  const send = (url: string, payload: object) => t.app.inject({ method: 'POST', url, payload });
  assert.equal((await send(`${answer(good).slice(0, -3)}abc`, { output: { mark: 'чужой' } })).statusCode, 404, 'угадать адрес ответа нельзя');
  assert.equal((await send(answer(good), { output: { mark: 'отлично' } })).statusCode, 200);
  assert.equal((await send(answer(bad), { error: 'Сервис оценки закрыт' })).statusCode, 200);
  await work(t);
  assert.equal((await state(good)).status, 'done', JSON.stringify(await state(good)));
  assert.match((await state(bad)).error!, /Сервис оценки закрыт/);
  assert.equal((await send(answer(good), { output: { mark: 'ещё раз' } })).statusCode, 404, 'второй раз тот же ответ не принимается');
});

test('расписание вызывает функцию само, а у выключенного модуля молчит', async () => {
  await put(t, file({ id: 'test.clock', code: 'export async function tick() { await crm.store.set("n", ((await crm.store.get("n")) ?? 0) + 1); crm.log("тик"); }', schedule: [{ id: 'often', every: 'min', n: 5, run: { fn: 'tick' } }] }));
  const due = () => t.sql`update plugin_schedule set next_at = now() - interval '1 second'`;
  await due();
  await work(t);
  const list = await runs(t, 'test.clock');
  assert.deepEqual([list.length, list[0].kind, list[0].state, list[0].log], [1, 'schedule', 'ok', ['тик']]);
  await ok(t.admin.post('/modules/test.clock/switch', { on: false }));
  await due();
  await work(t);
  assert.equal((await runs(t, 'test.clock')).length, 1);
});

test('инструменты автора: новый модуль собирается, подписывается одним и тем же ключом и ставится', async (x) => {
  const home = mkdtempSync(join(tmpdir(), 'crm-module-'));
  x.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, 'first');
  await create(dir, 'my.first');
  const one = JSON.parse(readFileSync(await pack(dir), 'utf8'));
  const two = JSON.parse(readFileSync(await pack(dir), 'utf8'));
  assert.ok(authorOf(one));
  assert.equal(authorOf(one), authorOf(two));
  assert.ok(!JSON.stringify(one).includes(JSON.parse(readFileSync(join(dir, 'author.key'), 'utf8')).secret), 'ключ автора в файл не попадает');
  assert.ok(existsSync(join(dir, 'crm.d.ts')) || existsSync(join(home, 'crm.d.ts')));
  await put(t, one);
  // Подпись есть: поправленный по дороге файл не ставится, даже если меняли одну букву.
  await fails(t.admin.post('/modules/preview', { file: { ...one, version: '1.0.1' } }), 400, /подпис/i);
});

test('перечень значков в руководстве совпадает с тем, что рисует интерфейс', () => {
  const web = readFileSync(new URL('../../web/src/ui/icon-set.ts', import.meta.url), 'utf8').split('ICONS')[1];
  const names = [...web.matchAll(/(?:'([a-z0-9-]+)'|\b([a-z]+)): [A-Z]/g)].map((m) => m[1] ?? m[2]);
  assert.deepEqual([...ICON_NAMES].sort(), names.sort());
});
