// Отправка выпуска на GitHub: подставное хранилище git и подставной API. Черновик, метка, повтор, отказы до того, как что-то ушло.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { after, before, test } from 'node:test';
import { writeFeed } from '../src/modules/system/release.ts';
import { putKey } from '../scripts/release/make.ts';
import { packRelease } from '../scripts/release/pack.ts';
import { hub, notesOf, send, titleOf } from '../scripts/release/send.ts';
import { needReady } from '../scripts/release/signed.ts';
import { filesIn, PROGRAM, SOURCE, sourceSum, strangers, windowsLines } from '../scripts/release/stage.ts';
import { newKey } from './upgrade-kit.ts';

const [own, alien] = [newKey(), newKey()];
const TOKEN = 'secret-of-the-owner';
const was = { ...hub };
let dir: string;
let root: string;
let server: Server;
const at = (...x: string[]) => resolve(dir, ...x);
const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=CRM', '-c', 'user.email=crm@localhost', '-c', 'core.autocrlf=false', ...a], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
const there = (...a: string[]) => execFileSync('git', a, { cwd: at('hub/our/crm.git'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
const put = (path: string, text: string) => {
  mkdirSync(dirname(resolve(root, path)), { recursive: true });
  writeFileSync(resolve(root, path), text);
};
/** Файл PDF, каким его пишет браузер: название латиницей в скобках, любое другое кодом UTF-16. */
const pdf = (title: string) => `%PDF-1.4\n1 0 obj\n<</Creator (Mozilla)\n/Title ${/^[ -~]+$/.test(title) ? `(${title})` : `<FEFF${Buffer.from(title, 'utf16le').swap16().toString('hex').toUpperCase()}>`}>>\n`;
const news = (word: string) => `# ${word}\n\n## 1.3.0, 2027-01-15\n\n${word} 1.3.0.\n\n## 1.2.0, 2026-12-30\n\n${word} 1.2.0.\n`;

interface Asset { id: number; name: string; size: number; state: string; body: Buffer }
interface Draft { id: number; draft: boolean; tag_name: string; html_url: string; body: string; assets: Asset[] }
let drafts: Draft[] = [];
let asked: string[] = [];
let next = 1;
/** GitHub, каким его видит команда отправки. */
const github = () => createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://x');
  asked.push(`${req.method} ${url.pathname}`);
  const say = (status: number, x?: unknown) => void res.writeHead(status, { 'content-type': 'application/json' }).end(x === undefined ? '' : JSON.stringify(x, (k, v) => (k === 'body' && Buffer.isBuffer(v) ? undefined : v)));
  const body = await buffer(req);
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return say(401, { message: 'Bad credentials' });
  const m = /^\/repos\/our\/crm\/releases(?:\/(assets\/)?(\d+)(\/assets)?)?$/.exec(url.pathname);
  if (!m) return say(404, { message: 'Not Found' });
  const [, asset, id, upload] = m;
  const draft = drafts.find((d) => d.id === Number(id));
  if (req.method === 'GET') return say(200, drafts);
  if (req.method === 'POST' && !id) {
    const made = { html_url: `http://x/${next}`, assets: [], ...JSON.parse(body.toString()), id: next++ } as Draft;
    drafts.push(made);
    return say(201, made);
  }
  if (req.method === 'PATCH' && draft) return say(200, Object.assign(draft, JSON.parse(body.toString())));
  if (req.method === 'POST' && upload && draft) {
    const name = url.searchParams.get('name')!;
    if (draft.assets.some((a) => a.name === name)) return say(422, { message: 'already_exists' });
    const made = { id: next++, name, size: body.length, state: 'uploaded', body };
    draft.assets.push(made);
    return say(201, made);
  }
  if (req.method === 'DELETE' && asset) {
    for (const d of drafts) d.assets = d.assets.filter((a) => a.id !== Number(id));
    return say(204);
  }
  return say(400, { message: 'что это?' });
});
/** Собирает выпуск из того, что лежит в папке. */
async function build(key = own.secret): Promise<void> {
  const files = new Map<string, string | Buffer>([...filesIn(root, PROGRAM), [SOURCE, Buffer.from(sourceSum(root))]]);
  const texts = { en: [{ version: '1.3.0', date: '2027-01-15', about: 'x', parts: [] }] };
  mkdirSync(at('out'), { recursive: true });
  const made = await packRelease({ version: '1.3.0', date: '2027-01-15', from: '1.0.0', platform: 'linux-x64', node: '26.0.0', news: texts, migrations: [], links: {}, files, exec: () => false, install: Buffer.from('') }, at('out/crm-1.3.0.tar'), key);
  writeFileSync(at('out/versions.json'), writeFeed({ product: 'crm', news: texts, releases: [{ version: '1.3.0', date: '2027-01-15', from: '1.0.0', platform: 'linux-x64', file: 'crm-1.3.0.tar', bytes: made.bytes, sha256: made.sha256 }] }, key));
}
const said: string[] = [];
const go = (o: { token?: string; keys?: string[] } = {}) => send('1.3.0', { root, dir: at('out'), repo: 'our/crm', token: () => o.token ?? TOKEN, keys: o.keys ?? [own.open], say: (x) => void said.push(x) });

before(async () => {
  dir = mkdtempSync(resolve(import.meta.dirname, '.files-'));
  root = at('project');
  mkdirSync(at('hub/our/crm.git'), { recursive: true });
  there('init', '--bare', '--quiet', '--initial-branch=main');
  put('CHANGELOG.md', news('News'));
  put('CHANGELOG.ru.md', news('Новости'));
  put('package.json', '{}\n');
  put('server/src/main.ts', 'console.log(1);\n');
  put('shared/src/a.ts', 'export {};\n');
  put('deploy/box.ts', '// box\n');
  put('web/src/main.tsx', 'export {};\n');
  put('package-lock.json', '{}\n');
  put('.gitignore', '*.pdf\n');
  git('init', '--quiet', '--initial-branch=main');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'первый');
  server = github().listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(hub, { web: at('hub').replaceAll('\\', '/'), api: url, uploads: url });
  await build();
});
after(() => {
  Object.assign(hub, was);
  server.close();
  server.closeAllConnections();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('временная папка рядом с интерфейсом сумму не меняет, а файл, которого нет в истории, виден ещё до сборки', () => {
  const sum = sourceSum(root);
  put('web/.npm-cache/_logs/1.log', 'x\n');
  assert.equal(sourceSum(root), sum);
  assert.deepEqual(strangers(root), []);
  rmSync(resolve(root, 'web/.npm-cache'), { recursive: true });
  // Такие файлы пропускает .gitignore, поэтому «git status» о них молчит.
  for (const path of ['web/src/notes.pdf', 'server/src/notes.pdf']) put(path, 'x\n');
  assert.equal(git('status', '--porcelain'), '');
  assert.deepEqual(strangers(root), ['server/src/notes.pdf', 'web/src/notes.pdf']);
  for (const path of ['web/src/notes.pdf', 'server/src/notes.pdf']) rmSync(resolve(root, path));
});

test('отказы до того, как что-то ушло: нет хранилища, другой код, чужая подпись, лишние правки', async () => {
  await assert.rejects(go(), /git remote add origin .*our\/crm\.git/);
  git('remote', 'add', 'origin', `${hub.web}/other/crm.git`);
  await assert.rejects(go(), /подключён к .*other/);
  git('remote', 'set-url', 'origin', `${hub.web}/our/crm.git`);
  await assert.rejects(go({ keys: [alien.open] }), /Подпись не сходится/);
  put('server/src/main.ts', 'console.log(2);\n');
  await assert.rejects(go(), /Архив собран из другого кода. Отличаются: server\/src\/main\.ts/);
  put('server/src/main.ts', 'console.log(1);\n');
  put('server/src/extra.ts', '\n');
  await assert.rejects(go(), /Отличаются: server\/src\/extra\.ts/);
  rmSync(resolve(root, 'server/src/extra.ts'));
  // Интерфейс и зависимости в архиве уже готовые, и правку в них видно по сумме.
  for (const path of ['web/src/main.tsx', 'package-lock.json']) {
    const text = readFileSync(resolve(root, path), 'utf8');
    put(path, `${text}\n`);
    await assert.rejects(go(), /Отличаются: интерфейс \(web\) или package-lock\.json\./, path);
    put(path, text.replaceAll('\n', '\r\n'));
    await assert.rejects(go(), /незаписанные изменения/, 'другие концы строк это тот же код');
    put(path, text);
  }
  put('README.md', 'ещё не записано\n');
  await assert.rejects(go(), /незаписанные изменения/);
  rmSync(resolve(root, 'README.md'));
  git('checkout', '--quiet', '-b', 'other');
  await assert.rejects(go(), /с ветки main/);
  git('checkout', '--quiet', 'main');
  put('guide-en.pdf', pdf('How to use it, 1.2.0'));
  put('docs-ru.pdf', pdf('Справка, 1.3.0'));
  await assert.rejects(go(), /Собраны не для версии 1\.3\.0: guide-en\.pdf\. /);
  put('guide-en.pdf', pdf('How to use it, 1.3.0'));
  assert.deepEqual(asked, [], 'GitHub ни о чём не спрашивали');
  await assert.rejects(go({ token: 'чужой'.replace(/./g, 'x') }), /GitHub не разрешил: Bad credentials/);
  assert.equal(there('for-each-ref'), '', 'код не отправлен');
});

test('выпуск уходит черновиком: код, файлы, метка на том же коммите, вход нигде не напечатан', async () => {
  asked = [];
  const { page } = await go();
  assert.equal(page, `${hub.web}/our/crm/actions`);
  const [d] = drafts;
  assert.deepEqual([drafts.length, d.draft, d.tag_name], [1, true, 'v1.3.0'], 'открывает выпуск не команда, а GitHub, когда пройдут проверки');
  assert.deepEqual(d.assets.map((a) => a.name), ['crm-1.3.0.tar', 'versions.json', 'guide-en.pdf', 'docs-ru.pdf'], 'гайд и справка уходят вместе с выпуском');
  for (const a of d.assets) assert.deepEqual(a.body, readFileSync(a.name.endsWith('.pdf') ? resolve(root, a.name) : at('out', a.name)), a.name);
  assert.ok(d.body.includes('The picture guide is `guide-en.pdf`.') && d.body.includes('Справка: `docs-ru.pdf`.') && !/docs-en|guide-ru/.test(d.body), 'о файле, которого нет, описание молчит');
  assert.match(said.join('\n'), /Без PDF: docs-en\.pdf, guide-ru\.pdf/);
  assert.equal(there('rev-parse', 'main'), git('rev-parse', 'HEAD'));
  assert.equal(there('rev-parse', 'v1.3.0'), git('rev-parse', 'HEAD'));
  assert.match(d.body, /News 1\.3\.0\.[\s\S]*crm-1\.3\.0\.tar[\s\S]*Новости 1\.3\.0\./);
  assert.ok(!d.body.includes('1.2.0'), 'прежние версии в описание не попадают');
  assert.ok(!said.join().includes(TOKEN));
  // Метка уходит последней: она запускает проверки, а файлы к этому времени уже на месте.
  assert.ok(asked.at(-1)!.startsWith('POST') && asked.at(-1)!.endsWith('/assets'));
});

test('проверки не прошли, код поправили: повтор меняет файлы и переставляет метку', async () => {
  const first = drafts[0].assets.map((a) => a.id);
  put('server/src/main.ts', 'console.log(3);\n');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'второй');
  await assert.rejects(go(), /из другого кода/);
  await build();
  await go();
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].assets.length, 4);
  assert.ok(drafts[0].assets.every((a) => !first.includes(a.id)));
  assert.equal(there('rev-parse', 'v1.3.0'), git('rev-parse', 'HEAD'));
});

