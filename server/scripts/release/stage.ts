// Что входит в выпуск. Тот же список берёт стенд обновления, поэтому забытый файл находят проверки, а не чужой сервер.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';

/** Зависимости, Node и готовый интерфейс добавляет make.ts. */
import { PROGRAM } from '../../../deploy/lib/box.ts';
export { PROGRAM };

/** Все файлы папки: путь внутри программы → путь на диске. */
export function filesIn(root: string, list: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const path of list) {
    const at = resolve(root, path);
    if (!existsSync(at)) continue;
    if (statSync(at).isFile()) out.set(path, at);
    else for (const e of readdirSync(at, { withFileTypes: true, recursive: true })) if (e.isFile()) out.set(relative(root, resolve(e.parentPath, e.name)).replaceAll('\\', '/'), resolve(e.parentPath, e.name));
  }
  return out;
}
/** Интерфейс и зависимости лежат в архиве готовыми, по ним не видно, из чего они собраны. Поэтому рядом кладут сумму исходного: правку после сборки заметят и отправка, и GitHub. */
export const SOURCE = 'web/source.sha256';
/** Имена с точки это временное: npm, запущенный прямо в web, оставляет там свои журналы. */
const sourceFiles = (root: string): Map<string, string> => {
  const web = existsSync(resolve(root, 'web')) ? readdirSync(resolve(root, 'web')).filter((x) => x !== 'dist' && x !== 'node_modules' && !x.startsWith('.')).map((x) => `web/${x}`) : [];
  return filesIn(root, ['package-lock.json', ...web]);
};
/** Файлы, которые попали бы в выпуск, а в истории проекта их нет: git о них молчит, если они названы в .gitignore. На GitHub их тоже нет, и он решил бы, что архив собран из другого кода. */
export function strangers(root: string): string[] {
  const known = new Set(spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 1e8 }).stdout.split('\0'));
  return [...filesIn(root, PROGRAM).keys(), ...sourceFiles(root).keys()].filter((path) => !known.has(path)).sort();
}
export function sourceSum(root: string): string {
  const sum = createHash('sha256');
  for (const [path, at] of [...sourceFiles(root)].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const body = readFileSync(at);
    // В Windows строки могут заканчиваться иначе, а код тот же.
    sum.update(`${path}\0`).update(createHash('sha256').update(body.includes(0) ? body : body.toString('utf8').replaceAll('\r\n', '\n')).digest());
  }
  return `${sum.digest('hex')}\n`;
}
/** Файлы, где строки заканчиваются по-виндовому. В истории проекта они другие, и GitHub решил бы, что архив собран из чужого кода. */
export const windowsLines = (files: Iterable<[string, string]>): string[] => [...files].filter(([, at]) => {
  const body = readFileSync(at);
  return body.includes('\r\n') && !body.includes(0);
}).map(([path]) => path);
