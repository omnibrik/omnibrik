// Руки службы в коробке: вместо systemd и Caddy постоянный процесс (box.ts), вместо администратора базы сам пользователь CRM. Программы PostgreSQL нужны только две: pg_dump и pg_restore.
import { spawn, type SpawnOptions } from 'node:child_process';
import { closeSync, constants, existsSync, openSync } from 'node:fs';
import { lchown, statfs } from 'node:fs/promises';
import { resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { tr } from '@crm/shared/i18n';
import type { BridgeNet } from '@crm/shared/upgrade/bridges';
import { RELEASE_KEYS } from '@crm/shared/upgrade/keys';
import { bad } from '../../server/src/core/errors.ts';
import { connect, createLike, likeOf, type BaseLike, type Sql } from '../../server/src/db.ts';
import { PLATFORM } from '../../server/src/modules/system/release.ts';
import { crmEnv, findTools, nodeOf, programOf, readMark, writeMark, type Box } from './box.ts';
import type { Hands } from './hands.ts';
import { holdInner, runInner, type InnerCall } from './inner.ts';

/** Что помощник просит у постоянного процесса. Это договор между версиями: слова можно добавлять, но не менять. */
export type DoorWord = 'close' | 'stop' | 'start' | 'open' | `bridge-start:${BridgeNet}` | `bridge-stop:${BridgeNet}`;
export type Door = (word: DoorWord) => Promise<void>;

/** Адрес базы для программ PostgreSQL. Пароль идёт через окружение: список процессов видят все. */
export function pgEnv(url: string): NodeJS.ProcessEnv {
  const u = new URL(url);
  const q = u.searchParams;
  const mode = q.get('sslmode') ?? (q.get('ssl') === 'true' ? 'require' : null);
  return {
    PGHOST: q.get('host') ?? u.hostname.replace(/^\[|\]$/g, ''), PGPORT: q.get('port') ?? (u.port || '5432'), PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), ...(mode ? { PGSSLMODE: mode } : {}),
  };
}
const quoted = (x: string) => `"${x.replaceAll('"', '""')}"`;
export const nameIn = (url: string): string => decodeURIComponent(new URL(url).pathname.slice(1));
export function urlFor(url: string, base: string): string {
  const u = new URL(url);
  u.pathname = `/${encodeURIComponent(base)}`;
  return u.href;
}
/** Имена соседних баз. Необычные намеренно: под именем crm_old у хозяина сервера могла бы лежать своя копия. */
export const basesFor = (main: string) => ({ main, old: `${main.slice(0, 48)}_before_move`, trial: `${main.slice(0, 48)}_rehearsal` });

export interface BoxOptions {
  /** Чем снимать и заливать базу. Меняется только в проверках: там программ PostgreSQL может не быть. */
  dump?: Hands['base']['dump'];
  load?: Hands['base']['load'];
  keys?: string[];
  platform?: string;
}

