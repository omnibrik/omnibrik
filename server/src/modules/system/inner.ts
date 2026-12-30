// То, что служба обновления просит у программы: node server/src/modules/system/inner.ts <команда>. Работает от пользователя CRM, а не от root.
// Это договор между версиями: прежняя служба зовёт новую программу. Команды и их ответы можно дополнять, но не менять.
//   rules                 что компания выбрала для копий и обновлений
//   measure [--hold]      замер системы. --hold: вместе со снимком базы, который живёт, пока открыт ввод
//   migrate               перевести базу
//   check                 сверить с прежним замером (JSON на вводе) и открыть экраны
//   restored              база только что из копии: прежние входы закрыть, запись о пробной копии убрать
//   reset [логин] [--unblock]   вернуть доступ администратору
// Ответ: последняя строка вывода, «@crm » и JSON. Ошибка: { error }.
import { text } from 'node:stream/consumers';
import { trIn } from '@crm/shared/i18n';
import { buildApp } from '../../app.ts';
import { AppError } from '../../core/errors.ts';
import { connect, migrate, type Sql } from '../../db.ts';
import { needKnown } from './known.ts';
import { compare, measure, tryScreens, type Measure } from './measure.ts';
import { resetAdmin } from './reset.ts';
import { systemRules } from './rules.ts';
import { ownVersion } from './version.ts';

const say = (x: unknown) => new Promise<void>((done) => process.stdout.write(`@crm ${JSON.stringify(x)}\n`, () => done()));

export interface Given {
  /** То, что подали на ввод. */
  input: () => Promise<string>;
  say: (x: unknown) => Promise<void>;
  /** Папка миграций. Нет: своя. */
  dir?: string;
}
export const COMMANDS: Record<string, (sql: Sql, args: string[], o: Given) => Promise<unknown>> = {
  rules: (sql) => systemRules(sql),
  async measure(sql, args, o) {
    if (!args.includes('--hold')) return { version: ownVersion().version, measure: await measure(sql) };
    await sql.begin('isolation level repeatable read read only', async (tx) => {
      const [{ id }] = await tx<{ id: string }[]>`select pg_export_snapshot() as id`;
      await o.say({ version: ownVersion().version, snapshot: id, measure: await measure(tx) });
      await o.input();
    });
    return null;
  },
  async migrate(sql, _args, o) {
    await needKnown(sql, o.dir);
    return { done: await migrate(sql, o.dir) };
  },
  async check(sql, _args, o) {
    const before = JSON.parse((await o.input()) || '{}') as Partial<Measure>;
    await needKnown(sql, o.dir);
    const lines = compare(before, await measure(sql));
    const app = await buildApp(sql);
    try {
      await app.ready();
      lines.push(...(await tryScreens(app, sql)));
    } finally {
      await app.close();
    }
    return { ok: lines.every((x) => x.ok), lines };
  },
  async restored(sql) {
    // Уволенный после копии снова числится работающим, поэтому входят все заново. База пробной копии от другого дня.
    await sql`delete from sessions`;
    await sql`delete from sandbox_copy`;
    return { ok: true };
  },
  reset: (sql, args) => resetAdmin(sql, { login: args.find((a) => !a.startsWith('--')), unblock: args.includes('--unblock') }),
};

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  const run = Object.hasOwn(COMMANDS, command ?? '') ? COMMANDS[command] : null;
  if (!run) {
    console.error(trIn('ru', 'Неизвестная команда'));
    process.exit(2);
  }
  const sql = connect(undefined, 4);
  let code = 0;
  try {
    const out = await run(sql, args, { input: () => text(process.stdin), say });
    if (out !== null) await say(out);
  } catch (e) {
    code = 1;
    if (!(e instanceof AppError)) console.error(e);
    await say({ error: e instanceof AppError ? e.phrase : { text: String((e as Error)?.message ?? e).slice(0, 500) } });
  }
  await sql.end({ timeout: 2 }).catch(() => {});
  process.exit(code);
}
