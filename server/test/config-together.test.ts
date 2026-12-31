// Шаблоны вместе: любые два ставятся в любом порядке, общее у них одно, а компания со старым шаблоном не получает вторых «Клиентов».
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, test } from 'node:test';
import { isObj, same, type ConfigDoc, type Obj, type Plan } from '@crm/shared/config/doc';
import type { FieldDef } from '@crm/shared/fields';
import { inEvery } from '@crm/shared/i18n';
import type { ProcessDef } from '@crm/shared/process';
import { checkDef } from '@crm/shared/publish';
import { allSteps, requestFields } from '@crm/shared/tree';
import { loadUser } from '../src/core/access.ts';
import { RECIPES } from '../src/modules/config/recipes/index.ts';
import { SHARED } from '../src/modules/config/templates/common.ts';
import { BUILTIN } from '../src/modules/config/templates/index.ts';
import { toDoc } from '../src/modules/config/templates/kit.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { testApp, type TestApp } from './helpers.ts';

type Items = Record<string, Obj & { name: string }>;
type Field = Omit<FieldDef, 'id'> & { base?: string };
const items = (doc: ConfigDoc, part: string): Items => (isObj(doc.parts[part]) ? (doc.parts[part] as Items) : {});
const shown = BUILTIN.filter((b) => !b.hidden);
/** Всё, что может лечь в одну систему: шаблоны и книги каталога. */
const docs = [...shown.map((b) => ({ id: b.id, make: () => toDoc(b) as ConfigDoc })), ...RECIPES.map((r) => ({ id: `recipes/${r.id}`, make: () => toDoc({ name: r.id, about: '', parts: r.parts }) as ConfigDoc }))].map((x) => ({ ...x, doc: x.make() }));

const stands: TestApp[] = [];
const stand = async (): Promise<TestApp> => { const t = await testApp({ empty: true }); stands.push(t); return t; };
// Каждая система держит свои соединения с базой: оставить их открытыми до конца файла значит однажды занять все.
afterEach(async () => { for (const t of stands.splice(0)) await t.close(); });

const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const { status, body } = await r;
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};
const plan = (t: TestApp, target: object): Promise<Plan> => ok(t.admin.post('/config/plan', { publish: true, ...target }));
async function install(t: TestApp, target: object): Promise<Plan> {
  const p = await plan(t, target);
  assert.deepEqual(p.problems, [], JSON.stringify(target).slice(0, 80));
  if (p.changes.length) await ok(t.admin.post('/config/apply', { publish: true, ...target, stamp: p.stamp }));
  return p;
}
const now = async (t: TestApp): Promise<ConfigDoc> => ok(t.admin.post('/config/export', {}));
const names = (doc: ConfigDoc, part: string) => Object.values(items(doc, part)).map((x) => x.name);
const twice = (list: string[]) => list.map((x) => x.toLowerCase()).filter((x, i, all) => all.indexOf(x) !== i);

/** Названия обязаны не сталкиваться на каждом языке: «Заявка» и «Запрос» по-английски могут оказаться одним словом. */
const eachLang = inEvery(() => JSON.stringify(docs.map(({ id, make }) => ({ id, doc: make() })))).map((x) => JSON.parse(x) as { id: string; doc: ConfigDoc }[]);
test('одно и то же названо одним адресом, а разное не занимает чужих названий', () => {
  assert.ok(eachLang.length > 1 && names(eachLang[1][0].doc, 'roles').includes('Account manager'));
  for (const list of eachLang) namesApart(list);
});
function namesApart(docs: { id: string; doc: ConfigDoc }[]): void {
  const where = new Map<string, { address: string; id: string }>();
  for (const { id, doc } of docs) {
    for (const part of ['roles', 'kinds', 'teams', 'gradeLines', 'categories', 'accounts']) {
      for (const [key, x] of Object.entries(items(doc, part))) {
        // Статьи с одним названием могут жить среди доходов и среди расходов.
        const name = `${part} ${x.name.toLowerCase()} ${part === 'categories' ? x.kind : ''}`;
        const address = `${part}.${key}`;
        const known = where.get(name);
        assert.ok(!known || known.address === address, `«${x.name}»: ${known?.address} (${known?.id}) и ${address} (${id})`);
        where.set(name, { address, id });
      }
    }
    assert.ok(!Object.values(items(doc, 'roles')).some((r) => /^(администратор|administrator)$/i.test(r.name)), id);
  }
  // И наоборот: общий адрес везде назван одинаково, иначе порядок установки решал бы, как называется роль.
  const called = new Map<string, string>();
  for (const { id, doc } of docs) for (const part of ['roles', 'categories', 'accounts', 'kinds']) for (const [key, x] of Object.entries(items(doc, part))) {
    assert.ok([undefined, x.name].includes(called.get(`${part}.${key}`)), `${id}: ${part}.${key} это уже «${called.get(`${part}.${key}`)}»`);
    called.set(`${part}.${key}`, x.name);
  }
  // Отчёт и раздел меню с занятым ключом второй раз не ставятся, поэтому под одним названием должно быть одно и то же. «Обзор» у мастерской свой с версии 1.3.0.
  const views = new Map<string, { id: string; x: Obj }>();
  for (const { id, doc } of docs) for (const part of ['reports', 'sections', 'papers']) for (const [key, x] of Object.entries(items(doc, part))) {
    const known = views.get(`${part}.${key}`);
    if (`${part}.${key}` !== 'sections.obzor') assert.ok(!known || same(known.x, x), `${id}: «${x.name}» уже есть у ${known?.id}, но другой`);
    views.set(`${part}.${key}`, { id, x });
  }
}

