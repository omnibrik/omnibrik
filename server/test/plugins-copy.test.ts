// Модуль в пробной копии: тот же файл и настройки, вместо секретов заглушки, наружу ничего не уходит, рабочая система не меняется.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { config, databaseUrl, root } from '../src/config.ts';
import { closeSandbox } from '../src/modules/engine/code/sandbox.ts';
import { create } from '../src/modules/plugins/cli.ts';
import { file, ok, put, right } from './plugins-kit.ts';
import { copyApp, type CopyApp } from './sandbox-kit.ts';

let t: CopyApp;
before(async () => {
  t = await copyApp({ empty: true });
});
after(async () => {
  await t.close();
  await closeSandbox();
});

test('процесс с шагом модуля работает в копии, настройки указывают на её базы и поля, секрет не переносится', async () => {
  const clients = (await ok(t.admin.post('/bases', { name: 'Клиенты' }))).id;
  const [title] = await t.sql<{ id: string }[]>`select id from fields where base_id = ${clients} order by position limit 1`;
  await put(t, file({
    id: 'test.copy', hosts: [{ host: 'service.example.com', why: 'Для проверки' }], rights: [right('bases', 'write', 'own'), right('bases', 'write', 'chosen')],
    settings: [{ id: 'base', name: 'База', kind: 'base' }, { id: 'title', name: 'Поле', kind: 'field', of: 'base' }, { id: 'key', name: 'Ключ', kind: 'secret' }, { id: 'note', name: 'Пометка', kind: 'text' }],
    code: `export async function double({ n }) {
      const r = await crm.fetch('https://service.example.com/x', { headers: { key: crm.secrets.use('key') } });
      await crm.call('rows.create', { base: crm.settings.base, items: [{ fields: { [crm.settings.title]: crm.settings.note + ' ' + r.status } }] });
      return { twice: n * 2 };
    }`,
    steps: [{ id: 'double', name: 'Удвоить', inputs: [{ id: 'n', name: 'Число', type: 'number', required: true }], outputs: [{ id: 'twice', name: 'Вдвое', type: 'number', required: true }], run: { fn: 'double' } }],
    config: {
      bases: { notes: { name: 'Заметки', title: 'text', fields: { text: { name: 'Текст', type: 'text', required: true } } } }, kinds: { k: { name: 'Проверка' } },
      processes: { p: { name: 'Удвоение', kind: 'kinds.k', published: true, def: { start: { kind: 'button' }, form: [{ id: 'n', name: 'Число', type: 'number', required: true }], title: 'Удвоение', teams: null, steps: [
        { id: 'd', kind: 'action', action: 'test.copy:double', title: 'удваивает', inputs: { n: { ref: 'data.n' } } }, { id: 'r', kind: 'record', op: 'create', baseId: 'bases.notes', target: 'source', filter: { match: 'all', items: [] }, set: [{ fieldId: 'text', value: { ref: 'step.d.twice' } }] },
      ] } } },
    },
  }));
  await ok(t.admin.put('/modules/test.copy/settings', { values: { base: clients, title: title.id, note: 'Из копии' }, secrets: { key: 'настоящий-ключ-5521' } }));

  const a = t.tab(t.admin.cookie);
  const s = await t.make(a);
  assert.deepEqual([s.status, s.error, s.notes], ['ready', null, []]);
  const copy = t.inside();
  const [p] = await copy<{ id: string; settings: Record<string, string>; user: string }[]>`select p.id, p.settings, u.name as user from plugins p join users u on u.id = p.user_id where p.code = 'test.copy'`;
  const [there] = await copy<{ id: string }[]>`select id from fields where base_id = ${clients} order by position limit 1`;
  assert.deepEqual(p.settings, { note: 'Из копии', base: clients, title: there.id });
  assert.equal(p.user, 'Модуль «Проба»');
  // Замена секрета зашифрована другим ключом, поэтому сравниваем не с текстом, а с тем, что лежит в рабочей системе.
  const secret = (db: typeof copy) => db<{ value: Buffer }[]>`select s.value from plugin_secrets s join plugins p on p.id = s.plugin_id where p.code = 'test.copy'`;
  assert.notDeepEqual((await secret(copy))[0].value, (await secret(t.sql))[0].value);

  await a.enter();
  assert.deepEqual((await ok(a.get('/modules'))).items.map((x: any) => [x.id, x.state, x.unset]), [['test.copy', 'on', false]]);
  const [process] = await copy<{ id: string }[]>`select id from processes where name = 'Удвоение' and published is not null`;
  const { requestId } = await ok(a.post(`/processes/${process.id}/start`, { data: { n: 21 } }));
  let request = { status: 'active', error: null as string | null };
  for (let i = 0; i < 100 && request.status === 'active' && !request.error; i++) {
    await sleep(200);
    [request] = await copy`select status, error from requests where id = ${requestId}` as unknown as [typeof request];
  }
  assert.deepEqual({ ...request }, { status: 'done', error: null });
  const texts = async (db: typeof copy) => (await db<{ data: Record<string, unknown> }[]>`select data from rows order by created_at`).flatMap((r) => Object.values(r.data));
  assert.deepEqual((await texts(copy)).sort(), ['42', 'Из копии 200']);
  assert.deepEqual(await texts(t.sql), [], 'в рабочей системе не появилось ничего');
  assert.ok((await ok(a.get('/copy/sent'))).items.some((x: any) => x.title === 'Проба' || /service\.example\.com/.test(JSON.stringify(x))), 'запрос модуля виден среди того, что ушло бы наружу');
});

test('npm run module dev ставит модуль в пробную копию и ставит заново после каждого сохранения', async (x) => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-dev-'));
  await create(dir, 'my.dev');
  const [{ name }] = await t.sql<{ name: string }[]>`select current_database() as name`;
  const child = spawn(process.execPath, [resolve(root, 'server/src/modules/plugins/cli.ts'), 'dev', dir], { env: { ...process.env, CRM_LANG: 'ru', DATABASE_URL: databaseUrl(name), CRM_DATA: config.dataDir }, stdio: ['ignore', 'pipe', 'pipe'] });
  x.after(async () => {
    child.kill();
    await new Promise((r) => (child.exitCode === null && child.signalCode === null ? child.once('close', r) : r(null)));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (text: string) => (out += text));
  const placed = async (times: number) => {
    for (let i = 0; i < 300 && out.split('Поставлен,').length <= times && !out.includes('Не поставлен'); i++) await sleep(200);
    assert.equal(out.split('Поставлен,').length - 1, times, out);
  };
  await placed(1);
  assert.match(out, /^Модуль ставится в пробную копию/);
  const about = join(dir, 'module.json');
  writeFileSync(about, readFileSync(about, 'utf8').replace(/"version": "[^"]+"/, '"version": "1.2.3"'));
  await placed(2);
  const version = async (db: ReturnType<typeof t.inside>) => (await db<{ version: string }[]>`select version from plugins where code = 'my.dev'`).map((p) => p.version);
  assert.deepEqual([await version(t.inside()), await version(t.sql)], [['1.2.3'], []]);
});
