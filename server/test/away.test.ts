// Отпуск: несколько отрезков у одного человека, шаги «Отметить отпуск» и «Отменить отпуск», права, уведомления и то, кто эти дни учитывает.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ourToday } from '@crm/shared/zone';
import { addDays } from '@crm/shared/report';
import type { ProcessDef } from '@crm/shared/process';
import { newSlot } from '@crm/shared/slots';
import { agent } from './agent-kit.ts';
import { ok, publish, start, testApp, turn, type Client, type TestApp } from './bricks-kit.ts';
import { awayTick } from '../src/modules/access/away.ts';

let t: TestApp;
let boss: Client;
let vera: Client;
let oleg: Client;
let igor: Client;
let hr: Client;
let away: string;
let back: string;
const today = ourToday();
const day = (n: number) => addDays(today, n);
const show = (d: string) => new Intl.DateTimeFormat('ru', { timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

before(async () => {
  t = await testApp();
  await t.sql`update settings set value = jsonb_set(value, '{timezone}', '"UTC"') where key = 'workdays'`;
  boss = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Борис' });
  [vera, oleg, igor] = [await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Вера' }), await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Олег' }), await t.user({ roles: ['junior'], team: 'Команда 1', name: 'Игорь' })];
  hr = await t.user({ roles: ['hr'], name: 'Кадры' });
  await ok(t.admin.patch(`/teams/${await t.id('teams', 'Команда 1')}`, { leadId: boss.id }));
  const form: ProcessDef['form'] = [{ id: 'who', name: 'Кто', type: 'user', required: true }, { id: 'a', name: 'С', type: 'date', required: true }, { id: 'b', name: 'По', type: 'date', required: true }, { id: 's', name: 'Заменит', type: 'user' }];
  const inputs = { userId: { ref: 'data.who' }, from: { ref: 'data.a' }, until: { ref: 'data.b' } };
  away = await publish(t, { form, steps: [
    { id: 'mark', kind: 'action', action: 'user.away', inputs: { ...inputs, substituteId: { ref: 'data.s' } } },
    { id: 'was', kind: 'condition', question: 'Отмечен?', branches: [{ id: 'y', label: 'Да', rule: { match: 'all', items: [{ id: '1', field: 'step.mark.marked', op: 'eq', value: true }] }, steps: [] }, { id: 'n', label: 'Нет', rule: null, steps: [{ id: 'late', kind: 'end', label: 'Дни уже прошли', outcome: 'fail' }] }] },
  ] });
  back = await publish(t, { form, steps: [{ id: 'drop', kind: 'action', action: 'user.back', inputs }] });
  await t.sql`insert into grants (role_id, object, object_id, rights) select r.id, 'process', p.id::text, '{"start": true, "watch": "own", "edit": false}'::jsonb from roles r, processes p where not r.is_admin and p.id = any(${[away, back]}::uuid[])`;
});
after(() => t?.close());

const ask = async (u: Client, process: string, who: Client, a: string, b: string, s?: Client): Promise<{ status: string; result: string | null; error: string | null }> => {
  const id = await start(u, process, { data: { who: who.id, a, b, ...(s ? { s: s.id } : {}) } });
  await turn(t);
  return { ...(await t.sql<{ status: string; result: string | null; error: string | null }[]>`select status, result, error from requests where id = ${id}`)[0] };
};
const mine = async (u: Client): Promise<[string, string, string | null][]> => {
  const [x] = await t.sql<{ f: string | null; u: string | null; s: string | null }[]>`select away_from as f, away_until as u, substitute_id as s from users where id = ${u.id}`;
  const more = await t.sql<{ f: string; u: string; s: string | null }[]>`select from_day as f, until_day as u, substitute_id as s from away_more where user_id = ${u.id} order by from_day`;
  return [...(x.f ? [[x.f, x.u!, x.s] as [string, string, string | null]] : []), ...more.map((m) => [m.f, m.u, m.s] as [string, string, string | null])];
};
/** Уведомления, которых ещё не читали: прочитанные убираем. */
const told = async (u: Client): Promise<string[]> => {
  const own = (await ok<{ text: string }[]>(u.get('/notifications'))).map((n) => n.text);
  await t.sql`delete from notifications where user_id = ${u.id}`;
  return own;
};

