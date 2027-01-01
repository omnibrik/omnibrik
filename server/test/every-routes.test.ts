// Каждый адрес сервера: его кто-то проверяет, без прав он закрыт, чужой и удалённый номер получает отказ, негодное тело не роняет сервер.
// Список собирает сам сервер, поэтому новый адрес попадает сюда в тот же день, что и в код.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { routes, shapes, type Shot } from './every-read.ts';
import { fill, HANDS_OFF, NOWHERE, rangeOf, sampleFor, shooter, worldOf, type Answer, type Range, type Shooter, type World } from './every-kit.ts';
import type { TestApp } from './helpers.ts';

const { testApp } = await import('./helpers.ts');
let t: TestApp;
let w: World;
let range: Range;
let nobody: Shooter;
let boss: Shooter;
let all: string[];
before(async () => {
  t = await testApp();
  w = await worldOf(t, 1);
  range = await rangeOf(w);
  nobody = await shooter(t, range, []);
  boss = await shooter(t, range, ['admin']);
  all = [...routes.keys()].filter((r) => r.includes(' /api/') && !HANDS_OFF.some((x) => x.test(r)));
  // Узнаём схемы: пустой запрос называет их, а сделать ничего не может.
  for (const r of all) await send(boss, r, fill(w, r.split(' ')[1]), {}, 'знакомство');
});
after(async () => {
  range?.stop();
  await t.close();
});
async function send(who: Shooter, route: string, url: string, body: unknown, how: string): Promise<Answer | null> {
  const s: Shot = { route, method: route.split(' ')[0], url, headers: { cookie: who.cookie, 'x-crm': '1' }, ...(route.startsWith('GET') ? {} : { body }) };
  const a = await range.shoot(s, how);
  // Общие адреса отвечают 401 и сами: например, на неверный код. Смотрим, жив ли вход.
  if (!a || a.status === 401 || a.status === 403 || a.status < 400) await who.check();
  return a;
}

// ——— Кто-то проверяет ———

