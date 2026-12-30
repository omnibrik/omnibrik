// Счёт просмотров у клиентов кабинета, где указана команда, поиск по журналу на своём языке и точные ответы разбора запросов.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { z } from 'zod';
import type { FieldDef } from '@crm/shared/fields';
import { makeStep } from '@crm/shared/steps';
import { roleFor } from './guard-kit.ts';
import { precise } from '../src/core/read.ts';
import { kit, makeBase, ok, publish, start, testApp, type Client, type TestApp } from './portal-kit.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
});
after(() => t?.close());
const english = async (u: Client, url: string) => (await t.app.inject({ method: 'GET', url: `/api${url}`, headers: { cookie: u.cookie, 'x-crm': '1', 'x-lang': 'en' } })).json();

test('список клиентов кабинета считает просмотры: сверх предела названий не видно, виденное сегодня не считается заново', async () => {
  const k = await kit(t);
  await k.save();
  await k.invite(k.anna, k.boris, k.vera);
  await roleFor(t, 'Смотрит', k.base.id, { view: 'all', limits: { list: { day: 2 } } });
  const clerk = await t.user({ roles: ['Смотрит'] });
  const first = await ok(clerk.get('/portal-clients'));
  assert.equal(first.items.length, 2);
  assert.match(first.limit.text, /предел/i);
  assert.deepEqual((await ok(clerk.get('/portal-clients'))).items.map((x: any) => x.name).sort(), first.items.map((x: any) => x.name).sort(), 'те же двое, третьего не добавить повтором');
  const third = ['Анна', 'Борис', 'Вера'].find((n) => !first.items.some((x: any) => x.name === n))!;
  const [{ n }] = await t.sql<{ n: number }[]>`select coalesce(sum(n), 0)::int as n from view_counts where user_id = ${clerk.id} and base_id = ${k.base.id} and kind = 'list'`;
  assert.equal(n, 2, 'просмотры записаны');
  const rows = await ok(clerk.post(`/bases/${k.base.id}/query`, {}));
  assert.ok(!JSON.stringify(rows).includes(third), 'предел общий со списком самой базы');
  assert.equal((await ok(t.admin.get('/portal-clients'))).limit, undefined);
});

test('команду в архив: сказано, где она выбрана, и пока это так, в архив не убрать', async () => {
  const team = (await ok(t.admin.post('/teams', { name: 'Ночная' }))).id;
  const places = async () => (await ok(t.admin.get(`/teams/${team}/places`))).places as string[];
  assert.deepEqual(await places(), []);
  const base = await makeBase(t, { Имя: { type: 'text' }, Кто: { type: 'user', people: { team } } as Omit<FieldDef, 'id' | 'name'>, Отдел: { type: 'team', initial: { value: team } } });
  const section = (await ok(t.admin.post('/knowledge/sections', { name: 'Для ночной', readers: { everyone: false, roles: [], teams: [team] } }))).id;
  const process = await publish(t, { steps: [{ ...makeStep('task'), id: 'do', action: 'делает', who: { kind: 'role', roleId: await t.id('roles', 'junior'), team } } as never], teams: null });
  const listed = await publish(t, { steps: [{ ...makeStep('notify'), id: 'n', who: { kind: 'starter' }, text: 'Готово' } as never], teams: [team] });
  assert.ok(listed);
  const [{ name }] = await t.sql<{ name: string }[]>`select name from processes where id = ${process}`;
  assert.deepEqual((await places()).sort(), ['кого можно выбрать в поле «Кто»', 'начальное значение поля «Отдел»', `процесс «${name}»`, 'раздел базы знаний «Для ночной»']);
  const no = await t.admin.post(`/teams/${team}/archive`);
  assert.deepEqual([no.status, /кого можно выбрать в поле «Кто»/.test(no.body.error.message)], [409, true]);

  // Процесс переделали, а начатая заявка живёт по прежней версии: её задача осталась бы без команды.
  const request = await start(t.admin, process);
  await t.sql`insert into process_versions select (jsonb_populate_record(v, jsonb_build_object('version', 2, 'def', jsonb_set(v.def, '{steps,0,who,team}', '"any"')))).* from process_versions v where process_id = ${process} and version = 1`;
  await t.sql`update processes set published = 2 where id = ${process}`;
  assert.ok((await places()).includes(`начатые заявки процесса «${name}»`));
  await ok(t.admin.post(`/requests/${request}/cancel`, { comment: 'не нужна' }));
  await ok(t.admin.patch(`/fields/${base.f.Кто}`, { people: null }));
  await ok(t.admin.patch(`/fields/${base.f.Отдел}`, { initial: null }));
  await ok(t.admin.del(`/knowledge/sections/${section}`));
  assert.deepEqual(await places(), []);
  await ok(t.admin.post(`/teams/${team}/archive`));
  assert.equal((await t.admin.get('/teams/00000000-0000-4000-8000-000000000000/places')).status, 404);
  assert.equal((await (await t.user({ roles: ['junior'] })).get(`/teams/${team}/places`)).status, 403);
});

