// Пределы просмотров, сигналы, журнал «Кто что открывал», права «Открывать скрытое» и водяной знак.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { baseGrant, revealsAll, watermarked, type BaseGrant } from '@crm/shared/rights';
import { makeBase, ok, testApp, type Client, type TestApp } from './bricks-kit.ts';
import { NOBODY, roleFor } from './guard-kit.ts';
import { afterExport, checkActivity, cleanGuard } from '../src/modules/guard/alerts.ts';
import { clock } from '../src/modules/guard/views.ts';
import { setDay } from './guard-kit.ts';

let t: TestApp;
let base: Awaited<ReturnType<typeof makeBase<'Имя' | 'Телефон' | 'Пароль'>>>;
let lead: Client;
const rows: string[] = [];
before(async () => {
  t = await testApp();
  await setDay(t);
  base = await makeBase(t, { Имя: { type: 'text' }, Телефон: { type: 'phone', mask: 4 }, Пароль: { type: 'secret' } });
  for (let i = 0; i < 60; i++) rows.push(await base.add({ Имя: `Клиент ${i}`, Телефон: `+1201555${String(1000 + i)}`, Пароль: `пароль-${i}` }));
  lead = await t.user({ roles: ['lead'], team: 'Команда 3', name: 'Руководитель' });
  await t.sql`update teams set lead_id = ${lead.id} where name = 'Команда 3'`;
});
after(() => t.close());

let n = 0;
const person = async (rights: Partial<BaseGrant>, name = `Человек ${n + 1}`) => {
  const role = `limits_${++n}`;
  const roleId = await roleFor(t, role, base.id, rights);
  return Object.assign(await t.user({ roles: [role], team: 'Команда 3', name }), { roleId });
};
const notes = async (who: Client) => (await t.sql<{ text: string; link: string | null }[]>`select text, link from notifications where user_id = ${who.id} and kind = 'guard' order by created_at`);
const reveal = (who: Client, row: string, copy = false) => who.post(`/rows/${row}/reveal`, { field: base.f.Телефон, copy });
const list = (who: Client, body: object = {}) => who.post(`/bases/${base.id}/query`, body);

test('50 одновременных открытий при пределе 10 дают ровно 10', async () => {
  const u = await person({ limits: { card: { day: 10 } } });
  const got = await Promise.all(rows.slice(0, 50).map((id) => u.get(`/rows/${id}`)));
  assert.deepEqual([got.filter((r) => r.status === 200).length, got.filter((r) => r.status === 429).length], [10, 40]);
  assert.match(got.find((r) => r.status === 429)!.body.error.message, /предел 10 карточек.*Если нужно сейчас, напишите руководителю/);
  // Уже открытая сегодня карточка второй раз не считается.
  const again = rows[got.findIndex((r) => r.status === 200)];
  assert.equal((await u.get(`/rows/${again}`)).status, 200);

  const v = await person({ reveal: 'all', limits: { reveal: { hour: 10 } } });
  const opened = await Promise.all(Array.from({ length: 50 }, (_, i) => reveal(v, rows[i % 5], i % 2 === 0)));
  assert.deepEqual([opened.filter((r) => r.status === 200).length, opened.filter((r) => r.status === 429).length], [10, 40], 'раскрытия считаются каждый раз, и одна строка тоже');
  assert.equal((await t.sql`select count(*)::int as n from view_log where user_id = ${v.id} and kind in ('reveal', 'copy')`)[0].n, 10);
});

