// Замок пробной копии. Файл запускается как копия: внутри неё закрыт выход наружу для любого кода.
process.env.CRM_SANDBOX = '1';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import { promises as dnsPromises, Resolver } from 'node:dns';
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import { after, before, test } from 'node:test';
import { Worker } from 'node:worker_threads';

let hits = 0;
const server = net.createServer((s) => {
  hits++;
  s.destroy();
});
let port = 0;
before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as net.AddressInfo).port;
  await import('../src/core/outside.ts');
});
after(() => server.close());

test('соединиться мимо общей точки нельзя ни одним способом', async () => {
  const stops = (work: () => Promise<unknown>) => assert.rejects(work, (e: any) => /outside\.ts/.test(`${e.message} ${e.cause?.message ?? ''}`));
  await stops(() => fetch(`http://127.0.0.1:${port}/`));
  await stops(() => new Promise((done, fail) => http.get(`http://127.0.0.1:${port}/`, done).on('error', fail)));
  await stops(() => new Promise((done, fail) => net.connect(port, '127.0.0.1', () => done(1)).on('error', fail)));
  await stops(() => lookup('example.com'));
  await stops(async () => new Resolver().resolve4('example.com', () => {}));
  await stops(async () => new dnsPromises.Resolver().resolve4('example.com'));
  await stops(async () => dgram.createSocket('udp4').unref().send('x', port, '127.0.0.1'));
  await stops(async () => spawn(process.execPath, ['-v']));
  assert.equal(hits, 0);
});

test('рабочие потоки копии закрыты так же', async () => {
  const code = `import net from 'node:net'; import { parentPort } from 'node:worker_threads';
    net.connect(${port}, '127.0.0.1').on('error', (e) => parentPort.postMessage(e.message)).on('connect', () => parentPort.postMessage('соединился'));`;
  const said = await new Promise((done, fail) => {
    new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`), { env: {}, execArgv: ['--import', new URL('../src/core/outside-lock.ts', import.meta.url).href] }).once('message', done).once('error', fail);
  });
  assert.match(String(said), /outside\.ts/);
  assert.equal(hits, 0);
});
