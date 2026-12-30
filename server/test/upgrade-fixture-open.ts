// Открывает один снимок нынешней версией и доводит начатые заявки до конца. Зовёт его upgrade-fixture.test.ts, отдельным процессом на каждый снимок:
// ключ шифрования система читает один раз за запуск, а у каждого снимка он свой.
//   node server/test/upgrade-fixture-open.ts 1.0.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Story } from '../scripts/release/story.ts';

const version = process.argv[2];
// Наружу из снимка не уходит ничего: сервер работает как пробная копия. Настройки читаются при первом подключении его файлов.
const data = mkdtempSync(join(tmpdir(), 'crm-fixture-'));
Object.assign(process.env, { CRM_SANDBOX: '1', CRM_DATA: data });
const { databaseUrl, root } = await import('../src/config.ts');
const { connect, migrate, migrationFiles } = await import('../src/db.ts');
const { buildApp } = await import('../src/app.ts');
const { openSecret } = await import('../src/core/security.ts');
const { compare, measure } = await import('../src/modules/system/measure.ts');
const { finishAll, stand } = await import('../scripts/release/story.ts');
const { unpackBase, writeBase } = await import('../scripts/release/base.ts');
process.on('exit', () => rmSync(data, { recursive: true, force: true }));

const FIXTURES = resolve(import.meta.dirname, 'fixtures');
const open = (dir: string) => ({ base: unpackBase(readFileSync(resolve(dir, 'base.json.gz'))), story: JSON.parse(readFileSync(resolve(dir, 'story.json'), 'utf8')) as Story });
const texts = new Map(migrationFiles().map((name) => [name, readFileSync(resolve(root, 'server/migrations', name), 'utf8')]));
const md5 = (x: string) => createHash('md5').update(x).digest('hex');

let dir = resolve(FIXTURES, version);
let { base, story } = open(dir);
const edited = base.migrations.filter((m) => texts.get(m.name) !== m.sql).map((m) => m.name);
if (edited.length && story.draft) {
  // Версия ещё не вышла, и её миграции правят. Снимок снимается заново, отдельным процессом: прежний уже ничего не значит.
  dir = resolve(data, version);
  execFileSync(process.execPath, [resolve(root, 'server/scripts/release/snapshot.ts'), version, dir], { env: { ...process.env, NODE_TEST_CONTEXT: undefined, CRM_DATA: undefined }, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
  ({ base, story } = open(dir));
} else assert.deepEqual(edited, [], `Миграции версии ${version} уже стоят у людей. Менять и удалять их нельзя, нужна новая`);

copyFileSync(resolve(dir, 'secret.key'), resolve(data, 'secret.key'));
const name = `crm_test_${randomBytes(5).toString('hex')}`;
const rootSql = connect(databaseUrl('postgres'), 1);
await rootSql.unsafe(`create database ${name}`);
const sql = connect(databaseUrl(name), 8);
try {
  // Сроки в снимке считались от мига, когда его сняли. Сдвиг на целые сутки половину дня ставил бы готовую работу на завтра, и сервер ждал бы её без конца.
  await writeBase(sql, base, Date.now() - Date.parse(base.at));
  const defs = async () => (await sql<{ k: string; d: string }[]>`select process_id || ':' || version as k, def::text as d from process_versions order by 1`).map((v) => [v.k, md5(v.d)]);
  const [published, drafts] = [await defs(), (await sql`select user_id, data, comment from drafts order by user_id, data::text`).map((x) => ({ ...x }))];
  await migrate(sql);
  const app = await buildApp(sql);
  await app.ready();
  try {
    assert.deepEqual(compare(story.measure, await measure(sql)).filter((x) => !x.ok).map((x) => x.text.text), []);
    assert.deepEqual(await defs(), published, 'опубликованные версии процессов не переписываются');
    assert.deepEqual((await sql`select user_id, data, comment from drafts order by user_id, data::text`).map((x) => ({ ...x })), drafts, 'черновики на месте');
    const [sealed] = await sql<{ value: Uint8Array }[]>`select value from sealed_values limit 1`;
    assert.match(openSecret(sealed.value), /demo-\d+/, 'скрытые значения открываются прежним ключом');
    const ends = await finishAll(stand(app, sql), story);
    for (const [no, kind] of Object.entries(story.open)) assert.deepEqual(ends[no], story.ends[kind], `Заявка № ${no}, «${kind}», закончилась не так, как на версии ${version}`);
  } finally {
    await app.close();
  }
} finally {
  await sql.end({ timeout: 2 });
  await rootSql.unsafe(`drop database if exists ${name} with (force)`);
  await rootSql.end();
}
