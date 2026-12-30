// Скорость на большой базе. Числа печатаются, чтобы их было видно в отчёте.
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import type { TestApp } from './helpers.ts';

const dir = resolve(import.meta.dirname, `.files-${process.pid}`);
process.env.CRM_DATA = dir;
const { testApp } = await import('./helpers.ts');

let t: TestApp;
let base: string;
before(async () => {
  t = await testApp();
  base = (await t.admin.post('/bases', { name: 'Большая' })).body.id;
  const field = (id: string, name: string, type: string, config: object, position: number) => t.sql`insert into fields (id, base_id, name, type, config, position) values (${id}, ${base}, ${name}, ${type}, ${t.sql.json(config as never)}, ${position})`;
  await field('b_name', 'Имя', 'text', {}, 1);
  await field('b_phone', 'Телефон', 'phone', {}, 2);
  await field('b_status', 'Статус', 'list', { options: ['a', 'b', 'c', 'd'].map((id) => ({ id, label: `Статус ${id}` })) }, 3);
  await field('b_sum', 'Сумма', 'number', {}, 4);
  await field('b_date', 'Дата', 'date', {}, 5);
  await field('b_note', 'Заметка', 'long', {}, 6);
  await t.sql`update fields set required = false where base_id = ${base}`;
  await t.sql`update bases set title_field = 'b_name', next_no = 100001 where id = ${base}`;
  await t.sql`insert into rows (base_id, no, owner_id, created_at, data)
    select ${base}, n, ${t.admin.id}, now() - make_interval(secs => n), jsonb_build_object('b_name', 'Клиент ' || (n * 7919 % 100000), 'b_phone', '+1201' || lpad(n::text, 7, '0'),
      'b_status', (array['a','b','c','d'])[1 + n % 4], 'b_sum', n * 31 % 5000, 'b_date', (date '2025-01-01' + (n % 700))::text, 'b_note', 'Перезвонить позже, интересуется подпиской номер ' || n)
    from generate_series(1, 100000) n`;
  await t.sql`analyze rows`;
});
after(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

test('100 000 строк: каждый запрос быстрее секунды', async () => {
  const c = (field: string, op: string, value: unknown) => ({ id: field, field, op, value });
  const cases: [string, object][] = [
    ['открытие базы', {}],
    ['прокрутка в конец', { offset: 99_900 }],
    ['фильтр и порядок', { filter: { match: 'all', items: [c('b_status', 'eq', 'b'), c('b_sum', 'gt', 1000)] }, sort: [{ field: 'b_name' }] }],
    ['три условия, порядок по дате', { filter: { match: 'any', items: [c('b_name', 'has', '99'), c('b_date', 'gte', '2026-06-01'), c('b_sum', 'lt', 50)] }, sort: [{ field: 'b_date', desc: true }, { field: 'b_sum' }], offset: 20_000 }],
    ['порядок по списку', { sort: [{ field: 'b_status' }, { field: 'b_name' }] }],
    ['группировка', { group: 'b_status', sort: [{ field: 'b_sum' }] }],
    ['поиск', { search: 'клиент 999' }],
    ['поиск без результата', { search: 'такого нет' }],
  ];
  for (const [name, body] of cases) {
    const times: number[] = [];
    let total = 0;
    for (let i = 0; i < 3; i++) {
      const from = performance.now();
      const r = await t.admin.post(`/bases/${base}/query`, body);
      times.push(performance.now() - from);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      total = r.body.total;
    }
    console.log(`${name}: ${times.map((x) => Math.round(x)).join(', ')} мс, найдено ${total}`);
    assert.ok(Math.max(...times) < 1000, name);
  }
});

test('импорт 10 000 строк: меньше минуты, сервер отвечает другим', async () => {
  const lines = ['Имя;Телефон;Статус;Сумма;Дата;Заметка'];
  for (let i = 1; i <= 10_000; i++) lines.push(`Новый ${i};+1202${String(i).padStart(7, '0')};Статус ${'abcd'[i % 4]};${i},5;0${(i % 9) + 1}.05.2026;Текст ${i}`);
  const form = new FormData();
  form.append('file', new Blob([lines.join('\n')]), 'много.csv');
  const r = new Response(form);
  const from = performance.now();
  const up = (await t.app.inject({ method: 'POST', url: `/api/bases/${base}/import`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'content-type': r.headers.get('content-type')! }, payload: Buffer.from(await r.arrayBuffer()) })).json();
  const columns = up.columns.map((c: any) => ({ index: c.index, fieldId: c.fieldId }));
  const check = await t.admin.post(`/imports/${up.id}/check`, { columns, mode: 'skip', dedupe: 'b_phone' });
  assert.deepEqual([check.body.create, check.body.errorCount], [10_000, 0]);
  const checked = performance.now();
  const run = async (id: string, mode: string) => {
    const start = performance.now();
    assert.equal((await t.admin.post(`/imports/${id}/run`, { columns, mode, dedupe: 'b_phone' })).status, 200);
    let slowest = 0;
    for (;;) {
      const ask = performance.now();
      const x = (await t.admin.get(`/imports/${id}`)).body;
      slowest = Math.max(slowest, performance.now() - ask);
      if (x.status !== 'running') return { x, time: performance.now() - start, slowest };
      await new Promise((done) => setTimeout(done, 25));
    }
  };
  const a = await run(up.id, 'skip');
  assert.deepEqual([a.x.status, a.x.report.created], ['done', 10_000]);
  console.log(`загрузка и проверка ${Math.round(checked - from)} мс, создание ${Math.round(a.time)} мс, самый долгий ответ за это время ${Math.round(a.slowest)} мс`);
  const again = (await t.app.inject({ method: 'POST', url: `/api/bases/${base}/import`, headers: { cookie: t.admin.cookie, 'x-crm': '1', 'content-type': r.headers.get('content-type')! }, payload: Buffer.from(await new Response(form, { headers: { 'content-type': r.headers.get('content-type')! } }).arrayBuffer()) })).json();
  if (again.id) {
    const b = await run(again.id, 'update');
    assert.deepEqual([b.x.status, b.x.report.updated], ['done', 10_000], JSON.stringify(b.x));
    console.log(`обновление 10 000 строк ${Math.round(b.time)} мс, самый долгий ответ ${Math.round(b.slowest)} мс`);
    assert.ok(b.time < 60_000);
  }
  assert.ok(checked - from + a.time < 60_000);
  assert.ok(a.slowest < 1000);
});

test('формула на 110 000 строк и выгрузка', async () => {
  let from = performance.now();
  const made = await t.admin.post(`/bases/${base}/fields`, { name: 'Комиссия', type: 'formula', expr: '{b_sum} * 2%' });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  console.log(`новая формула ${Math.round(performance.now() - from)} мс`);
  from = performance.now();
  const csv = await t.admin.post(`/bases/${base}/export`, { format: 'csv' });
  assert.equal((csv.body as string).split('\r\n').length, 110_002);
  console.log(`выгрузка csv ${Math.round(performance.now() - from)} мс`);
});
