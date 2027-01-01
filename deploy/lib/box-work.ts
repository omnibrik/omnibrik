// Работа помощника коробки. Каждый раз это отдельный короткий процесс из самой новой программы, поэтому исправления службы приходят вместе с обновлением CRM, без нового образа.
//   begin          до запуска CRM: папки, программа из образа, копия перед первым переходом
//   ready          до запуска CRM: отменить переход, который прервался вместе с сервером
//   tend [first]   обход: просьбы CRM, копия по расписанию, новая версия из образа, уборка
//   bridge-ready wa   перед запуском моста: собрать его настройку
//   reset [логин] [--unblock]   вернуть доступ администратору: docker compose exec crm node deploy/box-work.ts reset
import { chmod, lchown, lstat, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { phrase, tr } from '@crm/shared/i18n';
import { isBridgeNet } from '@crm/shared/upgrade/bridges';
import { compareVersions, VERSION, type Job } from '@crm/shared/upgrade/system';
import { AppError } from '../../server/src/core/errors.ts';
import { connect, migrationFiles } from '../../server/src/db.ts';
import type { Measure } from '../../server/src/modules/system/measure.ts';
import { makeBackup, oldPrograms } from './backup.ts';
import { boxHands, type BoxOptions, type Door, type DoorWord } from './box-hands.ts';
import { boxBridges, shutData, type BridgeBoxOptions } from './bridge-box.ts';
import { readyBridge } from './bridges.ts';
import { boxOf, bringOwn, findTools, isHere, programOf, readMark, speak, stampOf, versionIn, writeMark, type Box } from './box.ts';
import { repair, undoData, update } from './flow.ts';
import { State, type Hands } from './hands.ts';
import { tend } from './tend.ts';

/** Просьба к постоянному процессу. */
const door: Door = (() => {
  let last = 0;
  const waits = new Map<number, { done: () => void; fail: (e: Error) => void }>();
  // Без хозяина работа не продолжается: новый запуск уже возвращает данные на место, и вдвоём они бы помешали друг другу.
  if (process.send) process.on('disconnect', () => process.exit(1));
  process.on('message', (m: { id: number; error?: string }) => {
    const w = waits.get(m.id);
    waits.delete(m.id);
    if (m.error) w?.fail(new Error(m.error));
    else w?.done();
  });
  return (word: DoorWord) => new Promise<void>((done, fail) => {
    if (!process.send) return fail(new Error('box.ts?'));
    waits.set(++last, { done, fail });
    process.send({ id: last, do: word });
  });
})();

/** Папка коробки. Чужую с тем же именем коробка не слушает: её могла бы заранее подложить взломанная CRM. */
async function folder(b: Box, path: string, mode: number, group = 0): Promise<void> {
  await mkdir(path, { recursive: true, mode });
  if (!(await lstat(path)).isDirectory()) throw new Error(tr('{path} это не папка. Проверьте сервер', { path }));
  if (!b.user) return;
  await lchown(path, 0, group);
  await chmod(path, mode);
}
async function place(b: Box): Promise<void> {
  await mkdir(b.data, { recursive: true });
  if (b.user) {
    // В общей папке CRM распоряжается только своим: папку system она не сотрёт и не переименует.
    await lchown(b.data, 0, b.user.gid);
    await chmod(b.data, 0o1770);
    // Данные, которые хозяин сервера положил сюда сам, например из копии, снова принадлежат CRM.
    for (const name of await readdir(b.data)) {
      const at = resolve(b.data, name);
      if (at === b.home || at === b.backups || at === resolve(b.data, 'bridge') || (await lstat(at)).uid === b.user.uid) continue;
      await lchown(at, b.user.uid, b.user.gid);
      for (const e of (await lstat(at)).isDirectory() ? await readdir(at, { recursive: true }) : []) await lchown(resolve(at, e), b.user.uid, b.user.gid);
    }
    await shutData(b);
  }
  const s = await lstat(b.home).catch(() => null);
  if (s && (!s.isDirectory() || (b.user && s.uid !== 0))) await rename(b.home, `${b.home}.${Date.now()}`);
  await folder(b, b.home, 0o755);
  await folder(b, resolve(b.home, 'programs'), 0o755);
  await folder(b, resolve(b.home, 'state'), 0o2750, b.user?.gid);
  await folder(b, resolve(b.home, 'temp'), 0o711);
  await folder(b, b.backups, 0o700);
}

/** Первый запуск с коробкой, а база уже есть: её вели прежней версией без службы обновлений. Новая сейчас переведёт её, поэтому сначала копия. */
async function firstCopy(b: Box, h: Hands): Promise<void> {
  const sql = connect(b.base, 1);
  try {
    const [t] = await sql<{ ok: boolean }[]>`select to_regclass('public.migrations') is not null as ok`;
    if (!t.ok) return;
    const done = new Set((await sql<{ name: string }[]>`select name from migrations`).map((m) => m.name));
    if (migrationFiles(resolve(b.root, 'server/migrations')).every((m) => done.has(m))) return;
  } finally {
    await sql.end({ timeout: 2 });
  }
  console.log(tr('Прежние данные: перед переводом делаем их копию'));
  // Новая программа может не понять старую базу. Тогда копия остаётся без замера, восстановить её это не мешает.
  const measure = await h.run<{ measure: Measure }>(await h.current(), h.names.main, ['measure']).then((x) => x.measure, () => ({}) as Measure);
  // Номер прежней версии уже не узнать.
  await makeBackup(h, 'update', { base: h.names.main, version: '0.0.0', measure });
}

async function begin(b: Box, h: Hands, o: WorkOptions): Promise<void> {
  await place(b);
  if (b.local && !(await h.base.exists(h.names.main))) await h.base.create(h.names.main);
  const [own, stamp, mark] = [await versionIn(b.root), await stampOf(b.root), await readMark(b)];
  if (mark?.stamp !== stamp || !(await isHere(programOf(b, own)))) {
    console.log(tr('Раскладываем программу {version}', { version: own }));
    await bringOwn(b, own, o.modules);
  }
  // В проверках базу снимает код, а не pg_dump, и какой он на этой машине, неважно.
  const off = o.dump ? null : await tooOld(b);
  if (!mark) {
    await writeMark(b, { stamp, own, current: own, done: stamp, off });
    // Не вышло: дальше как раньше, без копии. Перевод базы идёт целиком или никак, ошибка в нём вернёт её сама.
    if (!off) await firstCopy(b, h).catch((e) => console.error(tr('Копия перед переводом не сделалась:'), e instanceof AppError ? e.message : e));
    return;
  }
  let current = mark.current;
  // Папку с программами потеряли или стёрли: остаётся та, что в образе.
  if (!(await isHere(programOf(b, current)))) current = own;
  if (compareVersions(own, current) < 0 && mark.stamp !== stamp) console.log(tr('Образ принёс версию {own}, а работает более новая {current}: она и остаётся. Вернуться на прежнюю можно на странице «Обновления и копии»', { own, current }));
  await writeMark(b, { stamp, own, current, done: current === own ? stamp : mark.done, off });
}
/** Программы PostgreSQL старее самой базы её не прочтут. */
async function tooOld(b: Box): Promise<string | null> {
  const tools = findTools();
  const sql = connect(b.base, 1);
  try {
    const [{ v }] = await sql<{ v: number }[]>`select current_setting('server_version_num')::int / 10000 as v`;
    if (!tools || tools.major >= v) return null;
    console.error(tr('Программы pg_dump и pg_restore версии {their} старее базы, у неё {ours}: копий и обновлений кнопкой не будет', { their: tools.major, ours: v }));
    return 'tools';
  } finally {
    await sql.end({ timeout: 2 });
  }
}

/** Переход прервался вместе с сервером: данные возвращаются на место раньше, чем кто-то начнёт работать. */
async function ready(h: Hands): Promise<void> {
  const state = new State(h);
  if (!(await undoData(h))) return;
  await state.setMoving(null);
  const { job } = await state.load();
  if (!job || job.result) return;
  const done: Job = { ...job, result: 'undone', finishedAt: new Date().toISOString(), error: phrase('Сервер выключился во время перехода') };
  await state.change((x) => void (x.job = done));
  await state.remember(done);
}

/** Образ принёс версию новее той, что работает. Переход тот же, что по кнопке: копия, репетиция, проверка, а не сошлось, работает прежняя. */
async function arrive(b: Box, h: Hands): Promise<void> {
  const m = await readMark(b);
  if (!m || m.done === m.stamp || compareVersions(m.own, m.current) <= 0) return;
  if ((await repair(h))?.result === 'broken') return;
  console.log(tr('Образ принёс версию {version}. Репетируем переход, система пока работает на прежней', { version: m.own }));
  const job = await update(h, { ready: m.own });
  // Не вышло: следующая попытка после перезапуска, когда причину исправят.
  if (job.result === 'ok') await writeMark(b, { ...(await readMark(b))!, done: m.stamp });
  else console.error(tr('Перейти на версию {version} не вышло, работает прежняя. {why}', { version: m.own, why: job.error ?? '' }));
}
/** Остаются версии, которые могут понадобиться: из образа, нынешняя, прежняя и та, на которую сейчас переходят. */
async function sweep(b: Box, h: Hands): Promise<void> {
  const [m, s] = [await readMark(b), await new State(h).load()];
  if (!m) return;
  const keep = [m.own, m.current, s.previous?.version ?? '', s.job && !s.job.result ? s.job.to : ''];
  const all = await readdir(resolve(b.home, 'programs')).catch(() => []);
  for (const v of oldPrograms(all.filter((x) => VERSION.test(x)), keep)) await rm(programOf(b, v), { recursive: true, force: true });
}

export interface WorkOptions extends BoxOptions {
  bridges?: BridgeBoxOptions;
  /** Класть ли рядом с программой её зависимости. */
  modules?: boolean;
}
export async function work([command, ...args]: string[], o: WorkOptions = {}): Promise<number> {
  // У хозяина сервера могут стоять строгие права для новых файлов, тогда программу не прочла бы сама CRM. Закрытые файлы называют свои права сами.
  process.umask(0o022);
  const b = boxOf();
  speak(resolve(import.meta.dirname, '../..'));
  const { hands: h, end } = boxHands(b, door, o);
  const bridges = boxBridges(b, h, door, o.bridges);
  try {
    if (command === 'begin') await begin(b, h, o);
    else if (command === 'ready') await ready(h);
    else if (command === 'tend') {
      if (args.includes('first')) await arrive(b, h);
      await tend(h, bridges);
      await sweep(b, h);
    } else if (command === 'bridge-ready' && isBridgeNet(args[0])) await readyBridge(h, bridges, args[0]);
    else if (command === 'reset') {
      const r = await h.run<{ login: string; name: string; password: string }>(await h.current(), h.names.main, ['reset', ...args]);
      console.log(`${tr('{name}: вход восстановлен', { name: r.name })}\n\n  ${tr('Логин: {login}', { login: r.login })}\n  ${tr('Одноразовый пароль: {password}', { password: r.password })}\n\n${tr('При входе система попросит сменить пароль. Второй шаг снят, все прежние входы закрыты, остальные администраторы получили уведомление.')}`);
    } else {
      console.error('box-work.ts begin | ready | tend | bridge-ready | reset');
      return 2;
    }
    return 0;
  } catch (e) {
    // Ожидаемая ошибка это одна понятная строка, остальное нужно целиком: его увидит тот, кто чинит сервер.
    console.error(e instanceof AppError ? e.message : e);
    return 1;
  } finally {
    await end();
  }
}
