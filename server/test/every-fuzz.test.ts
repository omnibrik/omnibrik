// Странные данные на каждом адресе: ни одной поломки сервера, ни одного долгого ответа, понятная причина отказа, и после отказа в базе ничего нового.
//   node --test server/test/every-fuzz.test.ts                                короткий прогон на каждый выпуск
//   CRM_FUZZ=600 CRM_SEED=42 node --test server/test/every-fuzz.test.ts       десять минут с нужным зерном
//   CRM_FUZZ=60 node --test server/test/talk.test.ts                          после любой другой проверки: портит её же запросы (every-replay.ts)
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { routes, shapes, type Shot } from './every-read.ts';
import { fill, HANDS_OFF, openPages, rangeOf, sampleFor, twist, worldOf, type FieldLike, type Range, type World } from './every-kit.ts';
import type { Client, TestApp } from './helpers.ts';

const seed = Number(process.env.CRM_SEED) || Math.floor(Math.random() * 1e9);
const seconds = Number(process.env.CRM_FUZZ) || 40;
// Стенд портит запросы и сам, если попросить: здесь это делает сама проверка.
delete process.env.CRM_FUZZ;
const { testApp } = await import('./helpers.ts');
const { forgetLimits } = await import('../src/modules/engine/public.ts');

let t: TestApp;
let w: World;
let boss: Client;
let range: Range;
before(async () => {
  console.log(`Зерно ${seed}. Повторить: CRM_SEED=${seed} CRM_FUZZ=${seconds} node --test server/test/every-fuzz.test.ts`);
  t = await testApp();
  boss = await t.user({ roles: ['admin'], name: 'Проверяющий' });
  w = await worldOf(t, seed);
  range = await rangeOf(w);
});
after(async () => {
  range?.stop();
  await t.close();
});

const mine = (route: string, url: string, body?: unknown): Shot => ({ route, method: route.split(' ')[0], url, headers: { cookie: boss.cookie, 'x-crm': '1' }, ...(body === undefined ? {} : { body }) });
/** Формы процессов и поля баз: чтобы значения подошли настоящему объекту. */
async function near(url: string): Promise<{ fields?: FieldLike[] }> {
  const id = /[0-9a-f]{8}-[0-9a-f-]{27}/.exec(url)?.[0];
  if (!id) return {};
  if (url.includes('/bases/')) return { fields: w.bases.get(id) };
  if (/\/(rows|portal-clients)\//.test(url)) return { fields: w.bases.get((await t.sql<{ base_id: string }[]>`select base_id from rows where id = ${id}`)[0]?.base_id ?? '') };
  if (url.includes('/processes/')) return { fields: (await t.sql<{ form: FieldLike[] | null }[]>`select v.def -> 'form' as form from process_versions v where v.process_id = ${id} order by version desc limit 1`)[0]?.form ?? [] };
  if (url.includes('/tasks/')) return { fields: ((await t.admin.get(`/tasks/${id}`)).body as { form?: FieldLike[] }).form ?? [] };
  return {};
}
/** Запрос закрыл вход самому проверяющему: берём нового. */
async function stand(): Promise<void> {
  if ((await boss.get('/directory')).status !== 200) {
    await t.sql`delete from settings where key = 'signin'`;
    await t.sql`delete from hits`;
    boss = await t.user({ roles: ['admin'], name: 'Проверяющий' });
  }
  await t.sql`update sessions set proved_at = now()`;
  await range.writes();
}
const query = (x: Record<string, unknown> = {}) => new URLSearchParams(Object.entries(x).flatMap(([k, v]) => (v === null || v === undefined ? [] : [[k, typeof v === 'object' ? JSON.stringify(v) : String(v)]]))).toString();
async function likely(route: string, bare: boolean): Promise<Shot> {
  const url = fill(w, route.split(' ')[1]);
  const q = bare ? '' : query(sampleFor(w, route, 'query'));
  return mine(route, q ? `${url}?${q}` : url, route.startsWith('GET') ? undefined : (sampleFor(w, route, 'body', await near(url)) ?? {}));
}

test('странные данные на каждом адресе', { timeout: (seconds + 300) * 1000 }, async (c) => {
  const from = performance.now();
  const late = (share: number) => performance.now() - from > seconds * 1000 * share;
  const all = [...routes.keys()].filter((r) => !HANDS_OFF.some((x) => x.test(r)));
  const good = new Map<string, Shot[]>();
  const pages = await openPages(t, () => true);
  await range.writes();
  // Сначала каждый адрес называет свою схему, потом по ней собираются запросы, которые он примет: они же наполняют базу.
  for (let round = 0; round < 12 && !late(0.5); round++) {
    for (const route of all) {
      if (late(0.5)) break;
      if (round > 1 && ((good.get(route)?.length ?? 0) > 1 || route.startsWith('GET'))) continue;
      const s = await likely(route, round === 0);
      const a = await range.shoot(s, 'похоже на настоящий');
      if (a && a.status < 400) good.set(route, [...(good.get(route) ?? []), s].slice(-6));
      if (!a || a.status === 401 || a.status === 403) await stand();
    }
    await t.sql`delete from hits`;
    forgetLimits();
  }
  c.diagnostic(`адресов ${all.length}, схемы известны у ${shapes.size}, удачный запрос собран для ${good.size}, запросов ${range.shots()}`);
  if (process.env.CRM_FUZZ_SHOW) console.log(`Без удачного запроса:\n${all.filter((r) => !good.has(r)).join('\n')}`);
  // Потом из них получаются испорченные.
  while (!late(0.95)) {
    for (const route of all) {
      if (late(0.95)) break;
      const base = good.has(route) && w.r.is(0.8) ? w.r.of(good.get(route)!) : await likely(route, false);
      const s: Shot = { ...base, headers: { ...base.headers, cookie: boss.cookie } };
      if (s.method !== 'GET' && w.r.is(0.05)) {
        await range.twice(s);
        await w.refresh();
        continue;
      }
      const { shot, how } = twist(w, s);
      const a = await range.shoot(shot, how);
      if (!a || a.status === 401 || a.status === 403) await stand();
    }
    await t.sql`delete from hits`;
    forgetLimits();
  }
  // Принятые странности не должны ронять ни фоновую работу, ни чтение.
  await range.settle();
  const left = await openPages(t, (r) => pages.includes(r));
  for (const r of pages.filter((x) => !left.includes(x))) range.fault(`${r}: раньше открывалась, а после странных данных нет`, JSON.stringify((await boss.get(r.slice(8))).body).slice(0, 300));
  await range.writes();
  await w.refresh();
  await stand();
  for (const route of all.filter((r) => r.startsWith('GET'))) for (let i = 0; i < (route.includes(':') ? 3 : 1); i++) await range.shoot(mine(route, fill(w, route.split(' ')[1])), 'чтение после всего');
  c.diagnostic(`запросов ${range.shots()}`);
  assert.equal(range.report(), '');
});
