// Копии CRM на одном сервере: завести, показать, остановить, передать, удалить. У каждой свой пользователь, база, ключ, файлы и предел памяти.
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { finished } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { tr } from '@crm/shared/i18n';
import { BACKUP_ID, compareVersions, type Job } from '@crm/shared/upgrade/system';
import { bad, conflict } from '../../server/src/core/errors.ts';
import { readTar, TAR_END, tarHeader, tarPad } from '../../server/src/modules/system/tar.ts';
import { makeBackup, metaOf, type Meta } from './backup.ts';
import { bridgeHands, keepBridges, purgeBridges } from './bridge-linux.ts';
import { tendBridges } from './bridges.ts';
import { caddyWhy } from './check.ts';
import { basesOf, BACKUPS, CADDY, caddyFile, CLOSED, envFile, ETC, hbaFile, HBA, limitsFile, RELEASES, SITE, SITES, TOOL, userOf, VAR, type Site } from './files.ts';
import { restore } from './flow.ts';
import { put, State } from './hands.ts';
import { answers, baseExists, createBase, folder, handsOf, idsOf, isActive, isThere, listSites, loadSite, locked, psql, quiet, releasesHere, relink, saveSite, sh, startBridges, stopBridges, systemctl, unit, versionOf } from './linux.ts';

const HBA_DIR = `/etc/postgresql/18/main/${HBA}`;
const UNITS = ['crm@.service', 'crm-tend@.service', 'crm-tend@.path', 'crm-tend@.timer', 'crm-bridge@.service'];

