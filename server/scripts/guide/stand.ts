// Своя копия системы для гайда: отдельная база, папка данных и порт. Настоящие данные она не видит и после работы исчезает.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Lang } from '@crm/shared/i18n';
import { NEWS_FILES, parseNews } from '@crm/shared/upgrade/system';
import { databaseUrl } from '../../src/config.ts';
import { connect, type Sql } from '../../src/db.ts';

export const root = resolve(import.meta.dirname, '../../..');
/** Какую программу снимать. Обычно эту же папку, но можно и замороженный снимок рядом. */
export const program = resolve(process.env.CRM_GUIDE_FROM ?? root);
/** Какая версия на снимках. */
export const VERSION_NOW = parseNews(readFileSync(resolve(program, NEWS_FILES.en), 'utf8')).news[0].version;
export const PASSWORD = 'velosiped-na-dvoih-2027';
/** Мастерская живёт в этом поясе: на снимках рабочий день, во сколько бы их ни делали. */
/** Мастерская живёт по этим часам. Снимать лучше, когда там день: до открытия на снимках пусто. */
export const ZONE = process.env.CRM_GUIDE_ZONE ?? 'America/New_York';

type Json = any;
/** Один человек в своём браузере: кука своя. Ошибка сразу говорит, что ответил сервер. */
export class Person {
  cookie = '';
  id = '';
  readonly login: string;
  private url: string;
  constructor(url: string, login: string) {
    this.url = url;
    this.login = login;
  }
  async call<T = Json>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await fetch(`${this.url}/api${path}`, { method, headers: { 'x-crm': '1', cookie: this.cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const cookie = r.headers.getSetCookie().find((c) => c.startsWith('crm_session='))?.split(';')[0];
    if (cookie && cookie !== 'crm_session=') this.cookie = cookie;
    const text = await r.text();
    if (!r.ok) throw new Error(`${this.login}: ${method} ${path} → ${r.status} ${text.slice(0, 600)}\n${JSON.stringify(body)?.slice(0, 600) ?? ''}`);
    return (r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text) as T;
  }
  get = <T = Json>(path: string) => this.call<T>('GET', path);
  post = <T = Json>(path: string, body: unknown = {}) => this.call<T>('POST', path, body);
  put = <T = Json>(path: string, body: unknown = {}) => this.call<T>('PUT', path, body);
  patch = <T = Json>(path: string, body: unknown = {}) => this.call<T>('PATCH', path, body);
  /** Входит по временному паролю и сразу ставит свой, как это сделает сотрудник. */
  async enter(given: string): Promise<this> {
    await this.post('/login', { login: this.login, password: given });
    if (given !== PASSWORD) await this.post('/me/password', { current: given, next: PASSWORD });
    this.id = (await this.get('/me')).id;
    return this;
  }
}

export interface Stand {
  url: string;
  lang: Lang;
  /** Временный пароль первого администратора. */
  given: string;
  sql: Sql;
  person: (login: string) => Person;
  /** Клиент без входа, у каждого свой адрес: частые запросы с одного адреса система отклоняет. */
  outside: <T = Json>(who: number, path: string, body?: unknown) => Promise<T>;
  stop: () => Promise<void>;
}
/** Порт входит в название: две копии рядом не удалят базу друг у друга. */
const placeOf = (lang: Lang, port: number) => ({ name: `crm_guide_${lang}_${port}`, dir: resolve(root, `.verify/guide-${lang}-${port}`), url: `http://guide.localhost:${port}` });
function standOf(lang: Lang, port: number, given: string, stop: (sql: Sql) => Promise<void>): Stand {
  const { name, url } = placeOf(lang, port);
  const sql = connect(databaseUrl(name), 2);
  return {
    url, lang, given, sql, person: (login) => new Person(`http://127.0.0.1:${port}`, login),
    async outside(who, path, body) {
      const r = await fetch(`http://127.0.0.1:${port}/api${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-crm': '1', 'x-forwarded-for': `198.51.100.${1 + (who % 250)}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (!r.ok) throw new Error(`Клиент: ${path.split('/')[1]} → ${r.status} ${await r.text()}`);
      return await r.json();
    },
    stop: () => stop(sql),
  };
}
const answers = (port: number) => fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false);
/** Останавливает копию и убирает за ней базу и папку. */
export async function closeStand(lang: Lang, port = 4640): Promise<void> {
  const { name, dir } = placeOf(lang, port);
  const pid = resolve(dir, 'pid');
  if (existsSync(pid) && (await answers(port))) {
    process.kill(Number(readFileSync(pid, 'utf8')));
    for (let i = 0; i < 50 && (await answers(port)); i++) await sleep(100);
  }
  const admin = connect(databaseUrl('postgres'), 1);
  await admin.unsafe(`drop database if exists ${name} with (force)`);
  await admin.end({ timeout: 2 });
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
/** Уже поднятая копия, которую оставили командой с --keep: правишь страницу гайда и снимаешь заново, не наполняя всё сначала. */
export async function joinStand(lang: Lang, port = 4640): Promise<Stand | null> {
  const file = resolve(placeOf(lang, port).dir, 'given');
  return existsSync(file) && (await answers(port)) ? standOf(lang, port, readFileSync(file, 'utf8'), (sql) => sql.end({ timeout: 2 })) : null;
}
/** Файлы, которые на настоящем сервере пишет служба обновлений: без них страница «Обновления и копии» пустая. */
function putService(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const night = (n: number) => { const d = new Date(Date.now() - n * 86_400_000); d.setUTCHours(7, 0, 0, 0); return d.toISOString(); };
  const id = (at: string, kind: string) => `${at.slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${kind}`;
  const backups = [1, 2, 3, 4, 5].map((n) => ({ id: id(night(n), 'daily'), at: night(n), version: VERSION_NOW, kind: 'daily', bytes: 41_000_000 - n * 610_000, tried: { at: night(n), ok: true, error: null }, away: { at: night(n), ok: true, error: null } }));
  writeFileSync(resolve(dir, 'state.json'), JSON.stringify({ version: VERSION_NOW, since: ago(24 * 40), previous: null, job: null, seenAt: ago(-24) }));
  writeFileSync(resolve(dir, 'backups.json'), JSON.stringify(backups));
}
/** keep: копия переживёт эту команду. */
export async function openStand(lang: Lang, port = 4640, keep = false): Promise<Stand> {
  await closeStand(lang, port);
  const { name, dir, url } = placeOf(lang, port);
  const admin = connect(databaseUrl('postgres'), 1);
  await admin.unsafe(`create database ${name}`);
  await admin.end({ timeout: 2 });
  mkdirSync(resolve(dir, 'data'), { recursive: true });
  putService(resolve(dir, 'system'));
  const out = openSync(resolve(dir, 'server.log'), 'w');
  const child: ChildProcess = spawn(process.execPath, ['server/src/main.ts'], {
    cwd: program, windowsHide: true, detached: keep, stdio: ['ignore', out, out],
    env: { ...process.env, DATABASE_URL: databaseUrl(name), CRM_DATA: resolve(dir, 'data'), CRM_PORT: String(port), CRM_URL: url, CRM_LANG: lang, CRM_SEED: '', CRM_PROCESSES: '1', CRM_TRUST_PROXY: '1', CRM_SYSTEM: resolve(dir, 'system') },
  });
  closeSync(out);
  writeFileSync(resolve(dir, 'pid'), String(child.pid));
  if (keep) child.unref();
  const log = () => readFileSync(resolve(dir, 'server.log'), 'utf8');
  for (let i = 0; ; i++) {
    if (await answers(port)) break;
    if (child.exitCode !== null || i > 300) throw new Error(`Копия для гайда не запустилась:\n${log().slice(-2000)}`);
    await sleep(200);
  }
  const given = /[:\s](\S{8,})\s*$/m.exec(readFileSync(resolve(dir, 'data/admin.txt'), 'utf8').split('\n').find((x) => /пароль|password/i.test(x)) ?? '')?.[1];
  if (!given) throw new Error('В admin.txt нет временного пароля');
  writeFileSync(resolve(dir, 'given'), given);
  const stand = standOf(lang, port, given, async (sql) => {
    await sql.end({ timeout: 2 });
    if (!keep) await closeStand(lang, port);
  });
  // О настоящих новых версиях копия не знает: на снимках появлялось бы «Обновить», а страница зависела бы от сети.
  await stand.sql`insert into settings (key, value) values ('system_known', ${stand.sql.json({ checkedAt: new Date().toISOString(), error: null, feed: null })}) on conflict (key) do update set value = excluded.value`;
  return stand;
}
/** Интерфейс собирается один раз: сервер отдаёт готовые страницы из web/dist. */
export function buildWeb(): void {
  const r = spawnSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build'], { cwd: resolve(program, 'web'), encoding: 'utf8', windowsHide: true });
  if (r.status !== 0 || !existsSync(resolve(program, 'web/dist/index.html'))) throw new Error(`Интерфейс не собрался:\n${(r.stdout + r.stderr).slice(-2000)}`);
}
