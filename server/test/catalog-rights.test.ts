// Права и каталог: что получает новая роль, что можно открыть своей и чего каталог не даст сделать тому, у кого нет прав.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FRESH } from '@crm/shared/config/catalog';
import { NO_BASE } from '@crm/shared/rights';
import { byHand, everything, issues, make, ok, plan, stand } from './catalog-kit.ts';

test('новая роль получает только этот процесс и его базы', async () => {
  const t = await stand();
  const made = await make(t.admin, 'payment_late');
  const { rights } = (await everything(t)).parts as { rights: Record<string, { caps: string[]; processes: object; bases: Record<string, { view: string; edit: string }>; kinds: object }> };
  assert.deepEqual([rights.manager.caps, Object.keys(rights.manager.processes), Object.keys(rights.manager.bases), rights.manager.kinds], [[], [made.key], ['payments', 'clients'], {}]);
  // В задаче сказано, кому звонить, поэтому клиента эта роль видит, но не правит.
  for (const b of ['payments', 'clients']) assert.deepEqual([rights.manager.bases[b].view, rights.manager.bases[b].edit], ['all', 'none']);
  // «Клиент» связывать не с кем: базы клиентов нет, и о ней никто не спрашивал.
  const u = await stand();
  await make(u.admin, 'payment_in');
  const { bases } = (await everything(u)).parts as { bases: Record<string, { fields: object }> };
  assert.ok('pm_sum' in bases.payments.fields && !('pm_client' in bases.payments.fields) && !('clients' in bases));
});

test('своей роли, которая нового процесса не видит, его предлагают открыть здесь же', async () => {
  const t = await stand();
  const { id } = await ok(t.admin.post('/roles', { name: 'Менеджер' }));
  const late = await ok(t.admin.post('/bases', { name: 'Оплаты', icon: 'wallet' }));
  const who = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${who.id}, ${id})`;
  const manager = (p: Awaited<ReturnType<typeof plan>>) => p.needs.find((n) => n.ref === 'roles.manager')!;
  const use = { 'bases.payments': 'Оплаты' };
  // Галочка стоит сразу, а своя база, которую роль не видела, ждёт отдельного слова.
  const first = manager(await plan(t.admin, 'payment_late', { use }));
  assert.deepEqual([first.value !== FRESH, first.opens], [true, { may: true, process: true, bases: ['Оплаты'], now: ['process'] }]);
  const made = await make(t.admin, 'payment_late', { use });
  const flow = async () => (await ok(who.get('/processes'))).find((p: { id: string }) => p.id === made.id);
  await t.sql`update processes set published = 1 where id = ${made.id}`;
  await t.sql`insert into process_versions (process_id, version, name, def) select id, 1, name, draft from processes where id = ${made.id} on conflict do nothing`;
  assert.ok(await flow(), 'сотрудник видит процесс');
  const sees = async (base: string) => (await who.post(`/bases/${base}/query`, {})).status;
  assert.equal(await sees(late.id), 403);
  // Сказали открыть и базу: открылась.
  await make(t.admin, 'payment_late', { use, open: { 'roles.manager': ['process', 'bases'] } });
  assert.equal(await sees(late.id), 200);
  // Сняли галочку: права роли не меняются. Кто сам менять роли не может, тому не предлагают, а говорят.
  assert.ok(!(await plan(t.admin, 'errand')).needs.some((n) => n.value === FRESH && n.opens));
  const off = await plan(t.admin, 'payment_late', { use, open: { 'roles.manager': [] } });
  assert.ok(!off.plan.changes.some((c) => c.path?.startsWith(`rights.${first.value}`)));
  assert.ok((await plan(t.admin, 'payment_late', { use })).plan.changes.some((c) => c.path?.startsWith(`rights.${first.value}`)), 'а с галочкой меняются');
  const cap = (await ok(t.admin.post('/roles', { name: 'Методист' }))).id;
  await ok(t.admin.put('/grants', { roleId: cap, object: 'cap', objectId: 'processes', rights: true }));
  const hr = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${hr.id}, ${cap})`;
  const seen = manager(await plan(hr, 'payment_late', { use, open: { 'roles.manager': ['process', 'bases'] } }));
  assert.deepEqual([seen.opens!.may, seen.opens!.now], [false, []]);
  assert.equal((await t.admin.post('/catalog/payment_late/plan', { open: { 'bases.payments': ['process'] } })).status, 400);
});

