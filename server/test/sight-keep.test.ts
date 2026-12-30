// Срок хранения полей заявки, предупреждения перед публикацией, что видит клиент и человек по ссылке, «Новые поля» в документе настройки.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { emptyDef, type FormField } from '@crm/shared/process';
import { makeStep } from '@crm/shared/steps';
import { checkDef } from '@crm/shared/publish';
import { delicate, suggestion, usualNewFields, type FieldSight, type Show } from '@crm/shared/sight';
import { dump, NO_ID } from './guard-kit.ts';
import { draft, enter, fakeSender, kit, nextIp, ok, publish, start, turn, Browser, type Client, type TestApp } from './portal-kit.ts';
import { testApp } from './helpers.ts';
import { setMailCarrier } from '../src/core/mailer.ts';
import { eraseDue } from '../src/modules/guard/erase.ts';
import { loadWorld } from '../src/modules/processes/world.ts';

let [t, b]: TestApp[] = [];
let worker: Client;
let watcher: Client;
before(async () => {
  [t, b] = await Promise.all([testApp(), testApp({ empty: true })]);
  worker = await t.user({ roles: ['lead'], team: 'Команда 1' });
  watcher = await t.user({ roles: ['junior'], team: 'Команда 2' });
});
after(async () => {
  await t?.close();
  await b?.close();
});

const step = (kind: Parameters<typeof makeStep>[0], o: object) => ({ ...makeStep(kind), ...o }) as never;
const field = (id: string, name: string, type = 'text', o: object = {}) => ({ id, name, type, ...o }) as FormField;
const see = (rest: Show, who: Record<string, Show> = {}, o: object = {}): FieldSight => ({ who: Object.entries(who).map(([k, show]) => ({ who: k as never, show })), rest, ...o });
const erase = (days: number, rest: Show = 'full') => see(rest, {}, { later: { do: 'erase', days } });
const taskOf = async (id: string) => (await t.sql<{ id: string }[]>`select id from tasks where request_id = ${id} order by created_at desc limit 1`)[0].id;
const upload = async (name: string, who = worker) => {
  const body = `--b\r\ncontent-disposition: form-data; name="file"; filename="${name}"\r\ncontent-type: text/plain\r\n\r\nсодержимое\r\n--b--\r\n`;
  return (await t.app.inject({ method: 'POST', url: '/api/files', headers: { cookie: who.cookie, 'x-crm': '1', 'content-type': 'multipart/form-data; boundary=b' }, payload: Buffer.from(body) })).json().id as string;
};

