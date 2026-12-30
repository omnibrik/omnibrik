// Скорость GET /me с группой «Мои процессы»: 100 процессов и 50 000 заявок. Числа печатаются, чтобы их было видно в отчёте.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { MINE } from '@crm/shared/menu';
import { emptyDef } from '@crm/shared/process';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let worker: Client;
before(async () => {
  t = await testApp();
  worker = await t.user({ roles: ['sales'], team: 'Команда 1' });
  const kindId = await t.id('process_kinds', (await t.sql`select name from process_kinds limit 1`)[0].name);
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${await t.id('roles', 'sales')}, 'kind', ${kindId}, '{"start":true,"watch":"own","edit":false}') on conflict (role_id, object, object_id) do update set rights = excluded.rights`;
  // Описание размером с настоящий большой процесс.
  const def = { ...emptyDef(), steps: [{ id: 'e', kind: 'end', label: 'Готово', outcome: 'ok' }], title: Array.from({ length: 4000 }, (_, i) => (i * 7919).toString(36)).join(' ') };
  await t.sql`insert into processes (kind_id, name, draft, published, created_by) select ${kindId}, 'Процесс ' || n, ${t.sql.json(def as never)}, 1, ${t.admin.id} from generate_series(1, 100) n`;
  await t.sql`insert into process_versions (process_id, version, name, def, published_by) select id, 1, name, draft, ${t.admin.id} from processes where name like 'Процесс %'`;
  await t.sql`insert into requests (process_id, version, title, status, starter_id, created_at)
    select (select array_agg(id) from processes where name like 'Процесс %')[1 + n % 100], 1, 'Заявка ' || n, 'done', case when n % 2 = 0 then ${worker.id}::uuid else ${t.admin.id}::uuid end, now() - make_interval(mins => n) from generate_series(1, 50000) n`;
  await t.sql`analyze`;
});
after(() => t.close());

/** Обычное время ответа: середина из многих. */
const usual = async (c: Client, times = 60): Promise<number> => {
  const list: number[] = [];
  for (let i = 0; i < times; i++) {
    const from = performance.now();
    assert.equal((await c.get('/me')).status, 200);
    list.push(performance.now() - from);
  }
  return list.toSorted((a, b) => a - b)[times / 2];
};
const ms = (n: number) => `${n.toFixed(1)} мс`;

test('обновление работающей системы: порядок сразу из заявок, старые процессы не помечены новыми', async (x) => {
  const sql = readFileSync(new URL('../migrations/610_my_processes.sql', import.meta.url), 'utf8');
  await t.sql`drop table process_visits`;
  const from = performance.now();
  await t.sql.unsafe(sql);
  x.diagnostic(`перенос при обновлении: ${ms(performance.now() - from)}`);
  await t.sql`insert into requests (process_id, version, title, status, starter_id) select id, 1, '', 'done', ${worker.id} from processes, generate_series(1, 500) where name = 'Процесс 77'`;
  await t.sql`drop table process_visits`;
  await t.sql.unsafe(sql);
  await usual(worker, 1);
  const cold = performance.now();
  const group = (await worker.get('/me')).body.menu.find((e: { mine?: object }) => e.mine);
  x.diagnostic(`первый показ всех 100 процессов после запуска сервера: ${ms(performance.now() - cold)}`);
  assert.equal(group.items[0].name, 'Процесс 77');
  assert.equal(group.items.length, MINE.limit + 1, 'частые процессы и «Все процессы»');
  assert.ok(!group.items.some((e: { fresh?: boolean }) => e.fresh));
});

test('100 процессов и 50 000 заявок: группа не замедляет GET /me', async (x) => {
  for (const [name, c] of [['сотрудник', worker], ['администратор', t.admin]] as const) {
    await t.admin.put('/menu', { items: [{ id: 'home', kind: 'page', page: 'home' }] });
    await usual(c, 20);
    const bare = await usual(c);
    await t.admin.del('/menu');
    const full = await usual(c);
    x.diagnostic(`${name}: без группы ${ms(bare)}, с группой ${ms(full)}`);
    assert.ok(full - bare < 15, `${name}: стало дольше на ${ms(full - bare)}`);
  }
});
