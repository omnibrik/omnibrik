// Кому что видно в процессе: ни один выход не отдаёт то, чего человек видеть не должен, а открыть закрытое может только тот, кому разрешили.
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { after, before, test } from 'node:test';
import { emptyReport, type ReportConfig } from '@crm/shared/report';
import type { FormField } from '@crm/shared/process';
import type { FieldSight, Show } from '@crm/shared/sight';
import { makeStep } from '@crm/shared/steps';
import { draft, makeBase, ok, publish, start, testApp, turn, view, type Client, type TestApp } from './bricks-kit.ts';
import { agent } from './agent-kit.ts';
import { all, makeKey } from './api-kit.ts';
import { json, serve, type Stub } from './connections-kit.ts';
import { crawl, leaks, roleFor } from './guard-kit.ts';
import { loadDef } from '../src/modules/engine/defs.ts';
import { network } from '../src/modules/engine/http.ts';
import { everyoneSees } from '../src/modules/engine/sight.ts';
import { hooksIdle } from '../src/modules/api/hooks.ts';
import { RealReader } from '../src/modules/papers/reader.ts';
import { eventText, noticeText, taskText, type Notice } from '../src/modules/telegram/gist.ts';
import { ruled } from '@crm/shared/sight';

let t: TestApp;
let base: Awaited<ReturnType<typeof makeBase<'Имя'>>>;
let worker: Client;
let watcher: Client;
let author: Client;
let clerk: Client;
let stub: Stub;
const WORD = 'маркер-9137-значение';
const NAME = 'Кодовое поле Зет';

const step = (kind: Parameters<typeof makeStep>[0], o: object) => ({ ...makeStep(kind), ...o }) as never;
const field = (id: string, name: string, type = 'text', o: object = {}) => ({ id, name, type, ...o }) as FormField;
const see = (rest: Show, who: Record<string, Show> = {}, o: object = {}): FieldSight => ({ who: Object.entries(who).map(([k, show]) => ({ who: k as never, show })), rest, ...o });
const task = (o: object = {}) => step('task', { id: 's', who: { kind: 'user', userId: worker.id }, action: 'делает', form: [field('itog', 'Итог')], ...o });
const card = async (who: Client, id: string) => ok(who.get(`/requests/${id}`));
const reveal = (who: Client, id: string, f: string) => who.post(`/requests/${id}/reveal`, { field: f });
const taskOf = async (id: string) => (await t.sql<{ id: string }[]>`select id from tasks where request_id = ${id} order by created_at desc limit 1`)[0].id;

const real = { ...network };
before(async () => {
  t = await testApp();
  Object.assign(network, { isInternal: (ip: string) => ip !== '127.0.0.1' && real.isInternal(ip), resolve: async (host: string) => (host.endsWith('.test') ? [{ address: '127.0.0.1', family: 4 }] : real.resolve(host)) });
  stub = await serve((_, res) => json(res, 200, { ok: true }));
  base = await makeBase(t, { Имя: { type: 'text' } });
  const none = { view: 'none', create: false, edit: 'none' } as const;
  await roleFor(t, 'sees', base.id, none, [{ object: 'kind', id: '*', rights: { start: false, watch: 'all', edit: false } }, { object: 'cap', id: 'reports', rights: true }]);
  await roleFor(t, 'works', base.id, none, [{ object: 'kind', id: '*', rights: { start: true, watch: 'none', edit: false } }]);
  await roleFor(t, 'makes', base.id, none, [{ object: 'kind', id: '*', rights: { start: true, watch: 'all', edit: true } }, { object: 'cap', id: 'processes', rights: true }, { object: 'cap', id: 'reports', rights: true }]);
  worker = await t.user({ roles: ['works'], team: 'Команда 1' });
  clerk = await t.user({ roles: ['works'], team: 'Команда 1' });
  watcher = await t.user({ roles: ['sees'], team: 'Команда 2' });
  author = await t.user({ roles: ['makes'], team: 'Команда 1' });
});
after(async () => {
  Object.assign(network, real);
  await stub.close();
  await t.close();
});

