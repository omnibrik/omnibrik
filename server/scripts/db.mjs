// Локальный PostgreSQL для разработки. Работает в фоне, данные лежат в CRM/data/pg, наружу порт не открыт.
//   npm run db        запустить (если уже работает, ничего не делает)
//   npm run db stop   остановить
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Язык тот же, что у команды модулей: CRM_LANG, а без него язык компьютера.
const say = (ru, en) => (/^ru/i.test(process.env.CRM_LANG || Intl.DateTimeFormat().resolvedOptions().locale) ? ru : en);

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dir = resolve(root, 'data');
const cluster = resolve(dir, 'pg');
const system = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
const bin = (name) => resolve(root, `node_modules/@embedded-postgres/${system}-${process.arch}/native/bin`, process.platform === 'win32' ? `${name}.exe` : name);

const run = (name, args, options = {}) => {
  const r = spawnSync(bin(name), args, { stdio: 'ignore', windowsHide: true, ...options });
  if (r.error) throw r.error;
  return r.status === 0;
};

if (process.argv[2] === 'stop') {
  console.log(run('pg_ctl', ['stop', '-D', cluster, '-m', 'fast', '-w']) ? say('База остановлена', 'The database is stopped') : say('База не была запущена', 'The database was not running'));
  process.exit(0);
}

mkdirSync(dir, { recursive: true });
const file = resolve(dir, 'db.json');
if (!existsSync(file)) {
  writeFileSync(file, JSON.stringify({ port: 55432, user: 'crm', password: randomBytes(18).toString('base64url') }, null, 2));
}
const saved = JSON.parse(readFileSync(file, 'utf8'));
const { user, password } = saved;
let { port } = saved;

const answers = () =>
  new Promise((done) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.destroy();
      done(true);
    });
    socket.on('error', () => done(false));
  });
/** Порт занимает наша база или чужая: рядом бывает вторая копия проекта, и её базе наш пароль не подойдёт. */
const ours = () => {
  try {
    return Number(readFileSync(resolve(cluster, 'postmaster.pid'), 'utf8').split('\n')[3]) === port;
  } catch {
    return false;
  }
};
while ((await answers()) && !ours()) port++;
if (port !== saved.port) writeFileSync(file, JSON.stringify({ ...saved, port }, null, 2));
if (await answers()) {
  console.log(say(`База уже работает, порт ${port}`, `The database is already running, port ${port}`));
  process.exit(0);
}

if (!existsSync(resolve(cluster, 'PG_VERSION'))) {
  const secret = resolve(dir, 'init.tmp');
  writeFileSync(secret, password);
  const ok = run('initdb', ['-D', cluster, '-U', user, '-A', 'scram-sha-256', `--pwfile=${secret}`, '--encoding=UTF8', '--locale=C', '--locale-provider=icu', '--icu-locale=ru-RU'], { stdio: 'inherit' });
  rmSync(secret);
  if (!ok) throw new Error(say('Не удалось создать базу', 'Couldn’t create the database'));
}
const flags = `-p ${port} -c listen_addresses=127.0.0.1 -c shared_buffers=96MB -c max_connections=250 -c timezone=UTC`;
run('pg_ctl', ['start', '-D', cluster, '-l', resolve(dir, 'pg.log'), '-o', flags, '-w', '-t', '40'], { detached: true });
if (!(await answers())) {
  console.error(readFileSync(resolve(dir, 'pg.log'), 'utf8').split('\n').slice(-15).join('\n'));
  throw new Error(say('База не запустилась, подробности выше и в data/pg.log', 'The database didn’t start, see the details above and in data/pg.log'));
}
console.log(say(`База работает, порт ${port}`, `The database is running, port ${port}`));