const HOLE = '\u0001';
/** «${row.id}» внутри адреса это один его кусок. */
function template(text: string): string {
  let out = '';
  for (let i = 0, deep = 0; i < text.length; i++) {
    if (!deep && text[i] === '$' && text[i + 1] === '{') [deep, i, out] = [1, i + 1, out + HOLE];
    else if (deep) deep += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0;
    else out += text[i];
  }
  return out;
}
/** Все адреса, которые названы в проверках: «POST» и куски адреса. */
function named(): { method: string; parts: string[] }[] {
  const out = new Set<string>();
  for (const file of readdirSync(import.meta.dirname).filter((x) => x.endsWith('.ts') && !/^every-(routes|fuzz|kit|read|replay)/.test(x))) {
    const s = readFileSync(resolve(import.meta.dirname, file), 'utf8');
    for (const m of s.matchAll(/(?:(['"])(\/[^'"\n]*)\1|`(\/(?:[^`\\]|\\.)*)`)/g)) {
      const near = s.slice(Math.max(0, m.index - 80), m.index);
      const call = /\b(get|post|put|patch|del|delete)(?:<[^>]*>)?\(\s*$/i.exec(near) ?? /['"](GET|POST|PUT|PATCH|DELETE)['"],\s*$/.exec(near) ?? /method:\s*['"](GET|POST|PUT|PATCH|DELETE)['"][^\n]*$/.exec(near);
      const url = template(m[2] ?? m[3]).split('?')[0].replace(/^\/api(?=\/)/, '').replace(/(.)\/$/, '$1');
      out.add(`${call ? call[1].toUpperCase().replace(/^DEL$/, 'DELETE') : '?'} ${url}`);
    }
  }
  return [...out].map((x) => ({ method: x.slice(0, x.indexOf(' ')), parts: x.slice(x.indexOf(' ') + 1).split('/') }));
}

test('каждый адрес вызывает хотя бы одна проверка', () => {
  const known = named();
  const lost = [...routes.keys()].filter((r) => / \/(api|mcp|\.well-known|embed)/.test(r) && !r.includes('*') && !r.startsWith('GET /api/copy')).filter((route) => {
    const [method, url] = route.split(' ');
    const parts = url.replace(/^\/api(?=\/)/, '').split('/');
    return !known.some((k) => (k.method === method || k.method === '?') && k.parts.length === parts.length && parts.every((p, i) => p.startsWith(':') || k.parts[i] === p));
  });
  assert.deepEqual(lost, [], `Эти адреса не вызывает ни одна проверка. Напишите её в server/test: удачный путь, отказ без прав, отказ на негодные данные.\n${lost.join('\n')}`);
});

// ——— Без прав, чужое, негодное ———

const likely = (route: string) => sampleFor(w, route, 'body') ?? {};
/**
 * Что открыто любому вошедшему: свой кабинет, свои чаты и уведомления, общие справочники и списки, где он увидит только своё.
 * Адрес отсюда не уходит молча: у нового адреса с ответом для человека без ролей решите, правда ли он для всех, и допишите его сюда.
 */
const OWN = new Set([
  ...`logout signin/devices/others notifications/read calendar/link finance/convert processes/:id/start-many tasks/decide chats/direct chats chats/:id/members time/marks time/known shifts/publish shifts/discard shifts/wishes watch/remind wishes`.split(' ').map((x) => `POST /api/${x}`),
  ...`signin/mine signin/devices me directory rates notifications actions choices away bases calendar guard/fields kinds processes drafts tasks requests calculators finance/pairs finance/mine motivation/me motivation/people/:id talk/chats/:id inbox/channels inbox/replies inbox/settings inbox/mine learning/me chats/deleted chats chats/search chats/:id news news/scope news/home company/people company/me company/unread knowledge knowledge/waiting knowledge/mine knowledge/search knowledge/folder mail/senders mail/mine telegram/mine portal-clients reports home search cabinet cabinet/learning time/now time/people/:id/stats shifts/now watch/processes watch/requests oauth/ask system/version wishes/mine modules/spots`.split(' ').map((x) => `GET /api/${x}`),
  ...`me/lang me/look finance/pairs learning/me cabinet/fields cabinet/notices mail/mine inbox/mine`.split(' ').map((x) => `PUT /api/${x}`),
  ...`calendar/link cabinet/photo`.split(' ').map((x) => `DELETE /api/${x}`),
]);
/** Своё человек видит, чужое нет: когда номер выпал свой, спрашиваем ещё раз. */
const SELF = new Set(['GET /api/motivation/users/:id/level']);
/** Свой чат заводит каждый и в нём хозяин. Что в чужой никто не пишет, проверяет запрос к базе после обхода. */
const CHATS = /^\w+ \/api\/(talk|chats)\//;
/** start-many отвечает не общим отказом, а причиной по каждой строке. */
const EMPTY = new Set(['POST /api/processes/:id/start-many']);
/** Образец бывает и пустым: правка графика без единой смены никого не трогает и отвечает «изменено 0» любому. */
const IDLE = new Map([['POST /api/shifts/edit', /"changed":0\}$/]]);

test('человек без ролей: чужое закрыто, открыто только своё и общее', async () => {
  const open: string[] = [];
  for (const route of all) {
    if (routes.get(route)!.public) continue;
    for (let i = 0; i < 3; i++) {
      const url = fill(w, route.split(' ')[1]);
      if (SELF.has(route) && url.includes(nobody.id)) continue;
      const a = await send(nobody, route, url, likely(route), 'без ролей');
      if (a && a.status < 400 && !OWN.has(route) && !EMPTY.has(route) && !CHATS.test(route) && !IDLE.get(route)?.test(a.text)) { open.push(`${route}: ${a.text.slice(0, 200)}`); break; }
    }
  }
  assert.deepEqual(open, [], `Человек без ролей получил ответ. Закройте адрес или, если он правда для всех, допишите его в OWN:\n${open.join('\n')}`);
  const alien = await t.sql`select m.id from talk_messages m where not exists (select 1 from user_roles r where r.user_id = m.user_id) and m.news_id is null and (m.chat_id is null or not exists (select 1 from chat_seats s where s.chat_id = m.chat_id and s.user_id = m.user_id))`;
  assert.equal(alien.length, 0, 'человек без ролей написал туда, где его нет');
});
test('номера, которого нет: отказ, а не молчаливое «готово»', async () => {
  const calm: string[] = [];
  for (const route of all.filter((r) => r.includes(':id') || r.includes(':rowId'))) {
    const url = route.split(' ')[1].replace(/:(id|rowId)\b/, NOWHERE);
    for (let i = 0; i < 3; i++) {
      const a = await send(boss, route, fill(w, url), likely(route), 'нет такого номера');
      if (a && a.status < 400 && !EMPTY.has(route)) { calm.push(`${route}: ${a.text.slice(0, 200)}`); break; }
    }
  }
  assert.deepEqual(calm, [], `Такого номера нет, а сервер ответил, будто всё сделано:\n${calm.join('\n')}`);
});
test('негодное тело: отказ там, где без тела делать нечего', async () => {
  const calm: string[] = [];
  let checked = 0;
  for (const route of all.filter((r) => !r.startsWith('GET'))) {
    if (!(shapes.get(route)?.body ?? []).some((s) => !s.safeParse({}).success)) continue;
    checked++;
    for (const body of ['строка', 7, [1], null, {}]) {
      const a = await send(boss, route, fill(w, route.split(' ')[1]), body, `тело ${JSON.stringify(body)}`);
      if (a && a.status < 400) { calm.push(`${route} ${JSON.stringify(body)}`); break; }
    }
  }
  assert.ok(checked > 150, `проверено ${checked}`);
  assert.deepEqual(calm, [], `Негодное тело принято:\n${calm.join('\n')}`);
});
test('всё, что убирают в архив и корзину, убрано: ни один адрес от этого не ломается', async () => {
  // Без главной компании, основного набора курсов и системных баз система не бывает: их сервер убрать не даёт.
  const list = await t.sql<{ name: string; gone: string; key: boolean }[]>`select c.table_name as name, min(c.column_name) as gone, bool_or(k.column_name is not null) as key from information_schema.columns c
    left join information_schema.columns k on k.table_schema = c.table_schema and k.table_name = c.table_name and k.column_name = 'key'
    where c.table_schema = 'public' and c.column_name in ('archived_at', 'deleted_at') and c.table_name in (select table_name from information_schema.tables where table_type = 'BASE TABLE') group by 1`;
  assert.ok(list.length > 25, `таблиц с архивом ${list.length}`);
  for (const x of list) if (!['companies', 'rate_sets', 'users', 'roles'].includes(x.name)) await t.sql`update ${t.sql(x.name)} set ${t.sql(x.gone)} = now() where ${t.sql(x.gone)} is null`;
  await range.writes();
  for (const route of all) for (let i = 0; i < 2; i++) await send(boss, route, fill(w, route.split(' ')[1]), likely(route), 'всё в архиве');
});
test('ни один из этих запросов не сломал сервер и не оставил следов', () => {
  assert.equal(range.report(), '');
});
