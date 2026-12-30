// Снимок выпуска: компания со всеми возможностями версии и заявками на каждом шаге. По нему каждый следующий выпуск проверяет, что ничего не сломал.
//   node server/scripts/release/snapshot.ts 1.1.0 [папка]
// Пока версия не вышла, снимок черновой и его можно переснять. Команда выпуска делает последний (--final), и больше он не меняется: в нём то, что было у людей на самом деле.
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const FIXTURES = resolve(import.meta.dirname, '../../test/fixtures');
/** Настройки сервера читаются при первом подключении его файлов, поэтому сначала они, а потом всё остальное. */
export async function snapshot(version: string, to = resolve(FIXTURES, version), final = false): Promise<{ stood: string[]; open: number }> {
  const old = resolve(to, 'story.json');
  if (existsSync(old) && !(JSON.parse(readFileSync(old, 'utf8')) as { draft: boolean }).draft) throw new Error(`Снимок ${version} уже есть. Менять его нельзя: он показывает, что было у людей на этой версии`);
  const data = mkdtempSync(join(tmpdir(), 'crm-snapshot-'));
  Object.assign(process.env, { CRM_SANDBOX: '1', CRM_DATA: data, CRM_DB_POOL: '6' });
  const [{ config, databaseUrl, root }, { connect, migrate }, { seed }, { buildApp }, { grow, stand }, { packBase, readBase }] = await Promise.all([
    import('../../src/config.ts'), import('../../src/db.ts'), import('../../src/seed/index.ts'), import('../../src/app.ts'), import('./story.ts'), import('./base.ts'),
  ]);
  if (!config.sandbox || config.dataDir !== data) throw new Error('Снимок делают отдельной командой: здесь сервер уже запущен с другими настройками');
  const name = `crm_snapshot_${randomBytes(5).toString('hex')}`;
  const rootSql = connect(databaseUrl('postgres'), 1);
  await rootSql.unsafe(`create database ${name}`);
  const sql = connect(databaseUrl(name), 8);
  try {
    await migrate(sql);
    await seed(sql, { password: 'снимок-выпуска' });
    const app = await buildApp(sql);
    await app.ready();
    const story = await grow(stand(app, sql), version).finally(() => app.close());
    const base = await readBase(sql, resolve(root, 'server/migrations'));
    mkdirSync(to, { recursive: true });
    writeFileSync(resolve(to, 'base.json.gz'), packBase(base));
    // Ключ учебный: им зашифрованы только выдуманные значения снимка.
    copyFileSync(resolve(data, 'secret.key'), resolve(to, 'secret.key'));
    writeFileSync(old, `${JSON.stringify({ ...story, draft: !final }, null, 1)}\n`);
    return { stood: story.stood, open: Object.keys(story.open).length };
  } finally {
    await sql.end({ timeout: 2 });
    await rootSql.unsafe(`drop database if exists ${name} with (force)`);
    await rootSql.end();
    rmSync(data, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const [version, to] = args.filter((a) => a !== '--final');
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
    console.error('Какую версию снимаем? node server/scripts/release/snapshot.ts 1.1.0');
    process.exit(1);
  }
  const r = await snapshot(version, to && resolve(to), args.includes('--final'));
  console.log(`Снимок ${version} готов: заявок на полпути ${r.open}. Стоят: ${r.stood.join(', ')}`);
  process.exit(0);
}
