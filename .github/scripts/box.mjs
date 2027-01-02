// Проходит обновление в настоящем Docker, как это сделал бы хозяин сервера: кнопка «Обновить», перезапуск, возврат прежней версии, новый образ, доступ администратора.
//   node .github/scripts/box.mjs key    до сборки образа: одноразовый ключ выпусков в код
//   node .github/scripts/box.mjs walk   когда система уже отвечает на http://localhost:4000
//   node .github/scripts/box.mjs old    сервер, который поставили давно и не трогали: образ и compose.yml вышедшей версии, а этот код приходит только кнопкой. Нужны метки выпусков: fetch-depth: 0
// Меняет код в папке и данные системы, поэтому запускать только на одноразовой машине.
import { execFileSync } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { publicOf } from '../../server/src/modules/system/release.ts';
import { packRelease } from '../../server/scripts/release/pack.ts';
import { filesIn, PROGRAM } from '../../server/scripts/release/stage.ts';
import { big, client, need, NEWS, numbers, passwordIn, step, withNews } from './client.mjs';

/** Переменные BOX_… нужны, чтобы пройти сам этот сценарий без Docker. */
const root = resolve(process.env.BOX_ROOT ?? resolve(import.meta.dirname, '../..'));
const KEY = process.env.CRM_TRIAL_KEY ?? join(tmpdir(), 'crm-box-key.pem');
/** Какие выпуски CRM считает своими. */
const TRUST = 'shared/src/upgrade/keys.ts';
const AT = process.env.BOX_URL ?? 'http://localhost:4000';
const DOCKER = (process.env.BOX_DOCKER ?? 'docker').split(' ');
/** Папка, где лежит compose.yml сервера. */
let home = root;
const run = (name, ...a) => execFileSync(name, a, { cwd: home, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 28 });
const docker = (...a) => run(DOCKER[0], ...DOCKER.slice(1), 'compose', ...a);
const inside = (...a) => docker('exec', '-T', 'crm', ...a);
const crm = client(AT);
const plus = numbers(root);

/** Первый вход и название: по нему потом видно, чьи это данные. Возвращает версию. */
async function enter(pass) {
  step('Вход и данные, которые нельзя потерять');
  const given = passwordIn(inside('cat', '/data/admin.txt'));
  await crm.login(given);
  await crm.call('POST', '/me/password', { current: given, next: pass });
  await crm.call('PUT', '/brand', { name: 'До обновления' });
  const s = await crm.system();
  need(s.managed && !s.off, `Стоит ${s.version}, служба обновлений есть`);
  return s.version;
}
/** Файл выпуска: этот код под новым номером, а собранное (зависимости, сайт, Node) берётся из образа. bring копирует оттуда папку. */
async function release(version, bring) {
  step(`Выпуск ${version} из файлов образа`);
  const temp = mkdtempSync(join(tmpdir(), 'crm-box-'));
  for (const [from, to] of [['/app/node_modules', 'node_modules'], ['/app/web/dist', 'dist'], ['/usr/local/bin/node', 'node']]) bring(from, join(temp, to));
  const files = filesIn(root, PROGRAM);
  for (const [path, at] of filesIn(temp, ['node_modules'])) if (!/^node_modules\/(\.bin|\.package-lock\.json|@crm)(\/|$)/.test(path)) files.set(path, at);
  for (const [path, at] of filesIn(temp, ['dist'])) files.set(`web/${path}`, at);
  if (existsSync(join(temp, 'node'))) files.set('node/bin/node', join(temp, 'node'));
  for (const file of Object.values(NEWS)) files.set(file, Buffer.from(withNews(root, file, version)));
  const file = join(temp, `crm-${version}.tar`);
  await packRelease({
    version, date: '2027-01-15', from: '1.0.0', platform: process.env.BOX_PLATFORM ?? `linux-${process.arch}`, node: process.versions.node, news: { en: [{ version, date: '2027-01-15', about: 'Check.', parts: [] }] },
    migrations: [], files, exec: (p) => p === 'node/bin/node', links: { 'node_modules/@crm/shared': '../../shared' }, install: Buffer.from(''),
  }, file, createPrivateKey(readFileSync(KEY)));
  return file;
}
async function press(file, from, to) {
  step('Файл идёт кусками, как со страницы');
  need((await crm.upload(file)) === to, `Подпись верна, это ${to}`);

  step(`Кнопка «Обновить»: ${from} → ${to}`);
  await crm.call('POST', '/system/asks', { kind: 'update', version: to });
  const closed = await crm.until(to);
  need(closed > 0, `Во время перехода отвечала страница «Обновляемся» (${closed})`);
  need((await crm.brand()) === 'До обновления', 'Данные на месте, вход остался');
  await sleep(4000);
  const after = await crm.system();
  need(after.job?.result === 'ok' && after.previous?.version === from && after.backups.some((b) => b.kind === 'update'), 'Работа закончена, копия прежней версии есть');
  await crm.call('PUT', '/brand', { name: 'После обновления' });

  step('Перезапуск и новый контейнер версию не теряют');
  docker('restart', 'crm');
  await crm.health();
  await crm.until(to, 1);
  docker('up', '--detach', '--force-recreate', '--no-build', '--wait', '--wait-timeout', '180', 'crm');
  await crm.until(to, 1);
  need((await crm.brand()) === 'После обновления', 'Данные на месте');
}
async function back(from, to, pass) {
  step(`Вернуть прежнюю версию: ${from} → ${to}`);
  await crm.call('POST', '/system/asks', { kind: 'back' });
  await crm.until(null);
  await crm.login(pass);
  need((await crm.version()) === to && (await crm.brand()) === 'До обновления', 'Вернулись и версия, и данные');
}

