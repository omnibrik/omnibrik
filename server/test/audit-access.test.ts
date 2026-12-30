// Доступ кончается вместе с правом: ключ, шаблон настройки, поток обновлений. Назначение руководителя и просьба агента ждут свежего входа.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { Cap } from '@crm/shared/rights';
import { openBus } from '../src/core/bus.ts';
import { checkTabs } from '../src/core/events.ts';
import { agent } from './agent-kit.ts';
import { all, makeKey } from './api-kit.ts';
import { publish, step } from './portal-kit.ts';
import { testApp, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let closeBus: () => Promise<void>;
let home: string;
let n = 0;
const ok = <T = any>(r: { status: number; body: T }): T => {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
async function person(caps: Cap[], grants: [string, string, object][] = []): Promise<Client & { roleId: string }> {
  const [r] = await t.sql<{ id: string }[]>`insert into roles (name) values (${`Доступ ${++n}`}) returning id`;
  for (const c of caps) await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, 'cap', ${c}, 'true')`;
  for (const [object, id, rights] of grants) await t.sql`insert into grants (role_id, object, object_id, rights) values (${r.id}, ${object}, ${id}, ${t.sql.json(rights as never)})`;
  const c = await t.user({ roles: [] });
  await t.sql`insert into user_roles (user_id, role_id) values (${c.id}, ${r.id})`;
  return Object.assign(c, { roleId: r.id });
}
before(async () => {
  t = await testApp();
  closeBus = await openBus(t.sql);
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  home = `http://127.0.0.1:${(t.app.server.address() as AddressInfo).port}`;
});
after(async () => {
  for (const s of streams) s.abort();
  await closeBus();
  await t.close();
});

test('сохранённый шаблон показывает только разделы и процессы, которые человеку открыты', async () => {
  await publish(t, { start: { kind: 'button' }, title: 'Тайный процесс', teams: null, form: [], steps: [step('notify', { id: 'n1', who: { kind: 'starter' }, text: 'слово-внутри-шага' })] } as never);
  const [secret] = await t.sql<{ name: string }[]>`select name from processes order by created_at desc limit 1`;
  const { id } = ok(await t.admin.post('/config/templates', { name: 'Всё наше', pick: ['roles', 'processes', 'choices'] }));
  const tuner = await person(['settings', 'processes', 'agents']);
  const seen = JSON.stringify([ok(await tuner.get(`/config/templates/${id}`)), ok(await tuner.get('/config/templates'))]);
  assert.ok(!seen.includes('слово-внутри-шага') && !seen.includes(secret.name), 'чужой процесс');
  const doc = ok(await tuner.get(`/config/templates/${id}`));
  assert.ok(!('roles' in doc.parts) && 'choices' in doc.parts, Object.keys(doc.parts).join());
  const info = (who: Client) => who.get('/config/templates').then((r) => ok(r).find((x: any) => x.id === id));
  assert.deepEqual([(await info(tuner)).partial, (await info(t.admin)).partial], [true, false]);
  assert.ok(!(await info(tuner)).contents.some((c: any) => c.part === 'roles'));
  assert.ok(JSON.stringify(ok(await t.admin.get(`/config/templates/${id}`))).includes('слово-внутри-шага'), 'администратор видит всё');
  // Применить закрытое шаблон не даст, а сравнение не расскажет, что внутри.
  const plan = ok(await tuner.post('/config/plan', { templateId: id }));
  assert.ok(plan.problems.some((p: any) => p.path === 'roles'));
  const [key] = Object.entries<any>(ok(await t.admin.get(`/config/templates/${id}`)).parts.processes).find(([, p]) => p.name === secret.name)!;
  const own = ok(await tuner.post('/config/plan', { doc: { version: 1, parts: { processes: { [key]: { name: 'Подмена' } } } } }));
  assert.ok(own.problems.length && !JSON.stringify(own).includes(secret.name), JSON.stringify(own).slice(0, 600));
  const bot = await agent(t, tuner, { scopes: { config: { '*': 'read' }, system: { '*': 'read' } } });
  const list = await bot.call('read', { operation: 'templates.list', input: {} });
  assert.ok(!list.text.includes('undefined') && !list.text.includes(secret.name), list.text.slice(0, 500));
});

test('ключ API останавливается, когда у владельца забрали право создавать ключи', async () => {
  const [u, keeper] = [await person(['agents']), await person(['agents'])];
  const key = await makeKey(t, u, { scopes: all('read', 'bases') });
  assert.equal((await key.call('me.get')).status, 200);
  await t.sql`delete from grants where role_id = ${u.roleId} and object_id = 'agents'`;
  const r = await key.call('me.get');
  assert.equal(r.status, 401, JSON.stringify(r.body));
  assert.match(r.body.error.message, /права/);
  assert.equal(ok(await t.admin.get('/keys')).keys.find((k: any) => k.id === key.id).state, 'stopped');
  assert.equal((await (await makeKey(t, keeper, { scopes: all('read', 'bases') })).call('me.get')).status, 200, 'остальных это не касается');
  await t.sql`insert into grants (role_id, object, object_id, rights) values (${u.roleId}, 'cap', 'agents', 'true')`;
  assert.equal((await key.call('me.get')).status, 200, 'право вернули, и ключ снова работает');
});

