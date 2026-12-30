// Файл виден ровно тем, кому виден его объект: строка, заявка или сообщение.
import assert from 'node:assert/strict';
import { readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import type { Client, TestApp } from './helpers.ts';

const dir = resolve(import.meta.dirname, `.files-bases2-${process.pid}`);
process.env.CRM_DATA = dir;
const { testApp } = await import('./helpers.ts');
const { publish } = await import('./bricks-kit.ts');
const { kit, ok } = await import('./bases2-kit.ts');
const { emptyTrash } = await import('../src/modules/bases/trash.ts');
const { removeLostFiles } = await import('../src/modules/bases/files.ts');

let t: TestApp;
let k: ReturnType<typeof kit>;
before(async () => {
  t = await testApp();
  k = kit(t);
});
after(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});
const upload = async (c: Client, name: string): Promise<string> => {
  const form = new FormData();
  form.append('file', new Blob([name], { type: 'text/plain' }), name);
  const r = new Response(form);
  const x = await t.app.inject({ method: 'POST', url: '/api/files', headers: { cookie: c.cookie, 'x-crm': '1', 'content-type': r.headers.get('content-type')! }, payload: Buffer.from(await r.arrayBuffer()) });
  assert.equal(x.statusCode, 200, x.body);
  return x.json().id;
};
const sees = async (c: Client, id: string) => (await t.app.inject({ url: `/api/files/${id}`, headers: { cookie: c.cookie } })).statusCode === 200;
const who = async (id: string, people: Client[]) => Promise.all(people.map((c) => sees(c, id)));
const remove = async (id: string) => ok(await t.admin.del(`/rows/${id}`));
const links = (id: string) => t.sql`select row_id, request_id from file_links where file_id = ${id}`;

test('файл строки: видят те, кому видна строка и поле, а после замены, удаления и возврата связь верна', async () => {
  const base = await k.base('Договоры', [{ name: 'Скан', type: 'file' }, { name: 'Черновик', type: 'file' }]);
  const [own, lead, far] = [await t.user({ roles: ['sales'], team: 'Команда 1' }), await t.user({ roles: ['lead'], team: 'Команда 1' }), await t.user({ roles: ['lead'], team: 'Команда 2' })];
  await k.grant('sales', base.id, { view: 'own', create: true, edit: 'own', remove: 'own' });
  await k.grant('lead', base.id, { view: 'team', create: true, edit: 'team', remove: 'team', hidden: [base.f['Черновик']] });
  const [scan, draft] = [await upload(own, 'скан.txt'), await upload(own, 'черновик.txt')];
  assert.deepEqual(await who(scan, [own, lead, t.admin]), [true, false, false], 'ещё не прикреплён: только у загрузившего');
  const row = await k.add(own, base, { Название: 'Договор', Скан: [scan], Черновик: [draft] });
  assert.deepEqual(await who(scan, [own, lead, far, t.admin]), [true, true, false, true]);
  assert.deepEqual(await who(draft, [own, lead, far, t.admin]), [true, false, false, true], 'поле закрыто роли');
  const second = await upload(own, 'скан 2.txt');
  await k.edit(own, base, row.id, { Скан: [second] });
  assert.deepEqual([await who(scan, [lead, t.admin]), (await links(scan)).length], [[false, false], 0], 'прежний файл из строки убрали');
  assert.deepEqual(await who(second, [lead, far, t.admin]), [true, false, true]);
  // Один файл в двух строках: видно, если видна хотя бы одна.
  const shared = await k.add(t.admin, base, { Название: 'Общий', Скан: [second] });
  assert.equal((await links(second)).length, 2);
  await t.sql`update rows set team_id = (select id from teams where name = 'Команда 2') where id = ${shared.id}`;
  assert.deepEqual(await who(second, [lead, far]), [true, true]);
  await remove(row.id);
  await remove(shared.id);
  assert.deepEqual(await who(second, [lead, far, t.admin]), [false, false, false], 'строки в корзине');
  ok(await t.admin.post(`/rows/${row.id}/restore`));
  assert.deepEqual(await who(second, [lead, far, t.admin]), [true, false, true]);
  // Корзина очищена: связей нет, осиротевшие файлы стираются, нужные остаются.
  await remove(row.id);
  await t.sql`update rows set deleted_at = now() - interval '40 days' where id = ${row.id}`;
  await emptyTrash(t.sql);
  assert.deepEqual((await links(second)).map((l) => l.row_id), [shared.id]);
  await t.sql`update files set created_at = now() - interval '3 days', used_at = null`;
  await removeLostFiles(t.sql);
  assert.deepEqual((await t.sql`select id from files`).map((x) => x.id), [second]);
  assert.equal(readdirSync(resolve(dir, 'files'), { recursive: true, withFileTypes: true }).filter((x) => x.isFile() && !x.name.endsWith('.json')).length, 1);
});

