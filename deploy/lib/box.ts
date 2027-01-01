// Коробка: CRM там, где нет systemd, то есть в Docker или в своей папке на сервере. Здесь то, что знают оба её процесса: постоянный (box.ts) и короткий помощник (box-work.ts).
// Своё коробка держит в папке system внутри папки данных. В Docker она работает от root, а CRM нет, поэтому подменить программу или стереть копии взломанная CRM не может.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { cp, lstat, mkdir, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { delimiter, dirname, relative, resolve } from 'node:path';
import { addWords, langFrom, type Lang } from '@crm/shared/i18n';
import { compareVersions, NEWS_FILES, parseNews, VERSION } from '@crm/shared/upgrade/system';
import { databaseUrl } from '../../server/src/config.ts';
import { swap } from '../../server/src/core/swap.ts';
import { get, put } from './hands.ts';

export interface Ids {
  uid: number;
  gid: number;
}
export interface Box {
  /** Программа, с которой коробка пришла: папка внутри образа или своя папка на сервере. */
  root: string;
  /** Папка данных CRM. */
  data: string;
  /** Своя папка: программы, состояние, временное. */
  home: string;
  backups: string;
  /** От кого работает CRM. null: от того же, кто запустил коробку. */
  user: Ids | null;
  /** От кого работают мосты. null: образ собран раньше, чем они появились, или это не контейнер. ids пусты только в проверках. */
  bridge: { ids: Ids | null } | null;
  /** Адрес рабочей базы. */
  base: string;
  /** Базу запускает npm run db: создать её тоже дело коробки. */
  local: boolean;
  host: string;
  port: number;
}

/** Из чего состоит программа. Зависимости, Node и готовый интерфейс добавляют отдельно. */
export const PROGRAM = ['package.json', 'LICENSE', 'NOTICE.md', 'CHANGELOG.md', 'CHANGELOG.ru.md', 'server/package.json', 'server/src', 'server/migrations', 'server/fonts', 'shared/package.json', 'shared/src', 'deploy'];

/** Номер пользователя по имени. Пишут и сразу числами: 1000:1000. */
export function idsFrom(name: string, passwd: string, where = 'CRM_BOX_USER'): Ids {
  const m = /^(\d+):(\d+)$/.exec(name);
  if (m) return { uid: Number(m[1]), gid: Number(m[2]) };
  const line = passwd.split('\n').find((x) => x.startsWith(`${name}:`));
  if (!line) throw new Error(`${where}: ${name}?`);
  const [, , uid, gid] = line.split(':');
  return { uid: Number(uid), gid: Number(gid) };
}
export function boxOf(env: NodeJS.ProcessEnv = process.env): Box {
  const root = resolve(env.CRM_BOX_ROOT || resolve(import.meta.dirname, '../..'));
  const data = resolve(env.CRM_DATA || resolve(root, 'data'));
  const home = resolve(data, 'system');
  const passwd = () => readFileSync('/etc/passwd', 'utf8');
  const top = process.getuid?.() === 0;
  const as = top && env.CRM_BOX_USER ? idsFrom(env.CRM_BOX_USER, passwd()) : null;
  const user = as?.uid ? as : null;
  // Отделить мост от CRM может только root, и только когда сама CRM работает не от него.
  const name = env.CRM_BOX_BRIDGE_USER;
  const bridge = name && top && user ? { ids: idsFrom(name, passwd(), 'CRM_BOX_BRIDGE_USER') } : name && env.CRM_BOX_WORK ? { ids: null } : null;
  return {
    root, data, home, backups: resolve(env.CRM_BACKUPS || resolve(home, 'backups')), user, bridge,
    base: env.DATABASE_URL || databaseUrl(), local: env.CRM_BOX_LOCAL === '1' || !env.DATABASE_URL, host: env.CRM_HOST || '127.0.0.1', port: Number(env.CRM_PORT || 4000),
  };
}
/** Язык сообщений коробки тот же, на котором создаётся новая система. */
export function speak(root: string, env: NodeJS.ProcessEnv = process.env): void {
  const own: Lang = env.CRM_LANG === 'en' ? 'en' : 'ru';
  if (own !== 'ru') addWords(own, JSON.parse(readFileSync(resolve(root, `shared/src/lang/${own}.json`), 'utf8')) as Record<string, string>);
  langFrom(() => own);
}

/** Окружение CRM. Своих переменных коробка ей не показывает. */
export function crmEnv(b: Box, off?: string | null): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: b.base, CRM_DATA: b.data, ...(b.user ? { HOME: b.data } : {}) };
  for (const k of Object.keys(out)) if (/^CRM_(BOX|SYSTEM)/.test(k)) delete out[k];
  return { ...out, ...(off ? { CRM_SYSTEM_OFF: off } : { CRM_SYSTEM: resolve(b.home, 'state') }) };
}

// ——— pg_dump и pg_restore ———

export interface Tools {
  dir: string;
  major: number;
}
/** Самые новые из тех, что есть на этой машине: старые не прочтут новую базу. */
export function findTools(): Tools | null {
  const exe = (name: string) => (process.platform === 'win32' ? `${name}.exe` : name);
  const places = '/usr/lib/postgresql';
  const dirs = [...(existsSync(places) ? readdirSync(places).map((v) => `${places}/${v}/bin`) : []), ...(process.env.PATH ?? '').split(delimiter).filter(Boolean)];
  const found = [...new Set(dirs)].filter((d) => existsSync(resolve(d, exe('pg_dump'))) && existsSync(resolve(d, exe('pg_restore')))).flatMap((dir) => {
    const major = Number(/(\d+)/.exec(spawnSync(resolve(dir, exe('pg_dump')), ['--version'], { encoding: 'utf8', windowsHide: true }).stdout ?? '')?.[1]);
    return major ? [{ dir, major }] : [];
  });
  return found.sort((a, b) => b.major - a.major)[0] ?? null;
}

