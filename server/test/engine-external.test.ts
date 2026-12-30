import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
// Стенд идёт первым: он загружает приложение целиком, и модули встают в том же порядке, что на сервере.
import { testApp, type Client, type TestApp } from './helpers.ts';
import { everything, type RowData } from '@crm/shared/fields';
import { emptyDef, type ApprovalStep, type HttpStep, type ProcessDef, type Step, type TaskStep } from '@crm/shared/process';
import type { ExternalPage, RequestDetail } from '@crm/shared/runtime';
import { config } from '../src/config.ts';
import { emit } from '../src/core/events.ts';
import { ratesChanged } from '../src/core/rates.ts';
import { openSecret, sealSecret } from '../src/core/security.ts';
import { httpIdle, isInternal, network, sendHttp } from '../src/modules/engine/http.ts';
import { forgetLimits } from '../src/modules/engine/public.ts';
import { addDue, instant, nextRun, zoned, type Workdays } from '../src/modules/engine/time.ts';

let t: TestApp;
let kind: string;
const own = config.dataDir;
before(async () => {
  config.dataDir = mkdtempSync(resolve(import.meta.dirname, '.data-'));
  t = await testApp();
  kind = await t.id('process_kinds', 'sales');
});
after(async () => {
  await t.close();
  rmSync(config.dataDir, { recursive: true, force: true });
  config.dataDir = own;
});

let n = 0;
async function publish(def: Partial<ProcessDef>, name = `Внешний ${++n}`): Promise<string> {
  const full = { ...emptyDef(), ...def };
  const [p] = await t.sql<{ id: string }[]>`insert into processes (kind_id, name, draft, published) values (${kind}, ${name}, ${t.sql.json(full as never)}, 1) returning id`;
  await t.sql`insert into process_versions (process_id, version, name, def) values (${p.id}, 1, ${name}, ${t.sql.json(full as never)})`;
  await emit(t.sql, 'process_published', { processId: p.id });
  await t.settle();
  return p.id;
}
const task = (o: Partial<TaskStep> & { id: string }): TaskStep => ({ kind: 'task', who: { kind: 'starter' }, action: 'делает работу', form: [], due: null, late: 'remind', watchers: [], ...o });
const buyer = { kind: 'external', label: 'Покупатель' } as const;
const start = async (u: Client, processId: string, data: RowData = {}) => {
  const r = await u.post(`/processes/${processId}/start`, { data });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as { requestId: string; taskId: string | null };
};
const request = async (id: string) => (await t.admin.get<RequestDetail>(`/requests/${id}`)).body;
const open = async (method: 'GET' | 'POST', url: string, body?: unknown) => {
  const r = await t.app.inject({ method, url: `/api${url}`, ...(body === undefined ? {} : { payload: body as object }) });
  return { status: r.statusCode, body: r.json(), raw: r.body };
};

