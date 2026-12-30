// Обновление и восстановление. Порядок всегда один: проверить, сделать копию, отрепетировать на ней, закрыть вход, перевести данные, проверить себя, открыть.
// До закрытия входа рабочую систему не трогает ничто. После него любая ошибка возвращает прежнюю базу и прежнюю программу.
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { phrase, tr, type Phrase } from '@crm/shared/i18n';
import { isFix, TOUCHES, VERSION, type Backup, type CheckLine, type Job, type JobKind, type StageId } from '@crm/shared/upgrade/system';
import { AppError, bad } from '../../server/src/core/errors.ts';
import type { Measure } from '../../server/src/modules/system/measure.ts';
import { MAX_RELEASE, needPath, needWhole, openRelease, unpack, type Release } from '../../server/src/modules/system/release.ts';
import { dirOf, dropBackups, makeBackup, metaOf, needIntact, sendAway, shouldTry, tryBackup, withTrial } from './backup.ts';
import { copyForeign, isDir, openForeign, put, State, wordsOf, type Hands } from './hands.ts';
import type { SystemRules } from '../../server/src/modules/system/rules.ts';

const GB = 1024 ** 3;
export const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

/** Ход одной работы. Каждый шаг сразу виден в state.json: его читает страница «Обновления и копии». */
class Work {
  readonly state: State;
  readonly h: Hands;
  job: Job;
  constructor(h: Hands, job: Job) {
    this.h = h;
    this.state = new State(h);
    this.job = job;
  }
  static async begin(h: Hands, o: { id?: string; kind: JobKind; to?: string; backup?: string | null; by?: string | null; stage: StageId }): Promise<Work> {
    const from = await h.current();
    const w = new Work(h, { id: o.id ?? randomUUID(), kind: o.kind, from, to: o.to ?? from, backup: o.backup ?? null, startedAt: new Date().toISOString(), finishedAt: null, stage: o.stage, result: null, error: null, report: null, by: o.by ?? null });
    await w.save();
    return w;
  }
  save = () => this.state.change((s) => void (s.job = this.job));
  async stage(stage: StageId): Promise<void> {
    this.job.stage = stage;
    this.h.log(`${this.job.kind}: ${stage}`);
    await this.save();
  }
  async finish(result: NonNullable<Job['result']>, error: Phrase | null = null): Promise<Job> {
    Object.assign(this.job, { result, error, finishedAt: new Date().toISOString() });
    await this.save();
    await this.state.remember(this.job);
    return this.job;
  }
}

/** Прошла ли проверка после перехода. */
class Mismatch extends AppError {
  constructor(lines: CheckLine[]) {
    const wrong = lines.find((x) => !x.ok)!;
    super(409, 'check', tr('Проверка после перехода не прошла. {why}', { why: wrong.text }));
    this.phrase = phrase('Проверка после перехода не прошла. {why}', { why: wrong.text });
  }
}
async function check(w: Work, version: string, base: string, before: Measure, data?: string): Promise<void> {
  const r = await w.h.run<{ ok: boolean; lines: CheckLine[] }>(version, base, ['check'], { input: JSON.stringify(before), data });
  w.job.report = r.lines;
  if (!r.ok) throw new Mismatch(r.lines);
}

/** Файл выпуска из папки CRM. Служба работает только со своим экземпляром: тот, что в папке CRM, могли подменить между проверкой и установкой. */
export async function takeRelease(h: Hands, file: string): Promise<Release> {
  const mine = resolve(h.paths.temp, 'release.tar');
  await mkdir(h.paths.temp, { recursive: true, mode: 0o711 });
  await rm(mine, { force: true });
  try {
    await copyForeign(file, mine, MAX_RELEASE + 32 * 1024 * 1024).catch(() => {
      throw bad('Файла выпуска на сервере нет. Загрузите его ещё раз');
    });
    const r = await openRelease(mine, h.keys);
    needPath(r.info, await h.current(), h.platform);
    await needWhole(mine, r);
    if (!(await exists(h.program(r.info.version)))) await unpack(mine, r, h.program(r.info.version));
    return r.info;
  } finally {
    await rm(mine, { force: true });
  }
}
async function needRoom(h: Hands, times: number): Promise<void> {
  const need = (await h.base.size(h.names.main)) * times + GB;
  const free = await h.free();
  if (free < need) throw bad(tr('На диске мало места: свободно {free} ГБ, а для копии и репетиции нужно {need} ГБ', { free: Math.floor((free / GB) * 10) / 10, need: Math.ceil((need / GB) * 10) / 10 }));
}