export function boxHands(b: Box, door: Door, o: BoxOptions = {}): { hands: Hands; end: () => Promise<void> } {
  const names = basesFor(nameIn(b.base));
  const paths = { state: resolve(b.home, 'state'), data: b.data, backups: b.backups, temp: resolve(b.home, 'temp') };
  // Переименовать и скопировать базу можно, только когда к ней никто не подключён, поэтому помощник сидит в соседней.
  let own: Sql | null = null;
  const sql = async (): Promise<Sql> => {
    if (own) return own;
    for (const place of ['postgres', 'template1']) {
      const x = connect(urlFor(b.base, place), 1);
      if (await x`select 1`.then(() => true, () => false)) return (own = x);
      await x.end({ timeout: 1 }).catch(() => {});
    }
    return (own = connect(b.base, 1));
  };
  const free = async (base: string) => void (await (await sql())`select pg_terminate_backend(pid) from pg_stat_activity where datname = ${base} and pid <> pg_backend_pid()`);
  let like: BaseLike | null = null;
  /** Образец это рабочая база. Прерванный переход мог оставить её под другим именем. */
  const pattern = async () => (like ??= (await likeOf(await sql(), names.main)) ?? (await likeOf(await sql(), names.old)));

  const call = (version: string, base: string, data?: string): Omit<InnerCall, 'args'> => {
    const program = programOf(b, version);
    return { program, node: nodeOf(program), who: b.user ?? {}, env: { ...crmEnv(b), DATABASE_URL: urlFor(b.base, base), ...(data ? { CRM_DATA: data, ...(b.user ? { HOME: data } : {}) } : {}) } };
  };
  const tool = async (name: 'pg_dump' | 'pg_restore', args: string[], file: { out: number } | { from: number }) => {
    const tools = findTools();
    if (!tools) throw bad('На сервере нет программ pg_dump и pg_restore: без них копию не сделать');
    const child = spawn(resolve(tools.dir, name), args, { ...(b.user ?? {}), cwd: b.home, env: { PATH: process.env.PATH, LANG: 'C.UTF-8', ...pgEnv(b.base) }, stdio: ['from' in file ? file.from : 'ignore', 'out' in file ? file.out : 'ignore', 'pipe'], windowsHide: true } as SpawnOptions);
    const [err, code] = await Promise.all([text(child.stderr!), new Promise<number | null>((done, fail) => child.on('error', fail).on('close', done))]);
    if (code !== 0) throw new Error(`${name}: ${err.trim().split('\n').slice(-8).join('\n') || code}`);
  };

  const hands: Hands = {
    // Прерванный переход отменяет следующий запуск, поэтому починить это и значит запустить заново.
    site: names.main, mend: existsSync('/.dockerenv') ? 'docker compose restart crm' : 'npm start', names, paths, keys: o.keys ?? RELEASE_KEYS, platform: o.platform ?? PLATFORM,
    program: (v) => programOf(b, v),
    async current() {
      const m = await readMark(b);
      if (!m) throw bad(tr('В папке {path} нет записи о том, какая версия работает. Перезапустите CRM', { path: b.home }));
      return m.current;
    },
    async use(version) {
      const m = await readMark(b);
      if (m) await writeMark(b, { ...m, current: version });
    },
    run: (version, base, args, r = {}) => runInner({ ...call(version, base, r.data), args, input: r.input }),
    hold: (version, base) => holdInner(call(version, base)),
    base: {
      exists: async (x) => (await (await sql())`select 1 from pg_database where datname = ${x}`).length > 0,
      size: async (x) => Number((await (await sql())<{ n: number }[]>`select pg_database_size(${x}) as n`)[0].n),
      create: async (x) => createLike(await sql(), x, await pattern()),
      async copy(from, to) {
        await free(from);
        await (await sql()).unsafe(`create database ${quoted(to)} template ${quoted(from)} strategy file_copy`);
      },
      async rename(from, to) {
        await pattern();
        await free(from);
        await (await sql()).unsafe(`alter database ${quoted(from)} rename to ${quoted(to)}`);
      },
      drop: async (x) => void (await (await sql()).unsafe(`drop database if exists ${quoted(x)} with (force)`)),
      dump: o.dump ?? (async (x, file, snapshot) => {
        const out = openSync(file, 'wx', 0o600);
        try {
          await tool('pg_dump', ['--format=custom', '--compress=zstd:3', '--no-owner', '--no-privileges', '--no-comments', ...(snapshot ? [`--snapshot=${snapshot}`] : []), '-d', x], { out });
        } finally {
          closeSync(out);
        }
      }),
      load: o.load ?? (async (x, file) => {
        const from = openSync(file, constants.O_RDONLY);
        try {
          await tool('pg_restore', ['--exit-on-error', '--no-owner', '--no-privileges', '--no-comments', '-d', x], { from });
        } finally {
          closeSync(from);
        }
      }),
    },
    stop: () => door('stop'),
    start: () => door('start'),
    close: () => door('close'),
    open: () => door('open'),
    async free() {
      const all = await Promise.all([b.home, b.backups].map((x) => statfs(x)));
      return Math.min(...all.map((s) => s.bavail * s.bsize));
    },
    give: async (path) => void (b.user && (await lchown(path, b.user.uid, b.user.gid))),
    away: null,
    // Метка своя на каждый запуск: у контейнера номера процессов повторяются, а метка ядра та же.
    boot: async () => process.env.CRM_BOX_BOOT ?? '',
    alive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    },
    log: (x) => console.log(x),
  };
  return { hands, end: async () => void (await own?.end({ timeout: 2 }).catch(() => {})) };
}
