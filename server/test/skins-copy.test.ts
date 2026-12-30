// Тема в пробной копии: пробуют там, в работу переносят одну её, а своё оформление людей копия не меняет.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Brand, Me } from '@crm/shared/directory';
import type { CopyCompare } from '@crm/shared/sandbox';
import { ok } from './bricks-kit.ts';
import { copyApp, type CopyApp, type Tab } from './sandbox-kit.ts';

let t: CopyApp;
let boss: Tab;
before(async () => {
  t = await copyApp();
  await ok(t.admin.put('/brand', { skin: 'cards', skins: ['neon'] }));
  await ok(t.admin.put('/me/look', { skin: 'neon', color: 'teal' }));
  boss = t.tab(t.admin.cookie);
  assert.equal((await t.make(boss)).status, 'ready');
});
after(() => t?.close());

test('тема, выбранная в копии, переносится в работу, а рабочее название остаётся', async () => {
  await boss.enter();
  assert.deepEqual((await ok<Brand>(boss.get('/brand'))).look, { skin: 'cards', skins: ['neon'] });
  await ok(boss.put('/brand', { skin: 'indigo', skins: ['neon', 'pastel'] }));
  await ok(boss.put('/me/look', { skin: 'pastel' }));
  await boss.leave();
  await ok(t.admin.put('/brand', { name: 'Василёк' }));
  const { changes } = await ok<CopyCompare>(boss.get('/copy/changes'));
  assert.deepEqual(changes.map((x) => x.path), ['brand']);
  const body = { take: { brand: 'all' }, publish: [] };
  const { stamp } = await ok(boss.post('/copy/plan', body));
  await ok(boss.post('/copy/apply', { ...body, stamp }));
  const b = await ok<Brand>(t.admin.get('/brand'));
  assert.deepEqual([b.name, b.look], ['Василёк', { skin: 'indigo', skins: ['pastel', 'neon'] }]);
  assert.deepEqual((await ok<Me>(t.admin.get('/me'))).look, { skin: 'neon', color: 'teal' });
});