test('отказами не нагрузить сервер: снимок настройки за чужой счёт быстро кончается', async () => {
  const junior = await t.user({ roles: ['junior'] });
  const role = await t.id('roles', 'junior');
  const codes: number[] = [];
  for (let i = 0; i < 40; i++) codes.push((await junior.patch(`/roles/${role}`, { name: 'Моя' })).status);
  assert.equal(codes[0], 403);
  const stop = codes.indexOf(429);
  assert.ok(stop >= 10 && stop <= 30, `остановили на ${stop}`);
  // Своё он делает и дальше, а у других ничего не изменилось.
  ok(await junior.get('/me'));
  ok(await t.admin.patch(`/roles/${role}`, { about: 'Новый человек' }));
});

const streams: AbortController[] = [];
/** Открывает поток и ждёт, пока сервер его закроет. */
async function stream(cookie: string) {
  const stop = new AbortController();
  streams.push(stop);
  const r = await fetch(`${home}/api/stream`, { headers: { cookie }, signal: stop.signal });
  assert.equal(r.status, 200);
  let text = '';
  let over = false;
  const done = (async () => {
    const d = new TextDecoder();
    for await (const part of r.body!) text += d.decode(part);
    over = true;
  })().catch(() => {});
  return {
    text: () => text, open: () => !over, stop: () => stop.abort(),
    ended: async () => {
      await Promise.race([done, wait(3000)]);
      return over;
    },
  };
}
const again = async (id: string): Promise<string> => {
  const [{ login }] = await t.sql`select login from users where id = ${id}`;
  const r = await t.app.inject({ method: 'POST', url: '/api/login', payload: { login, password: 'проверка-2026' } });
  return String(r.headers['set-cookie']).split(';')[0];
};
test('поток обновлений закрывается с выходом, увольнением и закрытым входом', async () => {
  for (const [name, leave] of [
    ['увольнение', (c: Client) => t.admin.post(`/users/${c.id}/dismiss`)],
    ['закрытый вход', (c: Client) => t.admin.post(`/users/${c.id}/block`)],
    ['сброс пароля', (c: Client) => t.admin.post(`/users/${c.id}/password`)],
    ['выход', (c: Client) => c.post('/logout')],
  ] as const) {
    const [c, other] = [await t.user({ roles: ['junior'] }), await t.user({ roles: ['junior'] })];
    const [mine, theirs] = [await stream(c.cookie), await stream(other.cookie)];
    ok(await leave(c));
    assert.ok(await mine.ended(), `${name}: поток остался открытым`);
    // Последнее слово: экран перечитает данные и сам покажет вход.
    assert.match(mine.text(), /data: \{"topic":"notifications"\}/, name);
    assert.ok(theirs.open(), `${name}: чужая вкладка`);
    theirs.stop();
  }
  // Выход на другом устройстве эту вкладку не трогает.
  const c = await t.user({ roles: ['junior'] });
  const second = await again(c.id);
  const [here, there] = [await stream(c.cookie), await stream(second)];
  ok(await c.post('/signin/devices/others'));
  assert.ok(await there.ended(), 'другое устройство');
  assert.ok(here.open(), 'своя вкладка');
  // Сеанс закрыли мимо обычных путей или он истёк: это заметит ежеминутная проверка.
  await t.sql`update sessions set expires_at = now() - interval '1 second' where user_id = ${c.id}`;
  await checkTabs();
  assert.ok(await here.ended(), 'истёкший сеанс');
});

test('руководителя назначают и просьбу агента выполняют со свежим входом', async () => {
  const [lead, team] = [await t.user({ roles: ['lead'] }), ok(await t.admin.post('/teams', { name: 'Команда входа', parentId: null })).id];
  const bot = await agent(t, t.admin, { scopes: { bases: { '*': 'remove' }, people: { '*': 'remove' } } });
  const victim = await t.user({ roles: ['junior'], name: 'Пётр Уходящий' });
  await bot.ok('write', { operation: 'people.access', input: { person: 'Пётр Уходящий', action: 'dismiss', skip_process: true }, ask_human: true });
  const [waiting] = await t.sql`select id from agent_asks where state = 'waiting' order by created_at desc limit 1`;
  await t.sql`update sessions set proved_at = now() - interval '1 hour'`;
  const code = async (r: Promise<{ status: number; body: any }>) => (await r).body?.error?.code ?? 'ok';
  assert.equal(await code(t.admin.patch(`/teams/${team}`, { leadId: lead.id })), 'prove');
  assert.equal(await code(t.admin.post(`/agents/asks/${waiting.id}/accept`, {})), 'prove');
  assert.equal((await t.sql`select status from users where id = ${victim.id}`)[0].status, 'active');
  // Название команды важным не считается, отклонить просьбу можно всегда.
  assert.equal(await code(t.admin.patch(`/teams/${team}`, { name: 'Команда входа и выхода', leadId: null })), 'ok');
  await t.sql`update sessions set proved_at = now()`;
  ok(await t.admin.patch(`/teams/${team}`, { leadId: lead.id }));
  ok(await t.admin.post(`/agents/asks/${waiting.id}/accept`, {}));
  assert.equal((await t.sql`select status from users where id = ${victim.id}`)[0].status, 'dismissed');
});
