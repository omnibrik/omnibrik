// Проверка мостов: подписанный список и новая версия авторов. Настоящая программа моста ставится рядом с настоящей CRM и доходит до кода на экране. Номера здесь нет, поэтому дальше кода вход не идёт и никому ничего не отправляется.
// Телеграм кода не покажет: для него нужны ключи приложения, а они у каждой компании свои. Ключи здесь выдуманные, и вход доходит до последнего, что можно проверить без них: программа сама подтвердила, что чаты с кодами входа закрыты.
// У Instagram кода нет вовсе, вход именем и паролем. Здесь он доходит до формы: рисует её сам мост, и в Instagram до пароля ничего не уходит. Пароль не вписываем никакой, даже выдуманный: неудачная попытка входа видна сервису.
//   node .github/scripts/bridges.mjs list                                             сверить выложенный список и LIST с файлами авторов, узнать их последние версии
//   node .github/scripts/bridges.mjs sign <сеть> <версия>[,<версия>] <файл>           список из этих версий, подписанный одноразовым ключом CRM_TRIAL_KEY
//   node .github/scripts/bridges.mjs signall <файл>                                   то же для всех мостов сразу: сети и версии в переменной NETS, как их назвал list
//   node .github/scripts/bridges.mjs walk <адрес> <имя> <список> <сеть> <версия>[,<версия>]   от root на одноразовом сервере, где компания создана, но в неё ещё не входили. В её программе лежит тот же список
//   node .github/scripts/bridges.mjs box                                              то же в Docker, мосты из NETS стоят рядом: образ собран вместе со списком, CRM отвечает на http://localhost:4000
//   node .github/scripts/bridges.mjs tell <сеть> <версия> <файл>                      текст заявки: что вписать в LIST
// Сеть это wa, tg или ig: у каждой своя программа и своя проверка.
// Саму программу никуда не сохраняем: ни во вложения Actions, ни в кэш. Распространять её мы не имеем права без исходников, и незачем: она лежит у авторов.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createPrivateKey, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { client, need, passwordIn, step } from './client.mjs';
import { settingsIn, unknownTo } from './settings.mjs';

const root = resolve(import.meta.dirname, '../..');
const [act, ...args] = process.argv.slice(2);
const from = (path) => import(new URL(`../../${path}`, import.meta.url).href);
const { BRIDGES, BRIDGE_NEVER, needsApp } = await from('shared/src/upgrade/bridges.ts');
const { numberFields } = await from('shared/src/messengers.ts');
/** Страница авторов и файл программы. Их называет сам проект, второго перечня здесь нет. */
const homeOf = (net) => BRIDGES[net].home.replace('https://github.com/', '');
const programOf = (net) => BRIDGES[net].program;
/** Куда мост должен достучаться, чтобы работать. */
const SITES = { wa: 'https://web.whatsapp.com', tg: 'https://web.telegram.org', ig: 'https://www.instagram.com' };
/** Исходники авторов, по которым сверено, что мост пишет в журнал и какие слова ставит вместо сообщения. Поменялись в новой версии: сверить нужно заново. */
const READ = { ig: ['pkg/igconnector/nativedelta.go', 'pkg/igconnector/handlemeta.go', 'pkg/msgconv/igconv/from-instagram.go'] };
/** Ключи приложения, за которыми никого нет: такого номера Телеграм ещё не выдавал. */
const APP = { id: 2_147_480_000, hash: '0f1e2d3c4b5a69788796a5b4c3d2e1f0' };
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
/** Номер заведомо больше любого настоящего: пробная CRM верит и ключу владельца, и выложенный список иначе заменил бы этот. */
const TRIAL = 1_000_000;
async function pack(list, to) {
  const { signBridges } = await from('server/scripts/release/bridges.ts');
  const { compareVersions } = await from('shared/src/upgrade/system.ts');
  const nets = {};
  for (const { net, versions } of list) nets[net] = (await Promise.all(versions.split(',').map((v) => releaseOf(net, v)))).sort((a, b) => compareVersions(b.version, a.version));
  writeFileSync(to, await signBridges({ no: TRIAL, at: new Date().toISOString().slice(0, 10), nets }, createPrivateKey(readFileSync(process.env.CRM_TRIAL_KEY))));
}
const sign = (net, versions, to) => pack([{ net, versions }], to);
const NETS = () => JSON.parse(process.env.NETS);
const signall = (to) => pack(NETS(), to);

