// Рабочий поток песочницы. Код работает внутри QuickJS: это отдельный движок в памяти WebAssembly, и ничего, кроме переданного сюда текста, у него нет.
import { parentPort } from 'node:worker_threads';
import { newQuickJSWASMModule } from 'quickjs-emscripten';
import { LIMITS, MESSAGE, type Answer, type Ask, type Job, type ModuleJob, type Raw, type Resting } from './limits.ts';

// Часовой пояс сервера коду не виден: даты внутри песочницы считаются в UTC.
Date.prototype.getTimezoneOffset = () => 0;

/**
 * Готовит среду до первого запуска кода: время и случайность берутся снаружи, поэтому повтор с теми же числами даёт тот же результат.
 * Возвращает функцию, которая вызывает код и отдаёт ответ строкой JSON.
 */
const BOOT = `(function (print, now, seed) {
  const Real = Date;
  const { stringify, parse } = JSON;
  const text = String;
  const Fixed = function Date(...a) {
    if (!new.target) return new Real(now).toString();
    return Reflect.construct(Real, a.length ? a : [now], new.target === Fixed ? Real : new.target);
  };
  Fixed.prototype = Real.prototype;
  Object.assign(Fixed, { now: () => now, parse: Real.parse, UTC: Real.UTC });
  Object.defineProperty(Real.prototype, 'constructor', { value: Fixed, writable: true, configurable: true });
  globalThis.Date = Fixed;
  let s = seed >>> 0;
  Math.random = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const show = (v) => {
    if (typeof v === 'string') return v;
    if (v instanceof Error) return text(v);
    try { return stringify(v) ?? text(v); } catch { return text(v); }
  };
  const log = (...a) => print(a.map(show).join(' ').slice(0, ${LIMITS.logLine}));
  globalThis.console = { log, info: log, warn: log, error: log, debug: log };
  const fail = (e) => ({ name: text(e?.name ?? ''), message: text(e?.message ?? e).slice(0, 2000), stack: text(e?.stack ?? '').slice(0, 2000) });
  return (run, input) => {
    try {
      const out = run(parse(input));
      if (typeof out?.then === 'function') return [null, { name: 'Promise', message: '', stack: '' }];
      return [stringify(out, (k, v) => {
        if (typeof v === 'bigint') return Number(v);
        if (typeof v === 'number' && !Number.isFinite(v)) throw Object.assign(new Error(k), { name: 'NotFinite', stack: '' });
        return v;
      }) ?? 'null', null];
    } catch (e) {
      return [null, fail(e)];
    }
  };
})`;

async function run(job: Job): Promise<Raw> {
  const log: string[] = [];
  let logged = 0;
  let late = false;
  // Из прерванного кода известна строка, на которой он крутился.
  const failed = (e: unknown): Raw => done({ json: null, error: late ? { ...plain(e), name: 'Late' } : plain(e) });
  const started = performance.now();
  const done = (r: Pick<Raw, 'json' | 'error'>): Raw => ({ ...r, log, ms: Math.round(performance.now() - started) });
  // Новая память на каждый вызов: от прошлого кода не остаётся ничего. Освобождает её сборщик мусора вместе с модулем.
  const wasm = await newQuickJSWASMModule();
  const runtime = wasm.newRuntime();
  runtime.setMemoryLimit(LIMITS.memory);
  runtime.setMaxStackSize(LIMITS.stack);
  const end = Date.now() + LIMITS.time;
  runtime.setInterruptHandler(() => (late ||= Date.now() > end));
  const ctx = runtime.newContext();
  try {
    // Строка с кодом идёт второй, поэтому из номера строки ошибки вычитается единица.
    const compiled = ctx.evalCode(`(function (input) { "use strict";\n${job.code}\n})`, 'code.js', job.check ? { type: 'global', compileOnly: true } : { type: 'global' });
    if (compiled.error) return failed(ctx.dump(compiled.error));
    if (job.check) return done({ json: 'null', error: null });
    const print = ctx.newFunction('print', (line) => {
      if (log.length >= LIMITS.logLines || logged >= LIMITS.log) return;
      const text = ctx.getString(line);
      log.push(text);
      logged += text.length;
    });
    const boot = ctx.unwrapResult(ctx.evalCode(BOOT, 'boot.js'));
    const call = ctx.unwrapResult(ctx.callFunction(boot, ctx.undefined, print, ctx.newNumber(job.now), ctx.newNumber(job.seed)));
    const out = ctx.callFunction(call, ctx.undefined, compiled.value, ctx.newString(job.input));
    if (out.error) return failed(ctx.dump(out.error));
    const error = ctx.getProp(out.value, 1);
    if (!ctx.sameValue(error, ctx.null)) return failed(ctx.dump(error));
    const json = ctx.getProp(out.value, 0);
    if (ctx.getNumber(ctx.getProp(json, 'length')) > LIMITS.data) return done({ json: null, error: { name: 'TooBig', message: '', stack: '' } });
    return done({ json: ctx.getString(json), error: null });
  } catch (e) {
    // Стек самого потока кончился раньше, чем это заметил QuickJS.
    return done({ json: null, error: { name: e instanceof RangeError ? 'InternalError' : 'Crash', message: e instanceof RangeError ? 'stack overflow' : String((e as Error)?.message ?? e).slice(0, 300), stack: '' } });
  }
}
const plain = (e: unknown): NonNullable<Raw['error']> => {
  const o = (typeof e === 'object' && e !== null ? e : { message: e }) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v)).slice(0, 2000);
  return { name: text(o.name), message: text(o.message), stack: text(o.stack) };
};

