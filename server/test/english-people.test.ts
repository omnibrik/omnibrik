// Каждый читает на своём языке: одна и та же запись, а слова разные. И язык компании в мастере первого запуска.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { HistoryItem } from '@crm/shared/config/doc';
import type { Step } from '@crm/shared/process';
import { publishDef, testApp, type Client, type TestApp } from './talk-kit.ts';

const RUSSIAN = /[а-яё«»№⟨⟩]/i;

let t: TestApp;
let en: Client;
before(async () => {
  t = await testApp();
  en = await t.user({ roles: ['admin'], name: 'Kate Moore' });
  assert.equal((await en.put('/me/lang', { lang: 'en' })).status, 200);
});
after(() => t.close());

const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const { status, body } = await r;
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};
const last = async (c: Client) => (await ok<{ items: HistoryItem[] }>(c.get('/config/history'))).items[0];

test('историю настройки каждый читает на своём языке, кто бы её ни записал', async () => {
  const base = (await ok(t.admin.post('/bases', { name: 'Leads', icon: 'users' }))).id;
  await ok(t.admin.post(`/bases/${base}/fields`, { name: 'Amount', type: 'number' }));
  const [ru, both] = [await last(t.admin), await last(en)];
  assert.equal(ru.id, both.id);
  assert.match(JSON.stringify(ru.changes), /База/);
  assert.match(JSON.stringify(both.changes), /Table/);
  assert.deepEqual(both.changes.flatMap((c) => [c.title, ...c.lines]).filter((x) => RUSSIAN.test(x)), []);
  assert.deepEqual(both.changes.map((c) => [c.part, c.path, c.kind, c.lines.length]), ru.changes.map((c) => [c.part, c.path, c.kind, c.lines.length]));

  // И наоборот: записал тот, кто работает по-английски.
  await ok(en.patch(`/bases/${base}`, { name: 'Clients' }));
  assert.deepEqual((await last(en)).changes.map((c) => [c.title, c.lines]), [['Table “Leads”', ['Name: “Leads” → “Clients”']]]);
  assert.deepEqual((await last(t.admin)).changes.map((c) => [c.title, c.lines]), [['База «Leads»', ['Название: «Leads» → «Clients»']]]);
});

test('журнал действий каждый читает на своём языке, а названия, которые дали люди, остаются как есть', async () => {
  await ok(t.admin.put('/settings/time', { activity: true, shifts: false, off: [], maxShift: 14 }));
  await ok(t.admin.post('/bases', { name: 'Операции', icon: 'users' }));
  const step = { id: 'ok', kind: 'approval', who: { kind: 'starter' }, action: 'checks', form: [], mode: 'one', due: null, reject: null, watchers: [] } as unknown as Step;
  const process = await publishDef(t, [step], { title: 'Order 7' });
  const { requestId } = await ok(t.admin.post(`/processes/${process}/start`, { data: {} }));
  await t.settle();
  const task = (await ok(t.admin.get('/tasks'))).find((x: { requestId: string }) => x.requestId === requestId);
  await ok(t.admin.post(`/tasks/${task.id}/decide`, { ok: true, comment: '', data: {} }));
  const titles = async (c: Client) => (await ok<{ items: { title: string }[] }>(c.get('/audit?limit=20'))).items.map((x) => x.title);
  const [ru, us] = [await titles(t.admin), await titles(en)];
  for (const x of ['Учёт рабочего времени', 'Операции']) assert.ok(ru.includes(x), JSON.stringify(ru));
  assert.ok(ru.some((x) => /^Заявка № \d+ «Order 7»: Checks$/.test(x)), JSON.stringify(ru));
  assert.deepEqual(us.filter((x) => RUSSIAN.test(x) && !/^Проверка/.test(x)).sort(), ['Администратор', 'Операции'], 'по-русски остались только имена человека и базы');
  assert.ok(us.some((x) => /^Request .*“Order 7”: Checks$/.test(x)), JSON.stringify(us));
});