test('второй отпуск не стирает первый: в карточке ближайший, остальные ждут своей очереди', async () => {
  assert.equal((await ask(vera, away, vera, day(100), day(110), oleg)).status, 'done');
  assert.deepEqual(await mine(vera), [[day(100), day(110), oleg.id]]);
  // Согласовали и более раннюю неделю: ближайшей становится она, заместитель у каждой свой.
  assert.equal((await ask(vera, away, vera, day(10), day(16), igor)).status, 'done');
  assert.deepEqual(await mine(vera), [[day(10), day(16), igor.id], [day(100), day(110), oleg.id]]);
  assert.deepEqual(await told(oleg), [`Вера в отпуске с ${show(day(100))} по ${show(day(110))}. На это время новые задачи и задачи без ответа перейдут к вам`]);
  assert.deepEqual(await told(igor), [`Вера в отпуске с ${show(day(10))} по ${show(day(16))}. На это время новые задачи и задачи без ответа перейдут к вам`]);
  assert.deepEqual(await told(vera), [], 'о своём отпуске человек и так знает');
  const { mine: own } = await ok(vera.get('/away'));
  assert.deepEqual([own.awayFrom, own.awayLater], [day(10), [{ from: day(100), until: day(110), substituteId: oleg.id }]]);
});

test('дни пересеклись: на них действует последнее решение, остальное остаётся', async () => {
  assert.equal((await ask(vera, away, vera, day(14), day(20), oleg)).status, 'done');
  assert.deepEqual(await mine(vera), [[day(10), day(13), igor.id], [day(14), day(20), oleg.id], [day(100), day(110), oleg.id]]);
  assert.match((await told(igor))[0], new RegExp(`по ${show(day(13))}`), 'у прежнего заместителя дней стало меньше, и он об этом знает');
  // Продлили с тем же заместителем: это один отпуск, а не два подряд.
  assert.equal((await ask(vera, away, vera, day(21), day(24), oleg)).status, 'done');
  assert.deepEqual((await mine(vera))[1], [day(14), day(24), oleg.id]);
  // То же самое второй раз: менять нечего, и никого не беспокоим.
  await told(oleg);
  assert.equal((await ask(vera, away, vera, day(21), day(24), oleg)).status, 'done');
  assert.deepEqual([(await mine(vera)).length, await told(oleg)], [3, []]);
});

test('отменить можно часть: остаются дни до и после', async () => {
  assert.equal((await ask(vera, back, vera, day(16), day(18))).status, 'done');
  assert.deepEqual((await mine(vera)).slice(0, 3), [[day(10), day(13), igor.id], [day(14), day(15), oleg.id], [day(19), day(24), oleg.id]]);
  await told(oleg);
  assert.equal((await ask(vera, back, vera, day(0), day(400))).status, 'done');
  assert.deepEqual(await mine(vera), []);
  assert.deepEqual(await told(oleg), ['Отпуск отменён: Вера. Новые задачи к вам не перейдут, а начатые остаются у вас']);
});

test('права: себе, своей команде и кадрам можно, чужому нельзя, а прошедшие дни не отмечаются', async () => {
  const no = await ask(oleg, away, vera, day(5), day(6));
  assert.equal(no.status, 'error');
  assert.match(no.error!, /Отпуск указывает сам сотрудник, руководитель его команды или отдел кадров/);
  assert.equal((await ask(oleg, away, t.admin, day(5), day(6))).status, 'error');
  assert.equal((await ask(boss, away, vera, day(5), day(6))).status, 'done');
  assert.deepEqual(await told(vera), [`Вам указан отпуск с ${show(day(5))} по ${show(day(6))}`]);
  assert.equal((await ask(hr, back, vera, day(5), day(6))).status, 'done');
  assert.deepEqual(await told(vera), ['Ваш отпуск отменён']);
  assert.match((await ask(vera, away, vera, day(6), day(5))).error!, /раньше, чем начинается/);
  assert.match((await ask(vera, away, vera, day(5), day(6), vera)).error!, /другой человек/);
  const late = await ask(vera, away, vera, day(-9), day(-5));
  assert.deepEqual([late.status, late.result, await mine(vera)], ['failed', 'Дни уже прошли', []]);
  // Заболел вчера, а заявку подал сегодня: отмечается.
  assert.equal((await ask(vera, away, vera, day(-1), day(1))).status, 'done');
  assert.equal((await ok(boss.get('/away'))).team.find((x: any) => x.id === vera.id).awayFrom, day(-1));
});

