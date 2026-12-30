// Помощник коробки для проверок: базу снимает и заливает кодом, потому что программ pg_dump и pg_restore на этой машине может не быть. Остальное настоящее.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { urlFor } from '../../deploy/lib/box-hands.ts';
import { work } from '../../deploy/lib/box-work.ts';
import { packBase, readBase, unpackBase, writeBase } from '../scripts/release/base.ts';
import { connect, migrationFiles } from '../src/db.ts';

const open = (name: string) => connect(urlFor(process.env.DATABASE_URL!, name), 1);
const programs = resolve(process.env.CRM_DATA!, 'system/programs');
process.exit(await work(process.argv.slice(2), {
  modules: false, platform: 'test-x64', keys: [process.env.BOX_KEY!],
  async dump(name, file, snapshot) {
    const sql = open(name);
    try {
      const names = (await sql<{ name: string }[]>`select name from migrations`).map((m) => m.name);
      // Текст миграций берётся у той программы, которая их знает.
      const dir = readdirSync(programs).map((v) => resolve(programs, v, 'server/migrations')).find((d) => names.every((n) => migrationFiles(d).includes(n)))!;
      writeFileSync(file, packBase(await readBase(sql, dir, snapshot)), { mode: 0o600 });
    } finally {
      await sql.end({ timeout: 2 });
    }
  },
  async load(name, file) {
    const sql = open(name);
    await writeBase(sql, unpackBase(readFileSync(file))).finally(() => sql.end({ timeout: 2 }));
  },
}));
