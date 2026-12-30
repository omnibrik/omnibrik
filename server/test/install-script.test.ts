// Установщик от первой до последней строки. bash, tar, openssl, sed и awk настоящие, а apt, systemd и ufw подставные: корень сервера лежит во временной папке.
// То, что он написал для PostgreSQL, проверяет настоящий PostgreSQL. Весь путь на чистой Ubuntu проходит .github/scripts/install.sh.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import postgres from 'postgres';
import { caddyWhy } from '../../deploy/lib/check.ts';
import { hbaFile, postgresFile } from '../../deploy/lib/files.ts';
import { packRelease } from '../scripts/release/pack.ts';

const bash = ['/bin/bash', 'C:/Program Files/Git/bin/bash.exe'].find((x) => (process.platform === 'win32') === x.startsWith('C:') && existsSync(x));
const skip = bash ? false : 'здесь нет bash';
const source = readFileSync(resolve(import.meta.dirname, '../../deploy/install.sh'), 'utf8').replaceAll('\r\n', '\n');
const raw = (key: KeyObject) => key.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
/** Путь, который понимает bash: на Windows это /c/Users/…. */
const inBash = (path: string) => path.replaceAll('\\', '/').replace(/^([A-Z]):/i, (_x, d: string) => `/${d.toLowerCase()}`);

const dir = mkdtempSync(resolve(tmpdir(), 'crm-install-'));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const file = resolve(dir, 'crm-1.4.0.tar');
before(async () => {
  const files = new Map(Object.entries({ 'shared/src/i18n.ts': '1', 'server/src/main.ts': '2', 'deploy/crm.ts': '3' }).map(([k, v]) => [k, Buffer.from(v)]));
  await packRelease({ version: '1.4.0', date: '2027-01-01', from: '1.0.0', platform: 'linux-x64', node: '26.0.0', news: { en: [{ version: '1.4.0', date: '2027-01-01', about: 'He said "payload":{"size":1}', parts: [] }] }, migrations: [], files, exec: () => false, links: {}, install: Buffer.from('#') }, file, privateKey);
});

