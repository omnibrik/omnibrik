// Календарь в телефоне: личная ссылка .ics.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addDays } from '@crm/shared/report';
import { ourToday } from '@crm/shared/zone';
import { toIcs } from '@crm/shared/ics';
import { NO_RULE } from '@crm/shared/signin';
import { publish, start } from './bricks-kit.ts';
import { kit, ok, where, type Made } from './bases2-kit.ts';
import { noIds, testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let k: ReturnType<typeof kit>;
let visits: Made;
before(async () => {
  t = await testApp();
  k = kit(t);
  visits = await k.base('Приёмы', [{ name: 'День', type: 'date' }, { name: 'Время', type: 'datetime' }, { name: 'Телефон', type: 'phone' }, { name: 'Отменён', type: 'bool' }]);
});
after(() => t.close());

const day = (shift: number) => addDays(ourToday(), shift);
const view = async (c: Client, name: string, field: string, more: object = {}) => ok(await c.post(`/bases/${visits.id}/views`, { name, type: 'calendar', shared: c === t.admin, config: { dateField: visits.f[field], ...more } })).id as string;
const link = async (c: Client, body: object = {}): Promise<string> => new URL(ok(await c.post('/calendar/link', body)).url).pathname;
/** Календарь приходит без cookie: только по адресу. */
const open = async (path: string) => {
  const r = await t.app.inject({ url: path });
  return { status: r.statusCode, type: String(r.headers['content-type']), text: r.body.replace(/\r\n /g, '') };
};
const titles = (ics: string) => [...ics.matchAll(/^SUMMARY:(.*?)\r?$/gm)].map((m) => m[1]).sort();

test('в календаре мои задачи со сроком и строки выбранных видов, чужих нет', async () => {
  const [mine, other] = [await t.user({ roles: ['lead'], team: 'Команда 1' }), await t.user({ roles: ['lead'], team: 'Команда 2' })];
  await k.grant('lead', visits.id, { view: 'own', create: true, edit: 'own', remove: 'own' });
  await k.add(mine, visits, { Название: 'Осмотр, первый', День: day(3), Время: `${day(3)}T09:30:00.000Z` });
  await k.add(mine, visits, { Название: 'Отменённый', День: day(4), Отменён: true });
  await k.add(mine, visits, { Название: 'Давно прошёл', День: day(-400) });
  await k.add(other, visits, { Название: 'Чужой', День: day(3) });
  const days = await view(t.admin, 'По дням', 'День', { filter: where(visits.f['Отменён'], 'eq', false) });
  const times = await view(t.admin, 'По времени', 'Время');
  const process = await publish(t, { form: [], title: 'Звонок', steps: [
    { id: 'call', kind: 'task', who: { kind: 'user', userId: mine.id }, action: 'звонит клиенту', form: [], due: { n: 2, unit: 'day' }, late: 'remind', watchers: [] } as never,
  ] });
  await start(t.admin, process);

  const state = ok(await mine.get('/calendar'));
  assert.deepEqual([state.on, state.closed, state.options.map((x: any) => x.name).sort()], [false, false, ['По времени', 'По дням']]);
  const path = await link(mine, { tasks: true, views: [days] });
  assert.match(path, /^\/api\/calendar\/[\w-]{43}\.ics$/);
  assert.equal(await link(mine), path, 'повторный вызов показывает ту же ссылку');
  const r = await open(path);
  assert.deepEqual([r.status, r.type], [200, 'text/calendar; charset=utf-8']);
  const got = titles(r.text);
  assert.equal(got.length, 2, r.text);
  assert.equal(got[1], 'Осмотр\\, первый');
  assert.match(r.text, new RegExp(`DTSTART;VALUE=DATE:${day(3).replaceAll('-', '')}`));

  // Без задач и с другим видом: событие с точным временем.
  ok(await mine.put('/calendar', { tasks: false, views: [times] }));
  const next = await open(path);
  assert.deepEqual(titles(next.text), ['Осмотр\\, первый']);
  assert.match(next.text, new RegExp(`DTSTART:${day(3).replaceAll('-', '')}T093000Z`));
  const saved = ok(await mine.get('/calendar'));
  assert.deepEqual([saved.on, saved.tasks, saved.views, !!saved.readAt], [true, false, [times], true]);
});

test('ссылка заблокированного сотрудника и заменённая ссылка не отвечают, а чужая и выдуманная выглядят так же', async () => {
  const u = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const first = await link(u);
  assert.equal((await open(first)).status, 200);
  const second = await link(u, { fresh: true });
  assert.notEqual(second, first);
  const gone = await open(first);
  assert.deepEqual([gone.status, (await open(second)).status], [404, 200]);
  ok(await t.admin.post(`/users/${u.id}/block`));
  const blocked = await open(second);
  assert.equal(blocked.status, 404);
  assert.equal(blocked.text, gone.text);
  assert.equal((await open(`/api/calendar/${'a'.repeat(43)}.ics`)).text, gone.text);
  assert.equal((await open(second.replace('.ics', ''))).status, 404);
  ok(await t.admin.post(`/users/${u.id}/return`));
  assert.equal((await open(second)).status, 200);
  const back = await t.user({ roles: ['lead'] });
  const path = await link(back);
  ok(await back.del('/calendar/link'));
  assert.deepEqual([(await open(path)).status, ok(await back.get('/calendar')).on], [404, false]);
  // В базе данных лежит только отпечаток и зашифрованное значение.
  const token = /([\w-]{43})\.ics/.exec(second)![1];
  const [row] = await t.sql`select to_jsonb(l)::text as text from calendar_links l where user_id = ${u.id}`;
  assert.ok(!row.text.includes(token) && !row.text.includes(Buffer.from(token).toString('hex')));
  assert.equal((await t.sql`select 1 from audit_log l where to_jsonb(l)::text like ${`%${token}%`}`).length, 0);
});

test('скрытых полей, закрытых видов и баз в календаре нет', async () => {
  const u = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const all = { view: 'all', create: true, edit: 'own', remove: 'own' };
  await k.grant('lead', visits.id, all);
  const phones = await k.base('Звонки', [{ name: 'Телефон', type: 'phone', mask: 2 }, { name: 'Когда', type: 'date' }, { name: 'Сумма', type: 'number' }]);
  ok(await t.admin.patch(`/bases/${phones.id}`, { titleField: phones.f['Телефон'] }));
  await k.grant('lead', phones.id, all);
  await k.add(t.admin, phones, { Телефон: '+12017654321', Когда: day(5), Сумма: 77123 });
  const calls = ok(await t.admin.post(`/bases/${phones.id}/views`, { name: 'Звонки', type: 'calendar', shared: true, config: { dateField: phones.f['Когда'] } })).id;
  const rich = ok(await t.admin.post(`/bases/${phones.id}/views`, { name: 'Крупные', type: 'calendar', shared: true, config: { dateField: phones.f['Когда'], filter: where(phones.f['Сумма'], 'gt', 100) } })).id;
  const own = await view(await t.user({ roles: ['lead'] }), 'Личный чужой', 'День');
  assert.equal((await u.put('/calendar', { tasks: true, views: [own] })).status, 400, 'личный вид другого человека');

  const path = await link(u, { tasks: false, views: [calls, rich, own] });
  assert.equal(ok(await u.get('/calendar')).views.length, 2);
  const seen = await open(path);
  assert.ok(!seen.text.includes('7654321') && !noIds(seen.text).includes('77123'), seen.text);
  assert.equal(titles(seen.text).length, 2);
  // Сумму закрыли: вид с условием по ней молчит, иначе по нему узнавалось бы, что сумма больше ста.
  await k.grant('lead', phones.id, { ...all, hidden: [phones.f['Сумма']] });
  assert.equal(titles((await open(path)).text).length, 1);
  // Закрыли поле с датой, потом всю базу.
  await k.grant('lead', phones.id, { ...all, hidden: [phones.f['Когда']] });
  assert.deepEqual(titles((await open(path)).text), []);
  await k.grant('lead', phones.id, {});
  assert.deepEqual([titles((await open(path)).text), ok(await u.get('/calendar')).views], [[], []]);
});

test('кому вход разрешён только из сети компании, ссылку не получает', async () => {
  const u = await t.user({ roles: ['junior'] });
  const path = await link(u);
  assert.equal((await open(path)).status, 200);
  const role = await t.id('roles', 'junior');
  const put = (rules: object) => t.admin.put('/settings/signin', { rules });
  ok(await put({ [role]: { ...NO_RULE, ips: ['127.0.0.1'] } }));
  assert.equal((await open(path)).status, 404);
  assert.deepEqual([ok(await u.get('/calendar')).closed, (await u.post('/calendar/link', {})).status], [true, 403]);
  ok(await put({}));
  assert.equal((await open(path)).status, 200);
});

test('строки календаря не длиннее 75 байт, спецсимволы экранированы', () => {
  const ics = toIcs('Дом, сад', [{ uid: 'a', title: `Очень длинное название; ${'щ'.repeat(200)}\nи перенос`, about: 'BEGIN:VEVENT', url: 'https://crm.test/x', at: '2026-12-31', changed: new Date(0) }]);
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
  const whole = ics.replace(/\r\n /g, '');
  assert.match(whole, /SUMMARY:Очень длинное название\\; щ+\\nи перенос\r\n/);
  assert.match(whole, /DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101/);
  assert.equal(whole.match(/^BEGIN:VEVENT/gm)?.length, 1);
});