// ——— Настоящая программа рядом с CRM ———

const run = (file, ...x) => execFileSync(file, x, { encoding: 'utf8' }).trim();
const fine = (file, ...x) => spawnSync(file, x, { stdio: 'ignore' }).status === 0;
/** То же, не останавливая самого Node: сервер, в который стучимся, открыт в нём же. */
const works = (file, ...x) => new Promise((done) => execFile(file, x, (e) => done(!e)));
async function until(what, get, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) { const x = await get(); if (x) return x; }
  throw new Error(`Не дождались: ${what}`);
}
/** Мост глазами страницы «Каналы» и её кнопки. Саму работу делает служба: на Ubuntu это crm-tend@ со всеми её запретами, в Docker помощник коробки. */
function panel(crm, net, pass) {
  const view = async () => (await crm.call('GET', '/bridges')).body.bridges.find((b) => b.net === net);
  /** Отказ службы виден там же. Ждать после него нечего. */
  const settled = async () => { const b = await view(); if (b.error && !b.job) throw new Error(`${programOf(net)}: ${b.error}`); return b; };
  return {
    view,
    on: (version, seconds = 60) => until(`мост ${version} работает`, async () => { const b = await settled(); return b.state === 'on' && b.version === version; }, seconds),
    async press(what, version) {
      // Чужую программу ставят и останавливают только те, кто недавно вводил пароль.
      await crm.login(pass);
      await crm.call('POST', `/bridges/${net}/ask`, { do: what, ...(version ? { version } : {}) });
      const ends = { stop: 'off', remove: 'none' }[what];
      if (ends) await until(`${what}: служба закончила`, async () => (await settled()).state === ends, 120);
    },
  };
}
/** Чужой программе закрыто всё, что ей не нужно: файлы, база, внутренняя сеть. Смотрим её же глазами: в её пространстве имён и в её группе процессов. */
async function shut(net, name, unit, user) {
  const pid = run('systemctl', 'show', '-p', 'MainPID', '--value', unit);
  const [uid, gid] = [run('id', '-u', user), run('getent', 'group', `crm_${name}`).split(':')[2]];
  const inside = (...x) => fine('nsenter', '-t', pid, '-m', '-S', uid, '-G', gid, '--', ...x);
  need(run('ps', '-o', 'user=', '-p', pid).startsWith('crmb_'), 'Работает от своего пользователя');
  // Программа запущена присмотром и берёт пределы у него.
  need(/^Max core file size\s+0\s+0\s/m.test(readFileSync(`/proc/${pid}/limits`, 'utf8')), 'Снимка памяти с ключами после падения не останется');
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
/** Вход так далеко, как можно без аккаунта. Код никто не снимает, пароль никто не вписывает, через несколько секунд останавливаем. */
async function code(net, crm, pass) {
  // Чужую программу подключают только те, кто недавно вводил пароль.
  await crm.login(pass);
  const data = Object.fromEntries(Object.entries({ vanish: 'wipe', calls: 'wait' }).filter(([k]) => numberFields(net).includes(k)));
  const { id } = (await crm.call('POST', '/channels/accounts', { channel: BRIDGES[net].channel, name: `Проба ${randomUUID().slice(0, 4)}`, data })).body;
  await until('мост готов ко входу', async () => (await crm.call('POST', `/messengers/${id}/login`, { agree: 1 }, { soft: true })).status === 200);
  const now = async () => (await crm.call('GET', `/messengers/${id}`)).body.login;
  if (needsApp(net)) {
    // Сначала CRM спрашивает мост, закрыты ли служебные чаты, и без его подтверждения вход не начинает: тогда причина была бы другой, без fix. Потом мост с такими ключами молчит.
    const l = await until('CRM заметила, что ключи не подходят', async () => { const x = await now(); return x && !['starting', 'qr'].includes(x.step) && x; }, 120);
    need(l.step === 'failed' && l.fix === 'keys', `${BRIDGES[net].name}: запреты подтверждены самой программой, а о ключах сказано понятно (${l.step}. ${l.why ?? ''})`);
  } else {
    const wants = net === 'ig' ? 'form' : 'qr';
    const login = await until(wants === 'qr' ? 'код на экране' : 'форма входа', async () => {
      const l = await now();
      if (l && !['starting', wants].includes(l.step)) throw new Error(`Вход закончился раньше, чем было можно: ${l.step}. ${l.why ?? ''}`);
      return l?.[wants] && l;
    }, 90);
    if (wants === 'qr') need(login.qr.startsWith('<svg') && login.n === 1, `${BRIDGES[net].name}: код есть, CRM его показала`);
    else need(login.form.fields.map((f) => f.id).join() === 'username,password', `${BRIDGES[net].name}: мост просит имя и пароль, CRM их спросила`);
    await crm.call('DELETE', `/messengers/${id}/login`);
    await until('вход остановлен', async () => (await now())?.step === 'canceled');
  }
  await crm.call('DELETE', `/channels/accounts/${id}`);
}
/** Ключи приложения: без них программу не поставить, а с ними они лежат только там, где их читает сам мост. */
async function keys(net, name, crm, pass) {
  await crm.login(pass);
  const no = await crm.call('POST', `/bridges/${net}/ask`, { do: 'install' }, { soft: true });
  need(no.status === 400 && /my\.telegram\.org/.test(no.body.error.message), 'Без ключей приложения программа не ставится, и сказано, где их взять');
  const page = (await crm.call('PUT', `/bridges/${net}/app`, APP)).body;
  need(page.bridges.find((b) => b.net === net).app.id === APP.id && !JSON.stringify(page).includes(APP.hash), 'Ключи вписаны, секретный наружу не отдаётся');
  need(statSync(`/var/lib/crm/${name}/data/bridges/app-${net}.json`).mode % 0o1000 === 0o600, 'Файл с ключами закрыт');
}
/** С чем мост запущен на самом деле: настройку собирает служба, и читать её может только он. */
function config(net, name) {
  const at = `/var/lib/crm-bridge/${name}-${net}/config.json`;
  const c = JSON.parse(readFileSync(at, 'utf8'));
  need(statSync(at).mode % 0o1000 === 0o600 && statSync(`/var/lib/crm-bridge/${name}-${net}`).mode % 0o1000 === 0o700, 'Настройку моста читает только он сам');
  if (BRIDGE_NEVER[net].length) need(BRIDGE_NEVER[net].every((x) => c.bridge.portal_create_filter.list.includes(x)), 'Служебные чаты закрыты до первого запуска');
  if (net === 'ig') need(JSON.parse(readFileSync(`/run/crm-bridge/${name}-${net}/pulse.json`, 'utf8')).requests?.length === 0, 'Присмотр готов передавать отметки о «Запросах»');
  if (needsApp(net)) need(c.network.api_id === APP.id && c.network.api_hash === APP.hash, 'Мост получил те ключи, которые вписали');
}
/** Слова, по которым присмотр узнаёт о событиях моста. Авторы их переписали: связь работает, а CRM молча перестала бы замечать потерянное. */
async function watched(net, version) {
  const { REQUESTS, STAYED } = await from('deploy/lib/bridge-log.ts');
  const program = readFileSync(`/opt/crm/bridges/${net}/${version}/${programOf(net)}`);
  const words = [STAYED[net], ...(net === 'ig' ? [REQUESTS.source, ...REQUESTS.taken, ...REQUESTS.empty] : [])];
  const lost = words.filter((x) => !program.includes(x));
  need(!lost.length, `Слова журнала, за которыми следит присмотр, в ${version} прежние${lost.length ? `. Пропали: ${lost.join('; ')}` : ''}`);
}
/** Образец настроек, как его печатает сама программа. */
function sampleOf(net, version) {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-'));
  const at = join(dir, 'sample.yaml');
  execFileSync(`/opt/crm/bridges/${net}/${version}/${programOf(net)}`, ['-e', '-c', at], { cwd: dir, stdio: 'ignore' });
  return readFileSync(at, 'utf8');
}
/** Незнакомую настройку программа пропускает молча: переименуют её авторы, и мост, например, снова начнёт присылать имена людей из старых чатов. */
function knows(net, name, version) {
  const lost = unknownTo(JSON.parse(readFileSync(`/var/lib/crm-bridge/${name}-${net}/config.json`, 'utf8')), sampleOf(net, version));
  need(!lost.length, `Программа знает каждую настройку, которую ей вписывает CRM${lost.length ? `. Не знает: ${lost.join(', ')}` : ''}`);
}
/** Какие настройки появились, пропали или сменились у самих авторов: новое умолчание может тихо включить лишнее. Описаний из их файла не берём. */
function settings(net, versions) {
  const [a, b] = versions.map((v) => new Set(settingsIn(sampleOf(net, v)).flatMap(([at, value]) => (value ? [`${at}: ${value}`] : []))));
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
  const end = needsApp(net) ? 'до ключей' : net === 'ig' ? 'до имени и пароля' : 'до кода';
  const given = passwordIn(readFileSync(`/var/lib/crm/${name}/data/admin.txt`, 'utf8'));
  await crm.login(given);
  await crm.call('POST', '/me/password', { current: given, next: pass });
  const { view, on, press } = panel(crm, net, pass);
  const gone = async () => need(!existsSync(`/var/lib/crm-bridge/${name}-${net}`) && !fine('id', user) && (await view()).state === 'none', 'Не осталось ни программы, ни ключей, ни пользователя');

  if (needsApp(net)) {
    step('Ключи приложения');
    await keys(net, name, crm, pass);
  }
  step(`Поставить ${first}: сервер скачивает программу у авторов`);
  need((await crm.call('GET', '/bridges')).body.off === null, 'CRM знает, что здесь мост поставить можно');
  bridge('install', '--list', file, ...(next ? ['--file', fetched(net, first)] : []));
  await on(first);
  step('Чужая программа отделена от CRM');
  await shut(net, name, unit, user);
  config(net, name);
  knows(net, name, first);
  await watched(net, first);
  step(`Вход ${end}`);
  await code(net, crm, pass);

  if (next) {
    step(`Обновить до ${next}, вернуть и обновить снова`);
    bridge('update', '--list', file);
    await on(next);
    settings(net, [first, next]);
    knows(net, name, next);
    await watched(net, next);
    await code(net, crm, pass);
    bridge('back');
    await on(first);
    bridge('update', '--list', file);
    await on(next);
    await shut(net, name, unit, user);
  }
  const version = next ?? first;

  step('Выключить и включить кнопкой');
  await press('stop');
  need(!fine('pgrep', '-u', user), 'Выключен, ни одного процесса не осталось');
  await press('start');
  await on(version, 180);

  step('Программу службы сменили, как при обновлении CRM: присмотр запускается уже из новой');
  const twin = '/opt/crm/releases/99.0.0';
  run('cp', '-a', run('readlink', '-f', '/opt/crm/tool'), twin);
  run('ln', '-sfn', 'releases/99.0.0', '/opt/crm/tool');
  await until('присмотр из новой программы', () => {
    fine('systemctl', 'start', `crm-tend@${name}.service`);
    return spawnSync('readlink', [`/proc/${run('systemctl', 'show', '-p', 'MainPID', '--value', unit)}/exe`], { encoding: 'utf8' }).stdout.startsWith(`${twin}/`);
  }, 120);
  await on(version);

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
  const logOf = (...units) => run('journalctl', ...units.flatMap((u) => ['-u', u]), '-o', 'cat', '--no-pager');
  const log = logOf(unit);
  need(log.length > 0 && !/2@|\d{11,}|s\.whatsapp\.net/.test(log), 'Чужих данных в журнале нет');
  need(!/^(debug|trace) /m.test(log), 'Подробных строк в журнале нет');
  if (needsApp(net)) need(!logOf(unit, `crm@${name}.service`, `crm-tend@${name}.service`).includes(APP.hash), 'Ключей приложения нет ни в журнале моста, ни в журналах CRM и службы');

  step('Убрать');
  bridge('remove', '--yes');
  await gone();

  step('Поставить и убрать кнопкой: пользователя, папки и службу заводит crm-tend@ со своими запретами');
  await press('install', version);
  await on(version, 300);
  await shut(net, name, unit, user);
  config(net, name);
  await press('remove');
  await gone();
  if (!needsApp(net)) return;
  need((await view()).app?.id === APP.id, 'Ключи приложения остались: при новой установке их не спросят');
  await crm.login(pass);
  await crm.call('DELETE', `/bridges/${net}/app`);
  need((await view()).app === null && !existsSync(`/var/lib/crm/${name}/data/bridges/app-${net}.json`), 'Ключи приложения убраны');
}
/** Тот же путь, что у сервера без выхода на GitHub: файл принёс администратор. */
function fetched(net, version) {
  const at = join(mkdtempSync(join(tmpdir(), 'bridge-')), programOf(net));
  run('curl', '-fsSL', '--retry', '3', '-o', at, `https://github.com/${homeOf(net)}/releases/download/v${version}/${programOf(net)}-amd64`);
  return at;
}

// ——— То же в Docker ———

/** Переменные BOX_… нужны, чтобы пройти сам этот сценарий без Docker, как в box.mjs. */
const DOCKER = (process.env.BOX_DOCKER ?? 'docker').split(' ');
const docker = (...x) => execFileSync(DOCKER[0], [...DOCKER.slice(1), 'compose', ...x], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
/** Код внутри контейнера. Что он посчитал, возвращается как есть. */
const inside = (user, code) => JSON.parse(docker('exec', '-T', '-u', user, 'crm', 'node', '-e', `const fs = require('fs'); console.log(JSON.stringify((() => { ${code} })()))`));
/** Папки и файлы, которые мосту видеть нельзя. */
const CLOSED = ['/data', '/data/secret.key', '/data/files', '/data/files/probe', '/data/admin.txt', '/data/system/state', '/backups'];
const readable = (user) => inside(user, `return ${JSON.stringify(CLOSED)}.filter((p) => { try { return fs.statSync(p).isDirectory() ? !!fs.readdirSync(p) : !!fs.readFileSync(p); } catch { return false; } });`);
/** Присмотр и программа каждого моста: от кого работают и какие переменные им достались. */
const running = () => inside('crmb', `return fs.readdirSync('/proc').filter((x) => +x && +x !== process.pid).flatMap((x) => {
  const read = (name) => { try { return fs.readFileSync('/proc/' + x + '/' + name, 'utf8'); } catch { return ''; } };
  const net = /bridge-data\\/(\\w+)\\//.exec(read('cmdline'))?.[1];
  return net ? [{ net, own: +/^Uid:\\s+(\\d+)/m.exec(read('status'))[1] === process.getuid(), env: read('environ').split('\\0').map((v) => v.split('=')[0]).filter(Boolean) }] : [];
});`);
async function box() {
  const nets = NETS().map((x) => { const [first, next] = x.versions.split(','); return { ...x, first, next, version: next ?? first }; });
  const crm = client(process.env.BOX_URL ?? 'http://localhost:4000');
  const pass = `Proverka-${randomUUID()}`;
  const given = passwordIn(docker('exec', '-T', 'crm', 'cat', '/data/admin.txt'));
  await crm.login(given);
  await crm.call('POST', '/me/password', { current: given, next: pass });
  const all = nets.map((x) => ({ ...x, ...panel(crm, x.net, pass) }));
  const off = await until('служба сказала, можно ли здесь ставить мосты', async () => { const p = (await crm.call('GET', '/bridges')).body; return p.off?.id !== 'checking' && [p.off]; }, 120);
  need(off[0] === null, `Пароль базы свой, образ мосты умеет${off[0] ? `. А служба ответила: ${off[0].text}` : ''}`);
  // Открытый всем файл в папке CRM: закрыть его обязана служба.
  inside('node', "fs.mkdirSync('/data/files', { recursive: true }); fs.writeFileSync('/data/files/probe', 'x'); fs.chmodSync('/data/files', 0o755); return 1;");

  for (const { net, name, first, next, on, press } of all) {
    step(`${name}: поставить ${first} кнопкой${next ? ` и обновить до ${next}` : ''}`);
    if (needsApp(net)) {
      await crm.login(pass);
      await crm.call('PUT', `/bridges/${net}/app`, APP);
    }
    await press('install', first);
    await on(first, 300);
    if (next) {
      await press('update', next);
      await on(next, 420);
    }
    await code(net, crm, pass);
  }
  step('Чужие программы отделены от CRM');
  const closed = () => {
    const who = running();
    need(nets.every(({ net }) => who.filter((x) => x.net === net).length === 2) && who.every((x) => x.own), `У каждого моста свой присмотр и своя программа, все от пользователя crmb (${who.length})`);
    need(!who.some((x) => x.env.includes('DATABASE_URL')), `Пароля базы в окружении моста нет (прочитано окружений: ${who.filter((x) => x.env.length).length})`);
    const [root, bridge] = [readable('root'), readable('crmb')];
    need(root.length === CLOSED.length && !bridge.length, `Файлы компании, ключ и копии мосту закрыты${bridge.length ? `, а открыто: ${bridge.join(', ')}` : root.length < CLOSED.length ? `. Нечего было проверить: ${CLOSED.filter((x) => !root.includes(x)).join(', ')}` : ''}`);
  };
  closed();
  const back = async () => { await crm.health(); for (const { version, on } of all) await on(version, 120); };
  step('Перезапуск и новый контейнер: мосты поднимаются сами');
  docker('restart', 'crm');
  await back();
  docker('up', '--detach', '--force-recreate', '--no-build', '--wait', '--wait-timeout', '180', 'crm');
  await back();
  closed();
  step('Выключить, включить и убрать');
  for (const { net, version, on, press } of all) {
    await press('stop');
    need(!running().some((x) => x.net === net), `${programOf(net)}: выключен, процессов не осталось`);
    await press('start');
    await on(version, 180);
    await press('remove');
    need(inside('root', `return !fs.existsSync('/data/system/bridge-data/${net}') && !fs.existsSync('/data/system/state/bridge-${net}.json');`), `${programOf(net)}: ключей не осталось`);
  }
  console.log('\nМосты в Docker проходят путь от установки до удаления');
}

async function tell(net, version, to) {
  const r = await releaseOf(net, version);
  const diff = process.env.BRIDGE_DIFF && existsSync(process.env.BRIDGE_DIFF) ? readFileSync(process.env.BRIDGE_DIFF, 'utf8') : '';
  const far = needsApp(net) ? 'подтвердила, что служебные чаты закрыты' : net === 'ig' ? 'попросила имя и пароль' : 'дошла до кода на экране';
  const { LIST } = await from('server/scripts/release/bridges.ts');
  const ours = LIST.nets[net]?.find((x) => x.mark === 'ok')?.version;
  const shaOf = async (path, v) => (await api(`${homeOf(net)}/contents/${path}?ref=v${v}`).catch(() => null))?.sha;
  const moved = [];
  for (const path of ours ? READ[net] ?? [] : []) {
    const was = await shaOf(path, ours);
    // Файл убрали или GitHub не ответил: пусть лучше посмотрят лишний раз.
    if (!was || was !== (await shaOf(path, version))) moved.push(`- https://github.com/${homeOf(net)}/blob/v${version}/${path}`);
  }
  writeFileSync(to, `Версия ${version} поставилась рядом с CRM, ${far}, обновилась с прежней и вернулась обратно. С настоящим номером или аккаунтом её здесь не проверяли.

Что сделать владельцу:

1. Проверьте её на пробном сервере с настоящим номером или аккаунтом: вход, сообщение туда и обратно, файл, ответ с телефона.
2. Допишите сверху в \`LIST.nets.${net}\` в \`server/scripts/release/bridges.ts\` и поднимите \`no\`. В \`crm\` поставьте наименьшую версию CRM, с которой проверяли:

\`\`\`ts
${JSON.stringify(r, null, 2)}
\`\`\`

3. \`node server/scripts/release/bridges.ts --send\`

Что нового у авторов: https://github.com/${homeOf(net)}/releases/tag/v${version}

Какие настройки поменялись у самих авторов${diff ? ':\n\n```diff\n' + diff + '\n```' : ': никакие.'}
${READ[net] ? `
Слова моста CRM знает наизусть: \`BRIDGE_SAYS\` в \`server/src/modules/messengers/nets/${net}.ts\` и \`deploy/lib/bridge-log.ts\`. ${moved.length ? `Эти исходники с версии ${ours} поменялись или пропали, до записи в список сверьте перечни с ними:\n\n${moved.join('\n')}` : `Исходники, по которым они сверены, с версии ${ours} не менялись.`} Часть слов приходит из mautrix-go: посмотрите, какую его версию называет \`go.mod\`, и сверьте \`bridgev2/portal.go\`.
` : ''}`);
}

const ACTS = { list: [list, 0], sign: [sign, 3], signall: [signall, 1], walk: [walk, 5], box: [box, 0], tell: [tell, 3] };
const [work, count] = ACTS[act] ?? [];
if (!work || args.length !== count) {
  console.error('bridges.mjs list | sign <сеть> <версии> <файл> | signall <файл> | walk <адрес> <имя> <список> <сеть> <версии> | box | tell <сеть> <версия> <файл>');
  process.exit(2);
}
await work(...args);
