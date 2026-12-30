// Замок пробной копии: процесс и все его потоки могут соединиться только со своей базой, что бы ни пытался сделать их код.
// Копию запускают так: node --import core/outside-lock.ts main.ts. Потоки получают этот же ключ запуска, поэтому закрыты и они.
import childProcess from 'node:child_process';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { isMainThread } from 'node:worker_threads';
import { tr } from '@crm/shared/i18n';
import { databaseUrl } from '../config.ts';

export class Locked extends Error {
  code = 'ESANDBOX';
  constructor(what: string) {
    super(tr('Пробная копия остановила выход наружу мимо core/outside.ts: {what}', { what }));
  }
}

let locked = false;
/** Необратимо до конца процесса. */
export function lockOutside(): void {
  if (locked) return;
  locked = true;
  // Потокам база не нужна, а адреса её они и не знают.
  const base = isMainThread ? (/@([^/?]+)/.exec(databaseUrl())?.[1] ?? '').split(',').filter(Boolean).map((x) => new URL(`tcp://${x}`)).map((u) => ({ host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port || 5432) })) : [];
  const known = (host: unknown) => base.some((b) => b.host === host);

  const connect = net.Socket.prototype.connect as (...args: unknown[]) => net.Socket;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const [first, second] = (Array.isArray(args[0]) ? args[0] : args) as [unknown, unknown];
    const o = (typeof first === 'object' && first !== null ? first : typeof first === 'string' && !/^\d+$/.test(first) ? { path: first } : { port: first, host: typeof second === 'string' ? second : undefined }) as { path?: string | null; host?: string; port?: unknown };
    // Путь: база на этом же компьютере, подключённая без сети.
    const mine = o.path ? isMainThread && o.path.includes('.s.PGSQL.') : base.some((b) => b.host === (o.host ?? 'localhost') && b.port === Number(o.port));
    if (mine) return connect.apply(this, args);
    const e = new Locked(o.path ?? `${o.host ?? 'localhost'}:${String(o.port)}`);
    console.error(e.message);
    // Как обычный обрыв связи: его умеет пережить любой, кто работает с сетью.
    this.destroy(e);
    return this;
  } as typeof net.Socket.prototype.connect;

  // Само имя, которое спросили у DNS, тоже уходит наружу.
  const deny = (what: string) => () => {
    throw new Locked(what);
  };
  for (const at of [dns, dns.promises] as unknown as Record<string, (...args: unknown[]) => unknown>[]) {
    for (const name of Object.keys(at).filter((x) => typeof at[x] === 'function' && (/^(resolve|reverse)/.test(x) || x === 'lookup' || x === 'lookupService'))) {
      const real = at[name];
      at[name] = function (this: unknown, ...args: unknown[]) {
        if (name === 'lookup' && known(args[0])) return real.apply(this, args);
        const e = new Locked(`DNS ${String(args[0])}`);
        const done = args.at(-1);
        if (typeof done === 'function') return void process.nextTick(done as () => void, e);
        return Promise.reject(e);
      };
    }
  }
  // Свой Resolver спрашивает тот же сервер имён, минуя функции выше.
  for (const { prototype } of [dns.Resolver, dns.promises.Resolver] as unknown as { prototype: Record<string, unknown> }[]) {
    for (const name of Object.getOwnPropertyNames(prototype).filter((x) => /^(resolve|reverse)/.test(x))) prototype[name] = deny('DNS');
  }
  dgram.Socket.prototype.send = deny('UDP') as never;
  dgram.Socket.prototype.connect = deny('UDP') as never;

  // Другая программа вышла бы в сеть сама. LibreOffice получает документ, из которого внешние ссылки уже убраны.
  const { ChildProcess } = childProcess as unknown as { ChildProcess: { prototype: { spawn: (o: { file: string }) => unknown } } };
  const spawn = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function (o) {
    if (!/(^|[\\/])(soffice|libreoffice|taskkill)(\.exe)?$/i.test(o.file)) throw new Locked(tr('программа {file}', { file: o.file }));
    return spawn.call(this, o);
  };
  for (const name of ['spawnSync', 'execSync', 'execFileSync'] as const) childProcess[name] = deny(tr('программа ({name})', { name })) as never;
  syncBuiltinESMExports();
}

if (process.execArgv.some((x) => x.includes('outside-lock'))) lockOutside();
