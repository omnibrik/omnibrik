import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { BLOCK_IDS, type Cabinet, type CabinetSettings, type CabinetSetup, type Mode } from '@crm/shared/cabinet';
import { notify } from '../src/core/events.ts';
import { createRow } from '../src/core/rows.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';
import { ok } from './motivation-kit.ts';

let t: TestApp;
let [ann, hr]: Client[] = [];
let card = '';
let setup: CabinetSetup;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

const mine = async (who = ann) => ok(await who.get<Cabinet>('/cabinet'));
const modeOf = (c: Cabinet, id: string) => c.fields.find((f) => f.field.id === id)?.mode;
const put = (data: object, who = ann) => who.put('/cabinet/fields', { data });
const row = async () => (await t.sql`select data from rows where id = ${card}`)[0].data;
/** Меняет отдельные режимы, остальное оставляет как есть. */
async function tune(fields: Record<string, Mode>, more: { blocks?: Partial<Record<string, Mode>>; roles?: CabinetSettings['roles'] } = {}) {
  const { settings: s } = ok(await t.admin.get<CabinetSetup>('/settings/cabinet'));
  return t.admin.put('/settings/cabinet', {
    blocks: s.blocks.map((b) => ({ ...b, mode: more.blocks?.[b.id] ?? b.mode })), fields: s.fields.map((f) => ({ ...f, mode: fields[f.id] ?? f.mode })), roles: more.roles ?? s.roles,
  });
}
async function photo(who: Client, bytes: Buffer, type = 'image/png') {
  const edge = 'edge-of-the-form';
  const payload = Buffer.concat([Buffer.from(`--${edge}\r\ncontent-disposition: form-data; name="file"; filename="me.png"\r\ncontent-type: ${type}\r\n\r\n`), bytes, Buffer.from(`\r\n--${edge}--\r\n`)]);
  const r = await t.app.inject({ method: 'POST', url: '/api/cabinet/photo', headers: { cookie: who.cookie, 'x-crm': '1', 'content-type': `multipart/form-data; boundary=${edge}` }, payload });
  return { status: r.statusCode, body: r.json() };
}
const decide = async (requestId: string, yes: boolean) => {
  await t.settle();
  const task = ok<any>(await hr.get('/tasks')).find((x: any) => x.requestId === requestId);
  assert.ok(task, 'задача пришла в отдел кадров');
  ok(await hr.post(`/tasks/${task.id}/decide`, { ok: yes, ...(yes ? {} : { comment: 'Пришлите документ' }) }));
  await t.settle();
};

before(async () => {
  t = await testApp();
  ann = await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Анна' });
  hr = await t.user({ roles: ['hr'], name: 'Кадры' });
  const staff = await t.id('bases', 'staff');
  card = (await t.sql.begin((tx) => createRow(tx, staff, { st_name: 'Анна', st_status: 'works', st_user: ann.id, st_job: 'Стажёр', st_phone: '+12010000001', st_rate: 98_765_400, st_currency: 'USD' }, { userId: null }))).id;
  setup = ok(await t.admin.get('/settings/cabinet'));
});
after(() => t.close());

test('скрытое не приходит вовсе, а поле «видно» прямым запросом не поменять', async () => {
  const c = await mine();
  assert.deepEqual(c.blocks.map((b) => b.id), BLOCK_IDS);
  assert.deepEqual([modeOf(c, 'st_job'), modeOf(c, 'st_phone'), modeOf(c, 'st_rate'), modeOf(c, 'st_docs')], ['view', 'ask', undefined, undefined]);
  assert.equal(c.values.st_job, 'Стажёр');
  assert.ok(!JSON.stringify(c).includes('st_rate') && !JSON.stringify(c).includes('987654'));

  const [view, hidden, none] = [await put({ st_job: 'Директор' }), await put({ st_rate: 9 }), await put({ st_unknown: 1 })];
  assert.deepEqual([view.status, hidden.status, none.status], [403, 403, 403]);
  assert.equal(hidden.body.error.message, none.body.error.message, 'скрытое поле неотличимо от несуществующего');
  // Одно запрещённое поле отменяет и разрешённые рядом с ним.
  ok(await tune({ st_phone: 'edit' }));
  assert.equal((await put({ st_phone: '+12010000009', st_job: 'Директор' })).status, 403);
  assert.deepEqual([(await row()).st_job, (await row()).st_phone], ['Стажёр', '+12010000001']);
  assert.equal(ok(await put({ st_phone: '+12010000002' })).saved, 1);
  assert.equal((await row()).st_phone, '+12010000002');
  for (const who of [ann, hr]) assert.deepEqual([(await who.get('/settings/cabinet')).status, (await who.put('/settings/cabinet', setup.settings)).status], [403, 403]);
});

