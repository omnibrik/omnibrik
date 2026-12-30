// Песочница для чужого кода: несколько рабочих потоков, очередь ограничена, зависший поток убивается и заменяется новым.
// Потоки делятся между владельцами кода (процесс, калькулятор, модуль): кто завис, тот задерживает только себя.
import { randomInt } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { AppError } from '../../../core/errors.ts';
import { LIMITS, type Answer, type Ask, type Job, type ModuleJob, type ModuleLimits, type Raw, type Resting } from './limits.ts';

/** Потоков, которые считают одновременно. */
const ACTIVE = Math.max(3, Math.min(4, availableParallelism() - 1));
/** Всего потоков вместе с теми, что ждут ответа чужого сервиса и ничего не считают. */
const TOTAL = 10;
/** Сколько потоков может занять один владелец. */
const SHARE = 2;
/** Все, кто недавно завис, вместе работают в одном потоке: остальным остаются свободные. */
const SLOW = 1;
const SLOW_FOR = 60_000;
const MAX_QUEUE = 200;
const OWN_QUEUE = 20;
/** Поток без дела закрывается и отдаёт память. */
const IDLE = 30_000;
/** Сколько поток может запускаться: загрузка песочницы не входит во время работы кода. */
const BOOT = 15_000;

export interface CodeResult {
  value: Json;
  /** Почему код не дал результата, вместе с номером строки. */
  error: string | null;
  line: number | null;
  log: string[];
  ms: number;
}

interface Waiting {
  owner: string;
  job: Job | ModuleJob;
  done: (r: Raw) => void;
  /** Только у модулей: обращение кода к системе. */
  ask?: (method: string, args: string) => Promise<string>;
}
interface Thread {
  worker: Worker;
  /** waiting: код модуля ждёт ответа и процессор не занимает. */
  state: 'starting' | 'idle' | 'busy' | 'waiting';
  current: Waiting | null;
  timer: NodeJS.Timeout | undefined;
  /** Общий предел времени запуска модуля. */
  wall: NodeJS.Timeout | undefined;
  /** Сколько ответов отправлено нынешнему запуску. */
  sent: number;
}
const threads = new Set<Thread>();
const queue: Waiting[] = [];
/** Кто недавно завис и до какого времени работает по остаточному правилу. */
const slow = new Map<string, number>();

const broken = (name: string): Raw => ({ json: null, error: { name, message: '', stack: '' }, log: [], ms: LIMITS.time });

const isSlow = (owner: string): boolean => {
  const until = slow.get(owner) ?? 0;
  if (until > Date.now()) return true;
  slow.delete(owner);
  return false;
};
/** Один владелец: заявки одного процесса, расчёты одного калькулятора, один модуль. Служит и очереди заявок в step.ts. */
export const share = (owner: string, running: Iterable<string>, most = SHARE): boolean => {
  const list = [...running];
  const mine = list.filter((x) => x === owner).length;
  return isSlow(owner) ? !mine && list.filter(isSlow).length < SLOW : mine < most;
};
/** Кому сейчас начинать нельзя: свою долю они уже заняли. */
export const crowded = (busy: string[]): string[] => [...new Set([...slow.keys(), ...busy])].filter((owner) => !share(owner, busy));
const running = (): string[] => [...threads].flatMap((t) => (t.current ? [t.current.owner] : []));
const mostOf = (w: Waiting): number => ('module' in w.job ? w.job.limits.atOnce : SHARE);
/** Кому начать: из тех, у кого есть место, тому, кто занимает меньше потоков, а среди равных тому, кто ждёт дольше. */
function pick(): Waiting | undefined {
  const now = running();
  let best = -1;
  let least = Infinity;
  for (const [i, w] of queue.entries()) {
    const mine = now.filter((x) => x === w.owner).length;
    if (mine < least && share(w.owner, now, mostOf(w))) [best, least] = [i, mine];
    if (!least) break;
  }
  return best < 0 ? undefined : queue.splice(best, 1)[0];
}