const UBUNTU = `PRETTY_NAME="Ubuntu 24.04.3 LTS"\nNAME="Ubuntu"\nVERSION_ID="24.04"\nVERSION="24.04.3 LTS (Noble Numbat)"\nVERSION_CODENAME=noble\nID=ubuntu\nID_LIKE=debian\nHOME_URL="https://www.ubuntu.com/"\nUBUNTU_CODENAME=noble\n`;
const ready = (text: string, key: string, version: string) => text.replace('@KEY@', key).replace('@VERSION@', version);
/** Чистый сервер: то, что лежит на нём до установки, и подставные программы. */
function server(name: string, script = ready(source, raw(publicKey), '1.4.0')) {
  const root = resolve(dir, name);
  const at = (path: string) => resolve(root, path);
  const put = (path: string, text: string) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
  };
  const r = inBash(root);
  put('etc/os-release', UBUNTU);
  put('proc/meminfo', 'MemTotal:       12288000 kB\nMemFree: 1 kB\n');
  for (const x of ['run/systemd/system', 'etc/apt/sources.list.d', 'usr/share/keyrings', 'usr/local/bin', 'var/lib', 'var/backups', 'opt']) mkdirSync(at(x), { recursive: true });
  const log = `echo "$(basename "$0") $*" >>${r}/log`;
  const bin: Record<string, string> = {
    id: 'echo 0', uname: 'echo x86_64', ss: `echo 'LISTEN 0      4096               *:443              *:*    users:(("caddy",pid=5,fd=7))'`, df: `printf 'x\\nx 1 1 50000 1%% /\\n'`, sshd: `printf 'port 2222\\nport 22\\n'`, systemctl: log, ufw: log, chown: log, runuser: 'case "$*" in *encoding*) echo UTF8 ;; esac', pg_lsclusters: 'echo "18  main    5432 online postgres /var/lib/postgresql/18/main"',
    gpg: `while [ "$1" != -o ]; do shift; done; cat >"$2"`,
    curl: `while [ $# -gt 0 ]; do [ "$1" = -o ] && { echo deb >"$2"; exit; }; shift; done; echo key`,
    install: `d=; while :; do case "$1" in -d) d=1 ;; -m|-o|-g) shift ;; *) break ;; esac; shift; done; if [ "$d" ]; then mkdir -p "$@"; else cp "$1" "$2"; fi`,
    crm: `${log}; [ "$1" != postgres ] || echo 'shared_buffers = 3GB'`,
    'apt-get': `${log}
case " $* " in *' postgresql-common '*) mkdir -p ${r}/etc/postgresql-common ${r}/usr/share/postgresql-common/pgdg
  printf "# чужая строка\\n#initdb_options = ''\\n" >${r}/etc/postgresql-common/createcluster.conf
  printf '#!/bin/sh\\necho "pgdg $*" >>${r}/log\\n' >${r}/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
  chmod 755 ${r}/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh ;; esac
case " $* " in *' postgresql-18 '*) mkdir -p ${r}/etc/postgresql/18/main/conf.d; echo 'local all postgres peer' >${r}/etc/postgresql/18/main/pg_hba.conf ;; esac
case " $* " in *' caddy '*) mkdir -p ${r}/etc/caddy; [ -f ${r}/etc/caddy/Caddyfile ] || printf '# The Caddyfile is an easy way to configure Caddy\\n:80 {\\n}\\n' >${r}/etc/caddy/Caddyfile ;; esac`,
  };
  for (const [k, body] of Object.entries(bin)) {
    put(`bin/${k}`, `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(at(`bin/${k}`), 0o755);
  }
  const text = script.split('\n')
    .map((line, i) => (i ? line.replace(/(^|[\s"'=(<>^])\/(etc|opt|var|usr|run|proc)(?=[/\s])/g, (_x, a: string, b: string) => `${a}${r}/${b}`) : line)).join('\n')
    .replace('set -Eeuo pipefail\n', `set -Eeuo pipefail\nPATH=${r}/bin:$PATH\n`);
  put('install.sh', text);
  const run = (env: Record<string, string> = {}, archive = file) => new Promise<{ code: number | null; out: string }>((done) => {
    const { LC_ALL: _a, LANG: _b, CRM_LANG: _c, ...clean } = process.env;
    const child = spawn(bash!, [inBash(at('install.sh')), inBash(archive)], { env: { ...clean, ...env }, windowsHide: true });
    let out = '';
    for (const x of [child.stdout, child.stderr]) x.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.on('close', (code) => done({ code, out }));
  });
  return { at, put, run, read: (path: string) => readFileSync(at(path), 'utf8') };
}
const count = (text: string, part: string) => text.split(part).length - 1;

// Команда выпуска прогоняет установщик ещё раз, уже на готовом архиве.
const made = process.env.CRM_TRY_RELEASE;
test('готовый архив ставится своим же установщиком', { skip: skip || (made ? false : 'архив не назван: CRM_TRY_RELEASE') }, async () => {
  const inside = (name: string) => spawnSync(bash!, ['-c', 'tar -xOf "$1" "$2"', '-', inBash(resolve(made!)), name], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true }).stdout;
  const { version } = JSON.parse(inside('release.json')) as { version: string };
  const s = server('real', inside('install.sh'));
  const r = await s.run({ CRM_LANG: 'ru' }, resolve(made!));
  assert.equal(r.code, 0, r.out);
  for (const x of ['node/bin/node', 'server/src/main.ts', 'server/src/modules/system/inner.ts', 'server/migrations/001_init.sql', 'shared/src/lang/en.json', 'web/dist/index.html', 'deploy/crm.ts', 'deploy/files/crm@.service', 'node_modules/fastify/package.json', 'node_modules/@crm/shared', 'release.sig'])
    assert.ok(existsSync(s.at(`opt/crm/releases/${version}/${x}`)), x);
});

test('на чистой Ubuntu установка доходит до конца, второй запуск ничего не удваивает', { skip }, async () => {
  const s = server('clean');
  const first = await s.run({ CRM_LANG: 'ru' });
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /Программа готова[\s\S]*sudo crm new main crm\.example\.com/);
  assert.deepEqual(readdirSync(s.at('opt/crm/releases')), ['1.4.0']);
  assert.ok(existsSync(s.at('opt/crm/releases/1.4.0/release.sig')) && existsSync(s.at('opt/crm/releases/1.4.0/server/src/main.ts')) && existsSync(s.at('opt/crm/tool')));
  assert.equal(s.read('etc/crm/lang').trim(), 'ru');
  assert.match(s.read('usr/local/bin/crm'), /deploy\/crm\.ts "\$@"/);
  const hba = s.read('etc/postgresql/18/main/pg_hba.conf').split('\n').filter((x) => x && !x.startsWith('#'));
  assert.deepEqual(hba, ['include_dir pg_hba.crm.d', 'local all postgres peer'], 'правила CRM стоят раньше остальных');
  assert.match(s.read('etc/postgresql/18/main/conf.d/50-crm.conf'), /shared_buffers = 3GB/);
  assert.match(s.read('etc/postgresql-common/createcluster.conf'), /чужая строка\ninitdb_options = '--encoding=UTF8/);
  assert.doesNotMatch(s.read('etc/caddy/Caddyfile'), /:80|easy way/, 'заглушка из пакета убрана');
  const log = s.read('log').split('\n');
  const ufw = log.filter((x) => x.startsWith('ufw'));
  assert.deepEqual(ufw, ['ufw allow 22/tcp', 'ufw allow 2222/tcp', 'ufw allow 80/tcp', 'ufw allow 443', 'ufw --force enable'], 'сначала открывается вход хозяина, потом включается брандмауэр');
  assert.ok(log.indexOf('crm setup 1.4.0') > 0 && log.includes('pgdg -y'));

  s.put('etc/caddy/Caddyfile', `${s.read('etc/caddy/Caddyfile')}old.example.com {\n}\n`);
  const again = await s.run();
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /The program is ready/);
  assert.equal(s.read('etc/crm/lang').trim(), 'ru', 'выбранный язык остаётся');
  assert.equal(count(s.read('etc/postgresql/18/main/pg_hba.conf'), 'include_dir'), 1);
  assert.equal(count(s.read('etc/caddy/Caddyfile'), 'import '), 1);
  assert.match(s.read('etc/caddy/Caddyfile'), /old\.example\.com/, 'чужие адреса на месте');
});

/** Программа из пакета PostgreSQL, который стоит у разработчика и на машинах проверки. */
const native = (name: string) => resolve(import.meta.dirname, `../../node_modules/@embedded-postgres/${{ win32: 'windows', darwin: 'darwin' }[process.platform as string] ?? 'linux'}-${process.arch}/native/bin`, process.platform === 'win32' ? `${name}.exe` : name);
const freePort = () => new Promise<number>((done) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address() as AddressInfo;
    s.close(() => done(port));
  });
});
test('настоящий PostgreSQL запускается с тем, что написали установщик и команда crm', { skip: skip || (existsSync(native('postgres')) ? false : 'здесь нет своего PostgreSQL') }, async () => {
  const base = resolve(dir, 'pg');
  writeFileSync(resolve(dir, 'secret'), 'only-for-tests');
  const made = spawnSync(native('initdb'), ['-D', base, '-U', 'postgres', '-A', 'scram-sha-256', `--pwfile=${resolve(dir, 'secret')}`, '--encoding=UTF8', '--locale=C', '--locale-provider=icu', '--icu-locale=und', '--data-checksums'], { encoding: 'utf8', windowsHide: true });
  assert.equal(made.status, 0, made.stderr);

  // Установщику достаётся файл правил из самого PostgreSQL, а не выдуманный.
  const s = server('alive');
  s.put('etc/postgresql/18/main/pg_hba.conf', readFileSync(resolve(base, 'pg_hba.conf'), 'utf8'));
  mkdirSync(s.at('etc/postgresql/18/main/conf.d'));
  // Эта сборка бывает без сжатия lz4. В пакетах Ubuntu оно есть, и там эту строку проверяет .github/scripts/install.sh.
  const lz4 = spawnSync(native('postgres'), ['-D', base, '-c', 'wal_compression=lz4', '-C', 'wal_compression'], { windowsHide: true }).status === 0;
  s.put('pg.conf', lz4 ? postgresFile(1024) : postgresFile(1024).replace('wal_compression = lz4\n', ''));
  s.put('bin/crm', `#!/usr/bin/env bash\n[ "$1" != postgres ] || cat ${inBash(s.at('pg.conf'))}\n`);
  const r = await s.run();
  assert.equal(r.code, 0, r.out);
  s.put('etc/postgresql/18/main/pg_hba.crm.d/crm_main.conf', hbaFile('main'));
  cpSync(s.at('etc/postgresql/18/main'), base, { recursive: true });
  appendFileSync(resolve(base, 'postgresql.conf'), "\ninclude_dir = 'conf.d'\n");

  const port = await freePort();
  // В Ubuntu PostgreSQL слушает только местный сокет, а Node на Windows к такому сокету не подключится.
  const child = spawn(native('postgres'), ['-D', base, '-p', String(port), '-c', 'listen_addresses=127.0.0.1', '-c', `unix_socket_directories=${process.platform === 'win32' ? '' : base}`], { windowsHide: true });
  const gone = new Promise((done) => child.on('close', done));
  let out = '';
  const up = new Promise<void>((done, fail) => {
    child.on('error', fail).on('close', () => fail(new Error(`PostgreSQL не запустился:\n${out}`)));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (out += d).includes('ready to accept connections') && done());
  });
  const as = (user: string) => postgres({ host: '127.0.0.1', port, user, password: 'only-for-tests', database: 'postgres', max: 1, connect_timeout: 10 });
  try {
    await up;
    const sql = as('postgres');
    const rules = await sql<{ type: string; user: string[]; how: string; error: string | null }[]>`select type, user_name as "user", auth_method as how, error from pg_hba_file_rules order by line_number, rule_number`;
    assert.deepEqual(rules.filter((x) => x.error), []);
    const own = rules.filter((x) => x.user?.includes('crm_main')).map((x) => `${x.type} ${x.how}`);
    assert.deepEqual(own, ['local peer', 'local reject', 'host reject']);
    // listen_addresses заняла строка запуска выше.
    assert.deepEqual([...(await sql`select name, error from pg_file_settings where error is not null and name <> 'listen_addresses'`)], []);
    await sql`create role crm_main login password 'only-for-tests'`;
    await sql.end();
    // Пароль верный, но компания входит в базу только через местный сокет.
    await assert.rejects(async () => as('crm_main')`select 1`, /reject/);
  } finally {
    spawnSync(native('pg_ctl'), ['stop', '-D', base, '-m', 'immediate', '-w'], { windowsHide: true });
    await gone;
  }
});