test('список отдаёт столько строк, сколько осталось, повтор той же страницы ничего не стоит', async () => {
  const u = await person({ limits: { list: { day: 25 } } });
  const first = await ok(list(u, { limit: 20 }));
  assert.deepEqual([first.rows.length, first.limit], [20, undefined]);
  assert.equal((await ok(list(u, { limit: 20 }))).rows.length, 20);
  const second = await ok(list(u, { limit: 20, offset: 20 }));
  assert.deepEqual([second.rows.length, second.limit.shown, second.limit.asked, second.total], [5, 5, 20, 60]);
  assert.match(second.limit.text, /предел 25 строк/);
  assert.equal((await list(u, { limit: 20, offset: 40 })).status, 429);
  // Выгрузка тоже просмотр: целиком она не помещается, поэтому не выходит ничего и ничего не засчитывается.
  await t.sql`update grants set rights = rights || '{"export":true}' where role_id = ${u.roleId}`;
  const before = await t.sql`select sum(n)::int as n from view_counts where user_id = ${u.id}`;
  assert.equal((await u.post(`/bases/${base.id}/export`, { format: 'csv' })).status, 429);
  assert.deepEqual(await t.sql`select sum(n)::int as n from view_counts where user_id = ${u.id}`, before);
});

test('о пределе узнают руководитель и администратор, поднять может только не сам сотрудник', async () => {
  const u = await person({ limits: { card: { day: 2 } } }, 'Любопытный');
  for (const id of rows.slice(0, 5)) await u.get(`/rows/${id}`);
  const [note] = (await notes(lead)).filter((x) => x.text.includes('Любопытный'));
  assert.match(note.text, /Любопытный: достигнут предел просмотров.*Карточек открыто: 2/);
  assert.equal((await notes(lead)).filter((x) => x.text.includes('Любопытный')).length, 1, 'одно уведомление, хотя отказов три');
  assert.equal((await notes(t.admin)).filter((x) => x.text.includes('Любопытный')).length, 1);
  const url = note.link!.replace('/guard/', '/guard/limits/');
  const hit = await ok(lead.get(url));
  assert.deepEqual([hit.user, hit.used, hit.dayLimit, hit.mayRaise], ['Любопытный', 2, 2, true]);
  const stranger = await t.user({ roles: ['lead'], team: 'Команда 2' });
  assert.equal((await stranger.get(url)).status, 404);
  assert.equal((await u.post(`${url}/raise`, { extra: 5 })).status, 404);
  assert.equal((await stranger.post(`${url}/raise`, { extra: 5 })).status, 404);
  assert.equal((await lead.post(`${url}/raise`, { extra: 0 })).status, 400);
  await ok(lead.post(`${url}/raise`, { extra: 2 }));
  const now = [];
  for (const id of rows.slice(2, 6)) now.push((await u.get(`/rows/${id}`)).status);
  assert.deepEqual(now, [200, 200, 429, 429]);
  assert.equal((await t.sql`select count(*)::int as n from audit_log where action = 'raise_limit' and user_id = ${lead.id}`)[0].n, 1);
  assert.ok((await notes(u)).some((x) => /подняли на сегодня/.test(x.text)));
  // Назавтра счёт начинается заново.
  await t.sql`update view_counts set day = day - 1 where user_id = ${u.id}`;
  await t.sql`update view_seen set day = day - 1 where user_id = ${u.id}`;
  await t.sql`update view_limits set day = day - 1 where user_id = ${u.id}`;
  assert.equal((await u.get(`/rows/${rows[9]}`)).status, 200);
  assert.equal((await lead.post(`${url}/raise`, { extra: 5 })).status, 409, 'вчерашний предел не поднимают');
});