test('внешняя ссылка отдаёт только форму, принимает один ответ и закрывается', async () => {
  const u = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const pay: ApprovalStep = { id: 'pay', kind: 'approval', who: buyer, action: 'подтверждает оплату {{data.sum}}', form: [{ id: 'note', name: 'Чек', type: 'text', required: true }, { id: 'boss', name: 'Кто принял', type: 'user' }, { id: 'secret2', name: 'Начальное', type: 'text', default: { ref: 'data.sum' } }], mode: 'one', due: null, reject: null, watchers: [] };
  const p = await publish({ form: [{ id: 'sum', name: 'Сумма', type: 'money', currency: 'USDT' }, { id: 'inner', name: 'Внутреннее', type: 'text' }], title: 'Сделка с {{data.inner}}', steps: [pay, task({ id: 'x' })] }, 'Сделка');
  const { requestId } = await start(u, p, { sum: '12,5', inner: 'тайна' });
  const { link } = (await request(requestId)).now[0];
  const url = link!.slice(config.publicUrl.length);
  const page = await open('GET', url);
  const body = page.body as ExternalPage;
  assert.deepEqual([page.status, body.mode, body.about, body.form.map((f) => f.id)], [200, 'decide', 'Сделка', ['note', 'secret2']]);
  assert.match(body.title, /^Подтверждает оплату 12,5/);
  assert.equal(body.currencies.length > 0, true);
  for (const word of ['тайна', requestId, u.id, 'data.sum', 'default', p]) assert.equal(page.raw.includes(word), false, `наружу ушло «${word}»`);

  assert.equal((await open('POST', url, { data: { note: 'x' } })).status, 400, 'решение обязательно');
  assert.equal((await open('POST', url, { ok: true })).status, 400, 'обязательное поле');
  const answers = await Promise.all([1, 2, 3].map(() => open('POST', url, { ok: true, data: { note: 'чек 7', boss: t.admin.id, inner: 'подмена' } })));
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409, 409]);
  assert.deepEqual(answers.find((a) => a.status === 200)!.body, { ok: true });
  const after = await request(requestId);
  assert.deepEqual([after.data.note, after.data.boss, after.data.inner], ['чек 7', undefined, 'тайна']);
  const closed = (await open('GET', url)).body as ExternalPage;
  assert.deepEqual([closed.mode, closed.form, closed.values], ['closed', [], {}]);
  assert.equal((await open('GET', '/x/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')).status, 404);
});

test('запуск по ссылке и веб-хуком, чужой файл и частота запросов', async () => {
  const form = [{ id: 'name', name: 'Имя', type: 'text' as const, required: true }, { id: 'sum', name: 'Сумма', type: 'money' as const }, { id: 'cv', name: 'Резюме', type: 'file' as const }];
  const p = await publish({ start: { kind: 'link' }, form, title: 'Анкета {{data.name}}', steps: [task({ id: 'x', who: { kind: 'user', userId: t.admin.id } })] });
  const [{ token }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${p}`;
  assert.equal((await open('GET', `/start/${token}`)).body.form.length, 3);
  const [alien] = await t.sql<{ id: string }[]>`insert into files (name, mime, size, path) values ('чужой', 'text/plain', 1, 'x') returning id`;
  assert.equal((await open('POST', `/start/${token}`, { data: { name: 'Анна', cv: [alien.id] } })).body.error.fields.cv, 'Этот файл вам недоступен, загрузите его заново');

  const upload = await t.app.inject({
    method: 'POST', url: `/api/start/${token}/files`, headers: { 'content-type': 'multipart/form-data; boundary=b' },
    payload: '--b\r\ncontent-disposition: form-data; name="file"; filename="cv.txt"\r\ncontent-type: text/plain\r\n\r\nпривет\r\n--b--\r\n',
  });
  assert.equal(upload.statusCode, 200, upload.body);
  assert.deepEqual((await open('POST', `/start/${token}`, { data: { name: 'Анна', cv: [upload.json().id] } })).body, { ok: true });
  assert.equal((await t.sql`select title from requests where process_id = ${p}`)[0].title, 'Анкета Анна');

  const hook = await publish({ start: { kind: 'webhook' }, form, title: '{{data.name}}', steps: [task({ id: 'x', who: { kind: 'user', userId: t.admin.id } })] });
  const [{ token: key }] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${hook}`;
  assert.equal((await open('POST', `/start/${key}`, { data: { name: 'x' } })).status, 404, 'ссылка веб-хука не открывает форму');
  assert.deepEqual((await open('POST', `/hook/${key}`, { имя: 'Из сервиса', sum: 12.5 })).body, { ok: true });
  assert.deepEqual((await t.sql`select title, data from requests where process_id = ${hook}`).map((r) => [r.title, r.data.sum]), [['Из сервиса', 1250]]);
  await t.sql`update processes set archived_at = now() where id = ${hook}`;
  assert.equal((await open('POST', `/hook/${key}`, { name: 'x' })).status, 404);

  let last = 0;
  for (let i = 0; i < 12; i++) last = (await open('POST', `/start/${token}`, { data: {} })).status;
  assert.equal(last, 429);
  forgetLimits();
});

const step = (o: Partial<HttpStep>): HttpStep => ({ id: 'h', kind: 'http', method: 'POST', url: 'http://api.test/pay', headers: [], body: '', secret: null, save: [], onError: 'stop', ...o });

test('запросы во внутреннюю сеть отклоняются, в том числе по имени', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '172.20.0.1', '100.64.0.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1', '64:ff9b::7f00:1', '2002:7f00:1::', 'localhost']) assert.equal(isInternal(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isInternal(ip), false, ip);
  for (const url of ['http://127.0.0.1:4000/', 'http://localhost/', 'http://[::1]/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::ffff:127.0.0.1]/']) {
    await assert.rejects(sendHttp({ method: 'GET', url, headers: [] }), /внутреннюю сеть/, url);
  }
  await assert.rejects(sendHttp({ method: 'GET', url: 'file:///etc/passwd', headers: {} }), /https/);
  await assert.rejects(sendHttp({ method: 'GET', url: 'http://8.8.8.8/', headers: { Host: 'x' } }), /передать нельзя/);

  const p = await publish({ steps: [step({ url: 'http://localhost:5432/' }), task({ id: 'x' })] });
  const { requestId } = await start(t.admin, p);
  await t.settle();
  await httpIdle();
  const r = await request(requestId);
  assert.deepEqual([r.status, r.error], ['error', 'Адрес ведёт во внутреннюю сеть, запросы туда запрещены']);
});

