// Ни одно место, куда человек вписывает адрес, не достучится до внутренней сети, как бы адрес ни записали.
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:net';
import { after, before, test } from 'node:test';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
let own: Server;
let port = 0;
let knocks = 0;
before(async () => {
  t = await testApp();
  own = createServer((s) => {
    knocks++;
    s.end('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 14\r\nconnection: close\r\n\r\n{"price":"1"}\n');
  });
  await new Promise<void>((done) => own.listen(0, '127.0.0.1', done));
  port = (own.address() as { port: number }).port;
  await t.admin.put('/finance/main', { currency: 'USD' });
  await t.admin.put('/ai/enabled', { enabled: true });
});
after(async () => {
  await t.close();
  await new Promise((done) => own.close(done));
});

const HOSTS = ['127.0.0.1', 'localhost', 'localhost.', '2130706433', '0x7f000001', '0x7f.1', '017700000001', '0177.0.0.1', '127.1', '[::1]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[0:0:0:0:0:ffff:7f00:0001]', '[64:ff9b::7f00:1]', '[2002:7f00:1::]', '0.0.0.0', '0', '①②⑦.⓪.⓪.①', 'x:y@127.0.0.1'];
/** Адрес сохранился: стучатся по нему отдельным действием. */
const then = async (r: { status: number; body: any }, next: (id: string) => string) => (r.status === 200 ? t.admin.post(next(r.body.id)) : r);
/** Здесь без https адрес отклонили бы раньше, чем проверили. */
const tls = (url: string) => url.replace('http:', 'https:');
const places: [name: string, call: (url: string, host: string) => Promise<{ status: number; body: unknown }>][] = [
  ['запрос в сервис', (url) => t.admin.post('/processes/http-test', { step: { id: 'h', kind: 'http', method: 'GET', url, headers: [], body: '', secret: null, save: [], onError: 'stop' }, values: {} })],
  ['веб-хук', (url) => t.admin.post('/webhooks', { name: url.slice(0, 60), url, events: ['row.created'] })],
  ['подключение MCP', async (url) => then(await t.admin.post('/connections', { name: url.slice(0, 60), url: tls(url), auth: 'none' }), (id) => `/connections/${id}/check`)],
  ['вход подключения', async (url) => then(await t.admin.post('/connections', { name: `o ${url}`.slice(0, 60), url: tls(url), auth: 'oauth' }), (id) => `/connections/${id}/login`)],
  ['источник курса', (url) => t.admin.post('/finance/rate-sources/test', { url, path: 'price' })],
  ['поставщик ИИ', (url) => t.admin.post('/ai/check', { provider: 'other', url: tls(url), model: 'm', key: 'k', limit: null, priceIn: null, priceOut: null })],
  ['файл модуля', (url) => t.admin.post('/modules/preview', { url: tls(url) })],
  ['служба SMS', (url) => t.admin.post('/settings/signin/sms', { phone: '+12025550147', service: { method: 'POST', url, headers: [], body: '{{phone}} {{code}}', secret: null, wrong: '' } })],
  ['почтовый сервер', async (_url, host) => then(await t.admin.post('/mail/boxes', { name: 'Проверка', address: 'x@example.com', sender: '', login: 'x', password: 'x', smtp: { host: host.replace(/^.*@|[[\]]/g, ''), port, tls: 'ssl' }, imap: { host: host.replace(/^.*@|[[\]]/g, ''), port, tls: 'ssl' } }), (id) => `/mail/boxes/${id}/check`)],
];
for (const [name, call] of places) test(`${name}: внутренний адрес закрыт в любой записи`, async () => {
  const answers = new Set<string>();
  for (const host of HOSTS) {
    const from = knocks;
    const r = await call(`http://${host}:${port}/x`, host);
    answers.add(JSON.stringify(r.body));
    assert.equal(knocks, from, `${host}: сервер постучался внутрь, ответ ${r.status}`);
  }
  // Отказ должен быть именно про адрес, иначе проверка ничего не доказала.
  assert.ok([...answers].some((x) => /внутренн/i.test(x)), [...answers].slice(0, 4).map((x) => x.slice(-300)).join('\n'));
});