async function walk() {
  const [FIRST, NEXT, LAST] = [plus(0), plus(1), plus(2)];
  const PASS = `Proverka-${randomUUID()}`;
  need((await enter(PASS)) === FIRST, `Версия та же, что в списке изменений: ${FIRST}`);

  step('Права: CRM не может подменить программу и стереть копии');
  const who = inside('node', '-e', `const fs = require('fs'); for (const p of fs.readdirSync('/proc').filter((x) => +x && +x !== process.pid)) try { if (fs.readFileSync('/proc/' + p + '/cmdline', 'utf8').includes('server/src/main.ts')) console.log(/^Uid:\\s+(\\d+)/m.exec(fs.readFileSync('/proc/' + p + '/status', 'utf8'))[1]); } catch {}`).trim();
  need(who && who.split('\n').every((x) => x !== '0'), `CRM работает не от root (${who.replaceAll('\n', ', ')})`);
  const tries = docker('exec', '-T', '-u', 'node', 'crm', 'node', '-e', `const fs = require('fs'); const bad = []; for (const [n, f] of Object.entries({ 'папка службы': () => fs.writeFileSync('/data/system/x', ''), 'программа': () => fs.writeFileSync('/data/system/programs/x', ''), 'копии': () => fs.readdirSync('/backups'), 'переименовать службу': () => fs.renameSync('/data/system', '/data/system2') })) try { f(); bad.push(n); } catch {} console.log(bad.join(', '));`).trim();
  need(!tries, `Чужое для CRM закрыто${tries ? `, а открыто: ${tries}` : ''}`);

  await press(await release(NEXT, (from, to) => docker('cp', '-L', `crm:${from}`, to)), FIRST, NEXT);
  await back(NEXT, FIRST, PASS);

  step('Доступ администратору');
  const once = passwordIn(inside('node', 'deploy/box-work.ts', 'reset'));
  await crm.login(once);
  const last = `Snova-${randomUUID()}`;
  await crm.call('POST', '/me/password', { current: once, next: last });
  need(true, 'Одноразовый пароль подошёл');

  step('Копия по просьбе');
  await crm.call('POST', '/system/asks', { kind: 'backup' });
  let saved;
  for (let i = 0; i < 180 && !saved; i++, await sleep(1000)) saved = (await crm.system()).backups.find((b) => b.kind === 'hand' && b.tried?.ok)?.id;
  need(saved, 'Сделана и проверена восстановлением');

  step(`Новый образ: ${FIRST} → ${LAST}`);
  for (const f of Object.values(NEWS)) writeFileSync(resolve(root, f), withNews(root, f, LAST));
  // Порознь, как в справке: «up --build» в Compose 2.38 собирает новый образ, а контейнер оставляет прежний.
  docker('build', 'crm');
  docker('up', '--detach', '--wait', '--wait-timeout', '600', 'crm');
  await crm.until(LAST);
  need((await crm.brand()) === 'До обновления', 'Данные на месте');

  step('Сервера больше нет: новая установка и копия из папки');
  docker('down', '--volumes');
  docker('up', '--detach', '--no-build', '--wait', '--wait-timeout', '300');
  crm.forget();
  const fresh = passwordIn(inside('cat', '/data/admin.txt'));
  await crm.login(fresh);
  await crm.call('POST', '/me/password', { current: fresh, next: `Nova-${randomUUID()}` });
  need((await crm.brand()) !== 'До обновления', 'Новая система пустая');
  let kept;
  for (let i = 0; i < 180 && !kept; i++, await sleep(1000)) kept = (await crm.system()).backups.find((b) => b.id === saved);
  need(kept, `Копия ${saved} сама появилась в списке`);
  await crm.call('POST', '/system/asks', { kind: 'restore', backup: saved });
  await crm.until(null);
  await crm.login(last);
  need((await crm.brand()) === 'До обновления', 'Данные и вход вернулись');
  console.log('\nОбновление в Docker проходит от начала до конца');
}

