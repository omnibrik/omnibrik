// Очередь к потоку, который собирает файлы. Поток один, работает по одному заданию и закрывается, когда долго нет дел.
import { Worker } from 'node:worker_threads';
import { lang, tr } from '@crm/shared/i18n';
import { PaperError, type Answer, type Job, type Made, type Tags } from './sheet.ts';

const LIMIT = 60_000;
const IDLE = 60_000;
let worker: Worker | null = null;
let rest: NodeJS.Timeout | undefined;
let last: Promise<unknown> = Promise.resolve();
let count = 0;

function open(): Worker {
  // env пустой: чужому файлу негде подсмотреть пароли сервера.
  const w = new Worker(new URL('./worker.ts', import.meta.url), { env: {}, resourceLimits: { maxOldGenerationSizeMb: 512 } });
  w.unref();
  w.once('exit', () => { if (worker === w) worker = null; });
  return w;
}
function once(job: Job): Promise<Made | Tags> {
  clearTimeout(rest);
  const w = (worker ??= open());
  const id = ++count;
  return new Promise<Made | Tags>((done, fail) => {
    const stop = () => {
      clearTimeout(timer);
      w.off('message', hear);
      w.off('error', broke);
      w.unref();
      rest = setTimeout(() => void w.terminate(), IDLE);
      rest.unref();
    };
    const hear = (a: Answer) => {
      if (a.id !== id) return;
      stop();
      if ('made' in a) done(a.made);
      else fail(a.error === null ? new Error('render') : new PaperError(a.error));
    };
    const broke = (e: Error & { code?: string }) => {
      stop();
      fail(e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? new PaperError(tr('Документ слишком большой: на него не хватает памяти сервера')) : e);
    };
    const timer = setTimeout(() => {
      stop();
      if (worker === w) worker = null;
      void w.terminate();
      fail(new PaperError(tr('Документ собирается дольше минуты. Уменьшите таблицу или файл Word')));
    }, LIMIT);
    w.on('message', hear);
    w.once('error', broke);
    w.ref();
    w.postMessage({ id, job, lang: lang() });
  });
}
/** PaperError: причина, которую можно показать человеку. */
export function render(job: Extract<Job, { kind: 'tags' }>): Promise<Tags>;
export function render(job: Exclude<Job, { kind: 'tags' }>): Promise<Made>;
export function render(job: Job): Promise<Made | Tags> {
  const mine = last.then(() => once(job));
  last = mine.catch(() => undefined);
  return mine;
}
