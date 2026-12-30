// Коробка и новый образ: переход такой же бережный, как по кнопке, а решение человека вернуться образ не отменяет.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { boxStand, FIRST, NEXT, type BoxStand } from './box-kit.ts';

let b: BoxStand;
before(async () => {
  b = await boxStand();
  b.image('1.2.0', FIRST);
  await b.up();
  await b.login();
  await b.start();
  await b.down();
});
after(() => b?.shut());

test('контейнер готов, когда CRM ответила хоть раз, а обновление поломкой не считает', async () => {
  const cmd = JSON.parse(/^HEALTHCHECK .*? CMD (\[.*\])$/m.exec(readFileSync(resolve(import.meta.dirname, '../../Dockerfile'), 'utf8'))![1]) as string[];
  assert.equal(cmd[0], 'node');
  let answer: [number, string] = [200, ''];
  const s = createServer((_, res) => void res.writeHead(answer[0], { 'content-type': 'application/json' }).end(answer[1])).listen(0, '127.0.0.1');
  await new Promise((done) => s.once('listening', done));
  const { port } = s.address() as AddressInfo;
  const check = (status: number, body: string) => {
    answer = [status, body];
    return new Promise((done) => spawn(process.execPath, cmd.slice(1).map((x) => x.replace(':4000/', `:${port}/`)), { windowsHide: true, env: { ...process.env, NODE_TEST_CONTEXT: undefined } }).on('close', done));
  };
  try {
    assert.equal(await check(200, '{"ok":true}'), 0);
    // Эти же ответы даёт сама служба: первый до запуска CRM, второй во время перехода.
    const said = b.said();
    assert.deepEqual([JSON.parse(said[0]).first, JSON.parse(said[0]).error.code], [true, 'updating']);
    assert.equal(await check(503, said[0]), 1, 'первый запуск ещё не закончился');
    assert.equal(await check(503, JSON.stringify({ ...JSON.parse(said[0]), first: false })), 0, 'идёт обновление');
    assert.equal(await check(500, '{}'), 1);
    assert.equal(await check(502, 'Bad gateway'), 1);
  } finally {
    s.close();
  }
});

test('новый образ: сначала работает прежняя версия, переход идёт с копией и репетицией', async () => {
  b.image('1.3.0', NEXT);
  await b.up();
  await b.until('переход', () => b.history().some((j) => j.kind === 'update'));
  const [job] = b.history();
  assert.deepEqual([job.result, job.from, job.to], ['ok', '1.2.0', '1.3.0'], `${JSON.stringify(job.error)}\n${b.log().slice(-3000)}`);
  await b.until('новая версия', async () => b.mark().done === b.mark().stamp);
  assert.deepEqual([await b.version(), await b.status()], ['1.3.0', 'active']);
});

test('вернули прежнюю версию: перезапуск не ставит новую снова, даже если она в образе', async () => {
  const { previous } = b.state();
  const job = await b.ask({ kind: 'restore', backup: previous!.backup, version: previous!.version });
  assert.equal(job.result, 'ok', `${JSON.stringify(job.error)}\n${b.log().slice(-3000)}`);
  await b.down();
  await b.up();
  await b.login();
  assert.deepEqual([await b.version(), b.mark().own], ['1.2.0', '1.3.0']);
  assert.equal(await b.status(), 'active');
});
