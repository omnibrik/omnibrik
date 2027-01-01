// Компании, которые поставили шаблоны версии 1.3.0: новый ложится рядом, ничего не удваивает и не меняет.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { isObj, same, type ConfigDoc } from '@crm/shared/config/doc';
import { testApp } from './helpers.ts';
import { healthy, install, items, names, now, plan, rest, shown, stand, twice, undo, type Field } from './config-kit.ts';

const old = JSON.parse(readFileSync(resolve(import.meta.dirname, 'templates-1.3.0.json'), 'utf8')) as Record<string, ConfigDoc>;
/** С тех пор эти шаблоны выросли: рядом с прежним появляется новое, а не вместо него. */
const GROWN = ['agency', 'shop', 'stock'];
/** Всё прежнее на месте и не изменилось, новое может лежать рядом. */
const inside = (was: unknown, next: unknown): boolean => (isObj(was) && isObj(next)
  // Новое поле, которое шаблон от роли прячет, ей не открывается, хотя база у неё уже была. Прежние поля, открытые ей раньше, открыты и теперь.
  // Кому «Входящие» были закрыты, тому их может открыть новый процесс: клиент отвечает на сообщение, и кто-то должен это увидеть.
  ? Object.entries(was).every(([k, v]) => inside(v, next[k]) || (k === 'inbox' && v === 'none') || (k === 'hidden' && (v as string[]).every((f) => (next[k] as string[]).includes(f)))) : same(was, next));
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
        if (!p.changes.length) return;
        // Откат возвращает прежнюю систему целиком: ни поля, ни базы нового шаблона не остаётся.
        await undo(t);
        assert.deepEqual(rest(await now(t)), rest(was));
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
