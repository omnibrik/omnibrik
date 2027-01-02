// Присмотр за мостом: один и тот же на Ubuntu (служба crm-bridge@) и в Docker (его запускает box.ts). Работает от пользователя моста, прав у него не больше.
//   node deploy/bridge-run.ts <папка моста>/run.json
// Ждёт CRM, запускает программу, пропускает из её журнала только безличное, раз в 15 секунд пишет пульс. Упала программа: уходит с её кодом, а поднимает снова тот, кто его запустил.
// CRM замолчала надолго: мост останавливается сам и ждёт её возвращения. Работал бы он дальше, его повторы кончились бы и принятые сообщения пропали.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import type { BridgePulse } from '@crm/shared/upgrade/bridges';
import type { BridgeRun, Fall } from './lib/bridge-files.ts';
import { cleanLine } from './lib/bridge-log.ts';
import { crmHears } from './lib/knock.ts';

const run = JSON.parse(readFileSync(process.argv[2], 'utf8')) as BridgeRun;
// Сокет моста открывает CRM, а она от другого пользователя: без этого прав на запись у неё не было бы.
process.umask(0o007);
/** Сам мост заканчивает начатое не дольше десяти секунд, остальное запас. */
const LAST = 15_000;
/** Только что запущенная программа заняла ещё пару мегабайт. Такое число обманет человека, поэтому сначала пульс о памяти молчит. */
const SETTLE = 3000;
/** Присмотр могут убить, например когда кончилась память. Мост должен уйти вместе с ним: иначе следующий присмотр запустил бы второй, с той же базой и тем же номером. На Ubuntu за этим следит и systemd, в Docker больше некому. Новых прав мост тоже не получит. */
const TIED = process.platform === 'linux' && existsSync('/usr/bin/setpriv') ? ['/usr/bin/setpriv', '--pdeathsig', 'KILL', '--no-new-privs', '--'] : [];
const signs: BridgePulse['signs'] = {};
/** Когда мост сказал в журнале, что в «Запросах» что-то появилось, старые первыми. Что там и от кого, отсюда не узнать: сверяет CRM. */
const requests: string[] = [];
let bridge: ChildProcess | null = null;
let stopping = false;

const write = async (path: string, value: unknown) => {
  const temp = `${path}.new`;
  await writeFile(temp, JSON.stringify(value), { mode: 0o640 });
  await rename(temp, path);
};
const quiet = (work: Promise<unknown>) => work.then(() => {}, () => {});

/** Память программы, МБ. */
const memoryOf = (pid: number): Promise<number> => readFile(`/proc/${pid}/status`, 'utf8').then((x) => Math.round(Number(/^VmRSS:\s*(\d+)/m.exec(x)?.[1] ?? 0) / 1024), () => 0);

function start(): { child: ChildProcess; code: Promise<number> } {
  const [file, ...args] = [...TIED, ...run.program];
  const child = spawn(file, [...args, '-n', '-c', run.config], {
    cwd: run.data, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    // Только своё: в окружении Docker лежит пароль базы, чужой программе он ни к чему. TICKS это 40 минут вместо пяти: иначе после простоя CRM сообщения обгоняли бы друг друга.
    env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: run.data, TMPDIR: resolve(run.data, 'tmp'), MAUTRIX_EVENT_HANDLING_TIMEOUT_TICKS: '80' },
  });
  for (const out of [child.stdout!, child.stderr!]) createInterface({ input: out }).on('line', (line) => {
    const { text, sign, request } = cleanLine(line);
    if (sign) signs[sign] = new Date().toISOString();
    if (request && run.requests) {
      requests.push(new Date().toISOString());
      if (requests.length > run.requests) requests.shift();
    }
    if (text) console.log(text);
  });
  return { child, code: new Promise((done) => child.on('error', (e: NodeJS.ErrnoException) => { console.error(`start: ${e.code}`); done(126); }).on('close', (code) => done(code ?? 128))) };
}
async function halt(): Promise<void> {
  const child = bridge;
  bridge = null;
  if (child && child.exitCode === null && child.signalCode === null) {
    const gone = new Promise((done) => child.once('close', done));
    child.kill('SIGTERM');
    const hard = setTimeout(() => child.kill('SIGKILL'), LAST);
    await gone;
    clearTimeout(hard);
  }
  // Нет пульса, нет и моста: так это понимает CRM.
  await quiet(rm(run.pulse, { force: true }));
}
async function leave(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await halt();
  process.exit(0);
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void leave());
if (process.send) process.on('message', (m) => void (m === 'stop' && leave())).on('disconnect', () => void leave());

/** Мост закончился сам. Служба по этому файлу видит, что ждать его бесполезно. */
async function fell(code: number): Promise<never> {
  const at = resolve(run.data, 'falls.json');
  const old = await readFile(at, 'utf8').then((x) => JSON.parse(x) as Fall[], () => []);
  await quiet(write(at, [...old, { at: new Date().toISOString(), code }].slice(-10)));
  await quiet(rm(run.pulse, { force: true }));
  console.error(`exit ${code}`);
  process.exit(code || 1);
}

while (!stopping) {
  // Пока CRM лежит, запускать мост незачем: первый же его вопрос останется без ответа.
  while (!stopping && !(await crmHears(run.crm))) await sleep(1000);
  if (stopping) break;
  await quiet(rm(run.bridge, { force: true }));
  const startedAt = new Date().toISOString();
  const { child, code } = start();
  bridge = child;
  let heard = Date.now();
  while (bridge === child) {
    const memory = Date.now() - Date.parse(startedAt) < SETTLE ? 0 : await memoryOf(child.pid ?? 0);
    await quiet(write(run.pulse, { at: new Date().toISOString(), startedAt, version: run.version, memory, signs, ...(run.requests ? { requests } : {}) } satisfies BridgePulse));
    const end = await Promise.race([code, sleep(run.every, null)]);
    if (stopping) break;
    if (end !== null) await fell(end);
    if (await crmHears(run.crm)) heard = Date.now();
    else if (Date.now() - heard > run.patience) {
      signs.silent = new Date().toISOString();
      console.error('CRM silent, bridge stopped until it is back');
      await halt();
    }
  }
}