test('журнал находит запись словами языка, на котором её читают', async () => {
  await ok(t.admin.put('/settings/time', { activity: true, shifts: false, off: [], maxShift: 14 }));
  await ok(t.admin.post('/bases', { name: 'Операции' }));
  const find = async (words: string, en = false) => { const q = `/audit?search=${encodeURIComponent(words)}`; return (en ? await english(t.admin, q) : await ok(t.admin.get(q))).items.map((x: any) => x.title) as string[]; };
  const title = (await english(t.admin, '/audit?limit=100')).items.map((x: any) => x.title).find((x: string) => /work.*time|time.*track/i.test(x));
  assert.ok(title, 'запись по-английски видна');
  assert.ok((await find('рабочего времени')).includes('Учёт рабочего времени'));
  assert.ok((await find(title.slice(2, 9), true)).includes(title), 'по-английски её находят английские слова');
  assert.ok((await find(title.toUpperCase(), true)).includes(title), 'крупные буквы не мешают');
  assert.ok((await find('перац', true)).includes('Операции') || (await find('пераци', true)).includes('Операции'), 'название, которое дали люди, одно на всех');
});

test('неверное значение: ответ называет все варианты, а не первый', async () => {
  const wrong = async (r: Promise<{ status: number; body: any }>, field: string) => { const x = await r; assert.equal(x.status, 400, JSON.stringify(x.body)); return x.body.error.fields[field] as string; };
  const news = { title: 'Новость', text: 'Текст', audience: { everyone: true } };
  for (const when of ['завтра', 5, 'later']) assert.equal(await wrong(t.admin.post('/news', { ...news, when }), 'when'), 'Укажите дату и время, now (сразу) или draft (черновик)', String(when));
  // То же в общем разборе: простые виды названы все, сложные по-прежнему объясняет самый похожий.
  const say = (schema: z.ZodType, value: unknown) => { const r = schema.safeParse(value); return r.success ? '' : precise(r.error.issues).map((i) => `${i.path.join('.')}: ${i.message}`).join('; '); };
  assert.equal(say(z.object({ x: z.union([z.literal('all'), z.literal('mine'), z.number()]) }), { x: 'ours' }), 'x: Подходит одно из значений: all или mine');
  assert.equal(say(z.object({ x: z.union([z.boolean(), z.array(z.string())]) }), { x: 'да' }), 'x: Здесь нужно другое значение: true или false или список');
  assert.equal(say(z.union([z.literal('all'), z.number().min(3), z.string().min(9)]), 1), ': Не меньше 3', 'тип уже подошёл: о других видах говорить незачем');
  assert.equal(say(z.object({ x: z.union([z.strictObject({ value: z.number() }), z.strictObject({ ref: z.string() })]) }), { x: { value: 'а' } }), 'x.value: Здесь нужно другое значение: число');
  // Один подходящий вид из нескольких: про остальные говорить незачем.
  assert.match(await wrong(t.admin.put('/inbox/settings', { assign: { mode: 'rules', roleId: null, rules: [{ id: 'r', channel: null, words: '', to: { kind: 'nobody' } }] } }), 'assign.rules.0.to.kind'), /owner.*role.*team/);
});
