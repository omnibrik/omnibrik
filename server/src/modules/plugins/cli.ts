// Инструмент автора модуля: npm run module new|check|dev|pack. Проверяет теми же правилами, что и сама CRM.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isLang, LANGS, langFrom, locale, told, tr } from '@crm/shared/i18n';
import { say, type PluginFile, type Preview } from '@crm/shared/plugin';
import { root } from '../../config.ts';
import { AppError } from '../../core/errors.ts';
import '../../core/lang.ts';
import { untranslated } from './words.ts';

const help = () => tr(`npm run module new <папка> [имя]   заготовка: описание, код на TypeScript, типы crm. Имя вида example.stock
npm run module check <папка>       проверить описание, права, типы, код и переводы
npm run module dev <папка>         ставить в пробную копию (или в местную систему) при каждом сохранении
npm run module pack <папка>        собрать один подписанный файл в <папка>/dist
npm run module types <папка>       обновить типы crm.d.ts`);

const json = (file: string) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch (e) {
    throw new AppError(400, 'bad', `${relative(process.cwd(), file)}: ${(e as Error).message}`);
  }
};

/** Из папки автора в один файл: описание, собранный код и страницы. */
export async function buildModule(dir: string): Promise<Record<string, unknown>> {
  const file = json(join(dir, 'module.json'));
  const entry = ['src/main.ts', 'src/main.js'].map((x) => join(dir, x)).find(existsSync);
  if (entry) {
    const { build } = await import('rolldown').catch(() => {
      throw new AppError(400, 'bad', 'Не хватает сборщика. Выполните npm install в папке CRM');
    });
    const r = await build({
      input: entry, write: false, platform: 'neutral', logLevel: 'silent', output: { format: 'esm', comments: false },
      onLog: (_level: string, log: { code?: string; message: string }) => {
        if (log.code === 'UNRESOLVED_IMPORT') throw new Error(log.message);
      },
    } as never) as unknown as { output: { type: string; code?: string }[] };
    file.code = r.output.find((x) => x.type === 'chunk')!.code;
  }
  const pages = join(dir, 'pages');
  if (existsSync(pages)) file.pages = Object.fromEntries(readdirSync(pages).filter((f) => f.endsWith('.html')).map((f) => [basename(f, '.html'), readFileSync(join(pages, f), 'utf8')]));
  return file;
}

/** Все операции и разделы прав должны быть объявлены: по ним проверяются права и собираются типы. */
const loadSystem = async (): Promise<void> => void (await import('../index.ts'));

