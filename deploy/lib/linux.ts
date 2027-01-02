// Руки службы на Ubuntu: systemd, PostgreSQL, Caddy, пользователи. Каждая программа вызывается списком слов, без оболочки.
import { spawn, type SpawnOptions } from 'node:child_process';
import { closeSync, constants, openSync } from 'node:fs';
import { chmod, lchown, lstat, mkdir, open, readdir, readFile, readlink, rename, rm, stat, statfs, symlink } from 'node:fs/promises';
import { availableParallelism, totalmem } from 'node:os';
import { basename } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { tr } from '@crm/shared/i18n';
import type { BridgesFile } from '@crm/shared/upgrade/bridges';
import { RELEASE_KEYS } from '@crm/shared/upgrade/keys';
import { BACKUP_ID, compareVersions } from '@crm/shared/upgrade/system';
import { bad, conflict } from '../../server/src/core/errors.ts';
import { PLATFORM } from '../../server/src/modules/system/release.ts';
import { bridgeUnit } from './bridge-files.ts';
import { bridgesOn } from './bridges.ts';
import { awayCalls, awayList, basesOf, BACKUPS, CLOSED, envOf, ETC, isFar, RELEASES, SITE, siteSchema, SITES, TOOL, userOf, VAR, type Site } from './files.ts';
import { get, put, type Hands } from './hands.ts';
import { holdInner, runInner, type InnerCall } from './inner.ts';

export const cores = (): number => availableParallelism();
export const memoryMb = (): number => Math.floor(totalmem() / 1024 ** 2);