function settle(t: Thread, r: Raw): void {
  clearTimeout(t.timer);
  clearTimeout(t.wall);
  const { current } = t;
  t.current = null;
  if (current && r.error?.name === 'Late') slow.set(current.owner, Date.now() + SLOW_FOR);
  current?.done(r);
}
function drop(t: Thread): void {
  clearTimeout(t.timer);
  clearTimeout(t.wall);
  threads.delete(t);
  void t.worker.terminate();
}
/** Останавливает поток вместе с кодом, который в нём завис. */
function kill(t: Thread, why: string): void {
  drop(t);
  settle(t, broken(why));
  feed();
}
const cpuOf = (w: Waiting): number => ('module' in w.job ? w.job.limits.cpu : LIMITS.time);
/** Этот предел нужен, если код завис внутри встроенной функции, которую QuickJS прервать не умеет. */
const watch = (t: Thread, time: number): void => {
  clearTimeout(t.timer);
  t.timer = setTimeout(() => kill(t, 'Late'), time + LIMITS.grace);
};
function next(t: Thread): void {
  clearTimeout(t.timer);
  const w = pick();
  if (!w) {
    t.state = 'idle';
    t.timer = setTimeout(() => drop(t), IDLE).unref();
    return;
  }
  t.state = 'busy';
  t.current = w;
  t.sent = 0;
  watch(t, cpuOf(w));
  if ('module' in w.job) t.wall = setTimeout(() => kill(t, 'Slow'), w.job.limits.wall);
  t.worker.postMessage(w.job);
}
/** Код модуля спросил систему. Ответ приходит в тот же поток, если он ещё занят этим же запуском. */
async function serve(t: Thread, m: Ask): Promise<void> {
  const w = t.current;
  if (!w?.ask) return;
  let json: string;
  try {
    json = await w.ask(m.method, m.args);
  } catch (e) {
    console.error(tr('Модуль:'), e);
    json = JSON.stringify({ error: { code: 'crash', message: tr('Что-то сломалось на сервере. Попробуйте ещё раз') } });
  }
  if (t.current !== w || !threads.has(t)) return;
  if (t.state === 'waiting') {
    t.state = 'busy';
    watch(t, cpuOf(w));
  }
  t.sent++;
  t.worker.postMessage({ answer: m.ask, json } satisfies Answer);
}
function start(): void {
  // env пустой: переменные окружения сервера, а в них и доступ к базе, в поток не попадают.
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { env: {}, resourceLimits: { maxOldGenerationSizeMb: 96, stackSizeMb: 8 } });
  const t: Thread = { worker, state: 'starting', current: null, timer: undefined, wall: undefined, sent: 0 };
  threads.add(t);
  worker.unref();
  const fail = (e?: unknown) => {
    if (!threads.has(t)) return;
    if (e) console.error(tr('Песочница:'), e);
    drop(t);
    if (t.current) settle(t, broken('Crash'));
    // Поток не запустился совсем: очередь не должна ждать его вечно.
    else if (!threads.size) for (const w of queue.splice(0)) w.done(broken('Crash'));
    feed();
  };
  t.timer = setTimeout(() => fail(new Error('поток не запустился')), BOOT);
  worker.once('online', () => {
    next(t);
    feed();
  });
  worker.on('message', (m: Raw | Ask | Resting) => {
    if (!threads.has(t)) return;
    if ('ask' in m) return void serve(t, m);
    if ('resting' in m) {
      if (t.state !== 'busy') return;
      // Ответ уже в пути: код вот-вот продолжит, и следить за ним нужно заново.
      if (m.resting !== t.sent) return watch(t, t.current ? cpuOf(t.current) : LIMITS.time);
      clearTimeout(t.timer);
      t.state = 'waiting';
      return feed();
    }
    settle(t, m);
    // После нехватки памяти и остановки по времени поток заменяется: разбирать, что в нём осталось, дороже.
    if (m.error && ['Late', 'Crash', 'InternalError'].includes(m.error.name)) {
      drop(t);
      feed();
    } else {
      next(t);
      feed();
    }
  });
  worker.on('error', fail);
  worker.on('exit', () => fail());
}
/** Сколько ожидающих могли бы начать прямо сейчас. */
function ready(): number {
  const now = running();
  let n = 0;
  for (const owner of new Set(queue.map((w) => w.owner))) {
    const waits = queue.filter((w) => w.owner === owner);
    const most = Math.max(...waits.map(mostOf));
    if (share(owner, now, most)) n += isSlow(owner) ? 1 : Math.min(waits.length, most - now.filter((x) => x === owner).length);
  }
  return n;
}
/** Будит свободный поток или запускает новый, если среди ожидающих есть кому начать. */
function feed(): void {
  for (;;) {
    const able = ready();
    if (!able) return;
    const idle = [...threads].find((t) => t.state === 'idle');
    if (idle) next(idle);
    else {
      const list = [...threads];
      // Каждый запускающийся поток возьмёт кого-то из очереди: лишние не нужны.
      const coming = list.filter((t) => t.state === 'starting').length;
      if (list.length >= TOTAL || list.filter((t) => t.state !== 'waiting').length >= ACTIVE || coming >= able) return;
      start();
    }
  }
}

