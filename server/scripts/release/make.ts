// Выпуск новой версии. Запускает владелец проекта на своём компьютере:
//   node server/scripts/release/make.ts key       один раз: создать ключ, которым подписаны все выпуски. Его открытую часть команда сама вписывает в код
//   npm run release -- 1.1.0                      проверить, собрать, подписать; готовое ляжет в папку releases
//   npm run release -- 1.1.0 --send               отправить готовое на GitHub, см. send.ts
//   npm run release -- 1.1.0 --trial              пробный: без тестов и с одноразовым ключом. Ставится только на чистый сервер, уже стоящая CRM его не примет
//   … --out папка                                 куда положить готовое вместо releases
// Ключ лежит в ~/.crm-release/key.pem или там, куда указывает CRM_RELEASE_KEY. Кто им владеет, тот может обновить любую CRM: держите его вне проекта и сделайте копию.
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { PROJECT_REPO } from '@crm/shared/project';
import { BRIDGES_FILE, readBridgeList } from '@crm/shared/upgrade/bridges';
import { RELEASE_KEYS } from '@crm/shared/upgrade/keys';
import type { Lang } from '@crm/shared/i18n';
import { compareVersions, NEWS_FILES, parseNews, sameNews, VERSION, type AllNews } from '@crm/shared/upgrade/system';
import { needWhole, openRelease, publicOf, readFeed, unpack, writeFeed, type Feed } from '../../src/modules/system/release.ts';
import { unpackBase } from './base.ts';
import { LIST } from './bridges.ts';
import { packRelease } from './pack.ts';
import { gitToken, send } from './send.ts';
import { FEED, fileOf } from './signed.ts';
import { filesIn, PROGRAM, SOURCE, sourceSum, strangers, windowsLines } from './stage.ts';
import { allTests } from './tests.ts';

const root = resolve(import.meta.dirname, '../../..');
const KEY = resolve(process.env.CRM_RELEASE_KEY ?? join(homedir(), '.crm-release', 'key.pem'));
const FIXTURES = resolve(root, 'server/test/fixtures');
const PLATFORM = 'linux-x64';
const say = (text: string) => console.log(`— ${text}`);
class Stop extends Error {}
const stop = (text: string): never => { throw new Stop(text); };

function run(what: string, name: string, args: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): void {
  say(what);
  // npm в Windows это сценарий оболочки, поэтому запускается сам его файл.
  const npm = name === 'npm' ? (process.env.npm_execpath ?? resolve(dirname(process.execPath), process.platform === 'win32' ? 'node_modules/npm/bin/npm-cli.js' : '../lib/node_modules/npm/bin/npm-cli.js')) : null;
  const env = { ...process.env, ...o.env };
  // Чьим сценариям установки доверять, человек решает в своих настройках npm. От «npm run» они приходят переменной, а такую «npm ci» считает ошибкой.
  delete env.npm_config_allow_scripts;
  const r = spawnSync(npm || name === 'node' ? process.execPath : name, npm ? [npm, ...args] : args, { cwd: o.cwd ?? root, env, stdio: 'inherit', windowsHide: true });
  if (r.status !== 0) stop(`Не вышло: ${what}. Выпуск не собран`);
}

// ——— Ключ ———