test('сигнал один на человека в день: чужие строки подряд, ночная выгрузка, намного больше обычного', async () => {
  const u = await person({ reveal: 'all' }, 'Подозрительный');
  const seen = async (who: Client) => (await notes(who)).filter((x) => x.text.includes('Подозрительный'));
  for (const id of rows.slice(0, 9)) await ok(reveal(u, id));
  assert.equal((await seen(t.admin)).length, 0);
  for (const id of rows.slice(9, 16)) await ok(reveal(u, id));
  assert.equal((await seen(t.admin)).length, 1);
  assert.match((await seen(t.admin))[0].text, /подряд раскрыты скрытые значения в 10 чужих строках/);
  assert.equal((await seen(t.admin))[0].link, `/settings/guard?user=${u.id}`);
  assert.deepEqual((await seen(lead)).map((x) => x.link), [null], 'руководителю без права на журнал ссылка ни к чему');
  const { hour } = await clock(t.sql);
  assert.ok(hour >= 6 && hour < 22, 'часы теста стоят на дне');
  await afterExport(t.sql, u, { id: base.id, name: 'База' }, 5000);
  assert.equal((await t.sql`select reasons from view_alerts where user_id = ${u.id}`)[0].reasons.length, 1, 'днём выгрузка сигнала не даёт');

  // Обычный день этого человека около 5 карточек, сегодня 90.
  const { day } = await clock(t.sql);
  for (let i = 1; i <= 8; i++) await t.sql`insert into view_counts (user_id, base_id, kind, day, hour, n) values (${u.id}, ${base.id}, 'card', ${day}::date - ${i}::int, 10, 5)`;
  await t.sql`insert into view_counts (user_id, base_id, kind, day, hour, n) values (${u.id}, ${base.id}, 'card', ${day}::date, 11, 90)`;
  await checkActivity(t.sql);
  await checkActivity(t.sql);
  const [alert] = await t.sql`select id, reasons from view_alerts where user_id = ${u.id}`;
  assert.deepEqual(alert.reasons.map((r: any) => [r.kind, r.usual ?? null]), [['strangers', null], ['much', 5]]);
  assert.equal((await seen(t.admin)).length, 1, 'вторая причина дописалась к тому же сигналу');
  await ok(t.admin.post(`/guard/alerts/${alert.id}/seen`));
  assert.ok((await ok(t.admin.get('/guard/summary'))).alerts.find((a: any) => a.id === alert.id).seenBy);

  await setDay(t, true);
  const night = await person({ export: true }, 'Полуночник');
  assert.equal((await night.post(`/bases/${base.id}/export`, { format: 'csv' })).status, 200);
  assert.match((await notes(t.admin)).at(-1)!.text, /Полуночник: ночью выгружена база .*60 строк/);
  await setDay(t);
});

test('«Кто что открывал» открыт по праву на журнал и сам пишется в журнал', async () => {
  const u = await person({ reveal: 'all' }, 'Обычный');
  await ok(u.get(`/rows/${rows[3]}`));
  await ok(reveal(u, rows[3]));
  await ok(list(u, { limit: 7 }));
  assert.equal((await u.get('/guard/log')).status, 403);
  const log = await ok(t.admin.get(`/guard/log?userId=${u.id}`));
  assert.deepEqual(log.items.map((x: any) => x.kind).sort(), ['card', 'list', 'reveal']);
  assert.equal(log.items.find((x: any) => x.kind === 'list').n, 7);
  assert.equal(log.items.find((x: any) => x.kind === 'reveal').field, 'Телефон');
  const byRow = await ok(t.admin.get(`/guard/log?rowId=${rows[3]}&baseId=${base.id}`));
  assert.ok(byRow.items.length >= 2 && byRow.items.every((x: any) => x.rowId === rows[3]));
  assert.equal((await ok(t.admin.get(`/guard/log?from=${new Date(Date.now() + 60_000).toISOString()}`))).items.length, 0);
  const page = await ok(t.admin.get('/guard/log?limit=2'));
  assert.deepEqual([page.items.length, page.more], [2, true]);
  const next = await ok(t.admin.get(`/guard/log?limit=2&before=${page.items[1].at}`));
  assert.ok(next.items[0].at < page.items[1].at);
  assert.ok((await t.sql`select 1 from view_log where user_id = ${t.admin.id} and kind = 'log'`).length);
  assert.ok((await t.sql`select 1 from audit_log where user_id = ${t.admin.id} and action = 'view_log'`).length);
});