test('логин, роли и ставку сотрудник не меняет, даже если попросить об этом настройку', async () => {
  for (const [id, mode] of [['@login', 'edit'], ['@roles', 'ask'], ['@team', 'edit'], ['st_rate', 'edit'], ['st_hired', 'ask']] as const) assert.equal((await tune({ [id]: mode })).status, 400, id);
  assert.equal((await tune({}, { roles: { [await t.id('roles', 'junior')]: { blocks: {}, fields: { '@login': 'edit' } } } })).status, 400);
  // Испорченная запись в базе тоже не открывает лишнего.
  await t.sql`update settings set value = jsonb_set(value, '{fields}', '[{"id":"@login","mode":"edit"},{"id":"@roles","mode":"edit"},{"id":"st_rate","mode":"edit"}]') where key = 'cabinet'`;
  for (const data of [{ '@login': 'boss' }, { '@roles': [] }, { st_rate: 1 }]) assert.equal((await put(data)).status, 403);
  await t.sql`delete from settings where key = 'cabinet'`;
  assert.equal((await t.admin.put('/settings/cabinet', { ...setup.settings, blocks: setup.settings.blocks.map((b) => (b.id === 'security' ? { ...b, mode: 'hidden' } : b)) })).status, 400, 'свой вход человек защищает всегда');
});

test('изменение с подтверждением идёт заявкой: до решения ничего не меняется, после согласия записано один раз', async () => {
  const was = (await row()).st_phone;
  const sent = ok(await put({ '@name': 'Анна Новая', st_phone: '+12010000003' }));
  assert.ok(sent.requestId);
  assert.equal(sent.saved, 0);
  assert.deepEqual([(await row()).st_phone, (await t.sql`select name from users where id = ${ann.id}`)[0].name], [was, 'Анна']);
  const c = await mine();
  assert.deepEqual(c.changes.map((x) => [x.status, x.fields.sort()]), [['waiting', ['Имя', 'Телефон']]]);
  const again = await put({ st_phone: '+12010000004' });
  assert.equal(again.status, 409);
  assert.match(again.body.error.message, /уже ждёт решения/);

  await decide(sent.requestId, true);
  assert.deepEqual([(await row()).st_phone, (await row()).st_name, (await t.sql`select name from users where id = ${ann.id}`)[0].name], ['+12010000003', 'Анна Новая', 'Анна Новая']);
  assert.equal((await mine()).changes[0].status, 'done');
  // В журнале названия полей, а не сами значения.
  const log = JSON.stringify(await t.sql`select data from audit_log where entity = 'user' and entity_id = ${ann.id}`);
  assert.ok(log.includes('st_phone') && !log.includes('12010000003'));

  const refused = ok(await put({ st_birth: '1999-05-05' }));
  await decide(refused.requestId, false);
  assert.equal((await row()).st_birth ?? null, null);
  assert.equal((await mine()).changes[0].status, 'declined');
  // Ошибка видна сразу, а не после подтверждения.
  assert.equal((await put({ st_birth: 'вчера' })).status, 400);
  assert.equal((await put({ '@name': '  ' })).status, 400);
});

test('процесс подтверждения появляется сам, а выключенный честно не принимает изменения', async () => {
  await t.sql`update processes set key = null, archived_at = now() where key = 'profile_change'`;
  const made = ok(await put({ st_birth: '2000-01-01' }));
  assert.ok(made.requestId);
  assert.equal((await t.sql`select 1 from processes where key = 'profile_change' and published is not null`).length, 1);
  await t.sql`update processes set archived_at = now() where key = 'profile_change'`;
  assert.equal(ok(await t.admin.get<CabinetSetup>('/settings/cabinet')).process!.working, false);
  const off = await put({ st_phone: '+12010000005' });
  assert.equal(off.status, 409);
  assert.match(off.body.error.message, /Сообщите об этом администратору/);
  await t.sql`update processes set archived_at = null where key = 'profile_change'`;
});

