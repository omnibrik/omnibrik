// Система на английском: новую заводят с CRM_LANG=en, по ней проходят заявки, и ни один ответ сервера не содержит русских букв.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { FieldDef } from '@crm/shared/fields';
import { LANGS } from '@crm/shared/i18n';
import { config } from '../src/config.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

config.lang = 'en';

let t: TestApp;
let lead: Client;
before(async () => {
  t = await testApp();
  lead = await t.user({ roles: ['lead'], name: 'Kate Moore' });
});
after(() => t.close());

const RUSSIAN = /[а-яё«»№⟨⟩]/i;
/** Язык называют на нём самом. */
const OWN = new Set([LANGS.ru.name]);
/** Слова на всех языках сразу: по ним узнают поле и ищут операцию, шаблон и процесс каталога. И комментарии в коде для авторов модулей. */
const EVERY = /\.kinds\.\w+\.words\.#$|^\/keys\/operations\.#\.find$|^\/catalog\.#\.(?:words|near)$|^\/config\/templates\.#\.card\.(?:words|reach)$|^\/modules\/crm-page\.js$/;
/** Русские строки ответа с их местом. */
function russian(x: unknown, at = ''): string[] {
  if (typeof x === 'string') return RUSSIAN.test(x) && !OWN.has(x) && !EVERY.test(at) ? [`${at}: ${x.slice(0, 160)}`] : [];
  if (typeof x !== 'object' || x === null) return [];
  return Object.entries(x).flatMap(([k, v]) => [...(RUSSIAN.test(k) ? [`${at}: ключ ${k}`] : []), ...russian(v, `${at}.${Array.isArray(x) ? '#' : k}`)]);
}
/** Одинаковые места списка показываются один раз. */
const short = (list: string[]) => [...new Map(list.map((x) => [x.replace(/[0-9a-f-]{36}/g, ':'), x])).values()];

function routes(): { method: string; url: string }[] {
  const out: { method: string; url: string }[] = [];
  const path: string[] = [];
  for (const line of t.app.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = /^([│\s]*)[├└]── (.*?)(?: \(([A-Z, ]+)\))?$/.exec(line);
    if (!m) continue;
    path.length = m[1].length / 4;
    path[path.length] = m[2];
    const url = path.join('');
    if (url.startsWith('/api/') && !url.includes('*')) for (const method of (m[3] ?? '').split(', ')) if (method && method !== 'HEAD') out.push({ method, url: url.slice(4) });
  }
  return out;
}

const sample = (f: FieldDef): unknown => ({
  text: 'Sample', long: 'Sample text', number: 5, money: '1,500.50', date: '2026-12-29', datetime: '2026-12-29T10:00:00Z', bool: true, phone: '+12025550123', email: 'client@example.com', url: 'https://example.com',
  list: f.options?.[0]?.id, multi: f.options?.slice(0, 1).map((o) => o.id), currency: 'USD',
} as Record<string, unknown>)[f.type];
const fill = (form: FieldDef[]) => Object.fromEntries(form.flatMap((f) => { const v = sample(f); return v === undefined ? [] : [[f.id, v]]; }));

test('начальное наполнение новой системы английское', async () => {
  const names = await t.sql<{ name: string }[]>`select name from roles union all select name from bases union all select name from processes union all select name from teams union all select name from categories
    union all select name from rate_sets union all select name from companies union all select name from users union all select name from reports union all select name from sections`;
  assert.ok(names.length > 40, `названий: ${names.length}`);
  assert.deepEqual(names.map((x) => x.name).filter((x) => RUSSIAN.test(x)), []);
  assert.equal((await t.admin.get('/brand')).body.lang, 'en');
  assert.equal((await t.admin.get('/me')).body.lang, 'en');
});