function send(owner: string, job: Job | ModuleJob, ask?: Waiting['ask']): Promise<Raw> {
  if (queue.length >= MAX_QUEUE || queue.filter((w) => w.owner === owner).length >= OWN_QUEUE) throw new AppError(503, 'busy', 'Сейчас выполняется слишком много кода. Повторите через минуту');
  return new Promise((done) => {
    queue.push({ owner, job, done, ask });
    feed();
  });
}

/** Ждёт поток и закрывает песочницу: при остановке сервера. */
export async function closeSandbox(): Promise<void> {
  const list = [...threads];
  for (const w of queue.splice(0)) w.done(broken('Crash'));
  for (const t of list) if (t.current) settle(t, broken('Crash'));
  for (const t of list) clearTimeout(t.timer);
  threads.clear();
  slow.clear();
  await Promise.all(list.map((t) => t.worker.terminate()));
}

// ——— Ошибки понятными словами ———

function explain(e: NonNullable<Raw['error']>): string {
  const m = e.message;
  const name = (re: RegExp) => re.exec(m)?.[1] ?? '';
  switch (e.name) {
    case 'Late': return tr('код работал дольше секунды и был остановлен. Скорее всего, в нём бесконечный цикл');
    case 'TooBig': return tr('результат больше 256 КБ');
    case 'NotFinite': return m ? tr('в «{name}» получилось не число: например, деление на ноль', { name: m }) : tr('получилось не число: например, деление на ноль');
    case 'Promise': return tr('код должен вернуть результат сразу: async, Promise и import здесь не работают');
    case 'Crash': return tr('песочница остановилась. Повторите, а если не поможет, упростите код');
  }
  if (e.name === 'InternalError' && /out of memory|too long|allocation/i.test(m)) return tr('коду не хватило памяти: доступно 32 МБ');
  if (e.name === 'InternalError' && /stack/i.test(m)) return tr('функция вызывает сама себя слишком много раз');
  if (e.name === 'SyntaxError') return tr('код записан с ошибкой: {text}', { text: m });
  if (/is not defined$/.test(m)) return tr('имя «{name}» нигде не задано', { name: name(/^'?(.+?)'? is not defined$/) });
  if (/^cannot read propert/.test(m)) return tr('у пустого значения берётся свойство «{name}»', { name: name(/'(.+?)'/) });
  if (/^not a function$/.test(m)) return tr('вызывается то, что не является функцией');
  if (/ is read-only$/.test(m)) return tr('«{name}» объявлено через const, менять его нельзя', { name: name(/^'(.+?)'/) });
  return m.trim().slice(0, 500) || tr('код остановился без объяснения');
}
/** Номер строки в тексте автора: первая строка обёртки не его. */
function lineOf(e: NonNullable<Raw['error']>, code: string): number | null {
  const n = Number(/code\.js:(\d+)/.exec(e.stack)?.[1] ?? 0) - 1;
  return n < 1 ? null : Math.min(n, code.split('\n').length);
}
function told(e: NonNullable<Raw['error']>, code: string): { error: string; line: number | null } {
  const line = lineOf(e, code);
  const text = explain(e);
  return { line, error: line ? tr('Ошибка в коде, строка {line}: {text}', { line: String(line), text }) : tr('Ошибка в коде: {text}', { text }) };
}