test('без правил всё как раньше: открытое открыто, секрет и маска точками, личное только с правом', async () => {
  const id = await publish(t, { form: [field('a', 'Заметка'), field('b', 'Телефон', 'phone', { mask: 4 }), field('c', 'Пароль', 'secret'), field('d', 'Паспорт', 'text', { personal: true })], title: 'Заявка {{data.a}}', steps: [task()] });
  const r = await start(clerk, id, { data: { a: 'слово', b: '+12025554433', c: 'секретное', d: 'N123' } });
  await turn(t);
  for (const who of [watcher, worker, clerk]) {
    const x = await card(who, r);
    assert.deepEqual(x.fields.map((f: FormField) => f.id), ['a', 'b', 'c']);
    assert.ok(x.fields.every((f: object) => !('see' in f) && !('shut' in f) && !('locked' in f)));
    assert.deepEqual([x.title, x.data.a, x.data.c], ['Заявка слово', 'слово', { filled: true }]);
    assert.match(String(x.data.b), /•.*44 33$/);
  }
  assert.equal((await reveal(watcher, r, 'c')).status, 403);
  for (const who of [worker, clerk]) assert.equal((await ok(reveal(who, r, 'c'))).value, 'секретное');
});

test('поля «не видит» нет ни в одном выходе', async () => {
  const hidden = field('zet', NAME, 'text', { see: see('none', { starter: 'full', doers: 'full', service: 'none', client: 'none' }) });
  await ok(t.admin.put('/telegram/settings', { ...(await ok(t.admin.get('/telegram'))).settings, details: [] }));
  const id = await publish(t, {
    title: 'Выплата {{data.zet}}', form: [hidden, field('vid', 'Открытое'), field('kop', 'Копия', 'formula', { expr: '{zet}', resultType: 'text' })],
    steps: [
      step('calc', { id: 'c', field: field('schet', 'Посчитано'), expr: '{data.zet}' }),
      step('http', { id: 'h', method: 'POST', url: `${stub.url}/in`, body: '{"v":"{{data.zet}}","o":"{{data.vid}}"}' }),
      step('notify', { id: 'n', who: { kind: 'user', userId: watcher.id }, text: 'Готово: {{data.zet}} и {{data.vid}}' }),
      task({ title: 'Перевести {{data.zet}}' }),
    ],
  });
  await ok(t.admin.post('/webhooks', { name: 'всё', url: `http://shop.test:${stub.host.split(':')[1]}/hook`, events: ['request.started'], processes: [id], details: true, fields: ['zet', 'vid'], personal: true }));
  const r = await start(clerk, id, { data: { zet: WORD, vid: 'видно-всем' } });
  for (let i = 0; i < 6; i++) { await turn(t); await hooksIdle(); }
  const words = [WORD, NAME];

  // Свои видят, чужие нет: проверка не пустая.
  for (const who of [clerk, worker]) assert.equal((await card(who, r)).data.zet, WORD);
  assert.equal((await ok(worker.get(`/tasks/${await taskOf(r)}`))).context.find((x: { field: FormField }) => x.field.id === 'zet').value, WORD);

  // Каждый адрес чтения с каждым известным номером: карточка, список, контроль, канбан, «Присмотр», уведомления, поиск.
  const walked = await crawl(t, watcher, words);
  assert.ok(walked.opened > 40, `открылось ${walked.opened}`);
  assert.deepEqual(walked.found, []);
  const seen = await card(watcher, r);
  assert.deepEqual(seen.fields.map((f: FormField) => f.id), ['vid']);
  assert.match(JSON.stringify(await ok(watcher.get('/notifications'))), /видно-всем/);
  assert.equal((await ok(watcher.get(`/requests?search=${encodeURIComponent('маркер')}`))).total, 0);
  assert.deepEqual((await ok(watcher.get(`/search?q=${encodeURIComponent('маркер-9137')}`))), []);

  // Общие тексты: их хранит сама база.
  const texts = JSON.stringify(await t.sql`select title from requests where id = ${r} union all select title from tasks where request_id = ${r} union all select text from request_log where request_id = ${r} union all select text from notifications`);
  assert.deepEqual(leaks(texts, [WORD]), []);

  // Отчёт: ни группа, ни условие, ни записи за числом, ни выгрузка.
  const count = { id: 'n', name: 'Сколько', fn: 'count', field: null } as const;
  const report = (o: Partial<ReportConfig>): ReportConfig => ({ ...emptyReport('requests', id), period: { field: null, kind: 'all' }, measures: [count], ...o });
  for (const f of ['data.zet', 'data.schet']) assert.equal((await watcher.post('/data/reports/run', { config: report({ groups: [{ field: f }] }) })).status, 400, 'поля, которого человек не увидит нигде, в отчёте нет');
  // Автор процесса знает, что поле есть, но в чужой заявке значения не видит.
  for (const f of ['data.zet', 'data.schet']) {
    const grouped = await ok(author.post('/data/reports/run', { config: report({ groups: [{ field: f }] }) }));
    assert.deepEqual(leaks(JSON.stringify(grouped.rows), words), []);
    const has = async (op: string, value?: string) => (await ok(author.post('/data/reports/run', { config: report({ filter: { match: 'all', items: [{ id: '1', field: f, op, value } as never] } }) }))).total[0][0]?.v ?? 0;
    assert.deepEqual([await has('eq', WORD), await has('has', 'маркер'), await has('ne', 'другое'), await has('filled'), await has('empty')], [0, 0, 0, 0, 1], f);
    // Записи за числом и файл: ответ обязан быть успешным, иначе проверять было бы нечего.
    assert.deepEqual(leaks(JSON.stringify(await ok(author.post('/data/reports/rows', { config: report({ groups: [{ field: f }] }), measure: 'n', keys: [{ any: true }] }))), [WORD]), []);
    const saved = await ok(author.post('/reports', { name: `Отчёт ${f}`, about: '', config: report({ groups: [{ field: f }] }) }));
    const file = await t.app.inject({ method: 'POST', url: `/api/data/reports/${saved.id}/export`, headers: { cookie: author.cookie, 'x-crm': '1' }, payload: {} });
    assert.equal(file.statusCode, 200, file.body.slice(0, 300));
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file.rawPayload as never);
    const cells: string[] = [];
    book.eachSheet((x) => x.eachRow((r) => cells.push(JSON.stringify(r.values))));
    assert.deepEqual([cells.length > 0, leaks(cells.join('\n'), [WORD])], [true, []]);
  }

  // Телеграм с подробностями: человеку, группе и задача исполнителю.
  await t.sql`insert into settings (key, value) values ('telegram', ${t.sql.json({ details: [id] })}) on conflict (key) do update set value = settings.value || excluded.value`;
  const [n] = await t.sql<Notice[]>`select id, user_id, kind, text, link from notifications where user_id = ${watcher.id} and kind = 'message' order by created_at desc limit 1`;
  const said = (await noticeText(t.sql, n))!.text;
  assert.match(said, /видно-всем/);
  assert.deepEqual(leaks(said, words), []);
  assert.deepEqual(leaks((await eventText(t.sql, { event: 'started', request_id: r, task_id: null }))!.text, words), []);
  assert.ok((await taskText(t.sql, await taskOf(r), worker.id))!.text.includes(WORD), 'исполнителю поле открыто');

  // Наружу: запрос в сервис и веб-хук.
  for (const path of ['/in', '/hook']) assert.ok(stub.seen.some((x) => x.path === path && x.body.includes('видно-всем')), path);
  assert.deepEqual(leaks(stub.seen.map((x) => x.body).join('\n'), words), []);

  // Ключ программы того же человека.
  await t.sql`insert into grants (role_id, object, object_id, rights) select id, 'cap', 'agents', 'true' from roles where key = 'sees'`;
  const key = await makeKey(t, watcher, { scopes: all('read', 'processes', 'reports') });
  const got = await key.ok('requests.get', { request: r });
  assert.match(JSON.stringify(got), /видно-всем/);
  assert.deepEqual(leaks(JSON.stringify(got), words), []);

  // Документ: его прочитает каждый, кому открыта заявка.
  const def = await loadDef(t.sql, id, 1);
  const reader = new RealReader(t.sql, { lang: 'ru', open: [] } as never, {} as never, {}, 'UTC');
  const zet = ruled(def).fields.find((f) => f.id === 'zet')!;
  assert.deepEqual([reader.show({ field: zet, value: WORD }, null, false).includes(WORD), reader.show({ field: zet, value: WORD }, null, true)], [false, WORD]);
  assert.equal(everyoneSees(def).full(zet), false);
});

