// Ключ запуска для серверов из life-kit.ts: node --import life-clock.ts main.ts. Сам сервер при этом не меняется.
// Время в нём впереди настоящего, а переводят его сразу у всех: у базы (функция now() из схемы copy) и у каждого процесса.
import { existsSync, readFileSync } from 'node:fs';
import { shiftDate } from '@crm/shared/sandbox';

// Пока процесс поднимался, часы остальным могли перевести: верное время он спрашивает у проверки.
let ahead = await new Promise<number>((done) => {
  const hear = (m: { life?: string; ahead?: number }) => {
    if (m?.life !== 'start') return;
    process.off('message', hear);
    done(m.ahead!);
  };
  process.on('message', hear);
  process.send!({ life: 'hello' });
});
shiftDate(() => ahead);

// Проверки раз в секунду идут впятеро чаще: полгода нужно прожить за час.
const every = globalThis.setInterval;
globalThis.setInterval = ((fn: () => void, ms?: number, ...rest: unknown[]) => every(fn, ms === 1000 ? 200 : ms, ...(rest as []))) as typeof setInterval;

const still = new Int32Array(new SharedArrayBuffer(4));
process.on('message', (m: { life?: string; file?: string }) => {
  if (m?.life === 'hold') {
    // Процесс стоит, пока базе переводят часы: иначе половина дела прошла бы в одном дне, а половина в другом.
    process.send!({ life: 'held' }, undefined, {}, () => {
      while (!existsSync(m.file!)) Atomics.wait(still, 0, 0, 3);
      ahead = Number(readFileSync(m.file!, 'utf8')) || ahead;
      process.send!({ life: 'free' });
    });
  } else if (m?.life === 'memory') {
    (globalThis as { gc?: () => void }).gc?.();
    process.send!({ life: 'memory', heap: process.memoryUsage().heapUsed });
  }
});

// Наружу эти серверы не ходят: известен только один сторонний сервис, он стоит в самой проверке.
const { network } = await import('../src/modules/engine/http.ts');
network.isInternal = () => false;
network.resolve = async (host) => {
  if (host !== 'service.test') throw Object.assign(new Error(host), { code: 'ENOTFOUND' });
  return [{ address: '127.0.0.1', family: 4 }];
};
// О новых версиях спрашивать некого: иначе каждый день жизни начинался бы строкой об ошибке.
const { hub } = await import('../src/modules/system/source.ts');
hub.repo = null;