test('стирание убирает значение отовсюду, открытые заявки не трогает, два сервера не делают это дважды', async () => {
  const inner = await publish(t, { form: [field('kopiya', 'Копия')], steps: [step('calc', { id: 'c', field: field('vnutri', 'Внутри'), expr: '{data.kopiya}' })] });
  const id = await publish(t, {
    title: 'Анкета {{data.pasport}}', form: [field('pasport', 'Паспорт', 'text', { see: erase(10) }), field('summa', 'Сумма', 'money', { currency: 'USD', see: erase(10) }), field('kod', 'Пароль', 'secret', { see: erase(10, 'dots') }), field('skan', 'Скан', 'file', { see: erase(10) }), field('imya', 'Имя')],
    steps: [
      step('calc', { id: 'k', field: field('stroka', 'Строка'), expr: '{data.pasport}' }),
      step('subprocess', { id: 'p', processId: inner, wait: true, inputs: [{ fieldId: 'kopiya', value: { ref: 'data.pasport' } }] }),
      step('notify', { id: 'n', who: { kind: 'user', userId: watcher.id }, text: 'Проверьте {{data.pasport}}' }),
      step('task', { id: 's', who: { kind: 'user', userId: worker.id }, title: 'Сверить {{data.pasport}}', action: 'сверяет', form: [field('pasport', 'Паспорт', 'text', { see: erase(10) })] }),
    ],
  });
  const make = async (n: string) => {
    const file = await upload(`${n}.txt`);
    const r = await start(worker, id, { data: { pasport: `паспорт-${n}`, summa: 98_765_43, kod: `секрет-${n}`, skan: [file], imya: 'Анна' } });
    for (let i = 0; i < 4; i++) await turn(t);
    return { r, file };
  };
  const done = await make('закрытой');
  const live = await make('открытой');
  // «Не получается» с этим же значением: его копию держит и «Присмотр».
  await ok(worker.post(`/tasks/${await taskOf(done.r)}/stuck`, { note: 'паспорт-закрытой не читается', pass: false }));
  await ok(worker.post(`/tasks/${await taskOf(done.r)}/resume`, {}));
  await ok(worker.post(`/tasks/${await taskOf(done.r)}/complete`, { data: { pasport: 'паспорт-закрытой' }, comment: 'сверил паспорт-закрытой' }));
  await turn(t);
  await eraseDue(t.sql);
  assert.ok((await dump(t, ['паспорт-закрытой'])).length >= 4, 'срок не вышел: всё на месте');

  await t.sql`update requests set finished_at = finished_at - interval '11 days' where finished_at is not null`;
  await Promise.all([eraseDue(t.sql), eraseDue(t.sql), eraseDue(t.sql)]);
  assert.deepEqual(await dump(t, ['паспорт-закрытой', 'секрет-закрытой', done.file], ['files']), [], JSON.stringify(await t.sql`select * from requests x where x::text like '%паспорт-закрытой%'`));
  const [x] = await t.sql`select title, data, steps from requests where id = ${done.r}`;
  assert.deepEqual([x.title, x.data], ['Анкета •••', { stroka: '•••', imya: 'Анна' }]);
  assert.equal((await t.sql`select count(*)::int as n from request_log where request_id = ${done.r} and kind = 'erased'`)[0].n, 1);
  assert.equal((await t.sql`select count(*)::int as n from sealed_values where request_id = ${done.r}`)[0].n, 0);
  assert.equal((await t.sql`select count(*)::int as n from file_links where request_id = ${done.r}`)[0].n, 0);
  assert.match(JSON.stringify((await ok(t.admin.get(`/requests/${done.r}`))).log), /По сроку хранения стёрто: «Паспорт»/);

  const [y] = await t.sql`select title, data from requests where id = ${live.r}`;
  assert.deepEqual([y.title, y.data.pasport, y.data.summa, y.data.skan], ['Анкета паспорт-открытой', 'паспорт-открытой', 98_765_43, [live.file]]);
  assert.equal((await ok(worker.post(`/requests/${live.r}/reveal`, { field: 'kod' }))).value, 'секрет-открытой');
});

test('закрытое по сроку и закрытое новой версией: прежние заявки и их названия тоже закрываются', async () => {
  const def = (rule?: FieldSight) => ({ ...emptyDef(), title: 'Счёт {{data.iban}}', form: [field('iban', 'Счёт', 'text', rule ? { see: rule } : {})], steps: [step('task', { id: 's', who: { kind: 'user', userId: worker.id }, action: 'платит', form: [] })] });
  const id = await publish(t, def());
  const r = await start(worker, id, { data: { iban: 'KZ-11-22-33' } });
  await turn(t);
  const all = async () => JSON.stringify([await ok(t.admin.get(`/requests?processId=${id}`)), await ok(t.admin.get(`/requests/${r}`))]);
  assert.match(await all(), /Счёт KZ-11-22-33/);
  const put = async (d: object) => {
    const [{ draft_rev: rev }] = await t.sql<{ draft_rev: number }[]>`select draft_rev from processes where id = ${id}`;
    await ok(t.admin.post(`/processes/${id}/publish`, { rev: (await ok(t.admin.put(`/processes/${id}/draft`, { rev, def: d }))).rev }));
  };
  await put(def(see('dots', { doers: 'full' })));
  for (let i = 0; i < 3; i++) await turn(t);
  assert.doesNotMatch(await all(), /KZ-11/);
  assert.equal((await ok(worker.get(`/requests/${r}`))).data.iban, 'KZ-11-22-33');

  // Закрыть через ноль дней: исполнитель перестаёт видеть сразу после закрытия заявки.
  await put(def(see('dots', { doers: 'full' }, { later: { do: 'dots', days: 0 } })));
  await ok(worker.post(`/tasks/${await taskOf(r)}/complete`, { data: {} }));
  await turn(t);
  assert.equal((await ok(worker.get(`/requests/${r}`))).data.iban, '•••');
});

