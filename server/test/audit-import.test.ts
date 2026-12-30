// Файл с тысячами номеров не должен рассказать, чьи они: что видит загружающий, решает компания, а каждая сверка со скрытым полем на счету и в журнале.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { forgetHits } from '../src/core/bus.ts';
import { NOBODY } from './guard-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import type { BaseGrant } from '@crm/shared/rights';

let t: TestApp;
let base: string;
let n = 0;
const ok = <T = any>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
async function person(rights: Partial<BaseGrant>): Promise<Client> {
  const [r] = await t.sql<{ id: string }[]>`insert into roles (name) values (${`Импорт ${++n}`}) returning id`;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, 'base', ${base}, ${t.sql.json({ ...NOBODY, view: 'own', create: true, edit: 'own', import: true, ...rights } as never)})`;
  const c = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${c.id}, ${r.id})`;
  return c;
}
/** Все номера, у которых неизвестны только закрытые знаки. Чужой клиент среди них один. */
const guesses = (count: number, from = 0) => Array.from({ length: count }, (_, i) => `+1202555${String((from + i) % 10_000).padStart(4, '0')}`);
const COLUMNS = { Имя: 'i_name', Телефон: 'i_phone', Заметка: 'i_note' } as const;
async function upload(c: Client, head: (keyof typeof COLUMNS)[], lines: string[][]) {
  const form = new FormData();
  form.append('file', new Blob([[head, ...lines].map((r) => r.join(';')).join('\n')]), 'номера.csv');
  const r = new Response(form);
  const x = await t.app.inject({ method: 'POST', url: `/api/bases/${base}/import`, headers: { cookie: c.cookie, 'x-crm': '1', 'content-type': r.headers.get('content-type')! }, payload: Buffer.from(await r.arrayBuffer()) });
  assert.equal(x.statusCode, 200, x.body);
  return { id: x.json().id as string, columns: head.map((name, index) => ({ index, fieldId: COLUMNS[name] })) };
}
async function finish(c: Client, id: string) {
  for (let i = 0; i < 500; i++) {
    const x = ok(await c.get(`/imports/${id}`));
    if (x.status !== 'running') return x;
    await new Promise((go) => setTimeout(go, 20));
  }
  throw new Error('импорт не закончился');
}
const choose = async (value: string) => ok(await t.admin.put('/choices/importTwins', { value }));

before(async () => {
  t = await testApp();
  [{ id: base }] = await t.sql<{ id: string }[]>`insert into bases (name) values ('Клиенты загрузки') returning id`;
  for (const [id, name, type, config, unique, required] of [['i_name', 'Имя', 'text', {}, false, true], ['i_phone', 'Телефон', 'phone', { mask: 4 }, true, false], ['i_note', 'Заметка', 'text', {}, false, false]] as const) {
    await t.sql`insert into fields (id, base_id, name, type, config, is_unique, required) values (${id}, ${base}, ${name}, ${type}, ${t.sql.json(config)}, ${unique}, ${required})`;
  }
  await t.sql`update bases set title_field = 'i_name' where id = ${base}`;
  for (let i = 1; i <= 4; i++) ok(await t.admin.post(`/bases/${base}/rows`, { data: { i_name: `Клиент ${i}`, i_phone: `+1202555014${i}` } }));
});
after(() => t.close());

