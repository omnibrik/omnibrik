// Копия системы для обхода: своя база, папка и порт, наружу из неё не выходит ничего. Обход нажимает и «Удалить», поэтому наполненная база
// хранится рядом, в схеме snap, и изменившиеся таблицы возвращаются из неё за секунду, без перезапуска сервера.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type { Lang } from '@crm/shared/i18n';
import { databaseUrl } from '../../src/config.ts';
import { newToken, tokenHash } from '../../src/core/security.ts';
import { connect, type Sql } from '../../src/db.ts';
import { Person, program, root } from '../guide/stand.ts';

const NO_NET = pathToFileURL(resolve(import.meta.dirname, 'no-net.mjs')).href;
/** Описания процессов, калькуляторов и модулей сервер держит в памяти по номеру версии: после отката под тем же номером будет другое. */
const REMEMBERED = /^(process_versions|calculator_versions|modules|module_)/;

export class Farm {
  readonly lang: Lang;
  readonly port: number;
  readonly url: string;
  readonly dir: string;
  private base: string;
  private admin: Sql;
  private child: ChildProcess | null = null;
  private own: Sql | null = null;
  private marks = new Map<string, string>();
  private columns = new Map<string, string>();
  constructor(lang: Lang, port: number) {
    this.lang = lang;
    this.port = port;
    this.url = `http://monkey.localhost:${port}`;
    this.base = `crm_monkey_${port}`;
    this.dir = resolve(root, `.verify/monkey-${port}`);
    this.admin = connect(databaseUrl('postgres'), 1);
  }
  get sql(): Sql {
    return (this.own ??= connect(databaseUrl(this.base), 1));
  }
  private at = (name: string) => resolve(this.dir, name);
  log = (): string => readFileSync(this.at('server.log'), 'utf8');
  person = (login: string): Person => new Person(`http://127.0.0.1:${this.port}`, login);

  async start(): Promise<void> {
    mkdirSync(this.at('data'), { recursive: true });
    const out = openSync(this.at('server.log'), 'a');
    // ipc: сервер останавливается сам, как только исчезнет тот, кто его запустил. Оборванный обход ничего после себя не оставит.
    const child = spawn(process.execPath, ['--import', NO_NET, 'server/src/main.ts'], {
      cwd: program, windowsHide: true, stdio: ['ignore', out, out, 'ipc'],
      env: { ...process.env, DATABASE_URL: databaseUrl(this.base), CRM_DATA: this.at('data'), CRM_PORT: String(this.port), CRM_URL: this.url, CRM_LANG: this.lang, CRM_SEED: 'full', CRM_PROCESSES: '1', CRM_DB_POOL: '5', CRM_TRUST_PROXY: '1' },
    });
    closeSync(out);
    this.child = child;
    for (let i = 0; ; i++) {
      if (await fetch(`http://127.0.0.1:${this.port}/api/health`).then((r) => r.ok, () => false)) break;
      if (child.exitCode !== null || i > 1200) throw new Error(`Копия для обхода не запустилась:\n${this.log().slice(-2000)}`);
      await sleep(50);
    }
    // О новых версиях только что спрашивали: сети у копии нет, и сервер каждый раз писал бы в журнал, что GitHub не ответил.
    await this.sql`insert into settings (key, value) values ('system_known', ${this.sql.json({ checkedAt: new Date().toISOString(), error: null, feed: null })}) on conflict (key) do update set value = excluded.value`;
  }
  /** Чем занята база в эту секунду: по этому видно, почему сервер не отвечает. */
  async state(): Promise<string> {
    const rows = await this.sql<{ x: string }[]>`select concat_ws(' ', state, extract(epoch from now() - state_change)::int || ' с', wait_event_type, wait_event, left(regexp_replace(query, '\s+', ' ', 'g'), 160)) as x from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`;
    return rows.map((r) => r.x).join('\n      ');
  }
  async halt(): Promise<void> {
    const c = this.child;
    this.child = null;
    if (!c) return;
    c.kill('SIGKILL');
    for (let i = 0; i < 200 && c.exitCode === null && c.signalCode === null; i++) await sleep(20);
  }
  /** Вход без пароля: сеанс пишется прямо в базу. Возвращает значение куки. */
  async enter(login: string): Promise<string> {
    const token = newToken();
    const [u] = await this.sql<{ id: string }[]>`select id from users where login = ${login}`;
    if (!u) throw new Error(`Нет сотрудника «${login}»`);
    await this.sql`insert into sessions (id, token_hash, user_id, second_at, expires_at, ip, agent) values (${randomUUID()}, ${tokenHash(token)}, ${u.id}, now(), now() + interval '1 day', '127.0.0.1', 'monkey')`;
    return token;
  }