test('прежний установщик остановился на базе: новый чинит его след и доходит до конца', { skip }, async () => {
  const s = server('stuck');
  const r = inBash(s.at('.'));
  s.put('etc/postgresql/18/main/pg_hba.conf', "# Копии CRM: каждая видит только свои базы.\ninclude_dir 'pg_hba.crm.d'\n\nlocal all postgres peer\n");
  s.put('etc/postgresql/18/main/conf.d/50-crm.conf', 'shared_buffers = 3GB\n');
  s.put('opt/crm/tool/old', 'прежний выпуск');
  // База выключена, пока её не попросят запуститься.
  s.put('bin/systemctl', `#!/usr/bin/env bash\necho "systemctl $*" >>${r}/log\ncase "$*" in 'is-active -q postgresql@18-main') [ -f ${r}/up ] ;; *start*postgresql@18-main) touch ${r}/up ;; esac\n`);
  const done = await s.run({ CRM_LANG: 'ru' });
  assert.equal(done.code, 0, done.out);
  assert.deepEqual(s.read('etc/postgresql/18/main/pg_hba.conf').split('\n').filter((x) => x && !x.startsWith('#')), ['include_dir pg_hba.crm.d', 'local all postgres peer']);
  assert.ok(!existsSync(s.at('opt/crm/tool/old')) && existsSync(s.at('opt/crm/tool')), 'компаний нет: команда crm берётся из нового выпуска');
  // Компания уже есть: программу под ней меняет только обновление.
  s.put('etc/crm/main.json', '{}');
  s.put('opt/crm/tool/mark', '');
  assert.equal((await s.run()).code, 0);
  assert.ok(existsSync(s.at('opt/crm/tool/mark')));
});

