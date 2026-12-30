// Обход нажимает и то, что шлёт письма, сообщения и запросы чужим сервисам. Из копии для обхода наружу не выходит ничего:
// для сервера это выглядит как компьютер без интернета. Запуск: node --import <этот файл> main.ts
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

const HERE = /^(127\.\d+\.\d+\.\d+|::1|localhost|[a-z0-9-]+\.localhost)$/i;
const lost = (host) => Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: host });

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  const o = typeof first === 'object' && first !== null ? first : { port: first, host: typeof second === 'string' ? second : undefined };
  if (o.path || HERE.test(o.host ?? 'localhost')) return connect.apply(this, args);
  process.nextTick(() => this.destroy(lost(o.host)));
  return this;
};
for (const at of [dns, dns.promises]) {
  for (const name of Object.keys(at).filter((x) => typeof at[x] === 'function' && /^(resolve|reverse|lookup)/.test(x))) {
    const real = at[name];
    at[name] = function (...args) {
      if (name === 'lookup' && HERE.test(String(args[0]))) return real.apply(this, args);
      const done = args.at(-1);
      if (typeof done === 'function') return void process.nextTick(done, lost(args[0]));
      return Promise.reject(lost(args[0]));
    };
  }
}
syncBuiltinESMExports();