test('права: по умолчанию никто, у администратора все, область ограничивает, выдать шире своего нельзя', async () => {
  const old = await person({});
  // Настройка прав, сделанная до появления права, продолжает работать.
  await t.sql`update grants set rights = rights - 'reveal' - 'limits' where role_id = ${old.roleId}`;
  assert.equal((await list(old)).status, 200);
  assert.equal((await reveal(old, rows[0])).status, 403);
  assert.equal((await reveal(t.admin, rows[0])).status, 200);
  const own = await person({ reveal: 'own' });
  await t.sql`update rows set owner_id = ${own.id} where id = ${rows[20]}`;
  assert.deepEqual([(await reveal(own, rows[20])).status, (await reveal(own, rows[21])).status], [200, 403]);
  assert.equal((await list(own, { filter: { match: 'all', items: [{ id: 'c', field: base.f.Телефон, op: 'has', value: '1555' }] } })).status, 400, 'видит все строки, открывает свои: по части не ищет');
  const access = (...rights: Partial<BaseGrant>[]) => ({ userId: 'u', teamId: null, roles: rights.map((r, i) => ({ roleId: String(i), admin: false, watermark: i === 0, caps: [], bases: { b: { ...NOBODY, ...r } }, kinds: {}, processes: {}, sections: {}, reports: {} })) }) as never;
  assert.equal(revealsAll(baseGrant(access({ view: 'own', reveal: 'own' }), 'b')), true);
  assert.equal(baseGrant(access({ limits: { card: { day: 5 } } }, { limits: { card: { day: 9 } } }), 'b').limits?.card?.day, 9, 'действует самый широкий предел');
  assert.equal(baseGrant(access({ limits: { card: { day: 5 } } }, {}), 'b').limits?.card?.day ?? null, null, 'роль без предела его снимает');
  assert.deepEqual([watermarked(access({}, {})), watermarked(access())], [true, false]);

  // HR с правом на роли не откроет скрытое шире, чем оно открыто ему, и не снимет предел со своей роли.
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${own.roleId}, 'cap', 'roles', 'true')`;
  const put = (roleId: string, rights: Partial<BaseGrant>) => own.put('/grants', { roleId, object: 'base', objectId: base.id, rights: { ...NOBODY, ...rights } });
  assert.equal((await put(old.roleId, { reveal: 'all' })).status, 403);
  assert.notEqual((await put(own.roleId, { reveal: 'own', limits: { card: { day: 1_000_000 } } })).status, 200);
});

test('настройка: скрытая часть, секрет, право, предел и водяной знак переезжают в пустую систему', async () => {
  const roleId = await roleFor(t, 'config_guard', base.id, { reveal: 'team', limits: { card: { day: 15 }, reveal: { hour: 3 } } });
  await ok(t.admin.patch(`/roles/${roleId}`, { watermark: true }));
  await t.sql`update bases set name = 'Клиенты под защитой' where id = ${base.id}`;
  const doc = await ok(t.admin.post('/config/export', {}));
  const text = JSON.stringify(doc);
  assert.match(text, /"mask":4/);
  const empty = await testApp({ empty: true });
  try {
    const body = { doc: doc.doc ?? doc, publish: true };
    const plan = await ok(empty.admin.post('/config/plan', body));
    assert.deepEqual(plan.problems, []);
    await ok(empty.admin.post('/config/apply', { ...body, stamp: plan.stamp }));
    const [role] = await empty.sql`select id, watermark from roles where key = 'config_guard'`;
    assert.equal(role.watermark, true);
    const [grant] = await empty.sql`select g.rights from grants g join bases b on b.id::text = g.object_id where g.role_id = ${role.id} and g.object = 'base' and b.name = 'Клиенты под защитой'`;
    assert.deepEqual([grant.rights.reveal, grant.rights.limits.card.day, grant.rights.limits.reveal.hour], ['team', 15, 3]);
    const fields = await empty.sql`select f.type, f.config from fields f join bases b on b.id = f.base_id where b.name = 'Клиенты под защитой'`;
    assert.ok(fields.some((f) => f.type === 'phone' && f.config.mask === 4) && fields.some((f) => f.type === 'secret'));
  } finally {
    await empty.close();
  }
});

test('уборка стирает старое и оставляет нужное', async () => {
  await t.sql`insert into view_log (at, user_id, kind) values (now() - interval '500 days', ${t.admin.id}, 'card')`;
  await cleanGuard(t.sql);
  assert.equal((await t.sql`select 1 from view_log where at < now() - interval '450 days'`).length, 0);
  assert.ok((await t.sql`select 1 from view_log`).length > 10);
});