async function checkTypes(dir: string): Promise<string> {
  const tsc = resolve(root, 'node_modules/typescript/bin/tsc');
  if (!existsSync(join(dir, 'tsconfig.json')) || !existsSync(tsc)) return '';
  return new Promise((done) => {
    let out = '';
    const p = spawn(process.execPath, [tsc, '--noEmit', '-p', dir], { stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.on('data', (x) => (out += x));
    p.on('close', (code) => done(code ? out.trim() : ''));
  });
}
async function check(dir: string): Promise<{ raw: Record<string, unknown>; file: PluginFile }> {
  await loadSystem();
  const [{ readFile }, { checkCode }, { rightText }] = await Promise.all([import('./schema.ts'), import('./install.ts'), import('./rights.ts')]);
  const raw = await buildModule(dir);
  const file = readFile(raw);
  const types = await checkTypes(dir);
  if (types) throw new AppError(400, 'bad', types);
  await checkCode(file);
  console.log(`${say(file.name)} ${file.version}, ${file.id}`);
  for (const r of file.rights) console.log(`  ${tr('право: {text}', { text: rightText(r) })}`);
  for (const h of file.hosts) console.log(`  ${tr('адрес: {host}', { host: h.host })}`);
  for (const [lang, list] of untranslated(raw)) console.log(`  ${tr('внимание: {text}', { text: tr('Нет перевода на {lang}: {list}', { lang, list: list.join(', ') }) })}`);
  return { raw, file };
}

/** Что отвечает кнопка заготовки. */
const REPLY = "crm.lang === 'ru' ? 'Готово' : 'Done'"; // без перевода: это код автора, и языков в нём уже два
const TEMPLATE = {
  json: (id: string) => ({
    format: 1, id, name: { ru: 'Мой модуль', en: 'My module' }, about: { ru: 'Что он делает, для администратора', en: 'What it does, for the administrator' }, version: '0.1.0', author: { name: tr('Автор') }, crm: '1.0.0', icon: 'package',
    rights: [{ scope: 'bases', level: 'write', of: 'own', why: { ru: 'Отмечать сделанное в своей базе', en: 'Mark items done in its own base' } }],
    config: { bases: { notes: { name: { ru: 'Заметки модуля', en: 'Module notes' }, icon: 'file-text', title: 'text', fields: { text: { name: { ru: 'Текст', en: 'Text' }, type: 'text', required: true }, done: { name: { ru: 'Сделано', en: 'Done' }, type: 'bool' } } } } },
    buttons: [{ id: 'done', name: { ru: 'Сделано', en: 'Done' }, icon: 'check', place: 'row', bases: ['bases.notes'], run: { fn: 'done' } }],
  }),
  code: () => `// ${tr('Каждая функция, названная в module.json, экспортируется отсюда. Всё, что можно, лежит в объекте crm: наберите «crm.» и посмотрите подсказки.')}
const { notes } = crm.bases;

export async function done({ id }: ButtonInput): Promise<PageAnswer> {
  await crm.call('rows.update', { base: notes.id, items: [{ row: id!, fields: { [notes.fields.done]: true } }] });
  return { message: ${REPLY} };
}
`,
  tsconfig: { compilerOptions: { target: 'es2023', module: 'esnext', moduleResolution: 'bundler', lib: ['es2023'], types: [], strict: true, noEmit: true, allowImportingTsExtensions: true, skipLibCheck: true }, include: ['src', 'crm.d.ts'] },
};
async function writeTypes(dir: string): Promise<void> {
  await loadSystem();
  writeFileSync(join(dir, 'crm.d.ts'), (await import('./types.ts')).crmTypes());
}
export async function create(dir: string, id = `my.${basename(dir).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^[^a-z]+/, '') || 'module'}`): Promise<void> {
  if (existsSync(dir) && readdirSync(dir).length) throw new AppError(400, 'bad', 'Эта папка не пустая. Выберите другую');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'module.json'), `${JSON.stringify(TEMPLATE.json(id), null, 2)}\n`);
  writeFileSync(join(dir, 'src/main.ts'), TEMPLATE.code());
  writeFileSync(join(dir, 'tsconfig.json'), `${JSON.stringify(TEMPLATE.tsconfig, null, 2)}\n`);
  // Ключ автора это право выпускать обновления: в чужие руки он попасть не должен.
  writeFileSync(join(dir, '.gitignore'), 'author.key\ndist\n');
  await writeTypes(dir);
}
export async function pack(dir: string): Promise<string> {
  const { raw, file } = await check(dir);
  const { newAuthor, signFile } = await import('./sign.ts');
  const own = join(dir, 'author.key');
  if (!existsSync(own)) {
    writeFileSync(own, `${JSON.stringify(newAuthor())}\n`, { mode: 0o600, flag: 'wx' });
    console.log(tr('Создан ключ автора author.key. Сохраните его: без него обновление модуля никто не примет'));
  }
  const { sign: _, ...plain } = raw;
  const out = join(dir, 'dist', `${file.id}-${file.version}.json`);
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(out, JSON.stringify(signFile(plain, json(own) as { key: string; secret: string })));
  return out;
}