test('ключ поля принадлежит одной базе и не совпадает с шагами и формами', () => {
  const fields = new Map<string, { base: string; type: string; name: string; id: string }>();
  for (const { id, doc } of docs) for (const [base, b] of Object.entries(items(doc, 'bases'))) for (const [key, f] of Object.entries(b.fields as Record<string, Field>)) {
    const known = fields.get(key);
    assert.ok(!known || (known.base === base && known.type === f.type && known.name === f.name), `${id}: поле ${base}.${key} уже есть у ${known?.id}: ${known?.base}, «${known?.name}», ${known?.type}`);
    fields.set(key, { base, type: f.type, name: f.name, id });
  }
  // Замена адресов при установке идёт словами целиком: одинаковые ключи перепутались бы.
  for (const { id, doc } of docs) for (const [key, p] of Object.entries(items(doc, 'processes'))) {
    const def = p.def as ProcessDef;
    for (const own of [...allSteps(def.steps).map((s) => s.id), ...requestFields(def).map((f) => f.id)]) assert.ok(!fields.has(own), `${id}: ${key}, «${own}» это уже поле базы ${fields.get(own)?.base}`);
  }
  for (const key of SHARED) assert.ok(docs.filter(({ doc }) => key in items(doc, 'bases')).length > 0 || key === 'price_list', key);
});

test('любые два шаблона ставятся вместе в любом порядке', async (c) => {
  for (const first of shown) {
    await c.test(first.id, async () => {
      const t = await testApp({ empty: true });
      try {
        await install(t, { templateId: first.id });
        const was = await now(t);
        for (const next of shown) {
          const p = await plan(t, { templateId: next.id });
          assert.deepEqual(p.problems, [], `${first.id}, потом ${next.id}`);
          assert.deepEqual(p.changes.filter((x) => x.kind === 'remove'), []);
          if (next === first) assert.deepEqual(p.changes, []);
          // Вторых «Клиентов» и второго «Управляющего» не будет: новое названо иначе, чем то, что уже есть.
          for (const x of p.changes.filter((y) => y.kind === 'add' && ['bases', 'roles', 'kinds'].includes(y.part))) {
            const name = /«(.+)»/.exec(x.title)![1];
            assert.ok(!names(was, x.part).some((y) => y.toLowerCase() === name.toLowerCase()), `${first.id}, потом ${next.id}: ${x.title}`);
          }
        }
      } finally {
        await t.close();
      }
    });
  }
});

/** Чего процесс не может знать заранее: каналы клиентам ещё не подключены. */
const later = /подключает администратор/;
async function healthy(t: TestApp): Promise<void> {
  const { access } = (await loadUser(t.sql, t.admin.id))!;
  for (const x of await t.sql<{ id: string; name: string; draft: ProcessDef }[]>`select id, name, draft from processes where archived_at is null`) {
    assert.deepEqual(checkDef(x.draft, await loadWorld(t.sql, access, x.id)).issues.filter((i) => !later.test(i.text)), [], x.name);
  }
}
for (const [title, list] of [['по порядку', shown], ['наоборот', shown.toReversed()]] as const) {
  test(`все шаблоны сразу, ${title}: общее одно, процессы целы, а повторная установка ничего не меняет`, async () => {
    const t = await stand();
    for (const b of list) await install(t, { templateId: b.id });
    const doc = await now(t);
    for (const part of ['roles', 'bases', 'kinds']) assert.deepEqual(twice(names(doc, part)), [], part);
    for (const [key, b] of Object.entries(items(doc, 'bases'))) assert.deepEqual(twice(Object.values(b.fields as Record<string, Field>).map((f) => f.name)), [], key);
    const clients = names(doc, 'bases').filter((n) => /^клиенты/i.test(n));
    assert.deepEqual(clients, ['Клиенты']);
    await healthy(t);
    for (const b of list) assert.deepEqual((await plan(t, { templateId: b.id })).changes, [], b.id);
  });
}

// ——— Компании, которые поставили шаблоны версии 1.3.0 ———

const old = JSON.parse(readFileSync(resolve(import.meta.dirname, 'templates-1.3.0.json'), 'utf8')) as Record<string, ConfigDoc>;
/** С тех пор эти шаблоны выросли: рядом с прежним появляется новое, а не вместо него. */
const GROWN = ['agency', 'shop', 'stock'];
/** Всё прежнее на месте и не изменилось, новое может лежать рядом. */
const inside = (was: unknown, next: unknown): boolean => (isObj(was) && isObj(next)
  // Кому «Входящие» были закрыты, тому их может открыть новый процесс: клиент отвечает на сообщение, и кто-то должен это увидеть.
  ? Object.entries(was).every(([k, v]) => inside(v, next[k]) || (k === 'inbox' && v === 'none')) : same(was, next));
