// Три настоящих процесса сервера на одной базе, и одну кнопку нажали во всех сразу: утвердить, выплатить, закрыть месяц, собрать документ, закрыть сделку.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { emptyCommission } from '@crm/shared/motivation';
import { createRow } from '../src/core/rows.ts';
import type { Client, Reply } from './helpers.ts';
import { DEAL, publish } from './motivation-kit.ts';
import { ok, savePaper, shop, testApp, type TestApp } from './papers-kit.ts';

let t: TestApp;
let dir = '';
let dbName = '';
const running: { child: ChildProcess; gone: Promise<unknown> }[] = [];
const freePort = () => new Promise<number>((done) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address() as AddressInfo;
    s.close(() => done(port));
  });
});
type Call = (method: string, url: string, as: Client, body?: unknown) => Promise<Reply>;
async function serve(): Promise<Call> {
  const port = await freePort();
  const child = spawn(process.execPath, [resolve(import.meta.dirname, '../src/main.ts')], { env: { ...process.env, CRM_DB: dbName, CRM_DATA: dir, CRM_PORT: String(port), CRM_PROCESSES: '1', CRM_DB_POOL: '4' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let text = '';
  for (const out of [child.stdout!, child.stderr!]) out.on('data', (x) => (text += x));
  running.push({ child, gone: new Promise((done) => child.on('exit', done)) });
  for (let i = 0; !/Сервер работает/.test(text); i++) {
    assert.ok(i < 1200 && child.exitCode === null, `сервер не запустился:\n${text.slice(-1500)}`);
    await sleep(50);
  }
  return async (method, url, as, body) => {
    const r = await fetch(`http://127.0.0.1:${port}/api${url}`, { method, headers: { cookie: as.cookie, 'x-crm': '1', connection: 'close', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
}
before(async () => {
  dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  t = await testApp();
  [{ name: dbName }] = await t.sql<{ name: string }[]>`select current_database() as name`;
  await t.sql`update rate_sets set sources = '{}'`;
  await ok(t.admin.put('/finance/main', { currency: 'USD' }));
});
after(async () => {
  for (const s of running) if (s.child.connected) s.child.send('stop');
  await Promise.all(running.map((s) => s.gone));
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

test('одна кнопка во всех процессах сразу срабатывает один раз', { timeout: 150_000 }, async (c) => {
  const [fin, find, ann] = [await t.user({ roles: ['finance'] }), await t.user({ roles: ['findir'] }), await t.user({ roles: ['sales'] })];
  const account = (await ok(find.post('/finance/accounts', { name: 'Счёт', currency: 'USD', opening: 100_000 }))).id as string;
  const staff = await t.id('bases', 'staff');
  await t.sql.begin((tx) => createRow(tx, staff, { st_name: 'Анна', st_status: 'works', st_user: ann.id, st_rate: '1000' }, { userId: null }));
  await t.sql`update row_history set at = '2026-01-01'`;
  const s = await shop(t);
  await s.item('Стол', 1, 100, 'USD');
  const paper = await savePaper(t, s.invoice({ title: 'Счёт {{doc.no}}' }, [{ id: 'h', kind: 'heading', text: '{{doc.no}}', size: 'big', align: 'left' }]));
  const deal = await publish(t, 'Сделка', DEAL);
  const rule = (await ok(t.admin.post('/motivation/rules', { name: 'Десятая', def: { ...emptyCommission(), processes: [deal], of: ['data.sum'], who: 'starter', rate: 10, limit: 25, limitCurrency: 'USD' } }))).id as string;
  await ok(t.admin.post(`/motivation/rules/${rule}/on`));
  const all = await Promise.all([serve(), serve(), serve()]);
  /** Одно и то же из всех процессов, по два раза из каждого. */
  const press = (method: string, url: string, as: Client, body?: unknown) => Promise.all([...all, ...all].map((call) => call(method, url, as, body)));
  const good = (list: Reply[]) => list.filter((r) => r.status === 200).length;

  await c.test('ведомость: собрать, утвердить, выплатить', async () => {
    const built = await press('POST', '/finance/payrolls', fin, { month: '2026-10' });
    assert.ok(built.every((r) => r.status < 500), JSON.stringify(built));
    assert.equal((await t.sql`select 1 from payrolls`).length, 1);
    const sheet = async () => (await ok(fin.get('/finance/payrolls/2026-10'))).payroll;
    const { id } = await sheet();
    assert.equal(good(await press('POST', `/finance/payrolls/${id}/review`, fin)), 1);
    assert.equal(good(await press('POST', `/finance/payrolls/${id}/approve`, find, { rev: (await sheet()).rev })), 1);
    assert.equal(good(await press('POST', `/finance/payrolls/${id}/pay`, fin, { accountId: account })), 1);
    assert.deepEqual((await t.sql`select amount from operations`).map((o) => o.amount), [100_000]);
  });
  await c.test('операция и закрытие месяца: после закрытия в нём ничего не появляется', async () => {
    const sales = await t.id('categories', 'sales');
    const income = () => press('POST', '/finance/operations', fin, { kind: 'income', date: '2026-09-15', accountId: account, categoryId: sales, amount: 1 });
    const [ops, closed] = await Promise.all([income(), press('POST', '/finance/months/2026-09/close', find)]);
    assert.equal(good(closed), 1);
    const count = async () => (await t.sql`select 1 from operations where date = '2026-09-15'`).length;
    assert.equal(await count(), good(ops));
    const before = await count();
    assert.equal(good(await income()), 0);
    assert.equal(await count(), before);
  });
  await c.test('отмена одной операции: деньги возвращаются один раз', async () => {
    const [op] = await t.sql`select id from operations where amount = 100000`;
    assert.equal(good(await press('POST', `/finance/operations/${op.id}/cancel`, fin, { reason: 'Проверка' })), 1);
    assert.equal((await t.sql`select status from payrolls`)[0].status, 'approved');
  });
  await c.test('документы: восемнадцать номеров подряд без повторов и пропусков', async () => {
    const made = (await Promise.all([1, 2, 3].map(() => press('POST', '/documents', t.admin, { paperId: paper, rowId: s.order })))).flat();
    assert.ok(made.every((r) => r.status === 200), JSON.stringify(made.find((r) => r.status !== 200)));
    assert.deepEqual(made.map((r) => Number(r.body.number.slice(-4))).sort((a, b) => a - b), Array.from({ length: 18 }, (_, i) => i + 1));
  });
  await c.test('сделки закрыли разом: месячный предел комиссии не превышен', async () => {
    const started = await Promise.all(Array.from({ length: 6 }, (_, i) => all[i % 3]('POST', `/processes/${deal}/start`, ann, { data: { cur: 'USD', sum: '100' } })));
    const tasks = (await ok(ann.get('/tasks'))) as { id: string; requestId: string }[];
    await Promise.all(started.map((r, i) => all[i % 3]('POST', `/tasks/${tasks.find((x) => x.requestId === r.body.requestId)!.id}/complete`, ann, { data: {} })));
    const paid = async () => t.sql`select a.amount from commissions c join accruals a on a.id = c.accrual_id where c.user_id = ${ann.id}`;
    for (let i = 0; i < 200 && (await t.sql`select 1 from commissions`).length < 6; i++) await sleep(50);
    assert.deepEqual((await paid()).map((x) => x.amount).sort((a, b) => a - b), [500, 1000, 1000]);
  });
});
