// Новые версии: что в них нового и как получить файл выпуска. Откуда они берутся, решает source.ts.
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, stat, truncate } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHash, randomUUID } from 'node:crypto';
import { lang, phrase, tr } from '@crm/shared/i18n';
import { compareVersions, isFix, needsCare, newsFor, type AllNews, type ReleaseView } from '@crm/shared/upgrade/system';
import { AppError, bad, conflict } from '../../core/errors.ts';
import { notify, push } from '../../core/events.ts';
import { swap } from '../../core/swap.ts';
import type { Db, Sql } from '../../db.ts';
import { tellWhom } from './people.ts';
import { MAX_RELEASE, needPath, needWhole, openRelease, PLATFORM, readFeed, type Feed } from './release.ts';
import { releaseName, releasesDir } from './service.ts';
import { askFeed, askFile, fileUrl, loadSource, loadToken, pageUrl, placeOf } from './source.ts';
import { ownVersion } from './version.ts';

/** Что узнали в прошлый раз. Лежит в settings, а не в памяти: процессов несколько. */
interface Known {
  checkedAt?: string;
  error?: string | null;
  feed?: Feed | null;
  /** О какой версии уже сказали. */
  told?: string;
}
export const loadKnown = async (db: Db): Promise<Known> => (await db<{ value: Known }[]>`select value from settings where key = 'system_known'`)[0]?.value ?? {};
const saveKnown = (db: Db, k: Known) => db`insert into settings (key, value) values ('system_known', ${db.json(k as never)}) on conflict (key) do update set value = settings.value || excluded.value`;

/** Ключи и система подменяются только в проверках. */
export const trust: { keys?: string[]; platform: string } = { platform: PLATFORM };

/** Узнаёт, что вышло. */
export async function look(sql: Sql): Promise<void> {
  const source = await loadSource(sql);
  const place = placeOf(source);
  if (!place) throw bad('Откуда узнавать о новых версиях, не выбрано. Выберите это внизу страницы или загрузите файл выпуска');
  const checkedAt = new Date().toISOString();
  // Пока шёл ответ, могли выбрать другое место: этот ответ уже не про него.
  const keep = async (k: Known) => void ((await loadSource(sql)) === source && (await saveKnown(sql, { checkedAt, ...k })));
  try {
    await keep({ error: null, feed: readFeed(await askFeed(place, await loadToken(sql)), trust.keys) });
  } catch (e) {
    await keep({ error: e instanceof AppError ? e.message : tr('Адрес выпусков не ответил') });
    if (e instanceof AppError) throw e;
    throw bad('Адрес выпусков не ответил');
  }
  const r = await newest(sql, undefined, true);
  if (!r) return;
  await sql.begin(async (tx) => {
    const { told } = await loadKnown(tx);
    if (told === r.version) return;
    await saveKnown(tx, { told: r.version });
    await notify(tx, await tellWhom(tx), phrase('Вышла версия {version}. Нажмите, чтобы посмотреть, что в ней нового, и обновить CRM', { version: r.version }), '/settings/system?update', 'system');
    // Строка «Обновить до …» встаёт в меню открытых вкладок сразу, без перезагрузки.
    push('all', 'system');
  });
}

interface Local {
  version: string;
  date: string;
  news: AllNews;
  bytes: number;
  from: string;
}
const opened = new Map<string, Local>();
/** Файлы выпусков, которые уже лежат на сервере и подписаны верно. */
async function onDisk(): Promise<Local[]> {
  const out: Local[] = [];
  for (const name of await readdir(releasesDir()).catch(() => [])) {
    if (!/^crm-\d+\.\d+\.\d+\.tar$/.test(name)) continue;
    const at = resolve(releasesDir(), name);
    const s = await stat(at).catch(() => null);
    if (!s) continue;
    const key = `${name}:${s.size}:${s.mtimeMs}`;
    let r = opened.get(key);
    if (!r) {
      const { info } = (await openRelease(at, trust.keys).catch(() => null)) ?? {};
      if (!info || releaseName(info.version) !== name || info.platform !== trust.platform) continue;
      r = { version: info.version, date: info.date, news: info.news, bytes: s.size, from: info.from };
      opened.set(key, r);
    }
    out.push(r);
  }
  return out;
}
/**
 * Самая новая версия, на которую можно перейти отсюда.
 * any: назвать и ту, чей файл собран для другой системы. Кнопкой её не поставить, но сказать о ней надо: обновляют тогда образ или папку с программой.
 */