test('вышедшую версию подменить нельзя', async () => {
  drafts[0].draft = false;
  const before = there('for-each-ref');
  put('CHANGELOG.md', news('Other'));
  git('commit', '--quiet', '-am', 'третий');
  await build();
  await assert.rejects(go(), /1\.3\.0 уже вышла/);
  assert.equal(there('for-each-ref'), before);
});

test('готовность выпуска: список называет другой файл, внутри другая версия', async () => {
  await needReady(at('out'), '1.3.0', root, [own.open]);
  mkdirSync(at('odd'));
  cpSync(at('out/crm-1.3.0.tar'), at('odd/crm-1.4.0.tar'));
  cpSync(at('out/versions.json'), at('odd/versions.json'));
  await assert.rejects(needReady(at('odd'), '1.4.0', root, [own.open]), /лежит версия 1\.3\.0/);
  await assert.rejects(needReady(at('odd'), '1.3.0', root, [own.open]), /Сначала соберите выпуск/);
  const other = writeFeed({ product: 'crm', news: {}, releases: [{ version: '1.3.0', date: '2027-01-15', from: '1.0.0', platform: 'linux-x64', file: 'crm-1.3.0.tar', bytes: 1, sha256: '0'.repeat(64) }] }, own.secret);
  cpSync(at('out/crm-1.3.0.tar'), at('odd/crm-1.3.0.tar'));
  writeFileSync(at('odd/versions.json'), other);
  await assert.rejects(needReady(at('odd'), '1.3.0', root, [own.open]), /называет другой файл/);
});

