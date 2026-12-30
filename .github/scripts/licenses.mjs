// Лицензии библиотек: только свободные. Читает package-lock.json, поэтому ставить библиотеки не нужно.
//   node .github/scripts/licenses.mjs          проверка
//   node .github/scripts/licenses.mjs list     сколько чего
import { readFileSync } from 'node:fs';

const FREE = new Set(['MIT', 'MIT-0', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'BlueOak-1.0.0', 'Unlicense', 'CC0-1.0', 'CC-BY-4.0', 'Zlib', 'Python-2.0', 'OFL-1.1', 'MPL-2.0']);

/** «MIT AND (ISC OR GPL-3.0)»: при OR хватает одной свободной, при AND нужны все. */
export function free(expression) {
  const words = expression.match(/\(|\)|[^\s()]+/g) ?? [];
  let i = 0;
  const one = () => {
    if (words[i] === '(') { i++; const x = any(); i++; return x; }
    const ok = FREE.has(words[i++]);
    if (words[i] === 'WITH') i += 2;
    return ok;
  };
  const all = () => { let ok = one(); while (words[i] === 'AND') { i++; ok = one() && ok; } return ok; };
  const any = () => { let ok = all(); while (words[i] === 'OR') { i++; ok = all() || ok; } return ok; };
  return any() && i === words.length;
}

const { packages } = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'));
const bad = [], count = new Map();
for (const [path, p] of Object.entries(packages)) {
  if (!path.includes('node_modules/') || p.link) continue;
  const name = path.split('node_modules/').pop();
  const license = typeof p.license === 'string' ? p.license : 'не указана';
  count.set(license, (count.get(license) ?? 0) + 1);
  if (!free(license)) bad.push(`${name} ${p.version}: ${license}`);
}
if (process.argv[2] === 'list') for (const [license, n] of [...count].sort((a, b) => b[1] - a[1])) console.log(`${n}\t${license}`);
if (bad.length) {
  console.error(`Лицензия не из списка свободных:\n${bad.join('\n')}\n\nЕсли она всё же свободная, добавьте её в FREE в .github/scripts/licenses.mjs`);
  process.exit(1);
}
console.log(`Лицензии в порядке: библиотек ${[...count.values()].reduce((a, b) => a + b, 0)}`);
