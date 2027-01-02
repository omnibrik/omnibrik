// Файл выпуска: подпись, целостность, подходит ли версия, список выпусков по адресу, разбор CHANGELOG.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { compareVersions, isFix, NEWS_FILES, newsFor, parseNews, sameNews } from '@crm/shared/upgrade/system';
import { put } from '../../deploy/lib/hands.ts';
import { needPath, needWhole, openRelease, readFeed, unpack, writeFeed } from '../src/modules/system/release.ts';
import { LIST, signBridges } from '../scripts/release/bridges.ts';
import { needBridges, needPages } from '../scripts/release/make.ts';
import { packRelease, type Pack } from '../scripts/release/pack.ts';
import { newKey } from './upgrade-kit.ts';

let dir: string;
const [own, alien] = [newKey(), newKey()];
const pack = (o: Partial<Pack> = {}): Pack => ({
  version: '1.1.0', date: '2027-01-01', from: '1.0.0', platform: 'linux-x64', node: '26.0.0', news: { ru: [{ version: '1.1.0', date: '2027-01-01', about: 'Проверка', parts: [] }] }, migrations: [], links: {},
  files: new Map<string, string | Buffer>([['server/src/main.ts', Buffer.from('console.log(1)')], [`${'папка/'.repeat(12)}файл.txt`, Buffer.from('длинное имя')], ['node/bin/node', Buffer.alloc(3000, 7)], ['empty', Buffer.alloc(0)]]),
  exec: (p) => p === 'node/bin/node', install: Buffer.from('#!/bin/sh\n'), ...o,
});
const at = (name: string) => resolve(dir, name);
before(() => { dir = mkdtempSync(resolve(import.meta.dirname, '.files-')); });
after(() => rmSync(dir, { recursive: true, force: true }));

test('подписанный архив раскладывается байт в байт, тот же состав даёт тот же архив', async () => {
  const a = await packRelease(pack(), at('a.tar'), own.secret);
  const b = await packRelease(pack(), at('b.tar'), own.secret);
  assert.equal(a.sha256, b.sha256);
  const r = await openRelease(at('a.tar'), [own.open]);
  await needWhole(at('a.tar'), r);
  await unpack(at('a.tar'), r, at('program'));
  assert.equal(readFileSync(at('program/server/src/main.ts'), 'utf8'), 'console.log(1)');
  assert.equal(readFileSync(at(`program/${'папка/'.repeat(12)}файл.txt`), 'utf8'), 'длинное имя');
  assert.equal(readFileSync(at('program/empty')).length, 0);
});

test('чужая, испорченная и пустая подпись, поменянный файл, оборванная загрузка: архив отклонён', async () => {
  await packRelease(pack(), at('own.tar'), own.secret);
  const stranger = /Подпись не сходится/;
  await packRelease(pack(), at('alien.tar'), alien.secret);
  await assert.rejects(openRelease(at('alien.tar'), [own.open]), stranger);
  await assert.rejects(openRelease(at('own.tar'), []), /нет ключа выпусков/);
  const body = readFileSync(at('own.tar'));
  const edit = (name: string, change: (x: Buffer) => Buffer) => writeFileSync(at(name), change(Buffer.from(body)));
  // Одна буква в описании: другая версия, другая сумма, другой файл.
  edit('info.tar', (x) => { const i = x.indexOf('"version":"1.1.0"'); x[i + 13] = 0x32; return x; });
  await assert.rejects(openRelease(at('info.tar'), [own.open]), stranger);
  const { payload } = await openRelease(at('own.tar'), [own.open]);
  edit('files.tar', (x) => { x[payload.from + (payload.size >> 1)] ^= 1; return x; });
  const r = await openRelease(at('files.tar'), [own.open]);
  await assert.rejects(needWhole(at('files.tar'), r), /скачался с ошибкой/);
  edit('cut.tar', (x) => x.subarray(0, 700));
  await assert.rejects(openRelease(at('cut.tar'), [own.open]), /не файл выпуска|скачался не целиком/);
  writeFileSync(at('text.tar'), 'привет');
  await assert.rejects(openRelease(at('text.tar'), [own.open]), /не файл выпуска/);
});

test('из папки программы архив не выходит', async () => {
  await assert.rejects(async () => {
    await packRelease(pack({ files: new Map([['../evil', Buffer.from('x')]]) }), at('evil.tar'), own.secret);
    await openRelease(at('evil.tar'), [own.open]);
  });
});

test('файл состояния меняется и тогда, когда его в этот миг читают', async () => {
  const at = resolve(dir, 'state.json');
  await put(at, 'прежнее');
  const reader = await open(at, 'r');
  const closed = new Promise((done) => setTimeout(done, 400)).then(() => reader.close());
  await put(at, 'новое');
  await closed;
  assert.equal(readFileSync(at, 'utf8'), 'новое');
  assert.deepEqual(readdirSync(dir).filter((x) => x.startsWith('state.json')), ['state.json'], 'временных файлов не осталось');
});