test('роль пришла из каталога, потом поставили шаблон: она получает его права, а настроенная руками остаётся как была', async () => {
  const t = await stand();
  await make(t.admin, 'payment_late');
  const rights = async () => (await everything(t)).parts.rights as Record<string, { bases: Record<string, { create: boolean; view: string }> }>;
  assert.equal((await rights()).manager.bases.clients.create, false);
  const put = async (templateId: string) => { const p = await ok(t.admin.post('/config/plan', { templateId, publish: true })); await ok(t.admin.post('/config/apply', { templateId, publish: true, stamp: p.stamp })); };
  await put('shop');
  assert.equal((await rights()).manager.bases.clients.create, true, 'менеджер магазина ведёт клиентов');
  // Теперь человек сам оставил роли только просмотр: следующий шаблон этого не меняет.
  const [{ id: roleId }] = await t.sql`select object_id as id from config_keys where scope = 'roles' and key = 'manager'`;
  const [{ id: objectId }] = await t.sql`select object_id as id from config_keys where scope = 'bases' and key = 'clients'`;
  await ok(t.admin.put('/grants', { roleId, object: 'base', objectId, rights: { ...NO_BASE, view: 'all' } }));
  await put('sales');
  assert.equal((await rights()).manager.bases.clients.create, false);
});

test('что шаблон прячет от роли, каталог ей тоже не открывает, а сам шаблон потом приносит свои права', async () => {
  const t = await stand();
  await make(t.admin, 'repair_deal');
  const stages = async () => ((await everything(t)).parts.rights as Record<string, { bases: Record<string, { view: string; hidden: string[] }> }>).foreman.bases.repair_stages;
  const from = await stages();
  assert.deepEqual([from.view, from.hidden.includes('rst_sum')], ['all', true], 'сколько заплатит заказчик, прораб не видит');
  const p = await ok(t.admin.post('/config/plan', { templateId: 'repair' }));
  await ok(t.admin.post('/config/apply', { templateId: 'repair', stamp: p.stamp }));
  const now = await stages();
  assert.deepEqual([now.view, now.hidden.includes('rst_sum')], ['own', true]);
});

test('каталогом не создать больше, чем руками', async () => {
  const t = await stand();
  const nobody = await t.user({ roles: [] });
  for (const r of [nobody.get('/catalog'), nobody.post('/catalog/errand/plan', {}), nobody.post('/catalog/errand/create', { stamp: 'x' })]) assert.equal((await r).status, 403);

  const role = (await ok(t.admin.post('/roles', { name: 'Методист' }))).id;
  await ok(t.admin.put('/grants', { roleId: role, object: 'cap', objectId: 'processes', rights: true }));
  const hr = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${hr.id}, ${role})`;
  const p = await plan(hr, 'payment_ok');
  // Ролей, статей и счетов он не создаёт, поэтому и не предлагает: места остаются пустыми.
  assert.deepEqual(p.needs.filter((n) => n.may).map((n) => n.part), ['kinds']);
  assert.deepEqual(p.needs.filter((n) => !n.value).map((n) => n.part).sort(), ['accounts', 'categories', 'roles', 'roles']);
  const was = await everything(t);
  const forced = await plan(hr, 'payment_ok', { use: { 'roles.owner': FRESH, 'accounts.osnovnoy': FRESH } });
  assert.ok(forced.plan.problems.length);
  assert.equal((await hr.post('/catalog/payment_ok/create', { use: { 'roles.owner': FRESH, 'accounts.osnovnoy': FRESH }, stamp: forced.plan.stamp })).status, 422);
  assert.deepEqual(await everything(t), was);

  const made = await make(hr, 'payment_ok');
  assert.deepEqual(made.plan.plan.changes.map((c) => c.part).sort(), ['kinds', 'processes']);
  assert.equal(made.blanks.length, 4);

  // Счёт чужой компании в вариантах не появится: в конструкторе этот человек его тоже не видит.
  const other = (await ok(t.admin.post('/finance/companies', { name: 'Вторая фирма' }))).id;
  await ok(t.admin.post('/finance/accounts', { name: 'Тайный счёт', currency: 'USD', companyId: other }));
  const [{ id: main }] = await t.sql`select id from companies where main`;
  await ok(t.admin.put('/grants', { roleId: role, object: 'cap', objectId: 'finance_view', rights: true }));
  await ok(t.admin.put('/grants', { roleId: role, object: 'companies', objectId: '*', rights: { only: [main] } }));
  assert.ok(!JSON.stringify(await plan(hr, 'payment_ok')).includes('Тайный'));
  assert.equal((await hr.post('/catalog/payment_ok/plan', { use: { 'accounts.osnovnoy': 'Тайный счёт' } })).status, 400);
});

test('чего в списке нет, а менять базу нельзя: место названо и его видит проверка', async () => {
  const t = await stand();
  const own = await byHand(t);
  const role = (await ok(t.admin.post('/roles', { name: 'Методист' }))).id;
  await ok(t.admin.put('/grants', { roleId: role, object: 'cap', objectId: 'processes', rights: true }));
  const hr = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${hr.id}, ${role})`;
  const made = await make(hr, 'payment_late');
  assert.ok(made.blanks.includes('Вариант «Просрочено» в поле «Статус»'), made.blanks.join());
  assert.ok((await issues(t, made.id)).some((i) => /варианта/.test(i.text)));
  // База осталась такой, какой её сделала компания.
  const { fields } = await ok(t.admin.get(`/bases/${own.pays}/structure`));
  assert.equal(fields.find((f: any) => f.id === own.status).options.length, 2);
});