export async function newest(db: Db, wanted?: string, any = false): Promise<(ReleaseView & { from: string }) | null> {
  const now = ownVersion().version;
  const { feed } = await loadKnown(db);
  const place = placeOf(await loadSource(db));
  const local = await onDisk();
  const here = (feed?.releases ?? []).filter((r) => r.platform === trust.platform);
  const list: (Local & { platform?: string })[] = [
    ...local, ...here.filter((r) => !local.some((x) => x.version === r.version)).map((r) => ({ ...r, news: feed!.news })),
    ...(any && feed ? feed.releases.filter((r) => ![...local, ...here].some((x) => x.version === r.version)).map((r) => ({ ...r, news: feed.news })) : []),
  ];
  const other = (r: { platform?: string }) => (r.platform && r.platform !== trust.platform ? { their: r.platform, ours: trust.platform } : null);
  const fits = list.filter((r) => compareVersions(r.version, now) > 0 && compareVersions(now, r.from) >= 0 && (!wanted || r.version === wanted)).sort((a, b) => Number(!!other(a)) - Number(!!other(b)) || compareVersions(b.version, a.version));
  const [r] = fits;
  if (!r) return null;
  const listed = feed?.releases.find((x) => x.version === r.version && x.platform === (r.platform ?? trust.platform));
  return {
    version: r.version, date: r.date, bytes: r.bytes, from: r.from, ready: local.includes(r), url: place && listed ? fileUrl(place, listed) : null, page: place && listed ? pageUrl(place, r.version) : null, other: other(r), care: needsCare(now, r.version), fix: isFix(now, r.version),
    news: newsFor(r.news, lang()).filter((n) => compareVersions(n.version, now) > 0 && compareVersions(n.version, r.version) <= 0).sort((a, b) => compareVersions(b.version, a.version)),
  };
}
/** Последнее исправление той же версии: только его можно поставить без человека. */
export async function newestFix(db: Db): Promise<string | null> {
  const now = ownVersion().version;
  const { feed } = await loadKnown(db);
  const all = [...(await onDisk()), ...(feed?.releases ?? []).filter((r) => r.platform === trust.platform)];
  return all.filter((r) => isFix(now, r.version) && compareVersions(now, r.from) >= 0).map((r) => r.version).sort(compareVersions).at(-1) ?? null;
}

/** Файл уже на диске: проверяет подпись и целостность и кладёт под понятным именем. */
async function accept(temp: string): Promise<string> {
  const r = await openRelease(temp, trust.keys);
  needPath(r.info, ownVersion().version, trust.platform);
  await needWhole(temp, r);
  await swap(temp, resolve(releasesDir(), releaseName(r.info.version)));
  return r.info.version;
}
const tooBig = () => new AppError(413, 'large', tr('Файл слишком большой для выпуска CRM'));
/** Принимает файл выпуска одним потоком. */
export async function keepRelease(body: Readable, cut: () => boolean = () => false, sha256?: string): Promise<string> {
  await mkdir(releasesDir(), { recursive: true, mode: 0o700 });
  const temp = resolve(releasesDir(), `${randomUUID()}.part`);
  try {
    const hash = createHash('sha256');
    await pipeline(body, async function* (parts) {
      for await (const x of parts as AsyncIterable<Buffer>) {
        hash.update(x);
        yield x;
      }
    }, createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
    if (cut()) throw tooBig();
    if (sha256 && hash.digest('hex') !== sha256) throw bad('Файл выпуска скачался с ошибкой. Скачайте его ещё раз');
    return await accept(temp);
  } finally {
    await rm(temp, { force: true });
  }
}
/**
 * Принимает файл кусками: прокси перед CRM редко пропускает сотню мегабайт за раз, а человеку видно, сколько уже загружено.
 * Повторить кусок можно: всё, что лежит дальше его начала, стирается. Последний кусок возвращает версию.
 */
export async function keepPart(id: string, at: number, last: boolean, body: Readable, cut: () => boolean): Promise<string | null> {
  await mkdir(releasesDir(), { recursive: true, mode: 0o700 });
  const temp = resolve(releasesDir(), `${id}.part`);
  const have = await stat(temp).then((s) => s.size, () => 0);
  if (at > have) throw conflict('Загрузка прервалась. Выберите файл ещё раз');
  if (at < have) await truncate(temp, at);
  await pipeline(body, createWriteStream(temp, { flags: 'a', mode: 0o600 }));
  const drop = () => rm(temp, { force: true });
  if (cut()) throw conflict('Загрузка прервалась. Выберите файл ещё раз');
  if ((await stat(temp)).size > MAX_RELEASE + 32 * 1024 * 1024) {
    await drop();
    throw tooBig();
  }
  if (!last) return null;
  return accept(temp).finally(drop);
}
/** Скачивает выпуск, если его ещё нет на сервере. */
export async function needRelease(db: Db, version: string): Promise<void> {
  if ((await onDisk()).some((r) => r.version === version)) return;
  const { feed } = await loadKnown(db);
  const r = feed?.releases.find((x) => x.version === version && x.platform === trust.platform);
  const place = placeOf(await loadSource(db));
  if (!r || !place) throw bad(tr('Файла версии {version} на сервере нет. Загрузите его', { version }));
  const res = await askFile(place, await loadToken(db), r, MAX_RELEASE);
  if (!res.body) throw bad('Адрес выпусков прислал пустой ответ');
  await keepRelease(Readable.fromWeb(res.body as never), undefined, r.sha256);
}
/** Файлы стоящей и более старых версий больше не нужны: программа уже разложена службой. */
export async function sweepFiles(now = ownVersion().version): Promise<void> {
  for (const name of await readdir(releasesDir()).catch(() => [])) {
    const m = /^crm-(\d+\.\d+\.\d+)\.tar$/.exec(name);
    const old = await stat(resolve(releasesDir(), name)).then((s) => Date.now() - s.mtimeMs > 86_400_000, () => false);
    if (m ? compareVersions(m[1], now) <= 0 : old) await rm(resolve(releasesDir(), name), { force: true });
  }
}