test('у роли свои правила, а при нескольких ролях действует самое широкое', async () => {
  const [junior, sales] = [await t.id('roles', 'junior'), await t.id('roles', 'sales')];
  ok(await tune({}, { blocks: { learning: 'hidden' }, roles: { [junior]: { blocks: { away: 'hidden', notices: 'hidden' }, fields: { st_job: 'hidden' } }, [sales]: { blocks: { notices: 'edit' }, fields: { st_job: 'edit' } } } }));
  const c = await mine();
  assert.deepEqual([c.blocks.some((b) => b.id === 'away'), c.blocks.some((b) => b.id === 'learning'), modeOf(c, 'st_job')], [false, false, undefined]);
  assert.equal((await ann.put(`/users/${ann.id}/away`, { from: '2099-01-01', until: '2099-01-02', substituteId: null })).status, 403);
  assert.equal(ok(await ann.get('/away')).mine, null);
  assert.equal((await ann.put('/cabinet/notices', { muted: [] })).status, 403);
  assert.equal((await ann.put('/learning/me', { on: false })).status, 403);
  assert.equal((await ann.get('/cabinet/learning')).status, 403);
  await t.sql`insert into user_roles (user_id, role_id) values (${ann.id}, ${sales})`;
  assert.equal(modeOf(await mine(), 'st_job'), 'edit');
  assert.equal((await ann.put('/cabinet/notices', { muted: [] })).status, 200);
  // Свои часы не спрятать, пока их видит руководитель.
  ok(await tune({}, { blocks: { work: 'hidden' } }));
  assert.ok(!(await mine()).blocks.some((b) => b.id === 'work'));
  ok(await t.admin.put('/settings/time', { activity: true, shifts: false, off: [], maxShift: 14 }));
  assert.ok((await mine()).blocks.some((b) => b.id === 'work'));
  await t.sql`delete from settings where key in ('cabinet', 'time')`;
  await t.sql`delete from user_roles where user_id = ${ann.id} and role_id = ${sales}`;
});

test('от уведомления можно отказаться, но не от важного', async () => {
  const count = async () => (await t.sql`select 1 from notifications where user_id = ${ann.id} and link = '/me/check'`).length;
  assert.equal((await ann.put('/cabinet/notices', { muted: ['system'] })).status, 409);
  ok(await ann.put('/cabinet/notices', { muted: ['time', 'time'] }));
  assert.deepEqual((await mine()).muted, ['time']);
  await t.sql.begin(async (tx) => { await notify(tx, [ann.id, hr.id], 'Часы', '/me/check', 'time'); });
  assert.equal(await count(), 0);
  assert.equal((await t.sql`select 1 from notifications where user_id = ${hr.id} and link = '/me/check'`).length, 1);
  await t.sql.begin(async (tx) => { await notify(tx, [ann.id], 'Новый вход', '/me/check', 'system'); });
  assert.equal(await count(), 1);
});

test('фото: только настоящая картинка, видна всем, а чужой файл вместо неё не подставить', async () => {
  assert.equal((await photo(ann, Buffer.from('<svg onload="1"/>'))).status, 400);
  assert.equal((await t.sql`select 1 from files where created_by = ${ann.id}`).length, 0, 'отвергнутый файл не остаётся');
  ok(await photo(ann, PNG));
  const [{ photo_id: first }] = await t.sql`select photo_id from users where id = ${ann.id}`;
  assert.equal((await hr.get(`/files/${first}`)).status, 200);
  assert.equal(ok(await ann.get('/me')).photo, first);
  assert.equal(ok<any>(await hr.get('/directory')).users.find((u: any) => u.id === ann.id).photo, first);
  assert.equal((await put({ '@photo': [first] }, hr)).status, 400);
  ok(await photo(ann, PNG));
  const [{ photo_id: second }] = await t.sql`select photo_id from users where id = ${ann.id}`;
  assert.notEqual(second, first);
  assert.deepEqual([...(await t.sql`select id, used_at is not null as used from files where id in (${first}, ${second})`)].sort((a) => (a.id === first ? -1 : 1)).map((f) => f.used), [false, true]);
  ok(await ann.del('/cabinet/photo'));
  assert.equal(ok(await ann.get('/me')).photo ?? null, null);
  ok(await tune({ '@photo': 'view' }));
  assert.equal((await photo(ann, PNG)).status, 403);
});