test('открыть точки может только тот, кому разрешили, и это в журнале', async () => {
  const id = await publish(t, {
    form: [field('karta', 'Номер карты', 'text', { see: see('dots', {}, { opens: ['doers'] }) }), field('tel', 'Телефон', 'phone', { mask: 2, see: see('dots', { starter: 'full' }) }), field('kod', 'Пароль', 'secret', { see: see('none', { doers: 'dots', starter: 'filled' }) }), field('nikto', 'Закрыто', 'text', { see: see('dots', {}, { open: 'no' }) })],
    steps: [task()],
  });
  const r = await start(clerk, id, { data: { karta: '4400123412341234', tel: '+12025554433', kod: 'пароль-77', nikto: 'никому' } });
  await turn(t);
  const by = async (who: Client) => (await card(who, r)).data;
  assert.deepEqual([(await by(clerk)).tel, (await by(clerk)).karta, (await by(clerk)).kod], ['+12025554433', '•••', { filled: true }]);
  assert.ok(!('kod' in (await by(watcher))) && !JSON.stringify(await card(watcher, r)).includes('Пароль'));
  assert.ok(!JSON.stringify([await card(worker, r), await card(watcher, r)]).match(/4400123412341234|пароль-77|никому/));

  assert.equal((await ok(reveal(worker, r, 'karta'))).value, '4400123412341234');
  assert.equal((await ok(reveal(worker, r, 'kod'))).value, 'пароль-77');
  for (const [who, f] of [[clerk, 'karta'], [watcher, 'karta'], [watcher, 'tel'], [clerk, 'kod'], [worker, 'nikto'], [watcher, 'kod']] as const) assert.ok([403, 404].includes((await reveal(who, r, f)).status), f);
  const log = await t.sql`select user_id, field from view_log where request_id = ${r} and kind = 'reveal' order by id`;
  assert.deepEqual(log.map((x) => [x.user_id === worker.id, x.field]), [[true, 'Номер карты'], [true, 'Пароль']]);

  // Администратор видит, что поле есть, и открывает его кнопкой. Это тоже в журнале.
  const mine = await view(t, r);
  assert.ok(mine.fields.length === 4 && !JSON.stringify(mine.data).includes('никому'));
  assert.equal((await ok(reveal(t.admin, r, 'nikto'))).value, 'никому');
  assert.equal((await t.sql`select count(*)::int as n from view_log where request_id = ${r} and user_id = ${t.admin.id} and kind = 'reveal'`)[0].n, 1);
});

