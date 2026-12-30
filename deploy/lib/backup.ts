// Полная копия: база, файлы и ключ шифрования. Без ключа секреты из базы не прочитать, поэтому они всегда вместе.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { phrase, tr } from '@crm/shared/i18n';
import { BACKUP_ID, compareVersions, keptBackups, type Backup, type BackupKind, type CheckLine } from '@crm/shared/upgrade/system';
import { AppError, bad } from '../../server/src/core/errors.ts';
import { swap } from '../../server/src/core/swap.ts';
import type { SystemRules } from '../../server/src/modules/system/rules.ts';
import { compare, type Measure } from '../../server/src/modules/system/measure.ts';
import { copyForeign, get, isDir, put, State, wordsOf, type Hands } from './hands.ts';

export interface Meta {
  format: 1;
  id: string;
  at: string;
  version: string;
  kind: BackupKind;
  site: string;
  /** Что было в системе в миг копии: по этому её и проверяют. */
  measure: Measure;
  dump: { bytes: number; sha256: string };
  files: { count: number; bytes: number };
}
const stamp = (d: Date) => d.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
export const dirOf = (h: Hands, id: string): string => {
  if (!BACKUP_ID.test(id)) throw bad('Такой копии нет');
  return resolve(h.paths.backups, id);
};
export async function metaOf(dir: string): Promise<Meta> {
  const m = await get<Meta>(resolve(dir, 'meta.json'));
  if (!m) throw bad('Копия не найдена или испорчена: в ней нет описания');
  if (m.format > 1) throw bad('Эту копию сделала более новая версия CRM. Сначала поставьте её');
  return m;
}
async function sum(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const part of createReadStream(file)) hash.update(part as Buffer);
  return hash.digest('hex');
}

const NAME = /^[0-9a-f-]{36}$/;
/** Файлы CRM лежат под случайными именами и никогда не меняются, поэтому прошлая копия и новая держат один и тот же файл на диске. */
async function copyFiles(from: string, to: string, last: string | null): Promise<Meta['files']> {
  let [count, bytes] = [0, 0];
  await mkdir(to, { recursive: true, mode: 0o700 });
  for (const part of (await readdir(from).catch(() => [])).filter((x) => /^[0-9a-f]{2}$/.test(x))) {
    if (!(await isDir(resolve(from, part)))) continue;
    await mkdir(resolve(to, part), { mode: 0o700 });
    for (const e of await readdir(resolve(from, part), { withFileTypes: true })) {
      if (!e.isFile() || !NAME.test(e.name)) continue;
      const [a, b] = [resolve(from, part, e.name), resolve(to, part, e.name)];
      const s = await lstat(a).catch(() => null);
      // Уборка могла стереть брошенный файл прямо сейчас.
      if (!s) continue;
      const old = last && resolve(last, 'files', part, e.name);
      const same = old && (await stat(old).catch(() => null))?.size === s.size;
      if (!same || !(await link(old, b).then(() => true, () => false))) await copyForeign(a, b);
      count++;
      bytes += s.size;
    }
  }
  return { count, bytes };
}

