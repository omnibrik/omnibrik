// Один процесс сервера: подготовка базы, маршруты, фоновая работа и плавная остановка.
import { resolve } from 'node:path';
import { tr } from '@crm/shared/i18n';
import { buildApp } from './app.ts';
import { config } from './config.ts';
import { hear, openBus, single } from './core/bus.ts';
import { keepCrashes } from './core/crashes.ts';
import { closeTabs, everySecond, startEvents } from './core/events.ts';
import { refreshLang } from './core/lang.ts';
import { refreshMoney } from './core/rates.ts';
import { connect, ensureLocalDatabase, migrate } from './db.ts';
import { upkeepTick } from './modules/health/index.ts';
import { startPulse } from './modules/health/state.ts';
import { needKnown } from './modules/system/known.ts';
import { openClock } from './modules/sandbox/clock.ts';
import { whenFilled } from './modules/sandbox/inside.ts';
import { seed } from './seed/index.ts';

/** Столько ждём начатые запросы и фоновую работу. Дольше не ждёт и тот, кто нас останавливает. */
const PATIENCE = 25_000;

/** Процессов несколько, а журнал один: у каждой строки видно, когда и в каком процессе это случилось. */
function signLog(): void {
  for (const kind of ['log', 'warn', 'error'] as const) {
    const write = console[kind].bind(console);
    console[kind] = (...x: unknown[]) => write(`${new Date().toISOString().slice(0, 19).replace('T', ' ')} [${process.pid}]`, ...x);
  }
}

export async function serve(): Promise<void> {
  signLog();
  // Присмотр начинается до всего остального: обновление большой базы может занять минуты. Пока сервер не заработал, ждать нечего.
  let finish = async (): Promise<void> => process.exit(0);
  const stop = () => void finish();
  if (process.send) {
    // Процессом управляет тот, кто его запустил: его просьба или его исчезновение останавливают сервер.
    process.on('message', (m) => (m === 'ping' ? process.send!('pong') : m === 'stop' && stop()));
    process.on('disconnect', stop);
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop);

  await ensureLocalDatabase();
  const sql = connect();
  if (config.sandbox) await openClock(sql);
  await needKnown(sql).catch((e: Error) => {
    console.error(e.message);
    process.exit(1);
  });
  const fresh = await migrate(sql);
  if (fresh.length) console.log(tr('Обновлена схема базы: {list}', { list: fresh.join(', ') }));
  if (!config.sandbox) keepCrashes(sql);
  // На новой системе наполнение выбирает человек в мастере первого запуска. CRM_SEED=full ставит его сразу.
  const first = await seed(sql, { empty: process.env.CRM_SEED !== 'full' });
  if (first) console.log(tr('\n  Первый вход: логин {login}, пароль {password}\n  Он же записан в {path}. При входе система попросит его сменить.\n', { login: first.login, password: first.password, path: resolve(config.dataDir, 'admin.txt') }));

  // То, что процесс держит в памяти, он перечитывает по сообщению базы: поменять это мог любой другой.
  hear('money', single(() => refreshMoney(sql)).run, { again: true });
  hear('lang', single(() => refreshLang(sql)).run, { again: true });
  const closeBus = await openBus(sql);
  const app = await buildApp(sql, { log: true });
  everySecond(upkeepTick);
  const stopPulse = startPulse(sql);
  let stopEvents = async (): Promise<void> => {};
  const run = () => void (stopEvents = startEvents(sql));
  if (config.sandbox) await whenFilled(sql, run);
  else run();

  let closing = false;
  finish = async () => {
    if (closing) return;
    closing = true;
    setTimeout(() => {
      console.error(tr('Начатая работа не закончилась вовремя, сервер останавливается без неё'));
      process.exit(1);
    }, PATIENCE).unref();
    // Фоновая работа сразу переходит к другому процессу, живые обновления закрываются, начатые запросы доходят до конца.
    const events = stopEvents();
    closeTabs();
    await app.close();
    await events;
    await stopPulse();
    await closeBus();
    await sql.end({ timeout: 5 });
    process.exit(0);
  };
  try {
    await app.listen(config.copyPipe ? { path: config.copyPipe } : { port: config.port, host: config.host });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
    console.error(tr('Порт {port} уже занят: похоже, CRM или другая программа уже работает на нём. Остановите её или задайте другой порт, например CRM_PORT={next}', { port: String(config.port), next: String(config.port + 1) }));
    process.exit(1);
  }
  console.log(tr('Сервер работает: http://{host}:{port}', { host: config.host, port: config.port }));
  process.send?.('ready');
}