/** База с именем прежней стоит, а перехода не было: она чужая. При возврате она заняла бы место рабочей, поэтому без хозяина сервера дальше нельзя. */
async function needOwnNames(h: Hands): Promise<void> {
  if (await h.base.exists(h.names.old)) throw bad(tr('На сервере уже есть база «{name}», а это имя нужно на время перехода. Переименуйте её или удалите, если она лишняя', { name: h.names.old }));
}

/** Перевод на копии: восстановить её во временную базу, перевести и проверить новой программой. Рабочая система об этом не знает. */
async function rehearse(w: Work, backup: string, version: string): Promise<void> {
  const dir = dirOf(w.h, backup);
  const meta = await metaOf(dir);
  await withTrial(w.h, dir, async (data) => {
    await w.h.run(version, w.h.names.trial, ['migrate'], { data });
    await check(w, version, w.h.names.trial, meta.measure, data);
  });
}

/** Закрывает вход и запоминает, что рабочая система меняется: с этого мига прерванную работу есть кому отменить. */
async function shut(w: Work, key: string | null): Promise<void> {
  await w.state.setMoving({ pid: process.pid, boot: await w.h.boot(), from: w.job.from, key });
  await w.h.close();
  await w.h.stop();
}
/** Возвращает базу, ключ и программу. Повторный вызов ничего не портит: он продолжает с того места, где прервался первый. */
export async function undoData(h: Hands): Promise<boolean> {
  const state = new State(h);
  const m = await state.moving();
  if (!m) return false;
  const { main, old } = h.names;
  if (await h.base.exists(old)) {
    await h.base.drop(main);
    await h.base.rename(old, main);
  }
  if (m.key) await put(resolve(h.paths.data, 'secret.key'), Buffer.from(m.key, 'base64'), 0o600, h.give);
  await h.use(m.from);
  return true;
}
/** Отменяет переход и открывает прежнюю систему. */
async function undo(w: Work, e: unknown): Promise<Job> {
  const { h } = w;
  try {
    await h.stop();
    await undoData(h);
    await h.start();
    await w.state.setMoving(null);
    await h.open();
    return await w.finish('undone', wordsOf(e));
  } catch (x) {
    h.log(String((x as Error)?.stack ?? x));
    return w.finish('broken', phrase('{why}. Вернуть прежнюю версию сама служба не смогла, вход закрыт. Хозяину сервера: выполните «{command}»', { why: wordsOf(e), command: h.mend }));
  }
}
async function guarded(w: Work, work: () => Promise<Job>): Promise<Job> {
  try {
    return await work();
  } catch (e) {
    // Ожидаемый отказ это одна понятная строка, а место в программе нужно, только когда она сломалась.
    w.h.log(e instanceof AppError ? e.message : String((e as Error)?.stack ?? e));
    return (await w.state.moving()) ? undo(w, e) : w.finish('failed', wordsOf(e));
  }
}

/** Вход уже открыт. Прежняя база уходит в копию: по ней можно вернуться и позже. Прервётся: доделает следующий запуск службы. */
export async function tidyAfter(h: Hands): Promise<void> {
  const state = new State(h);
  const a = await state.after();
  if (!a || (await state.moving())) return;
  if (await h.base.exists(h.names.old)) {
    const made = await makeBackup(h, a.kind, { base: h.names.old, version: a.from, measure: a.measure });
    await state.change((s) => void (s.previous = { version: a.from, backup: made.id }));
    await h.base.drop(h.names.old);
    if (a.first) await dropBackups(h, [a.first]);
    await sendAway(h, made.id);
  }
  await state.setAfter(null);
}

