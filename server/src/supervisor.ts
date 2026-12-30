// Присмотр за процессами сервера. Сам он запросов не обслуживает и с базой не говорит, поэтому ронять его нечему.
import cluster, { type Worker } from 'node:cluster';
import { tr } from '@crm/shared/i18n';

/** Чуть дольше, чем процесс ждёт свои запросы. */
const PATIENCE = 30_000;
/** Проверка, что процесс жив: сколько ответов подряд он может пропустить. */
const PING = 10_000;
const MISSES = 6;

export function supervise(size: number): void {
  cluster.schedulingPolicy = cluster.SCHED_RR;
  const missed = new Map<number, number>();
  let worked = false;
  let stopping = false;
  let ready = 0;

  const start = (fails = 0): void => {
    const from = Date.now();
    const w = cluster.fork();
    missed.set(w.id, 0);
    let up = false;
    w.on('message', (m) => {
      if (m === 'pong') missed.set(w.id, 0);
      if (m !== 'ready') return;
      [up, worked] = [true, true];
      if (++ready === size) console.log(tr('Работают все процессы: {size}', { size }));
    });
    w.on('exit', (code, signal) => {
      missed.delete(w.id);
      if (up) ready--;
      if (stopping) return void (Object.keys(cluster.workers ?? {}).length || process.exit(0));
      // Ни один процесс ещё ни разу не заработал: дело в настройке или базе, и это должен увидеть тот, кто запускал.
      if (!worked) {
        console.error(tr('Сервер не запустился, причина написана выше'));
        process.exit(1);
      }
      const again = Date.now() - from > 60_000 ? 0 : fails + 1;
      const pause = again ? Math.min(30_000, 500 * 2 ** (again - 1)) : 0;
      console.error(tr('Процесс {pid} остановился ({signal}), остальные работают. Новый запустится через {value} с', { pid: w.process.pid ?? '', signal: signal ?? tr('код {code}', { code }), value: pause / 1000 }));
      setTimeout(() => stopping || start(again), pause);
    });
  };
  for (let i = 0; i < size; i++) start();

  const all = (): Worker[] => Object.values(cluster.workers ?? {}).filter((w): w is Worker => !!w);
  setInterval(() => {
    for (const w of all()) {
      const n = missed.get(w.id) ?? 0;
      if (n >= MISSES) {
        console.error(tr('Процесс {pid} не отвечает {value} с, останавливаем его', { pid: w.process.pid ?? '', value: (n * PING) / 1000 }));
        w.process.kill('SIGKILL');
        continue;
      }
      missed.set(w.id, n + 1);
      if (w.isConnected()) w.send('ping');
    }
  }, PING).unref();

  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    if (!all().length) process.exit(0);
    for (const w of all()) if (w.isConnected()) w.send('stop');
    setTimeout(() => {
      for (const w of all()) w.process.kill('SIGKILL');
    }, PATIENCE);
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop);
  if (process.send) {
    process.on('message', (m) => m === 'stop' && stop());
    process.on('disconnect', stop);
    process.send('ready');
  }
}