test('перед публикацией: что подсвечено и что стирание заденет', async () => {
  const roles = await t.sql<{ id: string }[]>`select id from roles where key = 'junior'`;
  for (let i = 0; i < 7; i++) await t.user({ roles: ['junior'], team: 'Команда 3' });
  const { id } = await draft(t, {
    title: 'Оплата {{data.karta}}',
    form: [
      field('karta', 'Номер карты', 'text', { see: see('none', { [`role:${roles[0].id}`]: 'full' }, { later: { do: 'erase', days: 5 } }) }), field('parol', 'Пароль от кабинета'), field('tel', 'Телефон', 'phone'),
      field('spina', 'Спина'), field('kod', 'Код доступа', 'secret', { see: see('none', { [`role:${NO_ID}`]: 'dots' }) }),
    ],
    steps: [step('task', { id: 's', who: { kind: 'user', userId: worker.id }, action: 'платит', form: [field('chek', 'Чек', 'text', { see: see('none', { lead: 'full' }) })] })],
  });
  await ok(t.admin.post('/reports', { name: 'Карты', config: { source: 'requests', of: id, filter: { match: 'all', items: [{ id: '1', field: 'data.karta', op: 'filled' }] }, period: { field: null, kind: 'all' }, groups: [], measures: [{ id: 'm', name: 'Сколько', fn: 'count', field: null }], view: 'number', currency: null, rateSetId: null, compare: 'none', goal: null, funnel: null, sort: 'value', limit: 10 } }));
  const [p] = await t.sql`select draft from processes where id = ${id}`;
  const { issues } = checkDef(p.draft, await loadWorld(t.sql, (await ok(t.admin.get('/me'))).access, id));
  const said = issues.map((i) => i.text).join('\n');
  for (const x of [/«Номер карты» целиком увидят [89] человек/, /«Пароль от кабинета» целиком увидит каждый/, /«Пароль от кабинета» лежит в базе обычным текстом/, /«Номер карты» стирается насовсем через 5 дней/, /нужно ещё в других местах: отчёт «Карты»/, /«Номер карты» в названии заявки выйдет точками/, /«Код доступа»: в правиле названы роль или шаг/, /«Чек»: исполнитель заполнит/]) assert.match(said, x);
  assert.doesNotMatch(said, /Спина|«Телефон»/);
  assert.ok(issues.every((i) => i.warn), 'это предупреждения, а не запрет');
  const world = await ok(t.admin.get(`/processes/${id}/sight?fields=karta,tel`));
  assert.deepEqual([world.uses, world.client], [{ karta: ['отчёт «Карты»'] }, null]);
  assert.equal((await watcher.get(`/processes/${id}/sight`)).status, 403);
});

test('подсказка по названию поля и «Новые поля» в документе настройки', async () => {
  const rules = usualNewFields();
  const kind = (name: string, type = 'text') => delicate(field('x', name, type), rules);
  assert.deepEqual([kind('Пароль'), kind('CVV'), kind('Номер карты'), kind('Паспорта клиента'), kind('Телефон', 'phone'), kind('Спина'), kind('Картина'), kind('Сумма', 'money')], ['secret', 'secret', 'requisite', 'requisite', 'phone', null, null, null]);
  assert.deepEqual([suggestion(field('x', 'Пароль'), rules)!.type, suggestion(field('x', 'Комментарий'), rules)], ['secret', null]);

  const next = { ...rules, crowd: 14, later: { do: 'erase', days: 90 }, kinds: { ...rules.kinds, phone: { show: 'dots', words: ['телефон', 'сотовый'] } } };
  await ok(t.admin.put('/guard/fields', next));
  assert.equal((await watcher.put('/guard/fields', next)).status, 403);
  await t.sql`update sessions set proved_at = now() - interval '1 day' where user_id = ${t.admin.id}`;
  const risky = await t.admin.put('/guard/fields', { ...next, kinds: { ...next.kinds, secret: { show: 'full', words: ['пароль'] } } });
  assert.deepEqual([risky.status, risky.body.error.code], [403, 'prove']);
  await t.sql`update sessions set proved_at = now() where user_id = ${t.admin.id}`;

  // Правила полей и «Новые поля» переезжают в другую систему без потерь.
  const role = (await t.sql<{ id: string }[]>`select id from roles where key = 'lead'`)[0].id;
  await publish(t, { form: [field('schet', 'Счёт', 'text', { see: see('none', { [`role:${role}`]: 'full', 'step:s': 'dots', client: 'filled' }, { open: 'login', opens: ['doers'], later: { do: 'dots', days: 3 } }) })], steps: [step('task', { id: 's', who: { kind: 'role', roleId: role, team: 'any' }, action: 'платит', form: [field('itog', 'Итог')], view: ['data.schet'] })] });
  const doc = await ok(t.admin.post('/config/export', {}));
  const mine = Object.values(doc.parts.processes as Record<string, { def: { form: FormField[] } }>).find((x) => x.def?.form?.some((f) => f.id === 'schet'))!;
  assert.deepEqual(mine.def.form[0].see!.who[0], { who: 'role:roles.lead', show: 'full' });
  const small = { version: doc.version, parts: { newFields: doc.parts.newFields } };
  const plan = await ok(b.admin.post('/config/plan', { doc: small }));
  await ok(b.admin.post('/config/apply', { doc: small, stamp: plan.stamp }));
  assert.deepEqual((await ok(b.admin.post('/config/export', {}))).parts.newFields, doc.parts.newFields);
});