export interface UpdateAsk {
  id?: string;
  /** Полный путь к файлу выпуска. */
  file?: string;
  /** Программа этой версии уже разложена: её принёс новый образ Docker. */
  ready?: string;
  /** Только репетиция. */
  only?: boolean;
  auto?: boolean;
  by?: string | null;
}
export async function update(h: Hands, o: UpdateAsk): Promise<Job> {
  const w = await Work.begin(h, { id: o.id, kind: o.only ? 'rehearse' : 'update', by: o.by, stage: 'verify' });
  return guarded(w, async () => {
    await tidyAfter(h);
    await needOwnNames(h);
    const to = o.ready ?? (await takeRelease(h, o.file!)).version;
    w.job.to = to;
    if (o.auto && !isFix(w.job.from, to)) throw bad(tr('Версию {to} ставит только человек: в ней не одни исправления', { to }));
    // Место нужно на копию, на временную базу и на прежнюю базу рядом с новой.
    await needRoom(h, o.only ? 2.5 : 3.5);
    await w.stage('copy');
    const first = await makeBackup(h, 'update');
    await w.stage('rehearse');
    try {
      await rehearse(w, first.id, to);
    } catch (e) {
      await dropBackups(h, [first.id]);
      throw e;
    }
    if (o.only) {
      await dropBackups(h, [first.id]);
      return w.finish('ok');
    }
    await w.stage('close');
    await shut(w, null);
    await w.stage('move');
    const { main, old } = h.names;
    await h.base.copy(main, old);
    const { measure: before } = await h.run<{ measure: Measure }>(w.job.from, main, ['measure']);
    await h.run(to, main, ['migrate']);
    await w.stage('check');
    await check(w, to, main, before);
    await w.stage('open');
    await h.use(to);
    await h.start();
    return done(w, { kind: 'update', from: w.job.from, measure: before, first: first.id });
  });
}
/** Назад дороги нет: новая система отвечает, вход открывается. */
async function done(w: Work, after: { kind: 'update' | 'restore'; from: string; measure: Measure; first: string | null }): Promise<Job> {
  await w.state.setAfter(after);
  await w.state.setMoving(null);
  await w.h.open();
  await w.state.change((s) => {
    s.version = w.job.to;
    s.since = new Date().toISOString();
    s.previous = after.first ? { version: after.from, backup: after.first } : s.previous;
  });
  const job = await w.finish('ok');
  await tidyAfter(w.h).catch((e) => w.h.log(String((e as Error)?.stack ?? e)));
  return job;
}