test('заявки идут, а их история, задачи и уведомления написаны по-английски', async () => {
  const list = (await t.admin.get<{ id: string; name: string; published: unknown; grant: { start: boolean } }[]>('/processes')).body.filter((p) => p.published);
  let started = 0;
  for (const p of list) {
    const form = (await t.admin.get<{ processes: { id: string; form?: FieldDef[] }[] }>('/directory')).body.processes.find((x) => x.id === p.id)?.form ?? [];
    const r = await t.admin.post(`/processes/${p.id}/start`, { data: fill(form as FieldDef[]) });
    assert.deepEqual(russian(r.body), [], p.name);
    if (r.status === 200) started++;
  }
  assert.ok(started > 1, `запущено процессов: ${started} из ${list.length}`);
  await t.settle();
  for (let i = 0; i < 3; i++) {
    const tasks = (await t.sql<{ id: string }[]>`select id from tasks where status = 'open' limit 20`);
    for (const { id } of tasks) {
      const one = (await t.admin.get(`/tasks/${id}`)).body;
      assert.deepEqual(russian(one), []);
      const r = await t.admin.post(`/tasks/${id}/complete`, { data: fill(one.form ?? []), comment: 'Looks good' });
      assert.deepEqual(russian(r.body), []);
    }
    await t.settle();
  }
  const [log] = await t.sql<{ n: number }[]>`select count(*) as n from request_log`;
  assert.ok(log.n > 5, `записей в истории: ${log.n}`);
});

test('ни один ответ на чтение не содержит русского текста', async () => {
  const all = routes().filter((r) => r.method === 'GET' && !/^\/(stream|calendar\/|connections\/callback)/.test(r.url));
  const seen = new Map<string, unknown>();
  const bad: string[] = [];
  const read = async (url: string) => {
    if (seen.has(url)) return seen.get(url);
    const r = await t.admin.get(url);
    seen.set(url, r.body);
    // Файлы и таблицы проверяются отдельно: внутри архива русских букв не увидеть.
    if (typeof r.body !== 'string' || !/^(PK|%PDF|\ufffd)/.test(r.body)) bad.push(...russian(r.body, url));
    return r.body;
  };
  for (const r of all) if (!r.url.includes(':')) await read(r.url);
  /** Номера для адреса со вставкой берём из списка на уровень выше. */
  const idsIn = (x: unknown): string[] => (typeof x !== 'object' || x === null ? [] : Object.entries(x).flatMap(([k, v]) => (k === 'id' && typeof v === 'string' ? [v] : idsIn(v))));
  let opened = 0;
  for (const r of all.filter((x) => x.url.includes(':'))) {
    const [parent, rest] = [r.url.slice(0, r.url.indexOf('/:')), r.url.slice(r.url.indexOf('/:') + 1).split('/').slice(1).join('/')];
    if (rest.includes(':')) continue;
    for (const id of [...new Set(idsIn(seen.get(parent)))].slice(0, 6)) {
      await read(`${parent}/${id}${rest ? `/${rest}` : ''}`);
      opened++;
    }
  }
  assert.ok(seen.size > 150 && opened > 60, `прочитано адресов: ${seen.size}, из них по номеру ${opened}`);
  assert.deepEqual(short(bad), []);
});

test('отказы и подсказки тоже английские и понятные', async () => {
  const bad: string[] = [];
  /** Так об ошибке пишет сама библиотека проверки: человеку это ничего не говорит. */
  const raw = /Invalid (input|option|string)|expected \w+, received|Unrecognized key|Too (small|big):/;
  const zero = '00000000-0000-4000-8000-000000000000';
  const list = routes().filter((r) => r.method !== 'GET' && !/logout|\/signin\/devices|\/login/.test(r.url));
  assert.ok(list.length > 300, `маршрутов: ${list.length}`);
  for (const who of [lead, t.admin]) {
    for (const r of list) {
      const call = { POST: who.post, PUT: who.put, PATCH: who.patch, DELETE: who.del }[r.method]!;
      const x = await call(r.url.replace(/:[^/]+/g, zero), {});
      if (x.status >= 400) bad.push(...russian(x.body, `${r.method} ${r.url}`), ...(raw.test(JSON.stringify(x.body)) ? [`${r.method} ${r.url}: ${JSON.stringify(x.body).slice(0, 200)}`] : []));
    }
  }
  assert.deepEqual(short(bad), []);
});