const askPass = (question: string): Promise<string> => new Promise((done) => {
  if (process.env.CRM_RELEASE_PASS !== undefined || !process.stdin.isTTY) return done(process.env.CRM_RELEASE_PASS ?? '');
  const line = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  line.question(question, (x) => { line.close(); console.log(''); done(x); });
  // Набранное не показывается на экране.
  (line as unknown as { _writeToOutput: () => void })._writeToOutput = () => {};
});
const KEYS = resolve(root, 'shared/src/upgrade/keys.ts');
/** Дописывает открытую часть ключа в код: по ней CRM узнаёт свои выпуски. false: она уже там. */
export function putKey(open: string, file = KEYS): boolean {
  const text = readFileSync(file, 'utf8');
  if (text.includes(`'${open}'`)) return false;
  const next = text.replace(/(RELEASE_KEYS: string\[\] = \[)([^\]]*)\]/, (_, head: string, list: string) => `${head}${list.trim() ? `${list.trim().replace(/,$/, '')}, ` : ''}'${open}']`);
  if (next === text) stop(`В ${file} не нашлось списка RELEASE_KEYS`);
  writeFileSync(file, next);
  return true;
}
async function makeKey(): Promise<void> {
  if (!relative(root, KEY).startsWith('..')) stop('Ключ нельзя хранить внутри проекта: он попал бы в репозиторий. Укажите другое место в CRM_RELEASE_KEY');
  if (existsSync(KEY)) {
    console.log(`Ключ уже есть: ${KEY}\nНовый не создаём: с ним не обновился бы никто из тех, кто поставил CRM с прежним.`);
    return console.log(putKey(publicOf(await openKey())) ? 'Его открытую часть вписали в shared/src/upgrade/keys.ts.' : 'Его открытая часть уже вписана в код.');
  }
  console.log('Этим ключом будут подписаны все выпуски. Без его подписи CRM не примет ни одного обновления.\n\nПароль для ключа можно не ставить: нажмите Enter. С паролем надёжнее, если ключ украдут, но забытый пароль не восстановить, и выпускать обновления станет нечем.');
  const pass = await askPass('Пароль: ');
  if (pass && (await askPass('Ещё раз: ')) !== pass) stop('Пароли не совпали. Ключ не создан, запустите ещё раз');
  const { privateKey } = generateKeyPairSync('ed25519');
  mkdirSync(dirname(KEY), { recursive: true, mode: 0o700 });
  writeFileSync(KEY, privateKey.export({ type: 'pkcs8', format: 'pem', ...(pass ? { cipher: 'aes-256-cbc', passphrase: pass } : {}) } as never), { mode: 0o600, flag: 'wx' });
  putKey(publicOf(privateKey));
  console.log(`Ключ создан: ${KEY}\n\n1. Скопируйте этот файл на флешку и уберите её. Потеряете ключ, и обновить уже поставленные CRM будет нечем.\n2. Никому его не присылайте. У кого он есть, тот может обновить любую CRM.\n\nОткрытую часть вписали в shared/src/upgrade/keys.ts, запишите этот файл в историю.`);
}
async function openKey(): Promise<KeyObject> {
  const pem = readFileSync(KEY, 'utf8');
  try {
    return createPrivateKey({ key: pem, ...(pem.includes('ENCRYPTED') ? { passphrase: await askPass('Пароль от ключа выпусков: ') } : {}) });
  } catch {
    return stop('Ключ выпусков не открылся: проверьте пароль');
  }
}
async function loadKey(): Promise<KeyObject> {
  if (!existsSync(KEY)) stop(`Ключа выпусков нет: ${KEY}. Создайте его: node server/scripts/release/make.ts key`);
  const key = await openKey();
  if (!RELEASE_KEYS.includes(publicOf(key))) stop(`Этого ключа нет в RELEASE_KEYS (shared/src/upgrade/keys.ts). Его открытая часть: ${publicOf(key)}`);
  return key;
}

