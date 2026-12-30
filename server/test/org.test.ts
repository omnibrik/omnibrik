import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createRow } from '../src/core/rows.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => {
  t = await testApp();
});
after(() => t.close());

test('руководитель отдела видит строки всех команд внутри, тимлид только своей, чужой отдел закрыт', async () => {
  const { sql } = t;
  const [dept, one, two, alien] = await Promise.all(['Команда 1', 'Команда 2', 'Команда 3', 'Команда 4'].map((n) => t.id('teams', n)));
  const head = await t.user({ roles: ['lead'], team: 'Команда 1' });
  const lead = await t.user({ roles: ['lead'], team: 'Команда 2' });
  await sql`update teams set parent_id = ${dept} where id = any(${[one, two]}::uuid[])`;
  await sql`update teams set lead_id = ${head.id} where id = ${dept}`;
  await sql`update teams set lead_id = ${lead.id} where id = ${one}`;
  const orders = await t.id('bases', 'orders');
  for (const [name, teamId] of [['А', one], ['Б', two], ['В', alien], ['Г', dept]] as const) {
    await sql.begin((tx) => createRow(tx, orders, { ord_buyer: name }, { userId: null }, { teamId }));
  }
  const seen = async (who: typeof head) => (await who.post(`/bases/${orders}/query`, { limit: 50, offset: 0 })).body.rows.map((r: { data: { ord_buyer: string } }) => r.data.ord_buyer).sort();
  assert.deepEqual(await seen(head), ['А', 'Б', 'Г']);
  assert.deepEqual(await seen(lead), ['А']);
  // Даже если в структуре случайно возник круг, вход и права не зависают.
  await sql`update teams set parent_id = ${one} where id = ${dept}`;
  assert.equal((await head.get('/me')).status, 200);
});

test('название и логотип: видны до входа, меняет только право на настройки, чужой файл и SVG не подходят', async () => {
  const { app, sql, admin } = t;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const upload = async (cookie: string, name: string, type: string, body: Buffer) => {
    const edge = 'граница'.length + 'x'.repeat(12);
    const payload = Buffer.concat([Buffer.from(`--${edge}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`), body, Buffer.from(`\r\n--${edge}--\r\n`)]);
    const r = await app.inject({ method: 'POST', url: '/api/files', headers: { cookie, 'x-crm': '1', 'content-type': `multipart/form-data; boundary=${edge}` }, payload });
    return r.json().id as string;
  };
  const guest = (url: string) => app.inject({ url });
  assert.equal((await guest('/api/brand')).json().name, 'Omnibrik');
  const logo = await upload(admin.cookie, 'logo.png', 'image/png', png);
  assert.equal((await admin.put('/brand', { name: 'Ромашка', color: 'teal', logoId: logo })).status, 200);
  const brand = (await guest('/api/brand')).json();
  assert.equal(brand.name, 'Ромашка');
  assert.equal((await guest(brand.logo)).headers['content-type'], 'image/png');

  const lead = await t.user({ roles: ['lead'] });
  assert.equal((await lead.put('/brand', { name: 'Взлом' })).status, 403);
  const svg = await upload(admin.cookie, 'logo.png', 'image/png', Buffer.from('<svg onload="alert(1)"></svg>'));
  assert.equal((await admin.put('/brand', { logoId: svg })).status, 400);
  const foreign = await upload(lead.cookie, 'secret.png', 'image/png', png);
  assert.equal((await admin.put('/brand', { logoId: foreign })).status, 400);
  const [{ n }] = await sql`select count(*) as n from audit_log where entity = 'brand'`;
  assert.equal(n, 1);
});