// ——— Какая версия работает ———

/** Файл box.json. Пишет его только коробка. */
export interface Mark {
  /** Отпечаток программы из образа: другой значит, что образ или папку сменили. */
  stamp: string;
  /** Версия, с которой пришёл образ. */
  own: string;
  /** Версия, которая работает. Кнопка «Обновить» ставит её новее, чем в образе. */
  current: string;
  /** Отпечаток, который уже внедряли. Человек вернул прежнюю версию: сама коробка на ту же не перейдёт. */
  done: string | null;
  /** Почему службы обновлений здесь нет. null: есть. */
  off: string | null;
}
const markFile = (b: Box) => resolve(b.home, 'box.json');
export async function readMark(b: Box): Promise<Mark | null> {
  const m = await get<Mark>(markFile(b));
  return m && VERSION.test(m.current) && VERSION.test(m.own) ? m : null;
}
export const writeMark = (b: Box, m: Mark): Promise<void> => put(markFile(b), JSON.stringify(m), 0o600);

export const programOf = (b: Box, version: string): string => {
  if (!VERSION.test(version)) throw new Error(`Версия: ${version}`);
  return resolve(b.home, 'programs', version);
};
export const isHere = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);
/** Папка программы, которая сейчас работает. */
export async function programNow(b: Box): Promise<string> {
  const m = await readMark(b);
  const at = m && programOf(b, m.current);
  return at && (await isHere(at)) ? at : b.root;
}
/** Программа, которой работает помощник: самая новая из тех, что уже работали. */
export async function toolOf(b: Box): Promise<string> {
  const m = await readMark(b);
  if (!m) return b.root;
  const at = programOf(b, compareVersions(m.current, m.own) > 0 ? m.current : m.own);
  return (await isHere(resolve(at, 'deploy/box-work.ts'))) ? at : b.root;
}
/** У каждой версии свой Node: с другим старая программа могла бы не заработать. */
export function nodeOf(program: string): string {
  const own = resolve(program, 'node/bin/node');
  return existsSync(own) ? own : process.execPath;
}

export const versionIn = async (root: string): Promise<string> => {
  const release = await get<{ version?: string }>(resolve(root, 'release.json'));
  const version = release?.version ?? parseNews(await readFile(resolve(root, NEWS_FILES.en), 'utf8')).news[0]?.version ?? '';
  if (!VERSION.test(version)) throw new Error(`${root}: ${NEWS_FILES.en}`);
  return version;
};
async function* filesIn(root: string, list: string[]): AsyncGenerator<string> {
  for (const path of list) {
    const s = await lstat(resolve(root, path)).catch(() => null);
    if (s?.isFile()) yield path;
    if (s?.isDirectory()) for (const e of (await readdir(resolve(root, path), { withFileTypes: true, recursive: true })).filter((x) => x.isFile()).map((x) => relative(root, resolve(x.parentPath, x.name))).sort()) yield e;
  }
}
/** Отпечаток программы: размеры и время файлов. Содержимое не читается, поэтому это доли секунды. */
export async function stampOf(root: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const path of filesIn(root, [...PROGRAM, 'package-lock.json', 'web/dist'])) {
    const s = await lstat(resolve(root, path));
    hash.update(`${path}\0${s.size}\0${Math.round(s.mtimeMs)}\n`);
  }
  return hash.digest('hex');
}
/**
 * Кладёт программу из образа рядом с остальными версиями. Из папки она и работает: придёт новый образ, а прежняя версия останется, и к ней можно вернуться.
 * modules: false только в проверках, зависимости там находятся сами.
 */
export async function bringOwn(b: Box, version: string, modules = true): Promise<void> {
  const to = programOf(b, version);
  const temp = `${to}.new`;
  await rm(temp, { recursive: true, force: true });
  await mkdir(temp, { recursive: true, mode: 0o755 });
  try {
    for (const path of [...PROGRAM, 'package-lock.json', 'release.json', 'web/dist', ...(modules ? ['node_modules', 'node'] : [])]) {
      if (!(await isHere(resolve(b.root, path)))) continue;
      await mkdir(dirname(resolve(temp, path)), { recursive: true });
      // Ссылки на части проекта ведут внутрь прежней папки, поэтому нужная создаётся заново.
      await cp(resolve(b.root, path), resolve(temp, path), { recursive: true, verbatimSymlinks: true, filter: (x) => !/[\\/]node_modules[\\/](\.bin|\.cache|@crm)$/.test(x) });
    }
    if (modules && !(await isHere(resolve(temp, 'node/bin/node'))) && process.platform !== 'win32') {
      await mkdir(resolve(temp, 'node/bin'), { recursive: true });
      await cp(process.execPath, resolve(temp, 'node/bin/node'));
    }
    if (modules) {
      await mkdir(resolve(temp, 'node_modules/@crm'), { recursive: true });
      await symlink(process.platform === 'win32' ? resolve(to, 'shared') : '../../shared', resolve(temp, 'node_modules/@crm/shared'), 'junction');
    }
    await rm(to, { recursive: true, force: true });
    await swap(temp, to);
  } catch (e) {
    await rm(temp, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}