test('файл заявки: видят участники и наблюдатели, файл в личном поле видит только тот, кто работает в заявке', async () => {
  const [seller, lead, far] = [await t.user({ roles: ['sales'], team: 'Команда 1' }), await t.user({ roles: ['lead'], team: 'Команда 1' }), await t.user({ roles: ['sales'], team: 'Команда 2' })];
  const process = await publish(t, { form: [{ id: 'act', name: 'Акт', type: 'file' }, { id: 'pass', name: 'Паспорт', type: 'file', personal: true }], title: 'Сделка', steps: [
    { id: 'check', kind: 'task', who: { kind: 'user', userId: seller.id }, action: 'проверяет', form: [], due: null, late: 'remind', watchers: [] } as never,
  ] });
  const starter = await t.user({ roles: ['sales'], team: 'Команда 1' });
  for (const role of ['sales', 'lead']) {
    ok(await t.admin.put('/grants', { roleId: await t.id('roles', role), object: 'process', objectId: process, rights: { start: true, watch: role === 'lead' ? 'team' : 'none', manage: 'none', report: 'none', edit: false } }));
  }
  const [act, pass] = [await upload(starter, 'акт.txt'), await upload(starter, 'паспорт.txt')];
  const { requestId } = ok(await starter.post(`/processes/${process}/start`, { data: { act: [act], pass: [pass] } }));
  assert.deepEqual((await links(act)).map((l) => l.request_id), [requestId]);
  assert.deepEqual(await who(act, [seller, lead, far, t.admin]), [true, true, false, true]);
  await t.sql`delete from grants where object = 'cap' and object_id = 'personal' and role_id = (select id from roles where key = 'lead')`;
  assert.deepEqual(await who(pass, [seller, lead, far, t.admin]), [true, false, false, true]);
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', 'personal', '{"on": true}' from roles where key = 'lead'`;
  assert.deepEqual(await who(pass, [lead, far]), [true, false]);
  await t.sql`update requests set data = data - 'act' where id = ${requestId}`;
  assert.deepEqual([(await links(act)).length, await who(act, [seller, lead])], [0, [false, false]]);
});

test('файл из обсуждения строки виден тем, кому видна строка', async () => {
  const base = await k.base('Сделки', [{ name: 'Сумма', type: 'number' }]);
  await k.grant('sales', base.id, { view: 'team', create: true, edit: 'own', remove: 'own' });
  const [a, b, c] = [await t.user({ roles: ['sales'], team: 'Команда 1' }), await t.user({ roles: ['sales'], team: 'Команда 1' }), await t.user({ roles: ['sales'], team: 'Команда 2' })];
  const row = await k.add(a, base, { Название: 'Сделка' });
  const file = await upload(a, 'письмо.txt');
  assert.deepEqual(await who(file, [a, b, c]), [true, false, false]);
  ok(await a.post(`/talk/rows/${row.id}`, { text: 'Смотрите', files: [file] }));
  assert.deepEqual(await who(file, [a, b, c]), [true, true, false]);
});

test('связи старых файлов переносит миграция', async () => {
  const base = await k.base('Архив', [{ name: 'Файл', type: 'file' }]);
  const file = await upload(t.admin, 'старый.txt');
  const row = await k.add(t.admin, base, { Файл: [file] });
  await t.sql`delete from file_links`;
  // Та же часть миграции, что заполняет таблицу по уже имеющимся строкам и заявкам.
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(resolve(import.meta.dirname, '../migrations/210_bases_more.sql'), 'utf8');
  const fill = [...text.matchAll(/^insert into file_links[\s\S]*?;$/gm)].map((m) => m[0]);
  assert.ok(fill.length >= 1);
  for (const q of fill) await t.sql.unsafe(q);
  assert.deepEqual((await links(file)).map((l) => l.row_id), [row.id]);
});