interface Ids {
  uid: number;
  gid: number;
}
const known = new Map<string, Ids>();
export async function idsOf(user: string): Promise<Ids> {
  const have = known.get(user);
  if (have) return have;
  const line = (await readFile('/etc/passwd', 'utf8')).split('\n').find((x) => x.startsWith(`${user}:`));
  if (!line) throw bad(tr('На сервере нет пользователя {user}', { user }));
  const [, , uid, gid] = line.split(':');
  const ids = { uid: Number(uid), gid: Number(gid) };
  known.set(user, ids);
  return ids;
}
/** Пользователя удалили: следующий с таким именем получит другой номер. */
export const forgetIds = (user: string): void => void known.delete(user);
const PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
interface Call {
  as?: string;
  env?: Record<string, string>;
  input?: string;
  cwd?: string;
  /** Куда писать вывод вместо памяти. */
  out?: number;
  from?: number;
}
/** Запускает программу и ждёт конца. Ненулевой код это ошибка с последними строками её вывода. */
export async function sh(cmd: string, args: string[], o: Call = {}): Promise<string> {
  const who = o.as ? await idsOf(o.as) : {};
  const child = spawn(cmd, args, { ...who, cwd: o.cwd ?? '/', env: { PATH, LANG: 'C.UTF-8', ...o.env }, stdio: [o.from ?? 'pipe', o.out ?? 'pipe', 'pipe'] } as SpawnOptions);
  child.stdin?.on('error', () => {}).end(o.input ?? '');
  const [out, err, code] = await Promise.all([child.stdout ? text(child.stdout) : '', text(child.stderr!), new Promise<number | null>((done, fail) => child.on('error', fail).on('close', done))]);
  if (code !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')}: ${(err || out).trim().split('\n').slice(-8).join('\n') || tr('код {code}', { code: code ?? '' })}`);
  return out.trim();
}
export const quiet = (cmd: string, args: string[], o?: Call): Promise<string | null> => sh(cmd, args, o).catch(() => null);

// ——— PostgreSQL ———

export const PG = '/usr/lib/postgresql/18/bin';
const name = (x: string) => {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(x)) throw new Error(`Имя базы: ${x}`);
  return `"${x}"`;
};
/** Команда администратора базы. Имена проверены, значений от людей здесь нет. */
export const psql = (query: string, base = 'postgres'): Promise<string> => sh(`${PG}/psql`, ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', base, '-c', query], { as: 'postgres' });
export const baseExists = async (x: string): Promise<boolean> => (await psql(`select 1 from pg_database where datname = '${name(x).slice(1, -1)}'`)) === '1';
/** Порядок букв по языку компании: в русском списке кириллица идёт раньше латиницы, в английском позже. */
export const createBase = async (x: string, owner: string, lang: Site['lang']): Promise<void> => {
  await psql(`create database ${name(x)} owner ${name(owner)} template template0 encoding 'UTF8' locale_provider icu icu_locale '${lang}' locale 'C'`);
  await psql(`revoke all on database ${name(x)} from public`);
  // Поиску нужно это расширение. Права администратора базы самой CRM не нужны.
  await psql('create extension if not exists pg_trgm', x);
};
const dropBase = (x: string) => psql(`drop database if exists ${name(x)} with (force)`);

// ——— Копии CRM на этом сервере ———

export async function loadSite(site: string): Promise<Site> {
  if (!SITE.test(site)) throw bad(tr('Копии «{site}» на этом сервере нет', { site }));
  const raw = await readFile(`${ETC}/${site}.json`, 'utf8').catch(() => null);
  if (raw === null) throw bad(tr('Копии «{site}» на этом сервере нет', { site }));
  return siteSchema.parse(JSON.parse(raw));
}
export const saveSite = (s: Site): Promise<void> => put(`${ETC}/${s.name}.json`, `${JSON.stringify(siteSchema.parse(s), null, 2)}\n`, 0o600);
export async function listSites(): Promise<Site[]> {
  const names = (await readdir(ETC).catch(() => [])).filter((x) => x.endsWith('.json')).map((x) => basename(x, '.json')).filter((x) => SITE.test(x)).sort();
  return Promise.all(names.map(loadSite));
}
export const releasesHere = async (): Promise<string[]> => (await readdir(RELEASES).catch(() => [])).filter((x) => /^\d+\.\d+\.\d+$/.test(x));
/** Ссылка переставляется за одно действие: между прежней и новой программой нет мига, когда нет никакой. */
export async function relink(path: string, target: string): Promise<void> {
  const temp = `${path}.new`;
  await rm(temp, { force: true });
  await symlink(target, temp);
  await rename(temp, path);
}
export const versionOf = async (site: string): Promise<string> => basename(await readlink(`${SITES}/${site}`));
export const unit = (site: string): string => `crm@${site}.service`;
export const systemctl = (...args: string[]): Promise<string> => sh('/usr/bin/systemctl', args);
export const isActive = async (site: string): Promise<boolean> => (await quiet('/usr/bin/systemctl', ['is-active', unit(site)])) === 'active';

export async function answers(site: Site, seconds: number): Promise<boolean> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500)) {
    if (await fetch(`http://127.0.0.1:${site.port}/api/health`, { signal: AbortSignal.timeout(4000) }).then((r) => r.ok, () => false)) return true;
    // Процесс падает и перезапускается по кругу: ждать весь срок незачем.
    if (Number((await quiet('/usr/bin/systemctl', ['show', unit(site.name), '-p', 'NRestarts', '--value'])) ?? 0) > 5) return false;
  }
  return false;
}

// ——— Программа самой службы ———

const UNITS = ['crm@.service', 'crm-tend@.service', 'crm-tend@.path', 'crm-tend@.timer', 'crm-bridge@.service'];
/** Файлы systemd и Caddy из этой версии программы. Зовётся при установке и после каждого обновления: они тоже меняются. */
export async function placeUnits(from = TOOL): Promise<void> {
  for (const u of UNITS) await put(`/etc/systemd/system/${u}`, await readFile(`${from}/deploy/files/${u}`), 0o644);
  await systemctl('daemon-reload');
}
/** Кладёт программу из проверенного архива для всех копий сразу и ставит её инструментом, если она новее. */
export async function useTool(version: string): Promise<void> {
  const now = (await quiet('/usr/bin/readlink', [TOOL]))?.split('/').at(-1);
  if (now && compareVersions(version, now) <= 0) return;
  // Ссылка меняется последней: по ней видно, что остальное уже на месте, и после сбоя попытка повторится.
  await placeUnits(`${RELEASES}/${version}`);
  await relink(TOOL, `releases/${version}`);
}

// ——— Мосты вместе с CRM ———