/** Новое время и случайность для запуска. Их записывают, чтобы повтор можно было объяснить. */
export const fresh = (): { now: number; seed: number } => ({ now: Date.now(), seed: randomInt(2 ** 32) });

/** Выполняет код в свежей среде. Ошибка кода это обычный ответ; исключение только одно: очередь переполнена. owner: чей код, у каждого владельца своя доля потоков. */
export async function runCode(code: string, input: Record<string, Json>, at: { now: number; seed: number }, owner = ''): Promise<CodeResult> {
  const json = JSON.stringify(input);
  if (Buffer.byteLength(json) > LIMITS.data) return { value: null, error: tr('Данные для кода больше 256 КБ. Передайте только нужные значения'), line: null, log: [], ms: 0 };
  const r = await send(owner, { code, input: json, now: at.now, seed: at.seed });
  const base = { log: r.log, ms: r.ms };
  if (r.error || r.json === null) return { value: null, ...told(r.error ?? { name: 'Crash', message: '', stack: '' }, code), ...base };
  if (Buffer.byteLength(r.json) > LIMITS.data) return { value: null, ...told({ name: 'TooBig', message: '', stack: '' }, code), ...base };
  return { value: JSON.parse(r.json) as Json, error: null, line: null, ...base };
}
export interface ModuleResult {
  value: Json;
  /** own: это сказал сам автор через throw new Error('…'), и текст можно показать человеку. crm: отказала сама CRM или чужой сервис, а код это не обработал. */
  error: { text: string; line: number | null; own: boolean; crm: boolean } | null;
  log: string[];
  ms: number;
}
const NATIVE = ['TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'InternalError', 'EvalError', 'URIError', 'Late', 'Slow', 'Stuck', 'NoFunction', 'TooBig', 'NotFinite', 'Crash'];
function moduleError(e: NonNullable<Raw['error']>, limits: ModuleLimits): NonNullable<ModuleResult['error']> {
  const line = Number(/module\.js:(\d+)/.exec(e.stack)?.[1] ?? 0) || null;
  const text = {
    Late: tr('код считал дольше {n} {n|секунды|секунд|секунд} и был остановлен. Скорее всего, в нём бесконечный цикл', { n: limits.cpu / 1000 }), Slow: tr('запуск длился дольше {n} {n|секунды|секунд|секунд} и был остановлен. Долгую работу делят на части через crm.later', { n: limits.wall / 1000 }),
    Stuck: tr('код ждёт того, что никогда не случится: проверьте свои Promise'), NoFunction: tr('функции «{name}» в коде модуля нет', { name: e.message }), TooBig: tr('результат больше 2 МБ'),
  }[e.name];
  const crm = e.name === 'CrmError';
  const own = !crm && !NATIVE.includes(e.name);
  const memory = e.name === 'InternalError' && /out of memory|too long|allocation/i.test(e.message) ? tr('коду не хватило памяти: доступно {n} МБ', { n: Math.round(limits.memory / 1024 / 1024) }) : undefined;
  const said = text ?? memory ?? (own || crm ? e.message.trim().slice(0, 500) || tr('код остановился без объяснения') : explain(e));
  return { text: said, line, own, crm };
}
/** Вызывает функцию из кода модуля. ask отвечает на его обращения к системе. */
export async function runModule(owner: string, job: Omit<ModuleJob, 'module'>, ask: (method: string, args: string) => Promise<string>): Promise<ModuleResult> {
  const r = await send(owner, { module: true, ...job }, ask);
  if (r.error || r.json === null) return { value: null, error: moduleError(r.error ?? { name: 'Crash', message: '', stack: '' }, job.limits), log: r.log, ms: r.ms };
  return { value: JSON.parse(r.json) as Json, error: null, log: r.log, ms: r.ms };
}
/** null, если код записан без ошибок. Ничего не выполняет. */
export async function syntaxError(code: string): Promise<string | null> {
  const r = await send('', { code, input: 'null', now: 0, seed: 0, check: true });
  return r.error && told(r.error, code).error;
}