test('почему заявка остановилась, каждый читает на своём языке: в заявке, в списке и в «Присмотре»', async () => {
  const calc = { id: 'c', kind: 'calc', field: { id: 'share', name: 'Share', type: 'number' }, expr: '100 / {data.n}' } as unknown as Step;
  const process = await publishDef(t, [calc], { title: 'Shares', form: [{ id: 'n', name: 'People', type: 'number' }] });
  const { requestId } = await ok(t.admin.post(`/processes/${process}/start`, { data: { n: 0 } }));
  await t.settle();
  const why = async (c: Client) => {
    const one = await ok(c.get(`/requests/${requestId}`));
    const list = (await ok(c.get('/requests?status=open'))).items.find((r: { id: string }) => r.id === requestId);
    const stuck = (await ok(c.get('/watch/requests'))).items.find((x: any) => x.requestId === requestId || x.id === requestId || x.request?.id === requestId);
    assert.equal(one.status, 'error');
    assert.equal(list.error, one.error);
    assert.ok(stuck.text.includes(one.error), JSON.stringify(stuck));
    return one.error as string;
  };
  assert.match(await why(t.admin), /^Ошибка в формуле: .*[а-я]/);
  const said = await why(en);
  assert.ok(!RUSSIAN.test(said), said);
});

test('файл CSV открывается в таблице на языке того, кто его скачал', async () => {
  const base = (await ok(t.admin.post('/bases', { name: 'Prices', icon: 'users' }))).id;
  const [first] = (await ok(t.admin.get(`/bases/${base}`))).fields;
  const price = (await ok(t.admin.post(`/bases/${base}/fields`, { name: 'Price', type: 'number' }))).id;
  await ok(t.admin.post(`/bases/${base}/rows`, { data: { [first.id]: 'Tea, green; loose', [price]: 1234.5 } }));
  /** Первая колонка это номер строки. */
  const line = async (c: Client) => (await ok<string>(c.post(`/bases/${base}/export`, { format: 'csv' }))).split('\r\n')[1].replace(/^\d+/, '');
  const starts = (text: string, start: string) => assert.ok(text.startsWith(start), text);
  starts(await line(t.admin), ';"Tea, green; loose";1234,5;');
  starts(await line(en), ',"Tea, green; loose",1234.5,');
});

test('по алфавиту: по-русски сначала кириллица, по-английски латиница', async () => {
  for (const name of ['Яблоки', 'Apples', 'Берег', 'Zebra']) await ok(t.admin.post('/finance/projects', { name }));
  const names = async (c: Client) => (await ok<{ name: string }[]>(c.get('/finance/projects'))).map((x) => x.name).filter((x) => ['Яблоки', 'Apples', 'Берег', 'Zebra'].includes(x));
  assert.deepEqual(await names(t.admin), ['Берег', 'Яблоки', 'Apples', 'Zebra']);
  assert.deepEqual(await names(en), ['Apples', 'Zebra', 'Берег', 'Яблоки']);
});

test('язык компании, выбранный в мастере, меняет и названия, которые система дала сама', async () => {
  const x = await testApp({ empty: true });
  try {
    const names = async () => {
      const d = await ok(x.admin.get('/directory'));
      return [d.roles[0].name, d.users.find((u: { login?: string }) => u.login === 'admin')?.name ?? d.users[0].name, ...d.rateSets.map((s: { name: string }) => s.name), ...d.companyFields.map((f: { name: string }) => f.name)];
    };
    const was = await names();
    assert.deepEqual(was.slice(0, 5), ['Администратор', 'Администратор', 'Основной', 'Покупка', 'Продажа']);
    await ok(x.admin.put('/brand', { lang: 'en' }));
    assert.deepEqual(await names(), ['Administrator', 'Administrator', 'Main', 'Buy', 'Sell', 'Legal name', 'Tax ID', 'Address', 'Bank details', 'Director', 'Phone', 'Email']);
    // Своё название язык не трогает, а обратная смена возвращает всё как было.
    const { id } = (await ok(x.admin.get('/finance/companies'))).companies[0];
    await ok(x.admin.patch(`/finance/companies/${id}`, { name: 'Administrator' }));
    await ok(x.admin.put('/brand', { lang: 'ru' }));
    assert.deepEqual(await names(), was);
    assert.equal((await x.sql`select name from companies where main`)[0].name, 'Administrator');
    // Первый запуск позади: названия принадлежат компании, и язык их больше не меняет.
    await ok(x.admin.put('/config/setup', { fresh: false }));
    await ok(x.admin.put('/brand', { lang: 'en' }));
    assert.deepEqual(await names(), was);
  } finally {
    await x.close();
  }
});