export const bridgesFile = (site: string): Promise<BridgesFile | null> => get<BridgesFile>(`${VAR}/${site}/state/bridges.json`);
/** Сначала мост, потом CRM: пока она закрывается, принимать сообщения уже некому. */
export const stopBridges = async (site: string): Promise<void> => void (await quiet('/usr/bin/systemctl', ['stop', bridgeUnit(site, '*')]));
/** Не поднялся мост: это не повод считать, что не поднялась CRM. Его покажет страница «Каналы». */
export async function startBridges(site: string): Promise<void> {
  for (const net of bridgesOn(await bridgesFile(site))) await quiet('/usr/bin/systemctl', ['start', '--no-block', bridgeUnit(site, net)]);
}

/** Чем зовут команду программы от пользователя копии. */
async function innerCall(s: Site, version: string, base: string, data?: string): Promise<Omit<InnerCall, 'args'>> {
  const program = `${RELEASES}/${version}`;
  const user = userOf(s.name);
  const env = envOf(s);
  return { program, node: `${program}/node/bin/node`, who: await idsOf(user), env: { PATH, LANG: 'C.UTF-8', ...env, DATABASE_URL: env.DATABASE_URL.replace(`/${user}?`, `/${base}?`), ...(data ? { CRM_DATA: data, HOME: data } : {}) } };
}