/** Делает копию рабочей базы на ходу или прежней базы, которая уже никому не нужна. */
export async function makeBackup(h: Hands, kind: BackupKind, o: { base?: string; version?: string; measure?: Measure } = {}): Promise<Backup> {
  const at = new Date();
  const id = `${stamp(at)}-${kind}`;
  const state = new State(h);
  const part = resolve(h.paths.backups, `${id}.part`);
  const list = await state.backups();
  const tell = (b: { ok: boolean; bytes: number | null; error: string | null }) => put(resolve(h.paths.data, 'backup.json'), JSON.stringify({ at: at.toISOString(), ...b }), 0o600, h.give);
  try {
    if (list.some((b) => b.id === id)) throw bad('Копия только что сделана. Повторите через минуту');
    await rm(part, { recursive: true, force: true });
    await mkdir(part, { recursive: true, mode: 0o700 });
    const dump = resolve(part, 'db.dump');
    let measure = o.measure;
    let version = o.version;
    if (o.base) await h.base.dump(o.base, dump);
    else {
      const held = await h.hold(await h.current(), h.names.main);
      [measure, version] = [held.measure, held.version];
      try {
        await h.base.dump(h.names.main, dump, held.snapshot);
      } finally {
        await held.release();
      }
    }
    const files = await copyFiles(resolve(h.paths.data, 'files'), resolve(part, 'files'), list[0] ? resolve(h.paths.backups, list[0].id) : null);
    await copyForeign(resolve(h.paths.data, 'secret.key'), resolve(part, 'secret.key'), 1000).catch(() => {});
    const meta: Meta = { format: 1, id, at: at.toISOString(), version: version!, kind, site: h.site, measure: measure!, dump: { bytes: (await stat(dump)).size, sha256: await sum(dump) }, files };
    await writeFile(resolve(part, 'meta.json'), JSON.stringify(meta), { mode: 0o600 });
    await swap(part, resolve(h.paths.backups, id));
    const made: Backup = { id, at: meta.at, version: meta.version, kind, bytes: meta.dump.bytes + files.bytes, tried: null, away: null };
    await state.saveBackups([made, ...list]);
    await tell({ ok: true, bytes: made.bytes, error: null });
    return made;
  } catch (e) {
    await rm(part, { recursive: true, force: true }).catch(() => {});
    // Подробности увидит хозяин сервера, а в CRM попадёт только понятная причина.
    await tell({ ok: false, bytes: null, error: e instanceof AppError ? e.message : tr('Копия не сделалась, причина записана в журнале сервера') }).catch(() => {});
    throw e;
  }
}
/**
 * Копии, которые человек положил в папку сам: перенёс с другого сервера или вернул со второго места. Попали в список, и восстановить их можно кнопкой.
 * Для службы они сделаны вручную: по сроку такие не удаляются, иначе старая копия исчезла бы раньше, чем её успели восстановить.
 */
export async function adopt(h: Hands): Promise<void> {
  const state = new State(h);
  const list = await state.backups();
  const fresh: Backup[] = [];
  for (const id of await readdir(h.paths.backups).catch(() => [])) {
    if (!BACKUP_ID.test(id) || list.some((b) => b.id === id)) continue;
    const dir = resolve(h.paths.backups, id);
    const meta = (await isDir(dir)) ? await metaOf(dir).catch(() => null) : null;
    // Папка ещё копируется: она попадёт в список в следующий раз.
    if (meta?.id !== id || (await stat(resolve(dir, 'db.dump')).catch(() => null))?.size !== meta.dump.bytes) continue;
    fresh.push({ id, at: meta.at, version: meta.version, kind: 'hand', bytes: meta.dump.bytes + meta.files.bytes, tried: null, away: null });
    h.log(tr('Нашлась принесённая копия {id}: её можно восстановить на странице «Обновления и копии»', { id }));
  }
  if (!fresh.length) return;
  await state.saveGone((await state.gone()).filter((x) => !fresh.some((b) => b.id === x.id)));
  await state.saveBackups([...list, ...fresh]);
}
async function mark(h: Hands, id: string, change: Partial<Backup>): Promise<void> {
  const state = new State(h);
  await state.saveBackups((await state.backups()).map((b) => (b.id === id ? { ...b, ...change } : b)));
}