export interface RestoreAsk {
  id?: string;
  backup: string;
  /** С какой программой работать дальше: с той, что стоит (данные переведутся), или с той, что сделала копию. */
  version?: string;
  by?: string | null;
}
export async function restore(h: Hands, o: RestoreAsk): Promise<Job> {
  const w = await Work.begin(h, { id: o.id, kind: 'restore', backup: o.backup, by: o.by, stage: 'verify' });
  return guarded(w, async () => {
    await tidyAfter(h);
    const dir = dirOf(h, o.backup);
    const meta = await metaOf(dir);
    const to = o.version ?? w.job.from;
    if (!VERSION.test(to) || !(await exists(h.program(to)))) throw bad(tr('Программы версии {to} на сервере нет. Поставьте её файлом выпуска', { to }));
    w.job.to = to;
    await needIntact(dir, meta);
    await needOwnNames(h);
    await needRoom(h, 2.5);
    await w.stage('rehearse');
    await rehearse(w, o.backup, to);
    const file = resolve(h.paths.data, 'secret.key');
    const [own, theirs] = await Promise.all([readKey(file), readKey(resolve(dir, 'secret.key'))]);
    const swap = theirs && !own?.equals(theirs);
    await w.stage('close');
    await shut(w, swap && own ? own.toString('base64') : null);
    await w.stage('move');
    const { main, old } = h.names;
    // Что было до восстановления, тоже станет копией: его могли сделать по ошибке.
    const { measure: before } = await h.run<{ measure: Measure }>(w.job.from, main, ['measure']);
    await h.base.rename(main, old);
    await h.base.create(main);
    await h.base.load(main, resolve(dir, 'db.dump'));
    await bringFiles(h, resolve(dir, 'files'));
    if (swap) await put(file, theirs, 0o600, h.give);
    await h.run(to, main, ['migrate']);
    await h.run(to, main, ['restored']);
    await w.stage('check');
    await check(w, to, main, meta.measure);
    await w.stage('open');
    await h.use(to);
    await h.start();
    return done(w, { kind: 'restore', from: w.job.from, measure: before, first: null });
  });
}
/** Возвращает файлы, которых уже нет. Появившиеся после копии остаются: они никому не мешают. */
async function bringFiles(h: Hands, from: string): Promise<void> {
  const to = resolve(h.paths.data, 'files');
  const folder = async (path: string) => {
    if (await mkdir(path).then(() => true, () => false)) await h.give(path);
    if (!(await isDir(path))) throw bad('Папка файлов CRM подменена ссылкой. Проверьте сервер');
  };
  await folder(to);
  for (const part of await readdir(from).catch(() => [])) {
    await folder(resolve(to, part));
    for (const name of await readdir(resolve(from, part))) {
      const at = resolve(to, part, name);
      // Существующий файл тот же самый: под своим именем он никогда не меняется.
      if (await copyFile(resolve(from, part, name), at, constants.COPYFILE_EXCL).then(() => true, (e: { code?: string }) => { if (e.code !== 'EEXIST') throw e; return false; })) await h.give(at);
    }
  }
}
const readKey = async (path: string): Promise<Buffer | null> => {
  const file = await openForeign(path, 1000).catch(() => null);
  if (!file) return null;
  try {
    return await file.readFile();
  } finally {
    await file.close();
  }
};

/** Копия по кнопке или по расписанию. */
export async function backup(h: Hands, rules: Pick<SystemRules, 'try'>, o: { id?: string; kind: 'daily' | 'hand'; by?: string | null }): Promise<{ job: Job; made: Backup | null }> {
  const w = await Work.begin(h, { id: o.id, kind: 'backup', by: o.by, stage: 'copy' });
  let made: Backup | null = null;
  const job = await guarded(w, async () => {
    await needRoom(h, 1);
    const attempts = shouldTry(rules.try, await w.state.backups());
    made = await makeBackup(h, o.kind);
    w.job.backup = made.id;
    if (attempts) {
      await w.stage('try');
      await needRoom(h, 1.5);
      w.job.report = await tryBackup(h, made.id);
    }
    await sendAway(h, made.id);
    return w.finish('ok');
  });
  return { job, made };
}

/** Служба прошлого запуска не дожила до конца: выключили свет или её остановили. Данные возвращаются, вход открывается. */
export async function repair(h: Hands): Promise<Job | null> {
  const state = new State(h);
  const m = await state.moving();
  const { job } = await state.load();
  if (m) {
    if (m.boot === (await h.boot()) && m.pid !== process.pid && h.alive(m.pid)) return null;
    const w = new Work(h, job && !job.result ? job : { id: randomUUID(), kind: 'update', from: m.from, to: m.from, backup: null, startedAt: new Date().toISOString(), finishedAt: null, stage: TOUCHES, result: null, error: null, report: null, by: null });
    return undo(w, bad('Сервер выключился во время перехода'));
  }
  if (job && !job.result) return new Work(h, job).finish('failed', phrase('Служба остановилась на середине. Рабочую систему она ещё не трогала'));
  return null;
}