const awayDir = (s: Site): string => `${s.away!.to.replace(/\/+$/, '')}/${s.name}`;
/** На другом ли диске папка. Папка отключённого диска лежит там же, где сама система. */
export async function onOtherDisk(to: string): Promise<boolean> {
  const there = await stat(to).catch(() => null);
  if (!there?.isDirectory()) throw bad(tr('Папки {to} нет. Создайте её или подключите диск', { to }));
  return there.dev !== (await stat(BACKUPS)).dev;
}
/** Копии, которые есть на втором месте, а на этом сервере их нет. */
export async function onlyAway(s: Site): Promise<string[]> {
  const here = await readdir(`${BACKUPS}/${s.name}`);
  const there = (await sh('/usr/bin/rsync', awayList(awayDir(s)))).split('\n').map((x) => x.split(' ').at(-1)!);
  return there.filter((x) => BACKUP_ID.test(x) && !here.includes(x));
}
export async function handsOf(s: Site): Promise<Hands> {
  const user = userOf(s.name);
  const bases = basesOf(s.name);
  const home = `${VAR}/${s.name}`;
  const paths = { state: `${home}/state`, data: `${home}/data`, backups: `${BACKUPS}/${s.name}`, temp: `${home}/temp` };
  const { gid } = await idsOf(user);
  return {
    site: s.name, mend: `sudo crm repair ${s.name}`, names: { main: bases.main, old: bases.old, trial: bases.trial }, paths, keys: RELEASE_KEYS, platform: PLATFORM,
    program: (v) => `${RELEASES}/${v}`,
    current: () => versionOf(s.name),
    use: (v) => relink(`${SITES}/${s.name}`, `../releases/${v}`),
    run: async (version, base, args, o = {}) => runInner({ ...(await innerCall(s, version, base, o.data)), args, input: o.input }),
    hold: async (version, base) => holdInner(await innerCall(s, version, base)),
    base: {
      exists: baseExists,
      size: async (x) => Number(await psql(`select pg_database_size('${name(x).slice(1, -1)}')`)),
      create: (x) => createBase(x, user, s.lang),
      copy: async (from, to) => {
        // Копию по образцу база делает, только когда к образцу никто не подключён. CRM уже остановлена.
        await psql(`select pg_terminate_backend(pid) from pg_stat_activity where datname = '${name(from).slice(1, -1)}'`);
        await psql(`create database ${name(to)} template ${name(from)} owner ${name(user)} strategy file_copy`);
        await psql(`revoke all on database ${name(to)} from public`);
      },
      rename: async (from, to) => {
        await psql(`select pg_terminate_backend(pid) from pg_stat_activity where datname = '${name(from).slice(1, -1)}'`);
        await psql(`alter database ${name(from)} rename to ${name(to)}`);
      },
      drop: async (x) => void (await dropBase(x)),
      async dump(x, file, snapshot) {
        const out = openSync(file, 'wx', 0o600);
        try {
          await sh(`${PG}/pg_dump`, ['--format=custom', '--compress=zstd:3', '--no-owner', '--no-privileges', '--no-comments', ...(snapshot ? [`--snapshot=${snapshot}`] : []), '-d', x], { as: user, out });
        } finally {
          closeSync(out);
        }
      },
      // От имени самой копии, а не администратора базы: файл копии могли собрать на чужом сервере.
      async load(x, file) {
        const from = openSync(file, constants.O_RDONLY);
        try {
          await sh(`${PG}/pg_restore`, ['--exit-on-error', '--no-owner', '--no-privileges', '--no-comments', '-d', x], { as: user, from });
        } finally {
          closeSync(from);
        }
      },
    },
    async stop() {
      await stopBridges(s.name);
      await systemctl('stop', unit(s.name));
    },
    async start() {
      await quiet('/usr/bin/systemctl', ['reset-failed', unit(s.name)]);
      await systemctl('start', unit(s.name));
      if (await answers(s, 120)) {
        // Мост живёт под присмотром из программы службы. Меняем её до его запуска: иначе новый присмотр ждал бы ещё одного перезапуска, а Instagram частых не прощает.
        // Не вышло: удачное обновление это не отменяет, команда crm попробует ещё раз.
        await versionOf(s.name).then(useTool).catch((e) => console.error(String(e)));
        return startBridges(s.name);
      }
      const why = await quiet('/usr/bin/journalctl', ['-u', unit(s.name), '-n', '20', '--no-pager', '-o', 'cat']);
      console.error(why ?? '');
      throw conflict('CRM запустилась, но не отвечает. Последние строки её журнала записаны в журнале службы');
    },
    close: () => put(`${CLOSED}/${s.name}`, '', 0o644),
    open: () => rm(`${CLOSED}/${s.name}`, { force: true }),
    async free() {
      const [a, b] = await Promise.all([statfs(VAR), statfs(BACKUPS)]);
      return Math.min(a.bavail * a.bsize, b.bavail * b.bsize);
    },
    async give(path) {
      const { uid } = await idsOf(user);
      await lchown(path, uid, gid);
    },
    away: s.away && {
      hold: s.away.hold,
      async send(gone) {
        const { to, key, apart } = s.away!;
        if (!isFar(to) && !(await onOtherDisk(to)) && apart) throw bad(tr('Диск {to} не подключён', { to }));
        for (const args of awayCalls(`${BACKUPS}/${s.name}`, awayDir(s), { key, gone })) await sh('/usr/bin/rsync', args);
      },
    },
    boot: async () => (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim(),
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
}

// ——— Одна работа за раз ———

/**
 * Две службы не должны менять одну копию: вторая ждёт. Замок держит сама система и отпускает, даже если служба упала.
 * wait: сколько секунд ждать, Infinity: сколько понадобится. Сразу после «crm new» служба делает первую копию, поэтому команда человека занятость встречает часто.
 */
export async function locked<T>(site: string, work: () => Promise<T>, wait = 900): Promise<T> {
  await mkdir('/run/crm', { recursive: true, mode: 0o700 });
  const file = await open(`/run/crm/${site}.lock`, 'a', 0o600);
  // Замок висит на открытом файле: flock ставит его через наш же дескриптор и сразу выходит, а мы держим файл открытым.
  const take = (...how: string[]) => new Promise<boolean>((done, fail) => {
    spawn('/usr/bin/flock', [...how, '9'], { stdio: ['ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', 'ignore', file.fd] }).on('error', fail).on('close', (code) => done(code === 0));
  });
  try {
    let mine = await take('-n');
    if (!mine && wait) {
      console.error(tr('Копией «{site}» занята другая служба: идёт обновление или резервная копия. Жду, пока она закончит', { site }));
      mine = await take(...(wait === Infinity ? [] : ['-w', String(wait)]));
    }
    if (!mine) throw conflict(tr('Копией «{site}» сейчас занята другая служба: идёт обновление или резервная копия. Подождите её', { site }));
    return await work();
  } finally {
    await file.close();
  }
}
/** Папка принадлежит root и закрыта от остальных, кроме названного пользователя. */
export async function folder(path: string, mode: number, owner?: Ids): Promise<void> {
  await mkdir(path, { recursive: true, mode });
  if (!(await lstat(path)).isDirectory()) throw bad(tr('{path} это не папка. Проверьте сервер', { path }));
  await chmod(path, mode);
  await lchown(path, owner?.uid ?? 0, owner?.gid ?? 0);
}
export const isThere = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);
