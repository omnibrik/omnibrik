// Готов ли выпуск к выходу: node server/scripts/release/signed.ts папка 1.3.0
// Подпись сделана ключом проекта, файл цел, список версий его называет, а программа внутри та же, что в этом коде.
// Спрашивают двое: команда отправки на компьютере владельца и GitHub перед тем, как открыть выпуск всем.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RELEASE_KEYS } from '@crm/shared/upgrade/keys';
import { needWhole, openRelease, readFeed, type Release } from '../../src/modules/system/release.ts';
import { filesIn, PROGRAM, SOURCE, sourceSum } from './stage.ts';

/** Эти файлы сборка меняет сама: вписывает номер версии и открытый ключ. */
const EDITED = ['package.json', 'server/package.json', 'shared/package.json', 'deploy/install.sh'];
export const FEED = 'versions.json';
export const fileOf = (version: string): string => `crm-${version}.tar`;

/** Чем программа в архиве отличается от кода в папке. Пусто: ничем. */
export function otherCode(files: Release['files'], root: string): string[] {
  const here = new Map([...filesIn(root, PROGRAM)].filter(([path]) => !EDITED.includes(path)));
  const inside = Object.keys(files).filter((path) => !EDITED.includes(path) && PROGRAM.some((x) => path === x || path.startsWith(`${x}/`)));
  const sum = (body: Buffer | string) => createHash('sha256').update(body).digest('hex');
  const changed = [...here].filter(([path, at]) => files[path]?.[1] !== sum(readFileSync(at))).map(([path]) => path);
  // Выпуски до 1.2.0 включительно суммы ещё не несут.
  const source = files[SOURCE] && files[SOURCE][1] !== sum(sourceSum(root)) ? ['интерфейс (web) или package-lock.json'] : [];
  return [...source, ...[...changed, ...inside.filter((path) => !here.has(path))].sort()];
}
export async function needReady(dir: string, version: string, root: string, keys = RELEASE_KEYS): Promise<Release> {
  const at = resolve(dir, fileOf(version));
  const feedAt = resolve(dir, FEED);
  for (const x of [at, feedAt]) if (!existsSync(x)) throw new Error(`Нет файла ${x}. Сначала соберите выпуск: npm run release -- ${version}`);
  const r = await openRelease(at, keys);
  await needWhole(at, r);
  if (r.info.version !== version) throw new Error(`Внутри ${fileOf(version)} лежит версия ${r.info.version}`);
  const listed = readFeed(readFileSync(feedAt, 'utf8'), keys).releases[0];
  const sum = createHash('sha256').update(readFileSync(at)).digest('hex');
  if (listed?.version !== version || listed.file !== fileOf(version) || listed.sha256 !== sum) throw new Error(`${FEED} называет другой файл. Соберите выпуск заново: npm run release -- ${version}`);
  const other = otherCode(r.info.files, root);
  if (other.length) throw new Error(`Архив собран из другого кода. Отличаются: ${other.slice(0, 8).join(', ')}${other.length > 8 ? ` и ещё ${other.length - 8}` : ''}. Соберите выпуск заново: npm run release -- ${version}`);
  return r.info;
}

if (import.meta.main) {
  const [dir = '', version = ''] = process.argv.slice(2);
  try {
    await needReady(resolve(dir), version, resolve(import.meta.dirname, '../../..'));
    console.log(`Выпуск ${version}: подпись верна, файл цел, код тот же`);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
