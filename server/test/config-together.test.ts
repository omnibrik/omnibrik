// Шаблоны вместе: общее у них одно, а чужих ключей и названий никто не занимает.
// Долгое лежит рядом и идёт независимо: пары в config-pairs-1 и дальше до 4, все сразу в config-all и config-all-back, компании со старыми шаблонами в config-old.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { same, type ConfigDoc, type Obj } from '@crm/shared/config/doc';
import { inEvery } from '@crm/shared/i18n';
import type { ProcessDef } from '@crm/shared/process';
import { allSteps, requestFields } from '@crm/shared/tree';
import { SHARED } from '../src/modules/config/templates/common.ts';
import { docs, healthy, install, items, names, now, ok, stand, type Field } from './config-kit.ts';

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

/** Две базы с одним названием на одном языке путают человека: вторая получит в скобках имя шаблона. Так было уже в 1.3.0 и осталось. */
const TWINS = [['deals', 'ex_deals'], ['orders', 'doc_orders']];
test('один ключ у разных шаблонов это одна и та же вещь, а разные базы не названы одинаково ни на одном языке', () => {
  for (const list of eachLang) {
    const bases = new Map<string, { key: string; id: string }>();
    for (const { id, doc } of list) for (const [key, b] of Object.entries(items(doc, 'bases'))) {
      const known = bases.get(b.name.toLowerCase());
      if (known && known.key !== key) assert.ok(TWINS.some((x) => x.includes(key) && x.includes(known.key)), `«${b.name}»: bases.${known.key} (${known.id}) и bases.${key} (${id})`);
      bases.set(b.name.toLowerCase(), { key, id });
    }
  }
  // База с тем же ключом ложится на уже стоящую: у чужой не совпало бы ни одно поле. У начального наполнения свои «Заказы» и «Товары» ещё с 1.3.0: установка узнаёт, что это другое, и даёт второй базе новый ключ.
  const SEEDED = ['orders', 'goods'];
  const bases = new Map<string, { id: string; fields: Set<string> }>();
  const flows = new Map<string, { id: string; name: string; steps: Set<string> }>();
  for (const { id, doc } of docs) {
    for (const [key, b] of Object.entries(items(doc, 'bases'))) {
      if (id === 'testing-sales' && SEEDED.includes(key)) continue;
      const fields = new Set(Object.keys(b.fields as object));
      const known = bases.get(key);
      assert.ok(!known || [...fields].some((f) => known.fields.has(f)), `bases.${key}: у ${known?.id} и ${id} нет ни одного общего поля`);
      bases.set(key, { id, fields: new Set([...(known?.fields ?? []), ...fields]) });
    }
    // Процесс с занятым ключом второй раз не ставится: у чужого не было бы ни общих шагов, ни общего названия.
    for (const [key, p] of Object.entries(items(doc, 'processes'))) {
      const steps = new Set(allSteps((p.def as ProcessDef).steps).map((s) => s.id));
      const known = flows.get(key);
      assert.ok(!known || (known.name === p.name && [...steps].some((s) => known.steps.has(s))), `processes.${key}: «${known?.name}» у ${known?.id} и «${p.name}» у ${id} это разные процессы`);
      flows.set(key, { id, name: p.name, steps: new Set([...(known?.steps ?? []), ...steps]) });
    }
  }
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