// ——— Код модуля ———

/**
 * Собирает объект crm. Всё, что он умеет, это спросить сервер: ask уходит в основной поток, и там проверяются права.
 * Имена console, crm и встроенные функции берутся до кода модуля, поэтому подменить их для сервера он не может.
 */
const MODULE_BOOT = `(function (print, native, finish, about) {
  const { stringify, parse } = JSON;
  const text = String;
  const E = Error;
  const show = (v) => {
    if (typeof v === 'string') return v;
    if (v instanceof E) return text(v);
    try { return stringify(v) ?? text(v); } catch { return text(v); }
  };
  const log = (...a) => print(a.map(show).join(' ').slice(0, ${LIMITS.logLine}));
  globalThis.console = { log, info: log, warn: log, error: log, debug: log };
  const ask = async (method, ...args) => {
    const r = parse(await native(method, stringify(args)));
    if (r.error) throw Object.assign(new E(r.error.message), { name: 'CrmError', code: r.error.code, fields: r.error.fields });
    return r.value;
  };
  const freeze = (v) => {
    if (typeof v === 'object' && v !== null) { Object.values(v).forEach(freeze); Object.freeze(v); }
    return v;
  };
  const { marks, ...own } = parse(about);
  globalThis.crm = freeze({
    ...own,
    call: (operation, input = {}) => ask('call', operation, input),
    fetch: async (url, options = {}) => {
      const { json, ...rest } = options;
      const r = await ask('fetch', url, json === undefined ? rest : { ...rest, body: stringify(json), headers: { 'content-type': 'application/json', ...rest.headers } });
      return { ...r, ok: r.status >= 200 && r.status < 300, json: () => parse(r.text) };
    },
    secrets: { use: (name) => (Object.hasOwn(marks, name) ? marks[name] : null), sign: (name, data, options = {}) => ask('sign', name, data, options) },
    hash: (data, options = {}) => ask('hash', data, options),
    store: { get: (key) => ask('store.get', key), set: (key, value) => ask('store.set', key, value), remove: (key) => ask('store.remove', key), list: (prefix = '') => ask('store.list', prefix) },
    later: (fn, input = {}, options = {}) => ask('later', fn, input, options),
    log,
  });
  const fail = (e) => ({ name: text(e?.name ?? 'Error'), message: text(e?.message ?? e).slice(0, 2000), stack: text(e?.stack ?? '').slice(0, 2000) });
  const out = (v) => stringify(v, (k, x) => {
    if (typeof x === 'bigint') return Number(x);
    if (typeof x === 'number' && !Number.isFinite(x)) throw Object.assign(new E(k), { name: 'NotFinite', stack: '' });
    return x;
  }) ?? 'null';
  return async (space, fn, input) => {
    try {
      const ns = await space;
      if (fn === null) return finish(stringify(Object.keys(ns).filter((k) => typeof ns[k] === 'function')), null);
      if (!Object.hasOwn(ns, fn) || typeof ns[fn] !== 'function') return finish(null, stringify({ name: 'NoFunction', message: fn, stack: '' }));
      finish(out(await ns[fn](parse(input))), null);
    } catch (e) {
      finish(null, stringify(fail(e)));
    }
  };
})`;

