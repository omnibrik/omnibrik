// Готов ли проект к тому, чтобы его увидели все. Запуск: node .github/scripts/ready.mjs
// Вписать адрес проекта сразу везде: node .github/scripts/ready.mjs fill учётка/проект
// Ищет незаполненные места, следы вашего компьютера и ссылки на внутренние папки. Имя и адрес берёт из системы и никуда не отправляет.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { basename, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
const lines = (s) => s.split('\n').filter(Boolean);
const me = '.github/scripts/ready.mjs';
const problems = [];
const add = (title, places) => places.length && problems.push(`${title}\n${places.slice(0, 15).map((p) => `  ${p}`).join('\n')}${places.length > 15 ? `\n  … и ещё ${places.length - 15}` : ''}`);

const files = [...new Set(lines(git('-c', 'core.quotepath=off', 'ls-files', '-co', '--exclude-standard')))].filter((f) => f !== me).flatMap((file) => {
  try {
    if (statSync(resolve(root, file)).size > 5e6) return [];
    const text = readFileSync(resolve(root, file), 'utf8');
    return text.includes('\0') ? [] : [{ file, text }];
  } catch {
    return [];
  }
});
if (process.argv[2] === 'fill') {
  const repo = process.argv[3] ?? '';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    console.error('Нужен адрес: учётка/проект');
    process.exit(1);
  }
  for (const { file, text } of files) {
    const next = text.replaceAll('OWNER/omnibrik', repo).replace(/^cd omnibrik$/gm, `cd ${repo.split('/')[1]}`);
    if (next !== text) writeFileSync(resolve(root, file), next);
    if (next !== text) console.log(`Заполнено: ${file}`);
  }
  process.exit(0);
}
const find = (re) => files.flatMap(({ file, text }) => text.split('\n').flatMap((line, i) => (re.test(line) ? [`${file}:${i + 1}`] : [])));
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

add('Не вписан адрес проекта', find(/OWNER\/omnibrik/));
add('Пути чьего-то компьютера', find(/[A-Za-z]:[\\/]+Users[\\/]+(?!(name|user|you|public)\b)\w+|(?<![\w.])\/(home|Users)\/(?!(name|user|you|node|runner)\b)[a-z]\w+\//i));
// .verify сценарии создают сами, поэтому на неё ссылаться можно.
add('Ссылки на рабочие папки, которых в проекте нет', find(/(^|[^\w.])\.(tasks|shots|snapshots)\//).filter((x) => !x.startsWith('.gitignore')));

// Имя пользователя, компьютера и почта из git: в файлах и во всей истории этой ветки.
const usual = new Set(['root', 'runner', 'node', 'admin', 'user', 'administrator', 'localhost', 'home', 'ubuntu', 'crm', 'desktop']);
const mail = (() => { try { return git('config', '--global', 'user.email').trim(); } catch { return ''; } })();
const mine = [userInfo().username, basename(homedir()), hostname(), mail, mail.split('@')[0]].map((x) => x.toLowerCase()).filter((x, i, all) => x.length > 3 && !usual.has(x) && !x.startsWith('runner') && all.indexOf(x) === i);
for (const [n, word] of mine.entries()) {
  add(`Ваше личное слово № ${n + 1} в файлах`, find(new RegExp(`(^|[^a-zа-я])${escape(word)}([^a-zа-я]|$)`, 'i')));
  const whole = `(^|[^a-z])${escape(word)}([^a-z]|$)`;
  add(`Ваше личное слово № ${n + 1} в истории изменений`, lines(git('log', '--format=%h %s', '-i', '-G', whole, 'HEAD')));
  add(`Ваше личное слово № ${n + 1} в сообщениях и авторах`, lines(git('log', '--format=%h|%an|%ae|%cn|%ce|%s %b', 'HEAD')).filter((l) => new RegExp(whole, 'i').test(l)).map((l) => l.split('|')[0]));
}
// Ключ из снимка версии принадлежит выдуманной компании и ничего не открывает.
const secret = lines(git('ls-files')).filter((f) => !f.startsWith('server/test/fixtures/') && /(^|\/)(\.env(\..+)?|secret\.key|author\.key|admin\.txt|.*\.(pem|p12|pfx))$/.test(f) && !f.endsWith('.env.example'));
add('Файлы с ключами в проекте', secret);

const authors = [...new Set(lines(git('log', '--format=%an <%ae>', 'HEAD')))];
console.log(`Авторы в истории, их увидят все:\n${authors.map((a) => `  ${a}`).join('\n')}`);
const others = lines(git('for-each-ref', '--format=%(refname)')).filter((r) => !/^refs\/(heads\/main|tags\/|remotes\/|pull\/)/.test(r));
if (others.length) console.log(`\nКроме main на этом компьютере есть другие ветки и снимки: ${others.length}. Отправляйте только main: git push origin main. Команда git push --mirror отправила бы и их.`);

if (problems.length) {
  console.error(`\n${problems.join('\n\n')}\n\nПеред публикацией исправьте: ${problems.length}`);
  process.exit(1);
}
console.log('\nВ файлах и истории ничего лишнего не нашлось. Поиск ключей и паролей: gitleaks, см. .github/workflows/check.yml');
