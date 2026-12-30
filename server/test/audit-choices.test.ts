// Два вопроса владельцу стали правилами: кто переводит в другую команду самого себя и кто восстанавливает систему из копии.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import type { Cap } from '@crm/shared/rights';
import { config } from '../src/config.ts';
import { ownVersion } from '../src/modules/system/version.ts';
import { systemIdle } from '../src/modules/system/tick.ts';
import { all, makeKey } from './api-kit.ts';
import { publish, step } from './portal-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let dir: string;
let n = 0;
const was = { systemDir: config.systemDir, dataDir: config.dataDir };
const ok = <T = any>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
async function person(caps: Cap[], team?: string): Promise<Client> {
  const [r] = await t.sql<{ id: string }[]>`insert into roles (name) values (${`Правила ${++n}`}) returning id`;
  for (const c of caps) await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, 'cap', ${c}, 'true')`;
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, 'kind', '*', ${t.sql.json({ start: true, watch: 'own', edit: false })})`;
  const c = await t.user({ roles: [], team });
  await t.sql`insert into user_roles (user_id, role_id) values (${c.id}, ${r.id})`;
  return c;
}
const teamOf = async (id: string) => (await t.sql`select team_id from users where id = ${id}`)[0].team_id;
const choose = async (id: string, value: unknown) => ok(await t.admin.put(`/choices/${id}`, { value }));
let [first, second]: string[] = [];

before(async () => {
  dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  for (const x of ['state', 'data']) mkdirSync(resolve(dir, x));
  t = await testApp();
  first = ok(await t.admin.post('/teams', { name: 'Первая проверки', parentId: null })).id;
  second = ok(await t.admin.post('/teams', { name: 'Вторая проверки', parentId: null })).id;
  const now = new Date().toISOString();
  Object.assign(config, { systemDir: resolve(dir, 'state'), dataDir: resolve(dir, 'data') });
  const copy = { id: '20270105-030000-daily', at: now, version: ownVersion().version, kind: 'daily', bytes: 1000, tried: null, away: null };
  writeFileSync(resolve(dir, 'state/state.json'), JSON.stringify({ version: ownVersion().version, since: now, seenAt: now, previous: { version: '0.9.0', backup: copy.id }, job: null }));
  writeFileSync(resolve(dir, 'state/backups.json'), JSON.stringify([copy]));
});
after(async () => {
  await systemIdle();
  Object.assign(config, was);
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

test('кто ведёт сотрудников, сам себя в другую команду не переведёт, пока так не решит администратор', async () => {
  const [hr, other] = [await person(['users', 'processes'], 'Первая проверки'), await person([], 'Первая проверки')];
  const own = await hr.patch(`/users/${hr.id}`, { teamId: second });
  assert.equal(own.status, 403, JSON.stringify(own.body));
  assert.match(own.body.error.message, /администратор/);
  assert.equal((await hr.patch(`/users/${hr.id}`, { teamId: null })).status, 403, 'выйти из команды самому тоже нельзя');
  // Остальное в своей карточке и чужая команда как раньше.
  ok(await hr.patch(`/users/${hr.id}`, { name: 'Новое имя', teamId: first }));
  ok(await hr.patch(`/users/${other.id}`, { teamId: second }));
  // Процесс, который этот же человек запустил на себя, делает не больше его самого.
  const move = await publish(t, { start: { kind: 'button' }, title: 'Перевод', teams: null, form: [], steps: [step('action', { id: 'mv', action: 'user.move', inputs: { userId: { value: hr.id }, teamId: { value: second } } })] } as never);
  ok(await hr.post(`/processes/${move}/start`, { data: {} }));
  await t.settle();
  assert.equal(await teamOf(hr.id), first, 'через процесс');
  assert.equal((await hr.put('/choices/teamSelf', { value: 'self' })).status, 403);
  await choose('teamSelf', 'self');
  ok(await hr.patch(`/users/${hr.id}`, { teamId: second }));
  await choose('teamSelf', 'admin');
  ok(await t.admin.patch(`/users/${t.admin.id}`, { teamId: second }));
});

test('систему из копии восстанавливает администратор, а с другим ответом все, кому доверены настройки', async () => {
  const [tuner, backup] = [await person(['settings', 'agents']), '20270105-030000-daily'];
  const clean = () => t.sql`delete from system_asks`;
  assert.equal(ok(await tuner.get('/system')).mayRestore, false);
  assert.equal(ok(await t.admin.get('/system')).mayRestore, true);
  for (const body of [{ kind: 'restore', backup }, { kind: 'back' }]) {
    const r = await tuner.post('/system/asks', body);
    assert.equal(r.status, 403, `${body.kind}: ${JSON.stringify(r.body)}`);
  }
  // Копию он делает и дальше: она ничего не меняет.
  ok(await tuner.post('/system/asks', { kind: 'backup' }));
  await clean();
  const key = await makeKey(t, tuner, { scopes: all('write', 'system') });
  assert.equal((await key.call('system.restore', { backup })).status, 403, 'и по ключу');
  assert.equal((await t.sql`select 1 from system_asks`).length, 0);
  ok(await t.admin.post('/system/asks', { kind: 'restore', backup }));
  await clean();
  assert.equal((await tuner.put('/choices/restoreWho', { value: 'settings' })).status, 403);
  await choose('restoreWho', 'settings');
  assert.equal(ok(await tuner.get('/system')).mayRestore, true);
  for (const body of [{ kind: 'restore', backup }, { kind: 'back' }]) {
    ok(await tuner.post('/system/asks', body));
    await clean();
  }
});

test('три ответа едут в документе настройки, а человек без прав администратора их так не поменяет', async () => {
  const mine = { importTwins: 'rows', teamSelf: 'self', restoreWho: 'settings' };
  const apply = async (c: Client, choices: object) => {
    const doc = { version: 1, parts: { choices } };
    const plan = ok(await c.post('/config/plan', { doc }));
    return c.post('/config/apply', { doc, stamp: plan.stamp });
  };
  const tuner = await person(['settings']);
  const saved = async () => ok(await t.admin.post('/config/export', { pick: ['choices'] })).parts.choices;
  await apply(tuner, mine).catch(() => null);
  const before = await saved();
  assert.deepEqual([before.importTwins, before.teamSelf], ['count', 'admin']);
  ok(await apply(t.admin, mine));
  const now = await saved();
  assert.deepEqual([now.importTwins, now.teamSelf, now.restoreWho], ['rows', 'self', 'settings']);
});