test('клиент в кабинете и человек по ссылке видят поле только по правилу', async () => {
  setMailCarrier({ ready: async () => true, send: async () => {} });
  fakeSender('email', 'email');
  const k = await kit(t);
  const id = await publish(t, {
    start: { kind: 'button' }, title: 'Выплата', teams: null,
    form: [
      field('who', 'Клиент', 'link', { linkBaseId: k.base.id }), field('a', 'Открытое поле'), field('n', 'Внутреннее', 'text', { see: see('full', { client: 'none' }) }), field('d', 'Точками', 'text', { see: see('full', { client: 'dots' }) }),
      field('z', 'Заполненное', 'text', { see: see('full', { client: 'filled' }) }), field('p', 'Доступ', 'secret', { see: see('dots', { client: 'full' }) }), field('s', 'По умолчанию', 'text', { see: see('none') }), field('f', 'Файл', 'file', { see: see('full', { client: 'none' }) }),
    ],
    steps: [step('task', { id: 'x', who: { kind: 'external', label: 'Клиент' }, action: 'подтверждает', reveal: ['data.d'], form: [field('n', 'Внутреннее', 'text'), field('ok', 'Согласны?')] })],
  });
  const show = (x: string, how = 'same') => ({ id: x, name: '', show: how });
  Object.assign(k.settings.processes[0], { id, by: 'who', fields: ['a', 'n', 'd', 'z', 's', 'f'].map((x) => show(x, x === 'd' ? 'full' : 'same')), states: [], answers: ['x'], cancelSteps: [] });
  await k.save();
  await k.invite(k.anna);
  const file = await upload('внутренний.txt', t.admin);
  const r = await start(t.admin, id, { data: { who: [k.anna], a: 'видно', n: 'слово-внутри', d: 'слово-точками', z: 'слово-заполнено', p: 'доступ-клиенту', s: 'слово-никому', f: [file] } });
  await turn(t);
  const anna = await enter(t, 'anna@example.com');
  const seen = await ok(anna.get(`/portal/requests/${r}`));
  assert.deepEqual(seen.fields.map((x: { name: string; text: string }) => [x.name, x.text]), [['Открытое поле', 'видно'], ['Точками', '•••'], ['Заполненное', 'Заполнено'], ['Доступ', 'доступ-клиенту']]);
  assert.equal((await t.sql`select count(*)::int as n from request_log where request_id = ${r} and kind = 'handout'`)[0].n, 1);
  assert.equal((await anna.get(`/portal/files/${file}`)).status, 404);

  // По ссылке человек заполняет то же поле, но вписанного другими не видит.
  const [{ token }] = await t.sql<{ token: string }[]>`select token from tasks where request_id = ${r} and status = 'open'`;
  const page = await ok(new Browser(t, { ip: nextIp() }).get(`/x/${token}`));
  assert.doesNotMatch(JSON.stringify(page), /слово-/);
  assert.deepEqual(page.form.map((x: FormField) => [x.name, x.shut ?? null]), [['Внутреннее', 'filled'], ['Согласны?', null]]);
  // Чужое поле открывают кнопкой, и первое открытие остаётся в истории.
  assert.deepEqual(page.hidden.map((x: { name: string }) => x.name), ['Точками']);
  const guest = new Browser(t, { ip: nextIp() });
  for (let i = 0; i < 2; i++) assert.deepEqual(await ok(guest.post(`/x/${token}/reveal`, { n: page.hidden[0].n })), { value: 'слово-точками' });
  assert.equal((await t.sql`select count(*)::int as n from request_log where request_id = ${r} and kind = 'handout' and data ->> 'field' = 'd'`)[0].n, 1);
});