/** Файлы systemd и Caddy из этой версии программы. Зовётся при установке и после каждого обновления: они тоже меняются. */
export async function placeUnits(): Promise<void> {
  for (const u of UNITS) await put(`/etc/systemd/system/${u}`, await readFile(`${TOOL}/deploy/files/${u}`), 0o644);
  await systemctl('daemon-reload');
}
/** Настройки копии во всех местах, где они нужны. */
async function apply(s: Site): Promise<void> {
  const { gid } = await idsOf(userOf(s.name));
  await put(`${ETC}/${s.name}.env`, envFile(s), 0o600);
  await folder(`/etc/systemd/system/${unit(s.name)}.d`, 0o755);
  await put(`/etc/systemd/system/${unit(s.name)}.d/limits.conf`, limitsFile(s), 0o644);
  await folder(`${VAR}/${s.name}`, 0o750, { uid: 0, gid });
  await folder(`${VAR}/${s.name}/state`, 0o2750, { uid: 0, gid });
  await folder(`${VAR}/${s.name}/temp`, 0o711);
  const own = await idsOf(userOf(s.name));
  for (const x of ['', '/ask', '/releases']) await folder(`${VAR}/${s.name}/data${x}`, 0o700, own);
  await folder(`${BACKUPS}/${s.name}`, 0o700);
  await put(`${CADDY}/${s.name}.caddy`, caddyFile(s), 0o644);
  await systemctl('daemon-reload');
}
async function reloadCaddy(): Promise<void> {
  await sh('/usr/bin/caddy', ['validate', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile'], { env: { HOME: '/root' } });
  for (let left = 3; ; left--) {
    try {
      return void (await systemctl('reload', 'caddy'));
    } catch {
      // Порт бывает занят на миг, поэтому первый отказ ещё ничего не значит.
      if (left <= 1) throw bad(caddyWhy((await quiet('/usr/bin/journalctl', ['-u', 'caddy', '-n', '40', '--no-pager', '-o', 'cat'])) ?? ''));
      await sleep(2000);
    }
  }
}
const portFree = (port: number) => new Promise<boolean>((done) => {
  const s = createServer().once('error', () => done(false)).listen(port, '127.0.0.1', () => s.close(() => done(true)));
});

export type NewSite = Omit<Site, 'port' | 'created' | 'removeAt' | 'away'>;
export async function createSite(o: NewSite, version: string): Promise<Site> {
  if (!SITE.test(o.name)) throw bad('Имя копии: латинские буквы и цифры, начинается с буквы, до 20 знаков');
  const all = await listSites();
  if (all.some((x) => x.name === o.name)) throw conflict(tr('Копия «{name}» уже есть', { name: o.name }));
  const twin = all.find((x) => x.url === o.url);
  if (twin) throw conflict(tr('Адрес {url} уже занят копией «{name}»', { url: o.url, name: twin.name }));
  const user = userOf(o.name);
  // Чужое с таким именем не трогаем: ни пользователя, ни базу, ни папку.
  if (await quiet('/usr/bin/id', ['-u', user])) throw conflict(tr('На сервере уже есть пользователь {user}. Выберите другое имя', { user }));
  if (await baseExists(basesOf(o.name).main)) throw conflict(tr('База {base} уже есть. Выберите другое имя', { base: basesOf(o.name).main }));
  if (await isThere(`${VAR}/${o.name}`)) throw conflict(tr('Папка {path} уже есть. Выберите другое имя или уберите её', { path: `${VAR}/${o.name}` }));
  let port = 4100;
  while (all.some((x) => x.port === port) || !(await portFree(port))) port++;
  const site: Site = { ...o, port, created: new Date().toISOString(), removeAt: null, away: null };
  try {
    await sh('/usr/sbin/useradd', ['--system', '--user-group', '--no-create-home', '--home-dir', `${VAR}/${o.name}/data`, '--shell', '/usr/sbin/nologin', user]);
    await saveSite(site);
    await put(`${HBA_DIR}/${user}.conf`, hbaFile(o.name), 0o640, async (temp) => {
      await sh('/usr/bin/chown', ['root:postgres', temp]);
    });
    await systemctl('reload', 'postgresql');
    // Право создавать базы нужно пробной копии настроек. Чужие базы оно не открывает.
    await psql(`create role "${user}" login createdb`);
    await createBase(basesOf(o.name).main, user, site.lang);
    await apply(site);
    await relink(`${SITES}/${o.name}`, `../releases/${version}`);
    await reloadCaddy();
  } catch (e) {
    await purge(site).catch((x) => console.error(String(x)));
    throw e;
  }
  return site;
}
export async function launch(site: Site): Promise<void> {
  await rm(`${CLOSED}/${site.name}`, { force: true });
  await systemctl('enable', '--now', unit(site.name), `crm-tend@${site.name}.path`, `crm-tend@${site.name}.timer`);
  if (!(await answers(site, 120))) throw bad(tr('CRM не ответила. Посмотрите её журнал: crm logs {name}', { name: site.name }));
  await keepBridges(site.name, true);
  await startBridges(site.name);
}
export async function halt(site: string): Promise<void> {
  await stopBridges(site);
  await keepBridges(site, false);
  await systemctl('disable', '--now', `crm-tend@${site}.path`, `crm-tend@${site}.timer`, unit(site));
}
/** Перезапуск по просьбе человека. Упавшую CRM systemd поднимает сам, и мост в это время не трогают. */
export async function restartSite(site: Site): Promise<void> {
  await stopBridges(site.name);
  await systemctl('restart', unit(site.name));
  await startBridges(site.name);
}
/** Меняет настройки. Перезапуск нужен, только когда поменялось то, что читает сама CRM: место для копий работающих людей не касается. */
export async function changeSite(name: string, change: Partial<Site>): Promise<Site> {
  const before = await loadSite(name);
  const site = { ...before, ...change };
  await saveSite(site);
  await apply(site);
  await reloadCaddy();
  const own = (x: Site) => envFile(x) + limitsFile(x);
  if (own(before) !== own(site) && (await isActive(name))) {
    await stopBridges(name);
    await systemctl('restart', unit(name));
    // Мессенджеры могли разрешить или запретить, поэтому поднимать ли мост, решает обход, а не прежняя запись.
    await tendBridges(await handsOf(site), bridgeHands(site));
  }
  return site;
}

// ——— Удаление ———

export const KEEP_DAYS = 30;
export async function removeSite(name: string, days = KEEP_DAYS): Promise<Date> {
  const s = await loadSite(name);
  const at = new Date(Date.now() + days * 86_400_000);
  await halt(name);
  await saveSite({ ...s, removeAt: at.toISOString() });
  await rm(`${CADDY}/${name}.caddy`, { force: true });
  await reloadCaddy();
  return at;
}
export async function keepSite(name: string): Promise<void> {
  const s = await loadSite(name);
  if (!s.removeAt) throw bad(tr('Копию «{name}» никто не удаляет', { name }));
  await saveSite({ ...s, removeAt: null });
  await apply({ ...s, removeAt: null });
  await reloadCaddy();
  await launch(s);
}
/** Стирает всё, что создал createSite. Другого под этими именами быть не может: их проверяли при создании. */
export async function purge(s: Site): Promise<void> {
  const { name } = s;
  const user = userOf(name);
  await halt(name).catch(() => {});
  await purgeBridges(s).catch((e) => console.error(String(e)));
  for (const b of Object.values(basesOf(name))) await psql(`drop database if exists "${b}" with (force)`);
  await psql(`drop role if exists "${user}"`);
  for (const path of [`${HBA_DIR}/${user}.conf`, `${CADDY}/${name}.caddy`, `${CLOSED}/${name}`, `/etc/systemd/system/${unit(name)}.d`, `${SITES}/${name}`, `${VAR}/${name}`, `${BACKUPS}/${name}`, `${ETC}/${name}.env`, `${ETC}/${name}.json`]) await rm(path, { recursive: true, force: true });
  await quiet('/usr/sbin/userdel', [user]);
  await systemctl('daemon-reload');
  await systemctl('reload', 'postgresql').catch(() => {});
  await reloadCaddy().catch(() => {});
}
/** Копии, срок которых вышел. */
export async function purgeOld(now = Date.now()): Promise<string[]> {
  const gone: string[] = [];
  for (const s of await listSites()) {
    if (!s.removeAt || Date.parse(s.removeAt) > now) continue;
    await locked(s.name, () => purge(s), 0);
    gone.push(s.name);
  }
  return gone;
}
/** Программы, которыми не пользуется ни одна копия. Прежняя версия хранится, пока к ней можно вернуться. */
export async function sweepReleases(): Promise<string[]> {
  const keep = new Set<string>([await quiet('/usr/bin/readlink', [TOOL]).then((x) => x?.split('/').at(-1) ?? '')]);
  for (const s of await listSites()) {
    keep.add(await versionOf(s.name));
    const state = await readFile(`${VAR}/${s.name}/state/state.json`, 'utf8').then((x) => JSON.parse(x) as { previous?: { version: string } | null; job?: Job | null }, () => null);
    if (state?.previous) keep.add(state.previous.version);
    // Пока идёт обновление, новая программа ещё ничья.
    if (state?.job && !state.job.result) keep.add(state.job.to);
  }
  const old = (await releasesHere()).filter((v) => !keep.has(v)).sort(compareVersions);
  // Самая новая могла только что распаковаться для соседней копии.
  const newest = (await releasesHere()).sort(compareVersions).at(-1);
  const extra = old.filter((v) => v !== newest);
  for (const v of extra) await rm(`${RELEASES}/${v}`, { recursive: true, force: true });
  return extra;
}

// ——— Передать данные компании целиком ———

const PACKED = /^(meta\.json|db\.dump|secret\.key|site\.json|files\/[0-9a-f]{2}\/[0-9a-f-]{36})$/;
/** Одна копия одним файлом: база, файлы, ключ. Её принимает crm new --from на любом сервере. */
export async function exportSite(name: string, to: string): Promise<number> {
  const h = await handsOf(await loadSite(name));
  const made = await makeBackup(h, 'hand');
  const dir = resolve(h.paths.backups, made.id);
  await writeFile(resolve(dir, 'site.json'), JSON.stringify({ url: (await loadSite(name)).url }), { mode: 0o600 });
  const gz = createGzip({ level: 1 });
  const out = createWriteStream(to, { flags: 'wx', mode: 0o600 });
  gz.pipe(out);
  const put = async (x: Buffer) => void (x.length && !gz.write(x) && (await once(gz, 'drain')));
  const names = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => resolve(e.parentPath, e.name).slice(dir.length + 1)).filter((x) => PACKED.test(x));
  // Описание идёт первым: по нему виден размер и версия.
  for (const path of names.sort((a, b) => Number(b === 'meta.json') - Number(a === 'meta.json') || (a < b ? -1 : 1))) {
    const { size } = await stat(resolve(dir, path));
    await put(tarHeader(path, size));
    for await (const part of createReadStream(resolve(dir, path))) await put(part as Buffer);
    await put(tarPad(size));
  }
  await put(TAR_END);
  gz.end();
  await finished(out);
  return (await stat(to)).size;
}
/** Раскладывает присланный файл в папку копий. Имена внутри чужие, поэтому принимаются только известные. */
async function unpackSite(file: string, backups: string): Promise<{ meta: Meta; url: string | null }> {
  const part = resolve(backups, `in-${randomBytes(4).toString('hex')}.part`);
  await mkdir(part, { recursive: true, mode: 0o700 });
  try {
    await readTar(createReadStream(file).pipe(createGunzip()), (e) => {
      if (!PACKED.test(e.path)) throw bad('Это не файл с данными CRM: внутри лишнее');
      const at = resolve(part, e.path);
      let f: Awaited<ReturnType<typeof open>> | null = null;
      const ready = async () => {
        if (!f) {
          await mkdir(resolve(at, '..'), { recursive: true, mode: 0o700 });
          f = await open(at, 'wx', 0o600);
        }
        return f;
      };
      return { data: async (x) => (await ready()).writeFile(x), end: async () => (await ready()).close() };
    });
    const meta = await metaOf(part);
    const url = await readFile(resolve(part, 'site.json'), 'utf8').then((x) => (JSON.parse(x) as { url: string }).url, () => null);
    if (!BACKUP_ID.test(meta.id)) throw bad('Файл с данными CRM испорчен');
    await rm(resolve(part, 'site.json'), { force: true });
    await sh('/usr/bin/mv', ['--', part, resolve(backups, meta.id)]);
    return { meta, url };
  } catch (e) {
    await rm(part, { recursive: true, force: true });
    throw e;
  }
}
/** Заполняет только что созданную копию данными из файла. Возвращает прежний адрес: если он другой, старые ключи входа работать не будут. */
export async function importSite(name: string, file: string): Promise<{ job: Job; url: string | null }> {
  const s = await loadSite(name);
  const h = await handsOf(s);
  const { meta, url } = await unpackSite(file, h.paths.backups);
  const state = new State(h);
  await state.saveBackups([{ id: meta.id, at: meta.at, version: meta.version, kind: meta.kind, bytes: meta.dump.bytes + meta.files.bytes, tried: null, away: null }, ...(await state.backups()).filter((b) => b.id !== meta.id)]);
  return { job: await restore(h, { backup: meta.id }), url };
}

/** Кладёт программу из проверенного архива для всех копий сразу и ставит её инструментом, если она новее. */
export async function useTool(version: string): Promise<void> {
  const now = (await quiet('/usr/bin/readlink', [TOOL]))?.split('/').at(-1);
  if (now && compareVersions(version, now) <= 0) return;
  await relink(TOOL, `releases/${version}`);
  await placeUnits();
}
export const fingerprint = async (file: string): Promise<string> => createHash('sha256').update(await readFile(file)).digest('hex');