test('«после подтверждения входа» требует свежего входа, секрет целиком сразу пишется в журнал', async () => {
  const id = await publish(t, { form: [field('schet', 'Счёт', 'text', { see: see('dots', {}, { open: 'login' }) }), field('kod', 'Пароль', 'secret', { see: see('none', { doers: 'full' }) })], steps: [task()] });
  const r = await start(clerk, id, { data: { schet: 'KZ-001', kod: 'пароль-сразу' } });
  await turn(t);
  assert.equal((await card(worker, r)).data.kod, 'пароль-сразу');
  await card(worker, r);
  assert.equal((await t.sql`select count(*)::int as n from view_log where request_id = ${r} and kind = 'reveal'`)[0].n, 1, 'карточка перечитывается, запись одна');
  await t.sql`update sessions set proved_at = now() - interval '1 day' where user_id = ${worker.id}`;
  const late = await reveal(worker, r, 'schet');
  assert.deepEqual([late.status, late.body.error.code], [403, 'prove']);
  await t.sql`update sessions set proved_at = now() where user_id = ${worker.id}`;
  assert.equal((await ok(reveal(worker, r, 'schet'))).value, 'KZ-001');
});

test('исполнителю только выбранное, а выданной строке своё правило у каждого поля', async () => {
  const goods = await makeBase(t, { Логин: { type: 'text' }, Цена: { type: 'text' }, Закупка: { type: 'text' }, Ключ: { type: 'secret' } });
  await goods.add({ Логин: 'вход-1', Цена: 'цена-1', Закупка: 'закупка-1', Ключ: 'ключ-1' });
  const id = await publish(t, {
    form: [field('nado', 'Нужное'), field('lishnee', 'Лишнее')],
    steps: [
      step('issue', { id: 'v', baseId: goods.id, count: { value: 1 }, who: { kind: 'user', userId: worker.id }, see: [{ field: goods.f.Цена, show: 'dots' }, { field: goods.f.Закупка, show: 'none' }, { field: goods.f.Ключ, show: 'full' }] }),
      task({ view: ['data.nado', ...Object.values(goods.f).map((x) => `step.v.${x}`)] }),
    ],
  });
  const r = await start(clerk, id, { data: { nado: 'нужное-слово', lishnee: 'лишнее-слово' } });
  await turn(t);
  const seen = JSON.stringify([await ok(worker.get(`/tasks/${await taskOf(r)}`)), await card(worker, r)]);
  assert.ok(seen.includes('нужное-слово'));
  assert.deepEqual(leaks(seen, ['лишнее-слово', 'Лишнее', 'цена-1', 'закупка-1', 'Закупка']), []);
  assert.ok(seen.includes('вход-1') && seen.includes('ключ-1'), seen.slice(0, 3000));
  assert.ok(JSON.stringify(await card(clerk, r)).includes('лишнее-слово'), 'запустивший видит всё, что открыто');
  const [given] = await t.sql<{ id: number }[]>`select id from issued_rows where request_id = ${r}`;
  assert.equal((await ok(worker.post(`/issued/${given.id}/reveal`, { field: goods.f.Цена }))).value, 'цена-1');
  assert.ok([403, 404].includes((await worker.post(`/issued/${given.id}/reveal`, { field: goods.f.Закупка })).status));
});

