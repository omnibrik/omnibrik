// Страницы системы запускают только свои скрипты: вписанный в страницу чужой код браузер не выполнит.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { emptyPortal } from '@crm/shared/portal';
import { root } from '../src/config.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(() => t.close());

const parts = (policy: unknown): Record<string, string> => Object.fromEntries(String(policy).split(';').map((x) => x.trim()).filter(Boolean).map((x) => [x.split(' ')[0], x.split(' ').slice(1).join(' ')]));
const OWN = { 'script-src': "'self'", 'object-src': "'none'", 'base-uri': "'self'" };
const policyOf = async (url: string) => {
  const r = await t.app.inject({ url });
  assert.equal(r.statusCode, 200, `${url}: ${r.body.slice(0, 200)}`);
  assert.match(String(r.headers['content-type']), /text\/html/);
  return parts(r.headers['content-security-policy']);
};

test('чат на чужом сайте: только свои скрипты и только на разрешённом адресе', async () => {
  const empty = emptyPortal();
  await t.sql`insert into settings (key, value) values ('portal', ${t.sql.json({ ...empty, site: { ...empty.site, chat: true, sites: ['https://shop.example.com'] } } as never)}) on conflict (key) do update set value = excluded.value`;
  assert.deepEqual(await policyOf('/embed/chat'), { ...OWN, 'frame-ancestors': "'self' https://shop.example.com" });
});

test('собранные страницы: те же правила, а согласие с доступом агента не показать внутри другой страницы', { skip: !existsSync(resolve(root, 'web/dist/index.html')) && 'сайт не собран' }, async () => {
  for (const url of ['/', '/index.html', '/login', '/portal', '/bases/1']) assert.deepEqual(await policyOf(url), { ...OWN, 'frame-ancestors': "'self'" }, url);
  assert.deepEqual(await policyOf('/authorize?client_id=1'), { ...OWN, 'frame-ancestors': "'none'" });
  assert.deepEqual(readFileSync(resolve(root, 'web/dist/index.html'), 'utf8').match(/<script(?![^>]*\ssrc=)[^>]*>/g), null, 'скрипт внутри страницы не выполнится');
});

test('в исходниках сайта нет того, что такие правила запрещают', () => {
  const list = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(join(dir, e.name)) : /\.(tsx?|js|html)$/.test(e.name) ? [join(dir, e.name)] : []));
  const bad = /\bnew Function\(|\beval\(|createElement\(['"]script['"]\)|href=["'{`]*javascript:|<script(?![^>]*\ssrc=)|<(?:object|embed)[\s/>]/;
  const found = [resolve(root, 'web/index.html'), ...list(resolve(root, 'web/src'))].filter((f) => bad.test(readFileSync(f, 'utf8')));
  assert.deepEqual(found.map((f) => f.slice(root.length + 1)), []);
});