let answered: ((a: Answer) => void) | null = null;
async function runModule(job: ModuleJob): Promise<Raw> {
  const log: string[] = [];
  let logged = 0;
  let late = false;
  let used = 0;
  let from = performance.now();
  const started = from;
  let end: Pick<Raw, 'json' | 'error'> | null = null;
  const wasm = await newQuickJSWASMModule();
  const runtime = wasm.newRuntime();
  runtime.setMemoryLimit(job.limits.memory);
  runtime.setMaxStackSize(LIMITS.stack);
  runtime.setInterruptHandler(() => (late ||= used + performance.now() - from > job.limits.cpu));
  const ctx = runtime.newContext();
  const waits = new Map<number, ReturnType<typeof ctx.newPromise>>();
  let asks = 0;
  const failed = (e: unknown): void => void (end = { json: null, error: { ...plain(e), ...(late ? { name: 'Late' } : {}) } });
  /** Продолжает код, пока ему есть что делать без нас. */
  const go = (): void => {
    const r = runtime.executePendingJobs();
    if (r.error) failed(ctx.dump(r.error));
  };
  const answers: Answer[] = [];
  let taken = 0;
  let wake: (() => void) | null = null;
  answered = (a) => {
    answers.push(a);
    wake?.();
  };
  try {
    const print = ctx.newFunction('print', (line) => {
      if (log.length >= LIMITS.logLines || logged >= LIMITS.log) return;
      const text = ctx.getString(line);
      log.push(text);
      logged += text.length;
    });
    const native = ctx.newFunction('ask', (method, args) => {
      if (++asks > job.limits.asks) throw new Error(`Больше ${job.limits.asks} обращений за один запуск`);
      const text = ctx.getString(args);
      if (text.length > MESSAGE) throw new Error('Слишком большое обращение');
      const wait = ctx.newPromise();
      waits.set(asks, wait);
      parentPort!.postMessage({ ask: asks, method: ctx.getString(method), args: text } satisfies Ask);
      return wait.handle;
    });
    const finish = ctx.newFunction('finish', (json, error) => {
      end = ctx.typeof(json) === 'string' ? { json: ctx.getString(json), error: null } : { json: null, error: JSON.parse(ctx.getString(error)) };
    });
    const boot = ctx.unwrapResult(ctx.evalCode(MODULE_BOOT, 'boot.js', { type: 'global' }));
    const made = ctx.callFunction(boot, ctx.undefined, print, native, finish, ctx.newString(job.about));
    if (made.error) return { json: null, error: plain(ctx.dump(made.error)), log, ms: 0 };
    const space = ctx.evalCode(job.code, 'module.js', { type: 'module' });
    if (space.error) failed(ctx.dump(space.error));
    else {
      const r = ctx.callFunction(made.value, ctx.undefined, space.value, job.fn === null ? ctx.null : ctx.newString(job.fn), ctx.newString(job.input));
      if (r.error) failed(ctx.dump(r.error));
      else go();
    }
    while (!end) {
      used += performance.now() - from;
      if (!waits.size) {
        end = { json: null, error: { name: 'Stuck', message: '', stack: '' } };
        break;
      }
      if (!answers.length) {
        parentPort!.postMessage({ resting: taken } satisfies Resting);
        await new Promise<void>((done) => (wake = done));
        wake = null;
      }
      from = performance.now();
      for (const a of answers.splice(0)) {
        const wait = waits.get(a.answer);
        waits.delete(a.answer);
        taken++;
        wait?.resolve(ctx.newString(a.json));
      }
      go();
    }
  } catch (e) {
    end = { json: null, error: { name: e instanceof RangeError ? 'InternalError' : 'Crash', message: e instanceof RangeError ? 'stack overflow' : String((e as Error)?.message ?? e).slice(0, 300), stack: '' } };
  } finally {
    answered = null;
  }
  const { json, error } = end as Pick<Raw, 'json' | 'error'>;
  if (json && json.length > MESSAGE) return { json: null, error: { name: 'TooBig', message: '', stack: '' }, log, ms: Math.round(performance.now() - started) };
  return { json, error: late ? { ...(error ?? plain(null)), name: 'Late' } : error, log, ms: Math.round(performance.now() - started) };
}

parentPort!.on('message', async (m: Job | ModuleJob | Answer) => {
  if ('answer' in m) answered?.(m);
  else parentPort!.postMessage(await ('module' in m ? runModule(m) : run(m)));
});
