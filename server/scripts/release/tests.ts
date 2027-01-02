// Все тесты. Каждый файл идёт отдельным процессом, и сразу их столько, сколько тянет компьютер: файл поднимает свою систему и занимает до полугигабайта памяти.
// Упавшее повторяется ещё раз в конце и по одному: на занятом компьютере проверка может просто не успеть. Почему не вышло с первого раза, сказано всегда: причиной бывает и настоящая ошибка. Зависшее обрывается через четверть часа.
//   npm run release       перед выпуском, все сразу
//   node server/scripts/release/tests.ts 2/6    одна часть из шести: так их делит GitHub, .github/workflows/check.yml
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
/** Из всего, что сказали проверки: что не прошло и почему. */
export const whyOf = (out: string, lines = 14): string => out.slice(Math.max(0, out.lastIndexOf('failing tests:'))).replace('failing tests:', '').trim().split('\n').slice(0, lines).join('\n');
export const testFiles = (): string[] => readdirSync(resolve(server, 'test')).filter((x) => x.endsWith('.test.ts')).sort().map((x) => `test/${x}`);

export interface TestRun {
  files?: string[];
  /** Сколько файлов сразу. */
  most?: number;
  /** Показывать всё, что сказали проверки, а не только счёт. */
  whole?: boolean;
  say?: (text: string) => void;
  /** Файл прошёл, но только со второго раза. */
  shaky?: (file: string, why: string) => void;
}
/** Возвращает файлы, которые не прошли и со второго раза. */
export async function allTests({ files = testFiles(), most = MOST, whole = false, say = console.log, shaky = (file, why) => say(`  ${file}: прошёл со второго раза. В первый раз:\n${why}`) }: TestRun = {}): Promise<string[]> {
  const again: { file: string; why: string }[] = [];
  const queue = [...files];
  let [running, ready] = [0, 0];
  while (queue.length || running) {
    if (queue.length && running < most && (!running || freemem() > ROOM)) {
      const file = queue.shift()!;
      running++;
      void one(file).then((r) => {
        running--;
        if (!r.ok) again.push({ file, why: whyOf(r.out) });
        if (whole) say(`${file}\n${r.out.trimEnd()}`);
        if (++ready % 25 === 0 || ready === files.length) say(`  ${ready} из ${files.length}${again.length ? `, повторить: ${again.length}` : ''}`);
      });
      // Память новый процесс займёт не сразу, а решать о следующем надо по ней.
      await sleep(1000);
    } else await sleep(200);
  }
  const bad: string[] = [];
  for (const { file, why } of again) {
    const r = await one(file);
    if (r.ok) {
      shaky(file, why);
      continue;
    }
    bad.push(file);
    say(r.out.split('\n').slice(-60).join('\n'));
  }
  return bad;
}

if (import.meta.main) {
  const [part, of] = (process.argv[2] ?? '1/1').split('/').map(Number);
  // Нагрузочные тесты мерят скорость: на чужой машине их числа ничего не значат.
  const files = testFiles().filter((x) => !x.includes('load')).filter((_, i) => i % of === part - 1);
  const bad = await allTests({
    files, most: 2, whole: true,
    // Так GitHub покажет причину на странице прохода, а не только в глубине журнала.
    shaky: (file, why) => console.log(`::warning file=server/${file},title=Прошло со второго раза::${why.replaceAll('%', '%25').replaceAll('\r', '').replaceAll('\n', '%0A')}`),
  });
  if (bad.length) console.error(`Не прошли: ${bad.join(', ')}`);
  process.exit(bad.length ? 1 : 0);
}
