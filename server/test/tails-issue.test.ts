// Заявка вернулась на шаг «Выдать строки»: прежние строки остаются или меняются на другие, как решил автор шага.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fullAccess } from '@crm/shared/operations';
import { everything } from '@crm/shared/fields';
import type { IssueStep, ProcessDef } from '@crm/shared/process';
import { agent } from './agent-kit.ts';
import { draft, each, makeBase, ok, publish, start, testApp, turn, type TestApp } from './bricks-kit.ts';

let t: TestApp;
let b: TestApp;
before(async () => {
  t = await testApp();
  b = await testApp({ empty: true });
});
after(async () => {
  await t?.close();
  await b?.close();
});

const issue = (baseId: string, o: Partial<IssueStep> = {}): IssueStep => ({ id: 'i', kind: 'issue', filter: everything, who: { kind: 'starter' }, perTake: 2, perDay: null, repeat: 'once', scope: [], cooldownDays: null, order: 'old', returnHours: null, short: 'partial', exclusive: true, editable: [], baseId, ...o });
/** Выдача и решение, отказ в котором возвращает заявку на выдачу. */
const flow = (step: IssueStep): Partial<ProcessDef> => ({ steps: [step, { id: 'ok', kind: 'approval', who: { kind: 'starter' }, action: 'решает', form: [], mode: 'one', due: null, reject: 'i', watchers: [] }] });
const rowsBase = async (n: number) => {
  const base = await makeBase(t, { Имя: { type: 'text' } });
  const ids: string[] = [];
  for (let i = 1; i <= n; i++) ids.push(await base.add({ Имя: `Строка ${i}` }));
  return { ...base, ids };
};
const given = async (requestId: string, ids: string[]) => {
  const list = await t.sql<{ id: number; row_id: string; status: string }[]>`select id, row_id, status from issued_rows where request_id = ${requestId} order by id`;
  return list.map((x) => `${ids.indexOf(x.row_id) + 1} ${x.status}`);
};
const refuse = async (requestId: string) => {
  const [task] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${requestId} and status = 'open'`;
  await ok(t.admin.post(`/tasks/${task.id}/decide`, { ok: false, comment: 'Не то' }));
  await turn(t);
};
const history = async (requestId: string) => (await t.sql<{ text: string }[]>`select text from request_log where request_id = ${requestId} order by id`).map((x) => x.text).join('\n');

test('обычно выданное остаётся, а новое добавляется', async () => {
  const { id, ids } = await rowsBase(5);
  const r = await start(t.admin, await publish(t, flow(issue(id))));
  assert.deepEqual(await given(r, ids), ['1 active', '2 active']);
  await refuse(r);
  assert.deepEqual(await given(r, ids), ['1 active', '2 active', '3 active', '4 active']);
  assert.doesNotMatch(await history(r), /вернулись в базу/);
});

test('«забрать и выдать заново»: сначала другие строки, прежние только если других не хватило, обработанное остаётся', async () => {
  const { id, ids } = await rowsBase(5);
  const r = await start(t.admin, await publish(t, flow(issue(id, { renew: true, perTake: 3 }))));
  assert.deepEqual(await given(r, ids), ['1 active', '2 active', '3 active']);
  const [first] = await t.sql<{ id: number }[]>`select id from issued_rows where request_id = ${r} order by id limit 1`;
  await ok(t.admin.post(`/issued/${first.id}/done`));
  await refuse(r);
  assert.deepEqual(await given(r, ids), ['1 done', '2 returned', '3 returned', '4 active', '5 active', '2 active']);
  assert.match(await history(r), /прежние строки вернулись в базу: 2 строки/);
  const [{ steps }] = await t.sql<{ steps: any }[]>`select steps from requests where id = ${r}`;
  assert.deepEqual(steps.i.rowIds.map((x: string) => ids.indexOf(x) + 1), [4, 5, 2], 'дальше по процессу идут новые строки');
});

test('дневной предел: обмен в той же заявке его не тратит, а другая заявка получает своё', async () => {
  const { id, ids } = await rowsBase(8);
  const p = await publish(t, flow(issue(id, { renew: true, perDay: 2 })));
  const r = await start(t.admin, p);
  await refuse(r);
  assert.deepEqual((await given(r, ids)).slice(2), ['3 active', '4 active']);
  const other = await start(t.admin, p);
  assert.deepEqual(await given(other, ids), [], 'человек уже видел сегодня четыре строки из двух разрешённых');
});

test('строку, чей секрет клиент уже получил, не забирают', async () => {
  const base = await makeBase(t, { Имя: { type: 'text' }, Ключ: { type: 'secret' } });
  const ids = [await base.add({ Имя: 'а', Ключ: 'КЛЮЧ-1' }), await base.add({ Имя: 'б', Ключ: 'КЛЮЧ-2' }), await base.add({ Имя: 'в', Ключ: 'КЛЮЧ-3' }), await base.add({ Имя: 'г', Ключ: 'КЛЮЧ-4' })];
  const r = await start(t.admin, await publish(t, flow(issue(base.id, { renew: true }))));
  await t.sql`insert into secret_handouts (request_id, sealed_id, field, way) select ${r}, (data -> ${base.f.Ключ}::text ->> 'secret')::uuid, 'Ключ', 'page' from rows where id = ${ids[0]}`;
  await refuse(r);
  assert.deepEqual(await given(r, ids), ['1 active', '2 returned', '3 active', '4 active']);
});

test('строк не хватает и шаг ждёт: добавленное руководителем не забирают при каждой новой попытке', async () => {
  const { id, ids, add } = await rowsBase(2);
  const r = await start(t.admin, await publish(t, flow(issue(id, { renew: true, short: 'wait' }))));
  // Одну из прежних строк тем временем убрали, поэтому на две не наберётся.
  await t.sql`update rows set deleted_at = now() where id = ${ids[0]}`;
  await refuse(r);
  assert.deepEqual(await given(r, ids), ['1 returned', '2 returned']);
  const [row] = await t.sql`select row_id, base_id, process_id, request_id, step_id, user_id, scope_key from issued_rows where request_id = ${r} order by id desc limit 1`;
  await t.sql`insert into issued_rows ${t.sql(row as never)}`;
  await t.sql`update timers set fire_at = now() where request_id = ${r} and done_at is null`;
  await turn(t);
  assert.deepEqual(await given(r, ids), ['1 returned', '2 returned', '2 active']);
  ids.push(await add({ Имя: 'Новая' }), await add({ Имя: 'Ещё одна' }));
  await t.sql`update timers set fire_at = now() where request_id = ${r} and done_at is null`;
  await turn(t);
  assert.deepEqual((await given(r, ids)).slice(2), ['2 active', '3 active', '4 active']);
});

test('внутри «Для каждой строки» такой ответ не публикуется', async () => {
  const { id } = await rowsBase(1);
  const p = await draft(t, { steps: [each({ id: 'all', baseId: id, steps: [issue(id, { renew: true })] })] });
  assert.match(await p.issues(), /i: Внутри «Для каждой строки» забрать прежние строки нельзя/);
});

test('документ настройки переносит ответ, агент меняет его и видит обмен в прогоне', async () => {
  const { id } = await rowsBase(1);
  const p = await publish(t, flow(issue(id, { renew: true })));
  const [{ name }] = await t.sql<{ name: string }[]>`select name from processes where id = ${p}`;
  const doc = await ok(t.admin.post('/config/export', {}));
  const plan = await ok(b.admin.post('/config/plan', { doc, publish: true }));
  assert.deepEqual(plan.problems, []);
  await ok(b.admin.post('/config/apply', { doc, publish: true, stamp: plan.stamp }));
  const [there] = await b.sql<{ renew: string }[]>`select v.def #>> '{steps,0,renew}' as renew from processes p join process_versions v on v.process_id = p.id and v.version = p.published where p.name = ${name}`;
  assert.equal(there.renew, 'true');

  const ai = await agent(t, t.admin, { full: { ...fullAccess(), ask: [] } });
  assert.match((await ai.call('get_guide', { topic: 'issue' })).text, /renew/);
  const walk = await ai.ok('simulate_process', { process: name, answers: { ok: [{ approve: false }, { approve: true }] } });
  assert.match(JSON.stringify(walk), /Прежние строки вернутся в базу\. Выдано заново: 2/);
  const now = await ai.ok('get_process', { process: name });
  await ai.ok('update_process', { process: name, rev: now.rev, edits: [{ do: 'set', step: 'i', values: { renew: false } }] });
  const [{ draft: left }] = await t.sql<{ draft: ProcessDef }[]>`select draft from processes where id = ${p}`;
  assert.equal((left.steps[0] as IssueStep).renew, false);
});

test('строк дали меньше, чем просил шаг: исполнитель видит это на своей задаче и на своём языке', async () => {
  const { id } = await rowsBase(3);
  const p = await publish(t, flow(issue(id)));
  const seen = async (requestId: string, lang = 'ru') => {
    const [task] = await t.sql<{ id: string }[]>`select id from tasks where request_id = ${requestId} and status = 'open'`;
    return JSON.parse((await t.app.inject({ method: 'GET', url: `/api/tasks/${task.id}`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'x-lang': lang } })).body);
  };
  assert.equal((await seen(await start(t.admin, p))).lacking, undefined, 'дали сколько просили');
  const some = await start(t.admin, p);
  assert.match((await seen(some)).lacking.join(), /^в базе «База \d+» подходит 1 из 2$/);
  assert.match((await seen(some, 'en')).lacking.join(), /^“База \d+” has 1 of 2 suitable records$/);
  const none = await seen(await start(t.admin, p));
  assert.deepEqual([none.issued, none.lacking.length], [[], 1]);
});