test('шаблон 1.3.0 и новый такой же: ничего не удваивается, а своё остаётся', async (c) => {
  for (const id of Object.keys(old)) {
    if (!shown.some((b) => b.id === id)) continue;
    await c.test(id, async () => {
      const t = await testApp({ empty: true });
      try {
        await install(t, { doc: old[id] });
        const was = await now(t);
        const p = await install(t, { templateId: id });
        assert.deepEqual(p.changes.filter((x) => x.kind === 'remove'), []);
        // О правах на новые базы выросший шаблон предупреждает: человек видит их до установки.
        assert.deepEqual(p.warnings.filter((w) => w.kind === 'loss' || (w.kind === 'rights' && !GROWN.includes(id))), []);
        const next = await now(t);
        for (const part of ['bases', 'roles', 'processes', 'kinds', 'categories', 'accounts']) {
          const first = names(was, part);
          assert.deepEqual(GROWN.includes(id) ? names(next, part).filter((x) => first.includes(x)) : names(next, part), first, part);
          assert.deepEqual(twice(names(next, part)), [], part);
        }
        for (const [key, b] of Object.entries(items(next, 'bases'))) {
          if (GROWN.includes(id) && !(key in items(was, 'bases'))) continue;
          const [x, y] = [items(was, 'bases')[key].fields, b.fields] as Record<string, Field>[];
          assert.deepEqual(twice(Object.values(y).map((f) => f.name)), [], key);
          // Прежние поля остались на месте и с прежними настройками.
          // У выросшего шаблона в списке бывают новые варианты: прежние стоят на своих местах.
          const rest = (f: Field, by: Field): Field => (GROWN.includes(id) && f.options ? { ...f, options: f.options.filter((o) => by.options?.some((q) => q.id === o.id)) } : f);
          for (const [k, f] of Object.entries(x)) assert.deepEqual(rest(y[k], f), f, `${key}.${k}`);
        }
        if (GROWN.includes(id)) assert.ok(inside(was.parts.rights, next.parts.rights), `${id}: прежние права изменились`);
        else assert.deepEqual(next.parts.rights, was.parts.rights);
        await healthy(t);
        assert.deepEqual((await plan(t, { templateId: id })).changes, []);
      } finally {
        await t.close();
      }
    });
  }
});

test('после старых шаблонов новые берут их базы, роли и поля', async () => {
  const t = await stand();
  await install(t, { doc: old.workshop });
  // Компания переименовала базу и поле, а роль назвала по-своему.
  const { parts } = await now(t);
  assert.ok('ws_clients' in (parts.bases as object));
  await install(t, { doc: { version: 1, parts: { bases: { ws_clients: { name: 'Гости', fields: { wc_phone: { name: 'Мобильный' } } } }, roles: { ws_master: { name: 'Механик' } } } } });
  await install(t, { templateId: 'shop' });
  await install(t, { templateId: 'workshop' });
  await install(t, { templateId: 'agency' });
  const doc = await now(t);
  assert.ok(!('clients' in items(doc, 'bases')), names(doc, 'bases').join());
  const guests = items(doc, 'bases').ws_clients;
  assert.equal(guests.name, 'Гости');
  const list = guests.fields as Record<string, Field>;
  assert.deepEqual([Object.values(list).filter((f) => f.type === 'phone').map((f) => f.name), Object.values(list).filter((f) => f.type === 'email').length], [['Мобильный'], 1]);
  assert.deepEqual([(items(doc, 'bases').orders.fields as Record<string, Field>).so_client.base, items(doc, 'roles').ws_master.name, 'master' in items(doc, 'roles')], ['bases.ws_clients', 'Механик', false]);
  await healthy(t);
});

test('занятая роль с тем же смыслом берётся, а роль администратора никому не достаётся', async () => {
  const t = await stand();
  await ok(t.admin.post('/roles', { name: 'менеджер', about: 'Наш менеджер' }));
  await t.sql`update roles set name = 'Управляющий' where is_admin`;
  await install(t, { templateId: 'shop' });
  const doc = await now(t);
  const roles = names(doc, 'roles');
  assert.deepEqual(roles.filter((r) => /менеджер/i.test(r)), ['менеджер']);
  // «Управляющий» здесь это администратор: управляющему магазином полный доступ не достался, у него своя роль.
  assert.ok(roles.some((r) => /^Управляющий \(/.test(r)), roles.join());
  assert.equal((await t.sql`select 1 from roles where is_admin`).length, 1);
  await healthy(t);
});

test('спрятанный шаблон видит только тот, кто его ставил, а по прежнему адресу он ставится', async () => {
  const t = await stand();
  const list = async () => (await ok(t.admin.get('/config/templates'))).map((x: { id: string }) => x.id) as string[];
  assert.ok(!(await list()).includes('p2p'));
  await install(t, { templateId: 'p2p' });
  assert.ok((await list()).includes('p2p'));
  assert.deepEqual((await list()).slice(-1), ['empty']);
});