test('проверка файла говорит только, сколько номеров уже есть, и пишет об этом в журнал', async () => {
  const u = await person({});
  const file = await upload(u, ['Имя', 'Телефон'], guesses(2000).map((p, i) => [`Человек ${i}`, p]));
  const check = ok(await u.post(`/imports/${file.id}/check`, { columns: file.columns, mode: 'create' }));
  assert.deepEqual([check.create, check.errorCount], [1996, 4]);
  assert.deepEqual(check.errors.map((e: any) => [e.line, e.n, e.column]), [[0, 4, 'Телефон']], JSON.stringify(check.errors));
  assert.doesNotMatch(JSON.stringify(check), /№/);
  const [seen] = await t.sql`select title, data from audit_log where user_id = ${u.id} and action = 'import_check'`;
  assert.deepEqual([seen?.title, seen?.data.fields, seen?.data.found], ['Клиенты загрузки', ['Телефон'], 4]);
  // Перенос отвечает так же: иначе строки назвал бы его отчёт.
  ok(await u.post(`/imports/${file.id}/run`, { columns: file.columns, mode: 'create' }));
  const { report } = await finish(u, file.id);
  assert.deepEqual([report.created, report.errorCount], [1996, 4]);
  assert.ok(report.errors.every((e: any) => e.line === 0) && !JSON.stringify(report).includes('№'), JSON.stringify(report.errors));
  await t.sql`delete from rows where base_id = ${base} and owner_id = ${u.id}`;
});
test('совпавшую строку не выдают и ошибки в других колонках', async () => {
  const u = await person({ edit: 'all', view: 'own' });
  const phones = guesses(60, 120);
  // Имени в файле нет: «обязательное поле не заполнено» получили бы все, кроме совпавших.
  const bare = await upload(u, ['Телефон'], phones.map((p) => [p]));
  for (const mode of ['skip', 'update']) {
    const r = ok(await u.post(`/imports/${bare.id}/check`, { columns: bare.columns, mode, dedupe: 'i_phone' }));
    assert.deepEqual([r.errorCount, r.skip + r.update], [56, 4], mode);
    assert.deepEqual(r.errors.map((e: any) => [e.line, e.n, e.column]), [[0, 56, 'Имя']], `${mode}: ${JSON.stringify(r.errors)}`);
  }
  // Каждый номер в файле дважды: повтор внутри файла виден у всех одинаково.
  const twice = await upload(u, ['Имя', 'Телефон'], phones.flatMap((p) => [['Первый', p], ['Второй', p]]));
  const r = ok(await u.post(`/imports/${twice.id}/check`, { columns: twice.columns, mode: 'create' }));
  assert.equal(new Set(r.errors.filter((e: any) => e.line).map((e: any) => e.line)).size, 60, JSON.stringify(r.errors.slice(0, 5)));
});
test('подбор большими файлами упирается в тот же предел, что и поиск, а перепроверка своего файла нет', async () => {
  forgetHits();
  const u = await person({});
  const list = guesses(4000);
  const first = await upload(u, ['Имя', 'Телефон'], list.map((p) => ['Кто-то', p]));
  for (let i = 0; i < 12; i++) ok(await u.post(`/imports/${first.id}/check`, { columns: first.columns, mode: i % 2 ? 'create' : 'skip', dedupe: 'i_phone' }));
  let files = 1;
  for (let size = 2000; files < 20; files++, size = Math.max(60, size >> 1)) {
    const f = await upload(u, ['Имя', 'Телефон'], list.slice(0, size).map((p) => ['Кто-то', p]));
    const r = await u.post(`/imports/${f.id}/check`, { columns: f.columns, mode: 'create' });
    if (r.status === 429) break;
    ok(r);
  }
  assert.ok(files >= 3 && files <= 6, `остановили после ${files}`);
  // Человек, который подбирает, виден тем, кто следит за журналом.
  const [alert] = await t.sql`select reasons from view_alerts where user_id = ${u.id}`;
  assert.equal(alert?.reasons[0].kind, 'guess');
  // Файл без скрытых колонок загружается и дальше.
  const plain = await upload(u, ['Имя'], [['Новый человек']]);
  assert.equal(ok(await u.post(`/imports/${plain.id}/check`, { columns: plain.columns, mode: 'create' })).create, 1);
});
test('обновление по скрытому полю не подбирает номера видимых строк', async () => {
  forgetHits();
  const u = await person({ view: 'all', edit: 'all' });
  const file = await upload(u, ['Телефон', 'Заметка'], guesses(1000).map((p) => [p, p]));
  const plan = { columns: file.columns, mode: 'update', dedupe: 'i_phone' };
  assert.equal((await u.post(`/imports/${file.id}/run`, plan)).status, 400, 'почти весь файл мимо');
  assert.equal((await t.sql`select count(*)::int as n from rows where base_id = ${base} and data ? 'i_note'`)[0].n, 0);
  // Обычная сверка своих клиентов работает: нашлись все.
  const fair = await upload(u, ['Телефон', 'Заметка'], [1, 2, 3].map((i) => [`+1202555014${i}`, 'Из файла']));
  ok(await u.post(`/imports/${fair.id}/run`, { ...plan, columns: fair.columns }));
  assert.equal((await finish(u, fair.id)).report.updated, 3);
});
test('ответ «номера строк» возвращает прежний отчёт, меняет его только администратор, а кому открыто скрытое, тот видит всё', async () => {
  forgetHits();
  const [u, open] = [await person({}), await person({ reveal: 'all', view: 'all' })];
  const [r] = await t.sql<{ id: string }[]>`insert into roles (name) values ('Настройщик загрузки') returning id`;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, 'cap', 'settings', 'true')`;
  const tuner = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${tuner.id}, ${r.id})`;
  assert.equal((await tuner.put('/choices/importTwins', { value: 'rows' })).status, 403);
  const errors = async (c: Client) => {
    const f = await upload(c, ['Имя', 'Телефон'], guesses(10, 138).map((p) => ['Кто-то', p]));
    return ok(await c.post(`/imports/${f.id}/check`, { columns: f.columns, mode: 'create' })).errors as { line: number; message: string }[];
  };
  assert.deepEqual((await errors(open)).map((e) => e.line), [5, 6, 7, 8]);
  await choose('rows');
  const told = await errors(u);
  assert.deepEqual(told.map((e) => e.line), [5, 6, 7, 8]);
  assert.match(told[0].message, /в строке № 1/);
  assert.equal((await t.sql`select 1 from audit_log where user_id = ${u.id} and action = 'import_check'`).length, 1, 'в журнале при любом ответе');
  await choose('count');
});