test('обмен с сервисом: секрет не попадает никуда, очередь не ждёт, перенаправления и ошибки останавливают шаг', async () => {
  const seen: { url: string; auth: string; body: string }[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (x) => (body += x));
    req.on('end', async () => {
      seen.push({ url: req.url!, auth: String(req.headers.authorization), body });
      if (req.url === '/slow') await held;
      if (req.url === '/moved') return res.writeHead(302, { location: 'http://127.0.0.1/' }).end();
      if (req.url === '/big') return res.end('x'.repeat(1024 * 1024 + 10));
      if (req.url === '/fail') return res.writeHead(500).end(`ошибка ${req.headers.authorization}`);
      res.end(JSON.stringify({ data: { rate: 12.5, echo: req.headers.authorization } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  const real = { ...network };
  Object.assign(network, { isInternal: () => false, resolve: async () => [{ address: '127.0.0.1', family: 4 }] });
  const api = `http://api.test:${port}`;
  try {
    const secret = 'очень"секретно-42';
    const ascii = 'key"42-secret';
    assert.equal(openSecret(sealSecret(secret)), secret);
    await t.sql`insert into secrets (name, value) values ('api', ${sealSecret(ascii)})`;
    const save = [{ path: 'data.rate', field: { id: 'rate', name: 'Курс', type: 'money' as const } }, { path: 'data.echo', field: { id: 'echo', name: 'Эхо', type: 'text' as const } }];
    const p = await publish({
      form: [{ id: 'name', name: 'Имя', type: 'text' }, { id: 'sum', name: 'Сумма', type: 'money' }],
      steps: [step({ url: `${api}/pay?n={{data.name}}`, secret: 'api', headers: [{ name: 'Authorization', value: 'Bearer {{secret}}' }], body: '{"name": "{{data.name}}", "sum": {{data.sum}}, "none": {{data.none}}}', save }), task({ id: 'x' })],
    });
    const { requestId } = await start(t.admin, p, { name: 'А "Б" {{secret}}&x=1', sum: 1050 });
    await t.settle();
    await httpIdle();
    const r = await request(requestId);
    assert.deepEqual([r.status, r.error, r.data.rate, r.data.echo], ['active', null, 1250, 'Bearer •••']);
    assert.equal(seen[0].auth, `Bearer ${ascii}`);
    assert.deepEqual(JSON.parse(seen[0].body), { name: 'А "Б" {{secret}}&x=1', sum: 10.5, none: null });
    assert.equal(new URL(seen[0].url, api).searchParams.get('n'), 'А "Б" {{secret}}&x=1');

    for (const [path, text] of [['/moved', /перенаправлением/], ['/fail', /ошибкой 500/], ['/big', /больше 1 МБ/]] as const) {
      const bad = await publish({ steps: [step({ url: api + path, secret: 'api', headers: [{ name: 'Authorization', value: '{{secret}}' }] }), task({ id: 'x' })] });
      const s = await start(t.admin, bad);
      await t.settle();
      await httpIdle();
      assert.match((await request(s.requestId)).error ?? '', text);
    }
    const soft = await start(t.admin, await publish({ steps: [step({ url: `${api}/fail`, onError: 'continue' }), task({ id: 'x' })] }));
    await t.settle();
    await httpIdle();
    assert.equal((await request(soft.requestId)).now[0].stepId, 'x');

    // Пока сервис думает, события других заявок идут своим чередом.
    const slow = await start(t.admin, await publish({ steps: [step({ url: `${api}/slow` }), task({ id: 'x' })] }));
    await t.settle();
    assert.equal((await request(slow.requestId)).now[0].stepId, 'h');
    release();
    await httpIdle();
    assert.equal((await request(slow.requestId)).now[0].stepId, 'x');

    const everywhere = await t.sql`select (select string_agg(x::text, '') from request_log x) || (select string_agg(x::text, '') from requests x) || (select string_agg(x::text, '') from timers x)
      || (select string_agg(x::text, '') from notifications x) || coalesce((select string_agg(x::text, '') from audit_log x), '') as all`;
    assert.equal(/42-secret/.test(everywhere[0].all), false);
  } finally {
    release();
    Object.assign(network, real);
    server.closeAllConnections();
    server.close();
  }
});

test('сделка в другой валюте: курс фиксируется, без курса шаг ждёт исправления', async () => {
  const [set] = await t.sql<{ id: string }[]>`select id from rate_sets where key = 'main'`;
  await t.sql`insert into settings (key, value) values ('currency', '"USD"') on conflict (key) do update set value = excluded.value`;
  const rate = async (code: string, value: number) => {
    await t.sql`insert into rates (set_id, code, rate, at) values (${set.id}, ${code}, ${value}, clock_timestamp())`;
    await ratesChanged(t.sql);
    await t.settle();
  };
  await rate('KZT', 0.002);
  const [acc] = await t.sql<{ id: string }[]>`insert into accounts (name, currency) values ('Долларовый', 'USD') returning id`;
  const sales = await t.id('categories', 'sales');
  const steps: Step[] = [
    { id: 'c', kind: 'convert', amount: { ref: 'data.sum' }, from: null, to: { value: 'USDT' }, rate: { kind: 'set', setId: null }, markup: 10, field: { id: 'pay', name: 'К оплате', type: 'money', currency: 'USDT' }, rateField: { id: 'rate', name: 'Курс', type: 'number' } },
    task({ id: 'x' }),
    { id: 'm', kind: 'money', op: 'income', accountId: acc.id, categoryId: sales, amount: { ref: 'data.sum' }, who: null, comment: '' },
    { id: 'k', kind: 'calc', field: { id: 'usd', name: 'В долларах', type: 'money', currency: 'USD' }, expr: 'конвертация({data.sum}; {data.cur}; "USD")' },
    { id: 'if', kind: 'condition', question: 'Больше 9 долларов?', branches: [{ id: 'y', label: 'Да', rule: { match: 'all', items: [{ id: '1', field: 'data.usd', op: 'gt', value: 900 }] }, steps: [{ id: 'e', kind: 'end', label: 'Крупная', outcome: 'ok' }] }, { id: 'n', label: 'Нет', rule: null, steps: [] }] },
  ];
  const p = await publish({ form: [{ id: 'cur', name: 'Валюта', type: 'currency' }, { id: 'sum', name: 'Сумма', type: 'money', currencyField: 'cur' }], steps });
  const { requestId } = await start(t.admin, p, { cur: 'KZT', sum: '5 000' });
  const stopped = await request(requestId);
  assert.equal(stopped.status, 'error');
  assert.match(stopped.error!, /Нет курса KZT к USDT/);
  await rate('USDT', 1);
  assert.equal((await t.admin.post(`/requests/${requestId}/retry`)).status, 200);
  const fixed = await request(requestId);
  // 5000 тенге × 0,002 × 1,1 = 11 USDT, шесть знаков после запятой.
  assert.deepEqual([fixed.status, fixed.data.pay, fixed.data.rate], ['active', 11_000_000, 0.0022]);
  await rate('KZT', 0.0019);
  assert.equal((await request(requestId)).data.pay, 11_000_000, 'записанная сумма от нового курса не меняется');
  await t.admin.post(`/tasks/${fixed.now[0].taskId}/complete`, {});
  const done = await request(requestId);
  assert.deepEqual([done.status, done.result, done.data.usd], ['done', 'Крупная', 950]);
  const [op] = await t.sql`select amount, orig_amount, orig_currency, rate from operations where request_id = ${requestId}`;
  assert.deepEqual({ ...op }, { amount: 950, orig_amount: 500_000, orig_currency: 'KZT', rate: 0.0019 });

  // Запись суммы в поле с другой валютой пересчитывается и видна в истории.
  const orders = await t.id('bases', 'orders');
  const q = await publish({ form: [{ id: 's', name: 'Сумма', type: 'money', currency: 'KZT' }], steps: [{ id: 'r', kind: 'record', op: 'create', baseId: orders, target: 'source', filter: everything, set: [{ fieldId: 'ord_buyer', value: { value: 'Анна' } }, { fieldId: 'ord_amount', value: { ref: 'data.s' } }] }] });
  const w = await request((await start(t.admin, q, { s: '1000' })).requestId);
  assert.equal(w.status, 'done', w.error ?? '');
  assert.equal((await t.sql`select data -> 'ord_amount' as a from rows where base_id = ${orders} and data ->> 'ord_buyer' = 'Анна'`)[0].a, 190);
  assert.match(JSON.stringify(w.log), /пересчитано/);
});

test('рабочие дни, часовой пояс и расписание', async () => {
  const w: Workdays = { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', holidays: ['2026-03-09'], timezone: 'Asia/Karachi' };
  const local = (d: Date) => {
    const z = zoned(d, w.timezone);
    return `${z.date} ${z.minutes / 60}`;
  };
  // Пятница 15:00 плюс рабочий день: понедельник праздничный, поэтому вторник 15:00.
  assert.equal(local(addDue(instant('2026-03-06', '15:00', w.timezone), { n: 1, unit: 'workday' }, w)), '2026-03-10 15');
  assert.equal(local(addDue(instant('2026-03-07', '23:00', w.timezone), { n: 1, unit: 'workday' }, w)), '2026-03-10 18');
  assert.equal(instant('2026-03-29', '12:00', 'Europe/Warsaw').toISOString(), '2026-03-29T10:00:00.000Z');
  assert.equal(local(nextRun({ kind: 'schedule', every: 'week', day: 1, time: '08:30' }, instant('2026-03-09', '08:30', w.timezone), w)), '2026-03-16 8.5');

  const p = await publish({ start: { kind: 'schedule', every: 'day', day: 1, time: '10:00' }, steps: [task({ id: 'x', who: { kind: 'user', userId: t.admin.id } })] });
  const plan = () => t.sql`select id, fire_at from timers where process_id = ${p} and done_at is null`;
  assert.equal((await plan()).length, 1);
  await t.sql`update timers set fire_at = now() - interval '1 minute' where process_id = ${p}`;
  await t.settle();
  assert.equal((await t.sql`select count(*) as n from requests where process_id = ${p}`)[0].n, 1);
  assert.ok((await plan())[0].fire_at > new Date());
  await t.sql`update processes set archived_at = now() where id = ${p}`;
  await emit(t.sql, 'process_archived', { processId: p });
  await t.settle();
  assert.equal((await plan()).length, 0);
});