test('отпуск кончился: следующий встаёт на его место, а прошедший остаётся в табеле', async () => {
  await ok(vera.put(`/users/${vera.id}/away`, { how: 'add', from: day(30), until: day(33), substituteId: oleg.id }));
  await t.sql`update users set away_from = ${day(-6)}, away_until = ${day(-2)} where id = ${vera.id}`;
  // Этот отпуск уже лежал среди прошедших, но короче: его продлили. Остаётся весь.
  await t.sql`insert into away_more (user_id, from_day, until_day) values (${vera.id}, ${day(-6)}, ${day(-4)})`;
  await awayTick(t.sql);
  const [x] = await t.sql`select away_from, substitute_id from users where id = ${vera.id}`;
  assert.deepEqual([x.away_from, x.substitute_id], [day(30), oleg.id]);
  assert.deepEqual((await mine(vera)).map((r) => r[0]).sort(), [day(-6), day(30)].sort());
  await awayTick(t.sql);
  const sheet = await ok(boss.get(`/time/sheet?from=${day(-6)}&to=${day(-1)}`));
  assert.equal(sheet.people.find((p: any) => p.id === vera.id).days.filter((d: any) => d.away).length, 5);
  // Уволили того, кто должен был заменить: об этом узнают заранее.
  await told(vera);
  await ok(vera.put(`/users/${vera.id}/away`, { how: 'add', from: day(60), until: day(63), substituteId: igor.id }));
  await ok(t.admin.post(`/users/${igor.id}/block`));
  assert.match((await told(vera)).join(), /Игорь не сможет заменить вас в отпуске/);
});

test('запись к человеку обходит все его отпуска, а не только ближайший', async () => {
  const { id } = await ok(t.admin.post('/bases', { name: 'Приём' }));
  const who = (await ok(t.admin.post(`/bases/${id}/fields`, { name: 'К кому', type: 'user' }))).id;
  const at = (await ok(t.admin.post(`/bases/${id}/fields`, { name: 'Время', type: 'datetime', slot: { ...newSlot(), by: who, hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '12:00' }], holidays: false, notice: 0, ahead: 90 } }))).id;
  const { days } = await ok(t.admin.get(`/slots?${new URLSearchParams({ field: at, who: vera.id, from: day(58) })}`));
  assert.deepEqual(days.map((d: any) => d.date).slice(0, 3), [day(58), day(59), day(64)]);
});

test('агент видит все отпуска, добавляет ещё один и убирает его', async () => {
  const a = await agent(t, t.admin, { scopes: { people: { '*': 'write' } } });
  await a.ok('write', { operation: 'people.away', input: { person: 'Олег', from: day(5), until: day(7) } });
  const more = await a.call('write', { operation: 'people.away', input: { person: 'Олег', how: 'add', from: day(40), until: day(44), substitute: 'Вера' } });
  assert.match(more.text, /Вернуть как было: write people\.away с input .*"how":"cancel"/, more.text);
  const one = await a.ok('read', { operation: 'people.get', input: { person: 'Олег' } });
  assert.deepEqual([one.away.from, one.away_later.map((x: any) => [x.from, x.until, x.substitute.name])], [day(5), [[day(40), day(44), 'Вера']]]);
  await a.ok('write', { operation: 'people.away', input: { person: 'Олег', how: 'cancel', from: day(40), until: day(44) } });
  assert.deepEqual(await mine(oleg), [[day(5), day(7), null]]);
});