test('описание выпуска, ключ в коде, концы строк', () => {
  assert.deepEqual([pdf('How to use it, 1.3.0'), pdf('Как пользоваться, 1.3.0'), '%PDF-1.4'].map((x) => titleOf(Buffer.from(x, 'latin1'))).map((x) => x.replace('\ufeff', '')), ['How to use it, 1.3.0', 'Как пользоваться, 1.3.0', '']);
  assert.throws(() => notesOf(root, '9.9.9'), /нет версии 9\.9\.9/);
  const keys = at('keys.ts');
  writeFileSync(keys, '// Ключи\nexport const RELEASE_KEYS: string[] = [];\n');
  assert.equal(putKey(own.open, keys), true);
  assert.equal(putKey(own.open, keys), false);
  assert.equal(putKey(alien.open, keys), true);
  assert.equal(readFileSync(keys, 'utf8'), `// Ключи\nexport const RELEASE_KEYS: string[] = ['${own.open}', '${alien.open}'];\n`);
  writeFileSync(at('win.ts'), 'a\r\nb\r\n');
  writeFileSync(at('pic.png'), Buffer.from([1, 0, 13, 10]));
  assert.deepEqual(windowsLines([['win.ts', at('win.ts')], ['pic.png', at('pic.png')], ['keys.ts', keys]]), ['win.ts']);
});