/** Ключ пробного выпуска живёт одну сборку. CRM_TRIAL_KEY: файл, в котором он останется, и тогда следующая пробная версия обновит эту. */
function trialKey(): KeyObject {
  const at = process.env.CRM_TRIAL_KEY;
  if (at && existsSync(at)) return createPrivateKey(readFileSync(at));
  const { privateKey } = generateKeyPairSync('ed25519');
  if (at) writeFileSync(at, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  return privateKey;
}

// ——— Что проверяется до сборки ———

interface Past { version: string; draft: boolean; migrations: string[] }
/** Вышедшие версии: их снимки лежат рядом с тестами. Черновой снимок это версия, которая ещё не вышла. */
const past = (): Past[] => (existsSync(FIXTURES) ? readdirSync(FIXTURES) : []).filter((v) => VERSION.test(v)).sort(compareVersions).map((version) => ({
  version, draft: (JSON.parse(readFileSync(resolve(FIXTURES, version, 'story.json'), 'utf8')) as { draft: boolean }).draft, migrations: unpackBase(readFileSync(resolve(FIXTURES, version, 'base.json.gz'))).migrations.map((m) => m.name),
}));
const number = (name: string) => parseInt(name, 10);
export function needNumbers(now: string[], before: Past[]): void {
  const last = before.filter((p) => !p.draft).at(-1);
  if (!last) return;
  const top = Math.max(...last.migrations.map(number));
  const low = now.filter((m) => !last.migrations.includes(m) && number(m) <= top);
  if (low.length) stop(`У новых миграций номера должны быть больше ${top}, последнего в версии ${last.version}: ${low.join(', ')}. Иначе у обновившихся и у новых установок порядок окажется разным`);
}
export function needNews(texts: Record<Lang, string>, version: string, before: Past[]): AllNews {
  const all: AllNews = {};
  for (const l of Object.keys(NEWS_FILES) as Lang[]) {
    const { news, wrong } = parseNews(texts[l]);
    if (wrong.length) stop(`${NEWS_FILES[l]}:\n  ${wrong.join('\n  ')}`);
    if (news[0]?.version !== version) stop(`Наверху ${NEWS_FILES[l]} стоит ${news[0]?.version ?? 'пусто'}, а выпускаем ${version}. Напишите сначала, что нового`);
    const odd = sameNews(all.en ?? news, news);
    if (odd.length) stop(`${NEWS_FILES.en} и ${NEWS_FILES[l]} расходятся:\n  ${odd.join('\n  ')}\nВерсии, разделы и число пунктов должны быть одни и те же`);
    all[l] = news;
  }
  const news = all.en!;
  const out = before.filter((p) => !p.draft);
  const last = out.at(-1)?.version;
  if (last && compareVersions(version, last) <= 0) stop(`Версия ${last} уже вышла, ${version} должна быть новее`);
  const [a, b] = [version, last ?? version].map((v) => v.split('.').map(Number));
  if (last && a[0] > b[0] && !news[0].parts.some((p) => p.kind === 'todo' && p.items.length)) stop('Первое число выросло: в списке изменений нужен раздел «Нужно сделать»');
  return all;
}

/** По этим страницам CRM ставят на сервер. Номер в командах должен быть тем, что выходит, иначе новичок поставит прежнюю. */
const INSTALL_PAGES = ['docs/ru/server.md', 'docs/en/server.md', 'deploy/README.ru.md', 'deploy/README.md'];
export function needPages(version: string): void {
  const old = INSTALL_PAGES.filter((p) => {
    const said = [...readFileSync(resolve(root, p), 'utf8').matchAll(/(?:\/download\/v|(?:tar -xf|install\.sh|sha256sum) crm-|проверено к версии |tested by version )(\d+\.\d+\.\d+)/g)].map((m) => m[1]);
    return !said.length || said.some((v) => v !== version);
  });
  if (old.length) stop(`Команды установки называют не ${version}: ${old.join(', ')}. Поправьте номер и соберите справку в PDF заново`);
}
/** Список проверенных мостов уходит вместе с CRM. Забыли подписать: WhatsApp, Телеграм и Instagram с обычного аккаунта не поставились бы ни у кого. */
export async function needBridges(text: string | null, keys: readonly string[] = RELEASE_KEYS, no = LIST.no): Promise<void> {
  const { list, wrong } = text === null ? { list: null, wrong: null } : await readBridgeList(text, keys);
  if (list && list.no >= no) return;
  const why = wrong?.text ?? (list ? `Подписан список мостов ${list.no}, а в LIST уже ${no}` : 'Список мостов не подписан');
  stop(`${why}. Запустите node server/scripts/release/bridges.ts --send и запишите deploy/files/${BRIDGES_FILE} в историю`);
}

// ——— Сборка ———

/** Программа Node для сервера той же версии, на которой прошли тесты. Сумма сверяется со списком на nodejs.org. */
async function bringNode(temp: string): Promise<Map<string, string>> {
  const version = process.versions.node;
  const name = `node-v${version}-linux-x64`;
  const at = `https://nodejs.org/dist/v${version}/`;
  say(`Node ${version} для Linux`);
  const get = async (file: string) => {
    const r = await fetch(at + file, { signal: AbortSignal.timeout(300_000) });
    if (!r.ok) stop(`nodejs.org не отдал ${file}: ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };
  const [sums, body] = [(await get('SHASUMS256.txt')).toString('utf8'), await get(`${name}.tar.gz`)];
  const want = new RegExp(`^([0-9a-f]{64})  ${name.replaceAll('.', '\\.')}\\.tar\\.gz$`, 'm').exec(sums)?.[1];
  if (!want || createHash('sha256').update(body).digest('hex') !== want) stop('Сумма скачанного Node не сошлась');
  const dir = resolve(temp, 'node');
  mkdirSync(dir);
  writeFileSync(resolve(dir, 'node.tgz'), body);
  // Свой tar есть и в Windows, и в Linux. Имена без пути: tar из Git принял бы «C:» за адрес сервера.
  const r = spawnSync(process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xzf', 'node.tgz', `${name}/bin/node`, `${name}/LICENSE`], { cwd: dir, windowsHide: true });
  if (r.status !== 0) stop(`Архив Node не распаковался: ${r.stderr}`);
  return new Map([['node/bin/node', resolve(dir, name, 'bin/node')], ['node/LICENSE', resolve(dir, name, 'LICENSE')]]);
}
/** Зависимости сервера для Linux, поставленные отдельно: в самом проекте ничего не меняется. */
function bringModules(temp: string): Map<string, string> {
  const dir = resolve(temp, 'modules');
  for (const f of ['package.json', 'package-lock.json', 'server/package.json', 'shared/package.json', 'web/package.json']) cpSync(resolve(root, f), resolve(dir, f));
  run('Зависимости для Linux', 'npm', ['ci', '--omit=dev', '--workspace=server', '--workspace=shared', '--ignore-scripts', '--os=linux', '--cpu=x64', '--libc=glibc', '--no-audit', '--no-fund'], { cwd: dir });
  const out = new Map<string, string>();
  for (const [path, at] of filesIn(dir, ['node_modules'])) if (!/^node_modules\/(\.bin|\.package-lock\.json|@crm)(\/|$)/.test(path)) out.set(path, at);
  if (existsSync(resolve(dir, 'server/node_modules'))) stop('Часть зависимостей встала отдельно в server/node_modules. Приведите версии к одной: npm dedupe');
  return out;
}
/** Программа, которой нужна сборка под систему, без своего сценария не заработает: о ней надо узнать до выпуска, а не на сервере. */
const native = (files: Map<string, string>): string[] => [...files.keys()].filter((p) => p.endsWith('.node') || p.endsWith('/binding.gyp'));

async function make(version: string, trial: boolean, OUT = resolve(root, 'releases')): Promise<void> {
  if (!VERSION.test(version)) stop('Какую версию выпускаем? npm run release -- 1.1.0');
  // Пробный собирают и на вышедшей версии: на GitHub установку проверяют, когда её снимок уже записан.
  const before = past().filter((p) => !trial || p.version !== version);
  const news = needNews(Object.fromEntries((Object.keys(NEWS_FILES) as Lang[]).map((l) => [l, readFileSync(resolve(root, NEWS_FILES[l]), 'utf8')])) as Record<Lang, string>, version, before);
  const { date } = news.en![0];
  const migrations = readdirSync(resolve(root, 'server/migrations')).filter((f) => f.endsWith('.sql')).sort((a, b) => number(a) - number(b) || (a < b ? -1 : 1));
  needNumbers(migrations, before);
  if (!trial) {
    needPages(version);
    const list = resolve(root, 'deploy/files', BRIDGES_FILE);
    await needBridges(existsSync(list) ? readFileSync(list, 'utf8') : null);
  }
  const key = trial ? trialKey() : await loadKey();
  const open = publicOf(key);
  const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8', windowsHide: true }).stdout?.trim();
  if (dirty && !trial) stop('В проекте есть незаписанные изменения. Выпуск собирают из того, что лежит в истории: сделайте коммит');
  const odd = trial ? [] : strangers(root);
  if (odd.length) stop(`Этих файлов нет в истории проекта, а в выпуск они попали бы: ${odd.slice(0, 5).join(', ')}. Уберите их из папки`);
  const lines = windowsLines(filesIn(root, PROGRAM));
  if (lines.length && !trial) stop(`Строки в этих файлах заканчиваются по-виндовому, в истории проекта они другие: ${lines.slice(0, 5).join(', ')}. Верните их из истории: git rm --cached -r . и git reset --hard`);
  if (!trial) {
    run('Тексты и типы', 'npm', ['run', 'check']);
    say('Все тесты, обычно это полчаса');
    const bad = await allTests();
    if (bad.length) stop(`Не прошли тесты: ${bad.join(', ')}. Выпуск не собран`);
    if (before.find((p) => p.version === version)?.draft !== false) {
      run(`Снимок версии ${version}`, 'node', ['server/scripts/release/snapshot.ts', version, '--final']);
      run('Снимок открывается', 'node', ['--test', 'server/test/upgrade-fixture.test.ts']);
    }
  }
  mkdirSync(OUT, { recursive: true });
  const temp = mkdtempSync(join(tmpdir(), 'crm-release-'));
  try {
    run('Интерфейс', 'node', [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', resolve(temp, 'dist'), '--emptyOutDir'], { cwd: resolve(root, 'web') });
    const files = new Map<string, string | Buffer>([...filesIn(root, PROGRAM), ...bringModules(temp), ...(await bringNode(temp))]);
    for (const [path, at] of filesIn(temp, ['dist'])) files.set(`web/${path}`, at);
    files.set(SOURCE, Buffer.from(sourceSum(root)));
    const needs = native(files as Map<string, string>);
    if (needs.length) stop(`Зависимостям нужна сборка под систему, а выпуск её не делает: ${needs.slice(0, 5).join(', ')}`);
    // Номер версии живёт в CHANGELOG.md, в package.json проекта он не настоящий. В архив вписываем настоящий, чтобы файлы внутри не спорили.
    for (const p of ['package.json', 'server/package.json', 'shared/package.json']) files.set(p, Buffer.from(`${JSON.stringify({ ...JSON.parse(readFileSync(resolve(root, p), 'utf8')), version }, null, 2)}\n`));
    const install = Buffer.from(readFileSync(resolve(root, 'deploy/install.sh'), 'utf8').replaceAll('\r\n', '\n').replace('@KEY@', open).replace('@VERSION@', version));
    files.set('deploy/install.sh', install);
    // Пробный выпуск знает свой ключ, иначе он не прошёл бы проверку на пустом сервере. Настоящие выпуски после него он тоже примет.
    if (trial) files.set('shared/src/upgrade/keys.ts', Buffer.from(`export const RELEASE_KEYS: string[] = ${JSON.stringify([...RELEASE_KEYS, open])};\n`));

    const name = trial ? `crm-${version}.trial.tar` : fileOf(version);
    say(`Архив: файлов ${files.size}`);
    const done = await packRelease({
      version, date, from: before.filter((p) => !p.draft)[0]?.version ?? version, platform: PLATFORM, node: process.versions.node, news, migrations, files, install,
      exec: (p) => p === 'node/bin/node' || p === 'deploy/install.sh', links: { 'node_modules/@crm/shared': '../../shared' },
    }, resolve(temp, name), key);
    say('Проверка готового архива');
    const opened = await openRelease(resolve(temp, name), trial ? [open] : RELEASE_KEYS);
    await needWhole(resolve(temp, name), opened);
    await unpack(resolve(temp, name), opened, resolve(temp, 'try'));
    run('Установщик проходит на готовом архиве', 'node', ['--test', 'server/test/install-script.test.ts'], { env: { CRM_TRY_RELEASE: resolve(temp, name) } });
    // Временная папка бывает на другом диске, поэтому переименование только внутри папки выпусков.
    cpSync(resolve(temp, name), resolve(OUT, `${name}.new`));
    renameSync(resolve(OUT, `${name}.new`), resolve(OUT, name));
    if (!trial) {
      const at = resolve(OUT, FEED);
      const old: Feed = existsSync(at) ? readFeed(readFileSync(at, 'utf8')) : { product: 'crm', releases: [], news: {} };
      const releases = [{ version, date, from: done.info.from, platform: PLATFORM, file: name, bytes: done.bytes, sha256: done.sha256 }, ...old.releases.filter((r) => r.version !== version)];
      writeFileSync(at, writeFeed({ product: 'crm', releases, news }, key));
    }
    console.log(`\nГотово: ${resolve(OUT, name)}\n  ${Math.round(done.bytes / 1024 / 1024)} МБ, sha256 ${done.sha256}`);
    if (trial) console.log('  Пробный: подписан одноразовым ключом, ни одна CRM его не примет.');
    else console.log(`\nОсталось:\n  1. Записать снимок в историю: git add server/test/fixtures/${version}, потом коммит.\n  2. Поставить ${name} на пробный сервер: на странице «Обновления и копии» или командой crm update.\n  3. Отправить на GitHub: npm run release -- ${version} --send. Там пройдут все проверки, и выпуск откроется сам.\nПорядок целиком: docs/ru/develop/release.md`);
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  try {
    if (args[0] === 'key') await makeKey();
    else if (args.includes('--send')) {
      const version = args.find((a) => VERSION.test(a)) ?? stop('Какую версию отправляем? npm run release -- 1.1.0 --send');
      if (!PROJECT_REPO) stop('Адрес проекта не вписан: node .github/scripts/ready.mjs fill учётка/проект');
      run('Номер версии и её снимок', 'node', ['.github/scripts/version.mjs', `v${version}`]);
      run('В проекте нет ничего личного', 'node', ['.github/scripts/ready.mjs']);
      const { page } = await send(version, { root, dir: resolve(root, 'releases'), repo: PROJECT_REPO!, token: () => gitToken(root) });
      console.log(`\nОтправлено. GitHub проверяет всё ещё раз, ход виден здесь: ${page}\nПройдут проверки, и выпуск откроется сам, а CRM о нём узнают. Не пройдут: он останется черновиком.`);
    } else {
      const at = args.indexOf('--out');
      const out = at < 0 ? undefined : resolve(args.splice(at, 2)[1] ?? '.');
      await make(args.find((a) => !a.startsWith('--')) ?? '', args.includes('--trial'), out);
    }
  } catch (e) {
    console.error(e instanceof Stop || args.includes('--send') ? `\n${(e as Error).message}` : e);
    process.exitCode = 1;
  }
}
