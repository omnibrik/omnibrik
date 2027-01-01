// Проверка мостов: подписанный список и новая версия авторов. Настоящая программа моста ставится рядом с настоящей CRM и доходит до кода на экране. Номера здесь нет, поэтому дальше кода вход не идёт и никому ничего не отправляется.
//   node .github/scripts/bridges.mjs list                                             сверить выложенный список и LIST с файлами авторов, узнать их последние версии
//   node .github/scripts/bridges.mjs sign <сеть> <версия>[,<версия>] <файл>           список из этих версий, подписанный одноразовым ключом CRM_TRIAL_KEY
//   node .github/scripts/bridges.mjs walk <адрес> <имя> <список> <сеть> <версия>[,<версия>]   от root на одноразовом сервере, где компания создана, но в неё ещё не входили
//   node .github/scripts/bridges.mjs tell <сеть> <версия> <файл>                      текст заявки: что вписать в LIST
// Сеть это wa, tg и так далее: у каждой своя программа и своя проверка.
// Саму программу никуда не сохраняем: ни во вложения Actions, ни в кэш. Распространять её мы не имеем права без исходников, и незачем: она лежит у авторов.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createPrivateKey, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { client, need, passwordIn, step } from './client.mjs';

const root = resolve(import.meta.dirname, '../..');
const [act, ...args] = process.argv.slice(2);
const from = (path) => import(new URL(`../../${path}`, import.meta.url).href);
const { BRIDGES } = await from('shared/src/upgrade/bridges.ts');
/** Страница авторов и файл программы. Их называет сам проект, второго перечня здесь нет. */
const homeOf = (net) => BRIDGES[net].home.replace('https://github.com/', '');
const programOf = (net) => BRIDGES[net].program;
/** Куда мост должен достучаться, чтобы работать. */
const SITES = { wa: 'https://web.whatsapp.com' };
const api = async (path) => {
  const r = await fetch(`https://api.github.com/repos/${path}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'crm-bridges', ...(process.env.GH_TOKEN ? { authorization: `Bearer ${process.env.GH_TOKEN}` } : {}) }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`GitHub: ${path}: ${r.status}`);
  return r.json();
};
/** Выпуск авторов так, как он записан в LIST. Версию пишут без буквы v. */
async function releaseOf(net, version) {
  const [home, program] = [homeOf(net), programOf(net)];
  const r = version ? await api(`${home}/releases/tags/v${version}`) : await api(`${home}/releases/latest`);
  const v = r.tag_name.replace(/^v/, '');
  const a = r.assets.find((x) => x.name === `${program}-amd64`);
  if (!/^\d+\.\d+\.\d+$/.test(v) || !a || !/^sha256:[0-9a-f]{64}$/.test(a.digest ?? '')) throw new Error(`У выпуска ${r.tag_name} не тот вид: номер, файл ${program}-amd64 или его сумма. Посмотрите страницу авторов`);
  return { version: v, date: r.published_at.slice(0, 10), mark: 'ok', urgent: false, why: {}, crm: '1.0.0', source: `https://github.com/${home}/tree/v${v}`, files: { amd64: { url: a.browser_download_url, size: a.size, sha256: a.digest.slice(7) } } };
}
const out = (name, value) => { console.log(`${name}=${value}`); if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`); };

// ——— Список ———

async function list() {
  const { LIST, needSame } = await from('server/scripts/release/bridges.ts');
  const { readBridgeList, BRIDGES_FILE, BRIDGES_TAG } = await from('shared/src/upgrade/bridges.ts');
  const { RELEASE_KEYS } = await from('shared/src/upgrade/keys.ts');
  const { PROJECT_REPO } = await from('shared/src/project.ts');
  const { compareVersions } = await from('shared/src/upgrade/system.ts');
  step('LIST в репозитории: размеры и суммы те же, что у авторов');
  await needSame(LIST);
  need(true, `Список ${LIST.no}`);
  const own = resolve(root, 'deploy/files', BRIDGES_FILE);
  const r = await fetch(`https://github.com/${PROJECT_REPO}/releases/download/${BRIDGES_TAG}/${BRIDGES_FILE}`, { signal: AbortSignal.timeout(30_000) });
  const texts = [['с CRM', existsSync(own) ? readFileSync(own, 'utf8') : null], ['выложенный', r.ok ? await r.text() : null]];
  for (const [name, text] of texts) {
    if (!text) { console.log(`    Список ${name}: его ещё нет`); continue; }
    step(`Список ${name}`);
    const { list: l, wrong } = await readBridgeList(text, RELEASE_KEYS);
    if (!l) throw new Error(wrong.text);
    await needSame(l);
    need(l.no <= LIST.no, `Подпись верна, номер ${l.no}, файлы у авторов те же`);
    if (l.no < LIST.no) console.log(`::warning::Список ${name} старее LIST (${l.no} и ${LIST.no}). Подпишите и выложите новый: node server/scripts/release/bridges.ts --send`);
  }
  const nets = [];
  for (const [net, all] of Object.entries(LIST.nets)) {
    const ok = all.filter((x) => x.mark === 'ok').map((x) => x.version).sort(compareVersions).at(-1);
    const last = (await releaseOf(net)).version;
    const newer = !ok || (compareVersions(last, ok) > 0 && !all.some((x) => x.version === last));
    step(`${BRIDGES[net].name}: у нас проверена ${ok ?? 'никакая'}, у авторов последняя ${last}`);
    nets.push({ net, name: BRIDGES[net].name, versions: [ok, newer && last].filter(Boolean).join(','), newer: newer ? last : '' });
  }
  // Человек назвал версию сам: проверяем только её.
  const { ONLY_NET: only, ONLY_VERSION: version } = process.env;
  out('nets', JSON.stringify(version ? [{ net: only, name: BRIDGES[only].name, versions: version, newer: '' }] : nets));
}
async function sign(net, versions, to) {
  const { signBridges } = await from('server/scripts/release/bridges.ts');
  const { compareVersions } = await from('shared/src/upgrade/system.ts');
  const all = (await Promise.all(versions.split(',').map((v) => releaseOf(net, v)))).sort((a, b) => compareVersions(b.version, a.version));
  writeFileSync(to, await signBridges({ no: 1, at: new Date().toISOString().slice(0, 10), nets: { [net]: all } }, createPrivateKey(readFileSync(process.env.CRM_TRIAL_KEY))));
}

// ——— Настоящая программа рядом с CRM ———

const run = (file, ...x) => execFileSync(file, x, { encoding: 'utf8' }).trim();
const fine = (file, ...x) => spawnSync(file, x, { stdio: 'ignore' }).status === 0;
/** То же, не останавливая самого Node: сервер, в который стучимся, открыт в нём же. */
const works = (file, ...x) => new Promise((done) => execFile(file, x, (e) => done(!e)));
async function until(what, get, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) { const x = await get(); if (x) return x; }
  throw new Error(`Не дождались: ${what}`);
}
/** Чужой программе закрыто всё, что ей не нужно: файлы, база, внутренняя сеть. Смотрим её же глазами: в её пространстве имён и в её группе процессов. */
async function shut(net, name, unit, user) {
  const pid = run('systemctl', 'show', '-p', 'MainPID', '--value', unit);
  const [uid, gid] = [run('id', '-u', user), run('getent', 'group', `crm_${name}`).split(':')[2]];
  const inside = (...x) => fine('nsenter', '-t', pid, '-m', '-S', uid, '-G', gid, '--', ...x);
  need(run('ps', '-o', 'user=', '-p', pid).startsWith('crmb_'), 'Работает от своего пользователя');
  need(inside('/usr/bin/test', '-S', '/run/crm-hs/crm.sock'), 'Сокет CRM виден');
  for (const path of ['/etc/crm', '/run/postgresql', `/var/lib/crm/${name}/data/secret.key`, `/var/lib/crm/${name}/data`, '/var/backups/crm', '/root']) need(!inside('/usr/bin/ls', path), `Закрыто: ${path}`);
  const group = `/sys/fs/cgroup${readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('\n').at(-1).replace(/^0::/, '')}/cgroup.procs`;
  const reach = (url) => works('/bin/sh', '-c', `echo $$ > '${group}' && exec /usr/bin/curl -sS -m 10 -o /dev/null ${url}`);
  const near = Object.values(networkInterfaces()).flat().find((x) => x.family === 'IPv4' && /^(10|172|192)\./.test(x.address))?.address;
  const server = createServer((s) => s.end('HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n')).listen(0, '0.0.0.0');
  await new Promise((done) => server.once('listening', done));
  const { port } = server.address();
  need(near && await works('/usr/bin/curl', '-sS', '-m', '5', '-o', '/dev/null', `http://${near}:${port}`), `Соседний адрес ${near} с самого сервера отвечает`);
  need(!(await reach(`http://${near}:${port}`)) && !(await reach(`http://127.0.0.1:${port}`)), 'Мосту внутренняя сеть и сам сервер закрыты');
  need(await reach(SITES[net]), `Имена узнаются, ${BRIDGES[net].name} доступен`);
  server.close();
  need(!run('ss', '-Hltnp').split('\n').some((x) => x.includes(`pid=${pid},`) || x.includes('mautrix')), 'Открытых портов нет');
  console.log(`    Память: присмотр и мост вместе ${Math.round(Number(run('systemctl', 'show', '-p', 'MemoryCurrent', '--value', unit)) / 1024 / 1024)} МБ`);
}
/** Вход до кода на экране. Код никто не снимает, через несколько секунд останавливаем. */
async function code(net, crm, pass) {
  // Чужую программу подключают только те, кто недавно вводил пароль.
  await crm.login(pass);
  const { id } = (await crm.call('POST', '/channels/accounts', { channel: BRIDGES[net].channel, name: `Проба ${randomUUID().slice(0, 4)}`, data: { vanish: 'wipe', calls: 'wait' } })).body;
  await until('мост готов ко входу', async () => (await crm.call('POST', `/messengers/${id}/login`, { agree: 1 }, { soft: true })).status === 200);
  const login = await until('код на экране', async () => {
    const { login: l } = (await crm.call('GET', `/messengers/${id}`)).body;
    if (l && !['starting', 'qr'].includes(l.step)) throw new Error(`Вход закончился раньше кода: ${l.step}. ${l.why ?? ''}`);
    return l?.qr && l;
  }, 90);
  need(login.qr.startsWith('<svg') && login.n === 1, `${BRIDGES[net].name}: код есть, CRM его показала`);
  await crm.call('DELETE', `/messengers/${id}/login`);
  await until('вход остановлен', async () => (await crm.call('GET', `/messengers/${id}`)).body.login?.step === 'canceled');
  await crm.call('DELETE', `/channels/accounts/${id}`);
}
/** Какие настройки появились, пропали или сменились у самих авторов: новое умолчание может тихо включить лишнее. Описаний из их файла не берём. */
function settings(net, versions) {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-'));
  const read = (v) => {
    const at = join(dir, `${v}.yaml`);
    execFileSync(`/opt/crm/bridges/${net}/${v}/${programOf(net)}`, ['-e', '-c', at], { cwd: dir, stdio: 'ignore' });
    const path = [];
    return new Set(readFileSync(at, 'utf8').split('\n').flatMap((line) => {
      const m = /^( *)([\w.-]+):\s*(.*?)\s*(?:\s#.*)?$/.exec(line);
      if (!m) return [];
      path.length = m[1].length / 4;
      path[m[1].length / 4] = m[2];
      return m[3] ? [`${path.filter(Boolean).join('.')}: ${m[3]}`] : [];
    }));
  };
  const [a, b] = versions.map(read);
  const text = [...[...b].filter((x) => !a.has(x)).map((x) => `+ ${x}`), ...[...a].filter((x) => !b.has(x)).map((x) => `- ${x}`)].join('\n');
  console.log(text || '    Настройки у авторов не поменялись');
  if (process.env.BRIDGE_DIFF) writeFileSync(process.env.BRIDGE_DIFF, text);
}
async function walk(at, name, file, net, versions) {
  const [first, next] = versions.split(',');
  const command = (...x) => execFileSync('/usr/local/bin/crm', x, { stdio: 'inherit' });
  const bridge = (...x) => command('bridge', name, net, ...x);
  const [unit, user] = [`crm-bridge@${name}-${net}.service`, `crmb_${name}-${net}`];
  const crm = client(at);
  const pass = `Proverka-${randomUUID()}`;
  const given = passwordIn(readFileSync(`/var/lib/crm/${name}/data/admin.txt`, 'utf8'));
  await crm.login(given);
  await crm.call('POST', '/me/password', { current: given, next: pass });
  const view = async () => (await crm.call('GET', '/bridges')).body.bridges.find((b) => b.net === net);
  const on = (version) => until(`мост ${version} работает`, async () => { const b = await view(); return b.state === 'on' && b.version === version; });

  step(`Поставить ${first}: сервер скачивает программу у авторов`);
  need((await crm.call('GET', '/bridges')).body.off === null, 'CRM знает, что здесь мост поставить можно');
  bridge('install', '--list', file, ...(next ? ['--file', fetched(net, first)] : []));
  await on(first);
  step('Чужая программа отделена от CRM');
  await shut(net, name, unit, user);
  step('Вход до кода');
  await code(net, crm, pass);

  if (next) {
    step(`Обновить до ${next}, вернуть и обновить снова`);
    bridge('update', '--list', file);
    await on(next);
    settings(net, [first, next]);
    await code(net, crm, pass);
    bridge('back');
    await on(first);
    bridge('update', '--list', file);
    await on(next);
    await shut(net, name, unit, user);
  }
  const version = next ?? first;

  step('CRM упала: мост не перезапускается, он держит непереданное');
  const pid = run('systemctl', 'show', '-p', 'MainPID', '--value', unit);
  run('systemctl', 'kill', '-s', 'KILL', `crm@${name}.service`);
  await crm.health();
  await sleep(5000);
  need(run('systemctl', 'show', '-p', 'MainPID', '--value', unit) === pid, 'Присмотр прежний');
  await on(version);
  step('Мост упал: поднимается сам');
  run('pkill', '-KILL', '-u', user, '-f', programOf(net));
  await sleep(2000);
  await on(version);
  command('check');

  step('В журнале нет ни кодов, ни номеров');
  const log = run('journalctl', '-u', unit, '-o', 'cat', '--no-pager');
  need(log.length > 0 && !/2@|\d{11,}|s\.whatsapp\.net/.test(log), 'Чужих данных в журнале нет');

  step('Убрать');
  bridge('remove', '--yes');
  need(!existsSync(`/var/lib/crm-bridge/${name}-${net}`) && !fine('id', user) && (await view()).state === 'none', 'Не осталось ни программы, ни ключей, ни пользователя');
}
/** Тот же путь, что у сервера без выхода на GitHub: файл принёс администратор. */
function fetched(net, version) {
  const at = join(mkdtempSync(join(tmpdir(), 'bridge-')), programOf(net));
  run('curl', '-fsSL', '--retry', '3', '-o', at, `https://github.com/${homeOf(net)}/releases/download/v${version}/${programOf(net)}-amd64`);
  return at;
}

async function tell(net, version, to) {
  const r = await releaseOf(net, version);
  const diff = process.env.BRIDGE_DIFF && existsSync(process.env.BRIDGE_DIFF) ? readFileSync(process.env.BRIDGE_DIFF, 'utf8') : '';
  writeFileSync(to, `Версия ${version} поставилась рядом с CRM, дошла до кода на экране, обновилась с прежней и вернулась обратно. С настоящим номером её здесь не проверяли.

Что сделать владельцу:

1. Проверьте её на пробном сервере с настоящим номером: сообщение туда и обратно, файл, ответ с телефона.
2. Допишите сверху в \`LIST.nets.${net}\` в \`server/scripts/release/bridges.ts\` и поднимите \`no\`. В \`crm\` поставьте наименьшую версию CRM, с которой проверяли:

\`\`\`ts
${JSON.stringify(r, null, 2)}
\`\`\`

3. \`node server/scripts/release/bridges.ts --send\`

Что нового у авторов: https://github.com/${homeOf(net)}/releases/tag/v${version}

Какие настройки поменялись у самих авторов${diff ? ':\n\n```diff\n' + diff + '\n```' : ': никакие.'}
`);
}

const ACTS = { list: [list, 0], sign: [sign, 3], walk: [walk, 5], tell: [tell, 3] };
const [work, count] = ACTS[act] ?? [];
if (!work || args.length !== count) {
  console.error('bridges.mjs list | sign <сеть> <версии> <файл> | walk <адрес> <имя> <список> <сеть> <версии> | tell <сеть> <версия> <файл>');
  process.exit(2);
}
await work(...args);