test('без права на личные данные нельзя открыть их через правку процесса, а старое новая версия не открывает никому', async () => {
  const strict = see('none', { doers: 'full' });
  const make = (rule: FieldSight | undefined, personal = true) => ({ start: { kind: 'button' }, title: '', teams: null, form: [field('pasport', 'Паспорт', 'text', { personal, ...(rule ? { see: rule } : {}) }), field('x', 'Реквизит', 'text', { see: see('none', { doers: 'full' }) })], steps: [task()] });
  const id = await publish(t, make(strict) as never);
  const put = async (who: Client, def: object) => {
    const [{ draft_rev: rev }] = await t.sql<{ draft_rev: number }[]>`select draft_rev from processes where id = ${id}`;
    const saved = await ok(who.put(`/processes/${id}/draft`, { rev, def }));
    return who.post(`/processes/${id}/publish`, { rev: saved.rev });
  };
  const old = await start(clerk, id, { data: { pasport: 'N777', x: 'старое' } });
  await turn(t);
  for (const def of [make(see('full')), make(see('none', { doers: 'full', owner: 'dots' })), make(undefined, false)]) assert.match(JSON.stringify((await put(author, def)).body), /личн/i);
  assert.equal((await put(author, make(see('none', { doers: 'dots' })))).status, 200, 'закрыть сильнее можно');

  // Реквизит автор открыть может, но только в новых заявках.
  const wide = make(see('none', { doers: 'dots' }));
  wide.form[1] = field('x', 'Реквизит', 'text', { see: see('full') });
  assert.equal((await put(author, wide)).status, 200);
  assert.ok(!JSON.stringify(await card(watcher, old)).includes('старое'));
  const fresh = await start(clerk, id, { data: { x: 'новое' } });
  assert.equal((await card(watcher, fresh)).data.x, 'новое');

  // Право роли сильнее правила, пока компания не решила иначе.
  const other = await publish(t, make(see('full')) as never);
  const r = await start(clerk, other, { data: { pasport: 'N888' } });
  assert.ok(!('pasport' in (await card(watcher, r)).data));
  await ok(t.admin.put('/choices/sightPersonal', { value: 'process' }));
  assert.equal((await card(watcher, r)).data.pasport, 'N888');
  await ok(t.admin.put('/choices/sightPersonal', { value: 'both' }));
});

test('ИИ-агент отвечает, кто увидит поле, и предупреждает о слишком открытом', async () => {
  const id = await publish(t, { form: [field('karta', 'Номер карты', 'text', { see: see('none', { doers: 'full' }) }), field('kod', 'Пароль', 'secret', { see: see('full') })], steps: [task()] });
  const [{ name }] = await t.sql<{ name: string }[]>`select name from processes where id = ${id}`;
  const a = await agent(t, t.admin, {});
  const one = await a.ok('who_sees', { process: name, field: 'номер карты' });
  assert.equal(one.fields.length, 1);
  assert.equal(one.fields[0].sees['Кто запустил'], 'Не видит');
  assert.equal(Object.entries(one.fields[0].sees).find(([k]) => k.includes('шаг'))?.[1], 'Целиком');
  assert.match((await a.ok('who_sees', { process: name })).fields[1].warning, /\S/);
  await a.fails('who_sees', { process: name, field: 'нет такого' }, /Номер карты/);
  await a.client.close();
});

test('таблицу правят двое: вторая правка не затирает первую', async () => {
  const { id } = await draft(t, { form: [field('a', 'Счёт'), field('b', 'Карта')], steps: [task()] });
  const one = await ok(t.admin.get(`/processes/${id}`));
  const two = await ok(author.get(`/processes/${id}`));
  const set = (def: { form: FormField[] }, f: string, rule: FieldSight) => ({ ...def, form: def.form.map((x) => (x.id === f ? { ...x, see: rule } : x)) });
  await ok(t.admin.put(`/processes/${id}/draft`, { rev: one.rev, def: set(one.def, 'a', see('dots')) }));
  const late = await author.put(`/processes/${id}/draft`, { rev: two.rev, def: set(two.def, 'b', see('none')) });
  assert.equal(late.status, 409);
  const now = await ok(author.get(`/processes/${id}`));
  await ok(author.put(`/processes/${id}/draft`, { rev: now.rev, def: set(now.def, 'b', see('none')) }));
  const done = await ok(t.admin.get(`/processes/${id}`));
  assert.deepEqual(done.def.form.map((f: FormField) => f.see?.rest), ['dots', 'none']);
});