/** Ставит файл в систему, на которую указывает окружение. Отдельным процессом: у пробной копии свои настройки, и читаются они при запуске. */
async function put(path: string): Promise<void> {
  const [{ connect }, { buildApp }, { loadUser }, { install }] = await Promise.all([import('../../db.ts'), import('../../app.ts'), import('../../core/access.ts'), import('./install.ts')]);
  const sql = connect();
  const app = await buildApp(sql);
  try {
    const [admin] = await sql<{ id: string }[]>`select u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where r.is_admin and u.status = 'active' and u.kind = 'person' order by u.created_at limit 1`;
    if (!admin) throw new AppError(400, 'bad', 'В системе нет администратора');
    const r = await install(app, (await loadUser(sql, admin.id))!, { raw: readFileSync(path, 'utf8'), consent: true, again: true }, false);
    report(r.preview);
  } finally {
    await app.close();
    await sql.end({ timeout: 2 });
  }
}
function report(p: Preview): void {
  for (const c of p.changes) console.log(`  ${c.title}`);
  for (const k of p.kept) console.log(`  ${tr('не тронуто, потому что это поменяли в системе: {title}', { title: k.title })}`);
  for (const w of p.warnings) console.log(`  ${tr('внимание: {text}', { text: w })}`);
}
/** Окружение пробной копии, если она есть. null: копии нет, ставим в местную систему. */
async function copyEnv(): Promise<Record<string, string> | null> {
  const [{ connect }, { loadCopy }, { copyDir, copyUrl }] = await Promise.all([import('../../db.ts'), import('../sandbox/store.ts'), import('../sandbox/runner.ts')]);
  const sql = connect(undefined, 1);
  try {
    const copy = await loadCopy(sql).catch(() => null);
    return copy?.status === 'ready' ? { DATABASE_URL: copyUrl(sql, copy.db), CRM_SANDBOX: '1', CRM_DATA: copyDir() } : null;
  } finally {
    await sql.end({ timeout: 2 });
  }
}
async function dev(dir: string): Promise<void> {
  const copy = await copyEnv();
  console.log(copy ? tr('Модуль ставится в пробную копию: рабочая система не меняется, наружу ничего не уходит') : tr('Пробной копии нет, модуль ставится в местную систему. Чтобы не трогать её, создайте копию: «Настройки», «Пробная копия»'));
  const temp = join(dir, 'dist', 'dev.json');
  mkdirSync(join(dir, 'dist'), { recursive: true });
  const lock = pathToFileURL(resolve(root, 'server/src/core/outside-lock.ts')).href;
  const once = async (): Promise<void> => {
    try {
      const { raw } = await check(dir);
      const { sign: _, ...plain } = raw;
      writeFileSync(temp, JSON.stringify(plain));
      const code = await new Promise((done) => spawn(process.execPath, [...(copy ? ['--import', lock] : []), import.meta.filename, 'put', temp], { cwd: root, stdio: 'inherit', env: { ...process.env, ...copy } }).on('close', done));
      console.log(code === 0 ? tr('Поставлен, {time}. Жду изменений', { time: new Date().toLocaleTimeString(locale()) }) : tr('Не поставлен. Исправьте и сохраните ещё раз'));
    } catch (e) {
      console.error(textOf(e));
    }
  };
  let timer: NodeJS.Timeout | undefined;
  let busy = once();
  for (const x of ['module.json', 'src', 'pages'].map((f) => join(dir, f)).filter(existsSync)) {
    // Редактор сохраняет файл в несколько приёмов, поэтому ждём, пока он закончит.
    watch(x, { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(() => (busy = busy.then(once)), 200);
    });
  }
}
const textOf = (e: unknown): string => (e instanceof AppError ? told(e.phrase) : String((e as Error)?.stack ?? e));

if (import.meta.main) {
  const [command, folder, id] = process.argv.slice(2);
  // Кто запустил, система не знает: говорим на CRM_LANG, а без него на языке компьютера. put ставит модуль, там язык компании.
  const speak = [process.env.CRM_LANG, Intl.DateTimeFormat().resolvedOptions().locale.slice(0, 2), 'en'].find((l) => isLang(l) && LANGS[l].ready);
  if (command !== 'put') langFrom(() => (isLang(speak) ? speak : 'ru'));
  // npm запускает команду из корня CRM, а папку человек пишет от того места, где стоит.
  const dir = folder ? resolve(process.env.INIT_CWD ?? process.cwd(), folder) : '';
  const run: Record<string, () => Promise<unknown>> = {
    async new() {
      await create(dir, id);
      console.log(tr('Готово: {dir}\nДальше: npm run module dev {folder}', { dir, folder }));
    },
    check: () => check(dir),
    dev: () => dev(dir),
    pack: async () => console.log(tr('Собран {file}', { file: await pack(dir) })),
    types: () => writeTypes(dir),
    put: () => put(dir),
  };
  if (!dir || !Object.hasOwn(run, command ?? '')) {
    console.log(help());
    process.exit(command ? 1 : 0);
  }
  try {
    await run[command]();
    if (command !== 'dev') process.exit(0);
  } catch (e) {
    console.error(textOf(e));
    process.exit(1);
  }
}
