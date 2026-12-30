// Вход нужен по маршруту, а не по тому, как записан адрес: /%61pi/… маршрутизатор понимает так же, как /api/….
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { NOWHERE, routesOf, type Route } from './audit-kit.ts';
import { testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => void (t = await testApp()));
after(() => t.close());

const fill = (url: string) => url.replace(/:[A-Za-z]+/g, NOWHERE).replace('*', 'x');
/** Ответ без входа. null: ответа нет пять секунд. */
async function stranger(r: Route, url: string) {
  let timer: NodeJS.Timeout;
  const answer = t.app.inject({ method: r.method as 'GET', url, headers: { 'x-crm': '1' }, ...(r.method === 'GET' ? {} : { payload: {} }) });
  return Promise.race([answer, new Promise<null>((done) => (timer = setTimeout(() => done(null), 5_000)))]).finally(() => clearTimeout(timer));
}
async function each<T>(list: Route[], work: (r: Route) => Promise<T | null>): Promise<T[]> {
  const [out, queue]: [T[], Route[]] = [[], [...list]];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const x = await work(r);
      if (x !== null) out.push(x);
    }
  }));
  return out;
}

test('запись адреса кодами букв не открывает ни одного маршрута', async () => {
  const all = routesOf(t).filter((r) => r.url.startsWith('/api/') && r.url !== '/api/*');
  const closed = await each(all, async (r) => ((await stranger(r, fill(r.url)))?.statusCode === 401 ? r : null));
  assert.ok(closed.length > 600, `закрыто без входа: ${closed.length} из ${all.length}`);
  for (const at of ['/%61pi/', '/ap%69/', '/%61%70%69/']) {
    const wrong = await each(closed, async (r) => {
      const x = await stranger(r, fill(r.url).replace('/api/', at));
      return x?.statusCode === 401 ? null : `${r.method} ${r.url}: ${x ? `${x.statusCode} ${x.body.slice(0, 60)}` : 'нет ответа'}`;
    });
    assert.deepEqual(wrong.sort(), [], at);
  }
});