test('какой версией можно обновиться', () => {
  const to = (version: string, from = '1.0.0', platform = 'linux-x64') => () => needPath({ version, from, platform }, '1.2.0', 'linux-x64');
  to('1.2.1')();
  to('3.0.0', '1.2.0')();
  assert.throws(to('1.2.0'), /уже стоит/);
  assert.throws(to('1.1.9'), /Стоит более новая версия 1\.2\.0/);
  assert.throws(to('2.0.0', '1.5.0'), /Сначала поставьте 1\.5\.0/);
  assert.throws(to('1.3.0', '1.0.0', 'linux-arm64'), /для другой системы/);
  assert.deepEqual(['1.10.0', '1.9.3', '1.9.10'].sort(compareVersions), ['1.9.3', '1.9.10', '1.10.0']);
  assert.deepEqual([isFix('1.4.2', '1.4.3'), isFix('1.4.2', '1.5.0'), isFix('1.4.2', '1.4.1')], [true, false, false]);
});

test('список выпусков читается только со своей подписью', () => {
  const text = writeFeed({ product: 'crm', releases: [{ version: '1.1.0', date: '2027-01-01', from: '1.0.0', platform: 'linux-x64', file: 'crm-1.1.0.tar', bytes: 10, sha256: 'a'.repeat(64) }], news: {} }, own.secret);
  assert.equal(readFeed(text, [own.open]).releases[0].version, '1.1.0');
  assert.throws(() => readFeed(text, [alien.open]), /Подпись не сходится/);
  assert.throws(() => readFeed(text.replace('1.1.0', '9.9.9'), [own.open]), /Подпись не сходится/);
  assert.throws(() => readFeed('<html>', [own.open]), /нет списка выпусков/);
});

test('CHANGELOG разбирается, а ошибки в нём названы строкой', () => {
  const { news, wrong } = parseNews('# Что нового\n\n## 1.1.0, 2027-02-01\n\nКоротко.\n\n### Новое\n- Первое\n  и продолжение\n- Второе\n\n### Нужно сделать\n- Ничего\n\n## 1.0.0, 2027-01-01\nПервый выпуск.\n');
  assert.deepEqual(wrong, []);
  assert.deepEqual(news[0], { version: '1.1.0', date: '2027-02-01', about: 'Коротко.', parts: [{ kind: 'new', items: ['Первое и продолжение', 'Второе'] }, { kind: 'todo', items: ['Ничего'] }] });
  assert.match(parseNews('## 1.0.0\n### Разное\n- x').wrong.join('\n'), /строка 1.*\n.*строка 2: раздел «Разное»/);
});

test('команды установки на всех страницах называют одну версию, и команда выпуска это проверяет', () => {
  const [, version] = /releases\/download\/v(\d+\.\d+\.\d+)\/crm-\1\.tar/.exec(readFileSync(resolve(import.meta.dirname, '../../docs/ru/server.md'), 'utf8'))!;
  needPages(version);
  assert.throws(() => needPages('99.0.0'), /называют не 99\.0\.0: docs\/ru\/server\.md, docs\/en\/server\.md, deploy\/README\.ru\.md, deploy\/README\.md/);
});

test('выпуск без подписанного списка мостов не собирается: с ним новые версии мостов не поставил бы никто', async () => {
  const list = async (no: number, key = own) => signBridges({ ...LIST, no, at: '2027-01-01' }, key.secret);
  await needBridges(await list(LIST.no), [own.open]);
  await needBridges(await list(LIST.no + 1), [own.open]);
  for (const text of [null, 'мусор', await list(LIST.no, alien)]) await assert.rejects(needBridges(text, [own.open]), /bridges\.ts --send/);
  await assert.rejects(needBridges(await list(LIST.no, alien), [own.open]), /Подпись списка мостов не сходится/);
  // LIST дописали, а подписать заново забыли.
  await assert.rejects(needBridges(await list(LIST.no), [own.open], LIST.no + 1), new RegExp(`Подписан список мостов ${LIST.no}, а в LIST уже ${LIST.no + 1}\\. Запустите`));
  // В пробной сборке и в проверках проекта этого файла может не быть.
  const source = readFileSync(resolve(import.meta.dirname, '../scripts/release/make.ts'), 'utf8');
  assert.match(source, /if \(!trial\) \{\s*needPages\(version\);[^}]*await needBridges\(/);
});

test('список изменений на двух языках: одни и те же версии, разделы и число пунктов', () => {
  const [en, ru] = [NEWS_FILES.en, NEWS_FILES.ru].map((f) => parseNews(readFileSync(resolve(import.meta.dirname, '../..', f), 'utf8')));
  assert.deepEqual([...en.wrong, ...ru.wrong], []);
  assert.deepEqual(sameNews(en.news, ru.news), [], 'CHANGELOG.md и CHANGELOG.ru.md расходятся');
  const short = parseNews('## 1.0.0, 2027-01-01\n### New\n- One').news;
  assert.deepEqual(sameNews(short, parseNews('## 1.0.0, 2027-01-01\n### Новое\n- Раз\n- Два').news), ['1.0.0, 2027-01-01; new: 1 ≠ 1.0.0, 2027-01-01; new: 2']);
  assert.equal(newsFor({ en: short }, 'ru'), short, 'нет русского: английский');
});