test('PostgreSQL не запустился или не понимает свои правила: установщик говорит почему', { skip }, async () => {
  const [dead, odd] = ['dead', 'odd'].map((x) => server(x));
  dead.put('var/log/postgresql/postgresql-18-main.log', 'FATAL:  could not load pg_hba.conf\n');
  dead.put('bin/systemctl', '#!/usr/bin/env bash\ncase "$*" in *start*postgresql*) exit 1 ;; esac\n');
  odd.put('bin/runuser', '#!/usr/bin/env bash\ncase "$*" in *encoding*) echo UTF8 ;; *rules*) echo "pg_hba.conf, 7: invalid" ;; esac\n');
  const [a, b] = await Promise.all([dead.run({ CRM_LANG: 'ru' }), odd.run()]);
  assert.equal(a.code, 1);
  assert.match(a.out, /FATAL: {2}could not load pg_hba\.conf\s+Не вышло: PostgreSQL не запустился, причина строками выше/);
  assert.equal(b.code, 1);
  assert.match(b.out, /access rules\. Fix it: pg_hba\.conf, 7: invalid/);
});

test('порты 80 и 443 держит чужая программа: установка называет её и ничего не ставит', { skip }, async () => {
  const s = server('busy');
  s.put('bin/ss', `#!/usr/bin/env bash
echo 'LISTEN 0      511          0.0.0.0:80          0.0.0.0:*    users:(("nginx",pid=812,fd=6),("nginx",pid=811,fd=6))'
echo 'LISTEN 0      511             [::]:80             [::]:*    users:(("nginx",pid=812,fd=7),("nginx",pid=811,fd=7))'
echo 'LISTEN 0      4096   10.1.0.5%eth0:443         0.0.0.0:*'
`);
  const r = await s.run({ CRM_LANG: 'ru' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /другая программа: 0\.0\.0\.0:80 nginx,10\.1\.0\.5%eth0:443 ,\[::\]:80 nginx\. Остановите её/);
  assert.equal(existsSync(s.at('log')) && /apt-get/.test(s.read('log')), false);
});

test('Caddy не принял адрес: причина берётся из его журнала и сказана словами', () => {
  const log = `{"level":"info","msg":"adapted config to JSON"}
{"level":"error","ts":1,"logger":"admin.api","msg":"request error","error":"loading config: loading new config: http app module: start: listening on :443: listen tcp :443: bind: address already in use","status_code":400}
{"level":"error","ts":2,"msg":"sending configuration to instance: caddy responded with error: HTTP 400: {\\"error\\":\\"loading config\\"}\\n"}
caddy.service: Control process exited, code=exited, status=1/FAILURE`;
  assert.match(caddyWhy(log), /^Порт 443 занят другой программой/);
  assert.equal(caddyWhy('{"error":"unknown directive \\"x\\""}'), 'Caddy не принял настройки адреса: unknown directive "x"');
  assert.match(caddyWhy('ничего похожего'), /journalctl -u caddy$/);
});

test('на сервере уже есть другая база: установка останавливается, а не заводит компании в ней', { skip }, async () => {
  const s = server('taken');
  s.put('bin/pg_lsclusters', '#!/usr/bin/env bash\nprintf "16  main    5432 online\\n18  main    5433 online\\n"\n');
  const r = await s.run({ CRM_LANG: 'ru' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /порт 5432 занят другой базой/);
  assert.equal(existsSync(s.at('opt/crm')), false);
});

test('другая система, чужая подпись и испорченный файл: ничего не ставится', { skip }, async () => {
  const [old, alien, torn] = ['old', 'alien', 'torn'].map((x) => server(x));
  old.put('etc/os-release', UBUNTU.replaceAll('24.04', '22.04'));
  alien.put('install.sh', alien.read('install.sh').replace(raw(publicKey), raw(generateKeyPairSync('ed25519').publicKey)));
  const bad = resolve(dir, 'bad.tar');
  const body = readFileSync(file);
  // Меняется байт внутри программы: подпись описания цела, а сумма файлов уже другая.
  body[body.indexOf('files.tar.gz') + 512 + 40] ^= 255;
  writeFileSync(bad, body);
  const [a, b, c] = await Promise.all([old.run(), alien.run({ CRM_LANG: 'ru' }), torn.run({}, bad)]);
  assert.match(a.out, /Ubuntu 24\.04 is needed, this is Ubuntu 22\.04\.3 LTS/);
  assert.match(b.out, /Не вышло: подпись не сходится/);
  assert.match(c.out, /the release file is damaged/);
  for (const [s, r] of [[old, a], [alien, b], [torn, c]] as const) {
    assert.equal(r.code, 1, r.out);
    assert.equal(existsSync(s.at('log')) && /apt-get|ufw|crm/.test(s.read('log')), false);
    assert.deepEqual(readdirSync(s.at('opt')), []);
  }
});