  /** Клиент в личном кабинете: у него свой вход, с сотрудниками не пересекается. */
  async enterClient(): Promise<string> {
    const token = newToken();
    const [c] = await this.sql<{ row_id: string }[]>`select row_id from portal_clients where closed_at is null order by created_at limit 1`;
    if (!c) throw new Error('В кабинет никого не пригласили');
    await this.sql`insert into portal_sessions (token_hash, row_id, expires_at, ip, agent) values (${tokenHash(token)}, ${c.row_id}, now() + interval '1 day', '127.0.0.1', 'monkey')`;
    return token;
  }

  /** Число строк и номера последних изменений: по ним видно, трогали ли таблицу. */
  private async look(): Promise<Map<string, string>> {
    const list = [...this.columns.keys()];
    const rows = await this.sql.unsafe<{ t: string; mark: string }[]>(list.map((t) => `select '${t}' as t, count(*) || ':' || coalesce(sum(xmin::text::bigint), 0) as mark from public."${t}"`).join(' union all '));
    return new Map(rows.map((r) => [r.t, r.mark]));
  }
  /** Запоминает всё, что сейчас в базе и в папке. */
  async keep(): Promise<void> {
    const { sql } = this;
    const list = await sql<{ t: string; columns: string }[]>`
      select c.table_name as t, string_agg(quote_ident(c.column_name), ', ' order by c.ordinal_position) as columns from information_schema.columns c join information_schema.tables x using (table_schema, table_name)
      where c.table_schema = 'public' and x.table_type = 'BASE TABLE' and c.is_generated = 'NEVER' and c.table_name <> 'migrations' group by 1`;
    this.columns = new Map(list.map((r) => [r.t, r.columns]));
    await sql.unsafe('set client_min_messages = warning; drop schema if exists snap cascade; create schema snap');
    await sql.begin(async (tx) => { for (const [t, c] of this.columns) await tx.unsafe(`create unlogged table snap."${t}" as select ${c} from public."${t}"`); });
    this.marks = await this.look();
    cpSync(this.at('data'), this.at('full'), { recursive: true });
  }
  /** Возвращает наполненную систему. Входы людей остаются прежними. Отвечает, сколько таблиц пришлось вернуть. */
  async restore(): Promise<number> {
    for (let i = 0; ; i++) {
      try {
        const now = await this.look();
        const changed = [...now].filter(([t, mark]) => t !== 'sessions' && t !== 'portal_sessions' && this.marks.get(t) !== mark).map(([t]) => t);
        if (changed.length) {
          await this.sql.begin(async (tx) => {
            await tx.unsafe(`set local session_replication_role = replica; set local lock_timeout = '3s'; lock table ${changed.map((t) => `public."${t}"`).join(', ')} in exclusive mode`);
            for (const t of changed) await tx.unsafe(`delete from public."${t}"; insert into public."${t}" (${this.columns.get(t)}) overriding system value select * from snap."${t}"`);
          });
          const after = await this.look();
          for (const t of changed) this.marks.set(t, after.get(t)!);
        }
        if (!this.child) return changed.length;
        if (changed.some((t) => REMEMBERED.test(t))) {
          await this.halt();
          await this.start();
        } else if (changed.length) {
          // Сервер помнит валюты, язык и прочее общее. Оборвём ему связь, по которой приходят новости: восстановив её, он перечитает всё сам.
          await this.sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and query ilike 'listen %'`;
          await sleep(400);
        }
        return changed.length;
      } catch (e) {
        if (i > 4) throw e;
        await sleep(300);
      }
    }
  }
  async open(): Promise<string> {
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    await this.admin.unsafe(`drop database if exists ${this.base} with (force)`);
    await this.admin.unsafe(`create database ${this.base}`);
    await this.start();
    const given = /[:\s](\S{8,})\s*$/m.exec(readFileSync(this.at('data/admin.txt'), 'utf8').split('\n').find((x) => /пароль|password/i.test(x)) ?? '')?.[1];
    if (!given) throw new Error('В admin.txt нет временного пароля');
    return given;
  }
  async close(keep = false): Promise<void> {
    await this.halt();
    await this.own?.end({ timeout: 1 });
    if (!keep) {
      await this.admin.unsafe(`drop database if exists ${this.base} with (force)`);
      rmSync(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
    await this.admin.end({ timeout: 1 });
  }
  note = (made: unknown) => writeFileSync(this.at('made.json'), JSON.stringify(made));
  /** Копия, которую оставил прошлый прогон с --keep. */
  async join<T>(): Promise<T | null> {
    if (!existsSync(this.at('made.json'))) return null;
    const list = await this.sql<{ t: string; columns: string }[]>`
      select c.table_name as t, string_agg(quote_ident(c.column_name), ', ' order by c.ordinal_position) as columns from information_schema.columns c where c.table_schema = 'snap' group by 1`;
    this.columns = new Map(list.map((r) => [r.t, r.columns]));
    // Сервер ещё не запущен, поэтому и перезапускать его незачем.
    await this.restore();
    await this.start();
    return JSON.parse(readFileSync(this.at('made.json'), 'utf8')) as T;
  }
}