/** Целы ли файлы копии. */
export async function needIntact(dir: string, meta: Meta): Promise<void> {
  const dump = resolve(dir, 'db.dump');
  const s = await stat(dump).catch(() => null);
  if (s?.size !== meta.dump.bytes || (await sum(dump)) !== meta.dump.sha256) throw bad('Копия испорчена: файл базы не сходится с записанной суммой');
}
/** Временная папка данных для проверки: настоящих файлов в ней нет, а ключ нужен, чтобы открыть секреты. */
export async function trialData(h: Hands, dir: string): Promise<string> {
  const data = resolve(h.paths.temp, 'trial');
  await rm(data, { recursive: true, force: true });
  await mkdir(data, { recursive: true, mode: 0o700 });
  await copyFile(resolve(dir, 'secret.key'), resolve(data, 'secret.key')).catch(() => {});
  await chmod(data, 0o700);
  await h.give(data);
  return data;
}
/** Восстанавливает копию во временную базу и делает с ней что нужно. База и папка потом убираются в любом случае. */
export async function withTrial<T>(h: Hands, dir: string, work: (data: string) => Promise<T>): Promise<T> {
  const { trial } = h.names;
  await h.base.drop(trial);
  try {
    const data = await trialData(h, dir);
    await h.base.create(trial);
    await h.base.load(trial, resolve(dir, 'db.dump'));
    return await work(data);
  } finally {
    await h.base.drop(trial).catch((e) => h.log(String(e)));
    await rm(resolve(h.paths.temp, 'trial'), { recursive: true, force: true });
  }
}
/** Настоящая проверка копии: восстановить отдельно и сверить с тем, что было в системе в тот миг. */
export async function tryBackup(h: Hands, id: string): Promise<CheckLine[]> {
  const dir = dirOf(h, id);
  try {
    const meta = await metaOf(dir);
    await needIntact(dir, meta);
    const lines = await withTrial(h, dir, async (data) => compare(meta.measure, (await h.run<{ measure: Measure }>(meta.version, h.names.trial, ['measure'], { data })).measure));
    const wrong = lines.find((x) => !x.ok);
    if (wrong) throw new AppError(409, 'differs', tr(wrong.text.text, wrong.text.params));
    await mark(h, id, { tried: { at: new Date().toISOString(), ok: true, error: null } });
    return lines;
  } catch (e) {
    await mark(h, id, { tried: { at: new Date().toISOString(), ok: false, error: wordsOf(e) } });
    throw e;
  }
}
/** На другой диск или сервер. Не вышло: сама копия цела, об этом говорит отдельная отметка. */
export async function sendAway(h: Hands, id: string): Promise<void> {
  if (!h.away) return;
  const at = new Date().toISOString();
  const state = new State(h);
  const since = Date.now() - h.away.hold * 86_400_000;
  const gone = (await state.gone()).filter((x) => Date.parse(x.at) <= since).map((x) => x.id);
  try {
    await h.away.send(gone);
    if (gone.length) await state.saveGone((await state.gone()).filter((x) => !gone.includes(x.id)));
    await mark(h, id, { away: { at, ok: true, error: null } });
  } catch (e) {
    h.log(String((e as Error).stack ?? e));
    await mark(h, id, { away: { at, ok: false, error: e instanceof AppError ? wordsOf(e) : phrase('Не удалось отправить копию на другой диск или сервер. Причина в журнале службы') } });
  }
}

/** Пора ли проверять эту копию восстановлением. */
export function shouldTry(rule: SystemRules['try'], list: Backup[], now = Date.now()): boolean {
  if (rule !== 'week') return rule === 'each';
  return !list.some((b) => b.tried?.ok && now - Date.parse(b.tried.at) < 7 * 86_400_000);
}
/** Какие копии больше не нужны. Сделанные вручную убирает только человек, последние целые остаются, даже если срок вышел. */
export function outdated(list: Backup[], rules: Pick<SystemRules, 'days' | 'months' | 'keepBack'>, previous: string | null, now = Date.now()): string[] {
  const age = (b: Backup) => (now - Date.parse(b.at)) / 86_400_000;
  // За каждый месяц остаётся первая его копия.
  const first = new Map<string, string>();
  for (const b of [...list].sort((x, y) => (x.id < y.id ? -1 : 1))) if (b.kind === 'daily' && !first.has(b.at.slice(0, 7))) first.set(b.at.slice(0, 7), b.id);
  const kept = keptBackups(list, previous);
  return list.filter((b) => {
    if (b.kind === 'hand' || kept.includes(b.id)) return false;
    if (b.kind !== 'daily') return age(b) > rules.keepBack;
    if (age(b) <= rules.days) return false;
    return first.get(b.at.slice(0, 7)) !== b.id || rules.months === null || age(b) > rules.months * 31;
  }).map((b) => b.id);
}
export async function dropBackups(h: Hands, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const state = new State(h);
  const list = await state.backups();
  const at = new Date().toISOString();
  // Со второго места уйдут позже, и только свои: номер, которого система не знает, туда не попадёт.
  await state.saveGone([...(await state.gone()), ...list.filter((b) => ids.includes(b.id)).map((b) => ({ id: b.id, at }))]);
  await state.saveBackups(list.filter((b) => !ids.includes(b.id)));
  for (const id of ids) await rm(dirOf(h, id), { recursive: true, force: true });
}
/** Программы, к которым больше незачем возвращаться. Версии, стоящие у других копий на этом сервере, учитывает вызывающий. */
export const oldPrograms = (all: string[], keep: string[]): string[] => all.filter((v) => !keep.includes(v)).sort(compareVersions);