/** Вышедшие до этого кода версии: самая первая с кнопкой, её образ старее всех, и последняя. */
function released() {
  const tags = (...a) => run('git', 'tag', ...a).split('\n').filter(Boolean);
  const here = tags('--points-at', 'HEAD');
  const all = tags('--list', 'v*', '--merged', 'HEAD', '--sort=version:refname').filter((t) => !here.includes(t));
  return [...new Set([all[0], all.at(-1)])].filter(Boolean);
}
/** Обещание проекта: чтобы перейти на новую версию, хватает кнопки на сайте. На сервере ничего не меняют, даже если образу уже несколько лет. */
async function old() {
  const list = released();
  if (!list.length) return console.log('До этой версии выпусков не было, проверять не с чего');
  const NEXT = big(root);
  step('Образ этого кода');
  run(DOCKER[0], ...DOCKER.slice(1), 'build', '--quiet', '--tag', 'crm:next', root);
  const id = run(DOCKER[0], ...DOCKER.slice(1), 'create', 'crm:next').trim();
  const file = await release(NEXT, (from, to) => run(DOCKER[0], ...DOCKER.slice(1), 'cp', '-L', `${id}:${from}`, to));
  // Готовая компания с ролями и процессами: переходу есть что сверять.
  process.env.CRM_SEED = 'full';
  for (const tag of list) {
    step(`Давний сервер: ${tag}, как вышла`);
    const at = join(mkdtempSync(join(tmpdir(), 'crm-old-')), 'omnibrik');
    run('git', 'worktree', 'add', '--detach', at, tag);
    // Настоящий ключ выпусков есть только у владельца, поэтому и давний сервер узнаёт одноразовый. Больше в нём ничего не меняется.
    copyFileSync(resolve(root, TRUST), resolve(at, TRUST));
    home = at;
    docker('build', 'crm');
    docker('up', '--detach', '--no-build', '--wait', '--wait-timeout', '300');
    crm.forget();
    const PASS = `Proverka-${randomUUID()}`;
    const FIRST = await enter(PASS);
    need(`v${FIRST}` === tag, `Это ${tag}`);
    await press(file, FIRST, NEXT);
    await back(NEXT, FIRST, PASS);
    docker('down', '--volumes');
    home = root;
  }
  console.log(`\nНа давнем сервере хватает кнопки: ${list.join(', ')} → ${NEXT}`);
}

if (process.argv[2] === 'key') {
  const { privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(KEY, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  writeFileSync(resolve(root, TRUST), `export const RELEASE_KEYS: string[] = ['${publicOf(privateKey)}'];\n`);
  console.log('Одноразовый ключ вписан');
} else if (process.argv[2] === 'walk') await walk();
else if (process.argv[2] === 'old') await old();
else {
  console.error('box.mjs key | walk | old');
  process.exit(2);
}
