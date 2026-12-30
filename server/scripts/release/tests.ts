// Все тесты перед выпуском. Каждый файл идёт отдельным процессом, и сразу их столько, сколько тянет компьютер: файл поднимает свою систему и занимает до полугигабайта памяти.
// Упавшее повторяется ещё раз в конце и по одному: на занятом компьютере проверка может просто не успеть. Зависшее обрывается через четверть часа.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism, freemem } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const server = resolve(import.meta.dirname, '../..');
const MOST = Math.max(1, Math.min(4, availableParallelism() - 1));
const ROOM = 600e6;

const one = (file: string) => new Promise<{ ok: boolean; out: string }>((done) => {
  const child = spawn(process.execPath, ['--test', '--test-timeout=900000', '--test-reporter=spec', file], { cwd: server, env: { ...process.env, NODE_TEST_CONTEXT: undefined }, windowsHide: true });
  let out = '';
  for (const x of [child.stdout, child.stderr]) x.setEncoding('utf8').on('data', (text: string) => void (out += text));
  child.on('error', (e) => void (out += String(e))).on('close', (code) => done({ ok: code === 0, out }));
});
/** Возвращает файлы, которые не прошли и со второго раза. */
export async function allTests(files = readdirSync(resolve(server, 'test')).filter((x) => x.endsWith('.test.ts')).map((x) => `test/${x}`), say: (text: string) => void = console.log): Promise<string[]> {
  const again: string[] = [];
  const queue = [...files];
  let [running, ready] = [0, 0];
  while (queue.length || running) {
    if (queue.length && running < MOST && (!running || freemem() > ROOM)) {
      const file = queue.shift()!;
      running++;
      void one(file).then((r) => {
        running--;
        if (!r.ok) again.push(file);
        if (++ready % 25 === 0 || ready === files.length) say(`  ${ready} из ${files.length}${again.length ? `, повторить: ${again.length}` : ''}`);
      });
      // Память новый процесс займёт не сразу, а решать о следующем надо по ней.
      await sleep(1000);
    } else await sleep(200);
  }
  const bad: string[] = [];
  for (const file of again) {
    const r = await one(file);
    if (r.ok) continue;
    bad.push(file);
    say(r.out.split('\n').slice(-60).join('\n'));
  }
  return bad;
}
