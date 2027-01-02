// Служба мостов: поставить, запустить, обновить, вернуть, убрать. Мост это чужая программа: CRM её не раздаёт, сервер скачивает её у авторов, а что ставить, решает подписанный список.
// О переписке здесь ничего нет. О systemd и Docker тоже: руки дают bridge-linux.ts и bridge-box.ts, в проверках обычные процессы.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { mark, phrase, tr, type Phrase } from '@crm/shared/i18n';
import {
  appFile, appLacks, BRIDGE_NEVER, BRIDGE_PATIENCE, BRIDGE_REQUESTS, bridgeFor, bridgeIn, bridgeRefusal, BRIDGES, BRIDGES_FILE, needsApp, readBridgeApp, readBridgeList, readBridgeNeeds,
  type BridgeApp, type BridgeArch, type BridgeAsk, type BridgeDoor, type BridgeJob, type BridgeList, type BridgeNeeds, type BridgeNet, type BridgeRelease, type BridgesFile, type BridgeStage,
} from '@crm/shared/upgrade/bridges';
import { compareVersions, VERSION } from '@crm/shared/upgrade/system';
import { AppError, bad } from '../../server/src/core/errors.ts';
import { swap } from '../../server/src/core/swap.ts';
import { BASE_CODES, bridgeConfig, FINAL, READY_NETS, sourceText, tellsRequests, wordsFor, type BridgeRun, type Fall } from './bridge-files.ts';
import { copyForeign, get, openForeign, put, wordsOf, type Hands } from './hands.ts';
import { crmHears, knock, READY } from './knock.ts';

/** Где что лежит у одного моста. На каждом способе установки по-своему. */
export interface BridgeAt {
  /** Папки программ по версиям. */
  programs: string;
  data: string;
  /** Данные до обновления, пока новая версия не показала себя. */
  before: string;
  /** Сокет CRM так, как его видит мост. */
  seen: string;
  door: Pick<BridgeDoor, 'bridge' | 'crm' | 'pulse' | 'needs'>;
}
export interface BridgeHands {
  /** Почему мостов здесь не бывает. null: можно. */
  off: BridgesFile['off'];
  arch: BridgeArch | null;
  /** Список, с которым пришла эта программа. Файла может не быть. */
  list: string;
  at: (net: BridgeNet) => BridgeAt;
  /** Пользователь моста, папки и служба. Повторный вызов ничего не портит. */
  setup: (net: BridgeNet) => Promise<void>;
  /** Отдаёт файл или папку пользователю моста. */
  give: (net: BridgeNet, path: string) => Promise<void>;
  /** Копия папки вместе с владельцами. */
  copy: (from: string, to: string) => Promise<void>;
  /** Запускает, ответа не ждёт. Работающий не трогает. */
  start: (net: BridgeNet) => Promise<void>;
  stop: (net: BridgeNet) => Promise<void>;
  /** Поднимать ли после перезагрузки сервера. Пока идёт работа, нет: прерванную сначала отменят. */
  keep: (net: BridgeNet, on: boolean) => Promise<void>;
  /** Убирает то, что сделала setup, и данные. */
  forget: (net: BridgeNet) => Promise<void>;
  /** Присмотр работает из прежней программы службы: её сменили, а он об этом не знает. Нет в Docker: там при обновлении останавливают и мост. */
  outdated?: (net: BridgeNet) => Promise<boolean>;
  /** Версии, которыми пользуются другие копии CRM на этом сервере. */
  others: (net: BridgeNet) => Promise<string[]>;
  /** Команда, которая показывает журнал моста: её назовут человеку, если программа не поднялась. */
  logs: (net: BridgeNet) => string;
  // Дальше то, что меняют только проверки.
  fetch?: typeof fetch;
  free?: (path: string) => Promise<number>;
  run?: Partial<BridgeRun>;
  open?: (program: string) => string[];
  /** Сколько секунд ждать связи: после запуска и после обновления. calm: сколько после ответа моста не верить числу номеров, оно ещё прежнее. */
  waits?: { start: number; update: number; calm: number };
}

const MB = 1024 * 1024;
const WAITS = { start: 120, update: 300, calm: 30 };
/** Те же слова, что у BRIDGES_OFF, но без перевода: во фразу ложится исходный текст. */
const OFF: Record<NonNullable<BridgesFile['off']>, string> = {
  folder: mark('Здесь мост не поставить: CRM запущена из папки, и отделить от неё чужую программу нечем'),
  image: mark('Образ Docker собран раньше, чем появились мосты. Соберите его заново в папке с compose.yml: git pull, потом docker compose build --pull, потом docker compose up -d'),
  arch: mark('Для процессора этого сервера моста нет'),
  closed: mark('На этом сервере разрешены только официальные подключения: так решает CRM_MESSENGERS'),
  password: mark('Сначала смените пароль базы, CRM_DB_PASSWORD: сейчас он обычный, его знают все, а программа моста работает рядом с базой. Как это сделать: docs/ru/docker.md, «Сменить пароль базы»'),
};
/** Запрещены на этом сервере, но убрать их служба может. */
const SHUT: BridgesFile['off'][] = ['closed', 'password'];
const says = (p: Phrase): AppError => bad(tr(p.text, p.params));
/** Программа на месте, а не работает. Сама причина видна только в журнале. */
class NoStart extends AppError {}
/** Мост закончился сам, и запускать его снова бесполезно. */
class Fell extends NoStart {
  readonly exit: number;
  constructor(exit: number) {
    super(409, 'fell', tr('Мост запускается и сразу закрывается, код {code}', { code: exit }));
    this.exit = exit;
  }
}
/** Место кончилось посреди работы: человеку нужен не код системы. */
const plain = (e: unknown): unknown => ((e as NodeJS.ErrnoException)?.code === 'ENOSPC' ? bad(tr('На диске закончилось место. Освободите его и повторите')) : e);
const isHere = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

export class BridgeState {
  readonly h: Hands;
  readonly b: BridgeHands;
  constructor(h: Hands, b: BridgeHands) {
    this.h = h;
    this.b = b;
  }
  private at = () => resolve(this.h.paths.state, BRIDGES_FILE);
  load = async (): Promise<BridgesFile> => ({ listNo: 0, nets: {}, job: null, last: {}, ...(await get<BridgesFile>(this.at())), off: this.b.off, arch: this.b.arch });
  async change(fn: (s: BridgesFile) => void): Promise<BridgesFile> {
    const s = await this.load();
    fn(s);
    await put(this.at(), JSON.stringify(s));
    return s;
  }
}
/** Какие мосты копии должны работать: включены человеком, и служба с ними ничего не делает. */
export const bridgesOn = (s: BridgesFile | null): BridgeNet[] => (!s || s.off ? [] : (Object.keys(s.nets) as BridgeNet[]).filter((n) => s.nets[n]!.on && s.job?.net !== n));

/** Ход одной работы: каждый шаг сразу виден на странице «Каналы». */
class Work {
  readonly h: Hands;
  readonly b: BridgeHands;
  readonly state: BridgeState;
  readonly at: BridgeAt;
  job: BridgeJob;
  constructor(h: Hands, b: BridgeHands, job: BridgeJob) {
    this.h = h;
    this.b = b;
    this.state = new BridgeState(h, b);
    this.at = b.at(job.net);
    this.job = job;
  }
  save = () => this.state.change((s) => void (s.job = this.job));
  async stage(stage: BridgeStage): Promise<void> {
    this.job.stage = stage;
    this.h.log(`bridge ${this.job.net} ${this.job.do}: ${stage}`);
    await this.save();
  }
  async finish(result: NonNullable<BridgeJob['result']>, error: Phrase | null = null): Promise<BridgeJob> {
    Object.assign(this.job, { result, error, finishedAt: new Date().toISOString() });
    await this.state.change((s) => {
      s.job = null;
      s.last[this.job.net] = this.job;
    });
    return this.job;
  }
}

// ——— Список и файл ———

async function foreignText(path: string, max: number): Promise<string | null> {
  const file = await openForeign(path, max).catch(() => null);
  if (!file) return null;
  try {
    return (await file.readFile()).toString('utf8');
  } finally {
    await file.close();
  }
}
/** Самый новый из двух списков: тот, что скачала CRM, и тот, что пришёл с программой. Словам CRM служба не верит, поэтому подпись и номер проверяет сама. */
async function listFor(w: Work, given?: string): Promise<BridgeList> {
  const texts = given ? [await readFile(given, 'utf8').catch(() => { throw bad(tr('Файла {path} нет', { path: given })); })] : await Promise.all([foreignText(resolve(w.h.paths.data, 'bridges', BRIDGES_FILE), MB), readFile(w.b.list, 'utf8').catch(() => null)]);
  const read = await Promise.all(texts.flatMap((x) => (x === null ? [] : [readBridgeList(x, w.h.keys)])));
  const list = read.flatMap((r) => r.list ?? []).sort((a, b) => b.no - a.no)[0];
  if (!list) throw says(read.find((r) => r.wrong)?.wrong ?? phrase('Списка проверенных мостов на сервере ещё нет. Проверьте новые версии на странице «Каналы» или принесите файл сами: sudo crm bridge {net} install --list bridges.json', { net: w.job.net }));
  const { listNo } = await w.state.load();
  if (list.no < listNo) throw bad(tr('Это старый список мостов, номер {no}. Служба уже видела номер {seen}: в старом могла остаться версия, которую потом отозвали', { no: String(list.no), seen: String(listNo) }));
  if (list.no > listNo) await w.state.change((s) => void (s.listNo = list.no));
  return list;
}
async function sumOf(path: string): Promise<{ size: number; sum: string }> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const part of createReadStream(path)) {
    hash.update(part as Buffer);
    size += (part as Buffer).length;
  }
  return { size, sum: hash.digest('hex') };
}
const freeAt = async (path: string): Promise<number> => {
  // Самой папки ещё может не быть, место на диске то же, что у той, где она появится.
  for (let at = path; ; at = dirname(at)) {
    const s = await statfs(at).catch(() => null);
    if (s) return s.bavail * s.bsize;
    if (dirname(at) === at) return Infinity;
  }
};
async function needRoom(w: Work, file: number): Promise<void> {
  const own = (await readdir(w.at.data, { recursive: true, withFileTypes: true }).catch(() => [])).filter((e) => e.isFile());
  const data = (await Promise.all(own.map((e) => stat(resolve(e.parentPath, e.name)).then((s) => s.size, () => 0)))).reduce((a, b) => a + b, 0);
  const need = file + data + 200 * MB;
  const free = Math.min(...(await Promise.all([w.at.programs, w.at.data].map(w.b.free ?? freeAt))));
  if (free < need) throw bad(tr('На диске мало места: свободно {free} МБ, а для моста нужно {need} МБ', { free: Math.floor(free / MB), need: Math.ceil(need / MB) }));
}
async function download(w: Work, url: string, size: number, to: string): Promise<void> {
  const lost = tr('Скачать программу моста не вышло: связь с GitHub прервалась. Повторите. Если сервер не выходит на GitHub, принесите файл сами: как это сделать, написано в справке, страница «{page}»', { page: tr(BRIDGES[w.job.net].page) });
  const res = await (w.b.fetch ?? fetch)(url, { headers: { 'user-agent': 'CRM' }, signal: AbortSignal.timeout(20 * 60_000) }).catch(() => null);
  if (!res) throw bad(lost);
  if (!res.ok || !res.body) throw bad(tr('Страница авторов моста ответила ошибкой {status}', { status: res.status }));
  let got = 0;
  await pipeline(Readable.fromWeb(res.body as never), async function* (parts) {
    for await (const x of parts) {
      got += (x as Buffer).length;
      // Файл больше обещанного проверку всё равно не пройдёт, а диск занял бы.
      if (got > size) return;
      yield x;
    }
  }, createWriteStream(to, { flags: 'wx' })).catch((e: NodeJS.ErrnoException) => {
    throw e.code === 'ENOSPC' ? e : bad(lost);
  });
}
/** Ещё не на своём месте. Имя копии внутри: программы у соседних копий CRM общие, а ставить они могут одновременно. */
const tail = (w: Work): string => `.${w.h.site.replace(/\W/g, '-')}.new`;
const fresh = (w: Work, version: string): string => resolve(w.at.programs, version + tail(w));
/** Кладёт проверенную программу рядом с местом, где она будет работать. Сверяется уже свой экземпляр: файл в папке CRM могли подменить между проверкой и установкой. */
async function bring(w: Work, r: BridgeRelease, given?: string): Promise<void> {
  const f = r.files[w.b.arch!]!;
  const { program } = BRIDGES[w.job.net];
  await needRoom(w, f.size);
  const dir = fresh(w, r.version);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true, mode: 0o755 });
  const to = resolve(dir, program);
  const have = given ?? resolve(w.h.paths.data, 'bridges', `${program}-${r.version}-${w.b.arch}`);
  if (given || (await isHere(have))) await copyForeign(have, to, f.size).catch((e: NodeJS.ErrnoException) => {
    throw e.code === 'ENOSPC' ? e : bad(tr('Файл программы моста не подходит: он больше проверенного или не читается'));
  });
  else await download(w, f.url, f.size, to);
  const { size, sum } = await sumOf(to);
  if (size !== f.size || sum !== f.sha256) throw bad(tr('Файл программы моста не совпал с проверенным: он скачался не целиком, или его изменили. Ставить его нельзя'));
  await chmod(to, 0o755);
  await copyFile(resolve(import.meta.dirname, '../files/AGPL-3.0.txt'), resolve(dir, 'LICENSE'));
  await writeFile(resolve(dir, 'SOURCE.txt'), sourceText(w.job.net, r, f));
}
/** Какую версию ставить: названную, ту, чей файл принесли, или самую новую из проверенных. */
async function choose(w: Work, o: BridgeWork, now: string | null): Promise<BridgeRelease> {
  const list = await listFor(w, o.list);
  const { net } = w.job;
  const here = { crm: await w.h.current(), arch: w.b.arch };
  let r: BridgeRelease | null;
  if (o.version) r = bridgeIn(list, net, o.version);
  else if (o.file) {
    const { sum } = await sumOf(o.file).catch(() => { throw bad(tr('Файла {path} нет', { path: o.file! })); });
    r = list.nets[net]?.find((x) => Object.values(x.files).some((f) => f.sha256 === sum)) ?? null;
    if (!r) throw bad(tr('Этого файла нет в списке проверенных. Нужен файл со страницы авторов: {url}', { url: `${BRIDGES[net].home}/releases` }));
  } else r = bridgeFor(list, net, here, now) ?? bridgeFor(list, net, here);
  const no = bridgeRefusal(r, here);
  if (no) throw says(no);
  return r!;
}

// ——— Вход и настройка ———

async function doorFor(h: Hands, b: BridgeHands, net: BridgeNet): Promise<BridgeDoor> {
  const at = resolve(h.paths.state, `bridge-${net}.json`);
  const old = await get<BridgeDoor>(at);
  const key = () => randomBytes(32).toString('hex');
  // Ключи живут столько же, сколько мост: с другими он не узнал бы CRM.
  const door: BridgeDoor = { net, ...b.at(net).door, asToken: old?.asToken ?? key(), hsToken: old?.hsToken ?? key(), shared: old?.shared ?? key(), prefix: old?.prefix ?? `cmd-${key()}` };
  if (JSON.stringify(door) !== JSON.stringify(old)) await put(at, JSON.stringify(door));
  return door;
}
/** Файл, который пишет не служба. null: его нет, он слишком большой, записан не целиком или там не то, чего мы ждём. */
async function foreign<T>(path: string, read: (x: any) => T | null): Promise<T | null> {
  const text = await foreignText(path, 10 * MB);
  try {
    return text === null ? null : read(JSON.parse(text));
  } catch {
    return null;
  }
}
const needsOf = (b: BridgeHands, net: BridgeNet): Promise<BridgeNeeds | null> => foreign(b.at(net).door.needs, readBridgeNeeds);
const configAt = (b: BridgeHands, net: BridgeNet): string => resolve(b.at(net).data, 'config.json');
/** Запреты из прежней настройки моста. Они нужны, когда файл от CRM не читается: свет погас посреди записи. Без них мост взял бы и группы, и «Личное». */
const deniedBefore = (b: BridgeHands, net: BridgeNet): Promise<BridgeNeeds | null> => foreign(configAt(b, net), (x) => {
  const list = x.bridge.portal_create_filter.list as (string | { id: string; receiver: string })[];
  return readBridgeNeeds({ at: '', numbers: 0, online: 0, deny: list.filter((d) => typeof d !== 'string' || !BRIDGE_NEVER[net]?.includes(d)).map((d) => (typeof d === 'string' ? { chat: d, receiver: null } : { chat: d.id, receiver: d.receiver })) });
});
/**
 * Ключи приложения: что вписали в CRM, а если её файл пропал или испорчен, то прежние из настройки моста. null: этой сети они не нужны.
 * Нет ни тех, ни других: отказ. Запускать мост без них незачем, он сразу закроется.
 */
async function appOf(h: Hands, b: BridgeHands, net: BridgeNet): Promise<BridgeApp | null> {
  if (!needsApp(net)) return null;
  const own = (x: unknown): BridgeApp | null => { const a = readBridgeApp(x); return a?.net === net ? a : null; };
  const app = (await foreign(resolve(h.paths.data, 'bridges', appFile(net)), own)) ?? (await foreign(configAt(b, net), (x) => own({ net, id: x.network.api_id, hash: x.network.api_hash })));
  if (!app) throw says(appLacks(net));
  return app;
}
/** Перед каждым запуском моста: собрать его настройку заново, с нынешними запретами от CRM. Замок службы здесь не берут: его держит та работа, которая этот запуск и начала. */
export async function readyBridge(h: Hands, b: BridgeHands, net: BridgeNet): Promise<BridgeRun> {
  const now = (await new BridgeState(h, b).load()).nets[net];
  if (b.off) throw bad(tr(OFF[b.off]));
  if (!now) throw bad(tr('Мост не поставлен'));
  const app = await appOf(h, b, net);
  await b.setup(net);
  const at = b.at(net);
  const door = await doorFor(h, b, net);
  const own = (path: string) => b.give(net, path);
  await mkdir(resolve(at.data, 'tmp'), { recursive: true, mode: 0o700 });
  await own(resolve(at.data, 'tmp'));
  const config = configAt(b, net);
  const program = resolve(at.programs, now.version, BRIDGES[net].program);
  const run: BridgeRun = { version: now.version, program: b.open?.(program) ?? [program], config, data: at.data, bridge: door.bridge, crm: at.seen, pulse: door.pulse, patience: BRIDGE_PATIENCE * 60_000, every: 15_000, ...(tellsRequests(net) ? { requests: BRIDGE_REQUESTS } : {}), ...b.run };
  await put(config, JSON.stringify(bridgeConfig(door, (await needsOf(b, net)) ?? (await deniedBefore(b, net)), { data: at.data, crm: at.seen }, app), null, 1), 0o600, own);
  await put(resolve(at.data, 'run.json'), JSON.stringify(run), 0o600, own);
  return run;
}

// ——— Запуск ———

const fallsSince = async (w: Work, since: number): Promise<Fall[]> => {
  try {
    return (JSON.parse((await foreignText(resolve(w.at.data, 'falls.json'), 10_000)) ?? '[]') as Fall[]).filter((f) => Date.parse(f.at) >= since && Number.isInteger(f.code));
  } catch {
    return [];
  }
};
/** Запускает и ждёт. online: сколько номеров должно снова выйти на связь. null: хватит того, что мост ответил. */
async function launch(w: Work, seconds: number, online: number | null, stages = true): Promise<void> {
  if (stages) await w.stage('start');
  // Часы файла и наши одни и те же, но отметка о падении округлена до миллисекунд.
  const since = Date.now() - 5;
  await w.b.start(w.job.net);
  if (stages) await w.stage('wait');
  let ready = 0;
  let raised = Date.now();
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(Math.min(1000, seconds * 20))) {
    const falls = await fallsSince(w, since);
    const last = falls.at(-1);
    if (last && (FINAL.includes(last.code) || falls.length > 3)) throw new Fell(last.code);
    if ((await knock(w.at.door.bridge, READY)) !== 200) {
      ready = 0;
      // Упал посреди работы. В Docker его никто другой не поднимет: коробка ждёт, чем работа закончится. Три секунды нужны присмотру, чтобы уйти. Не поднялся и так: решат счёт падений и срок.
      // Сам присмотр тоже могут убить, например когда кончилась память, и записать падение будет некому. Поэтому просим и без записи, только реже: работающему это не мешает.
      if (Date.now() - raised > (falls.length ? 3000 : 10_000)) {
        raised = Date.now();
        await w.b.start(w.job.net).catch(() => {});
      }
      continue;
    }
    ready ||= Date.now();
    if (online === null) return;
    const needs = await needsOf(w.b, w.job.net);
    if (needs && Date.parse(needs.at) > ready + (w.b.waits ?? WAITS).calm * 1000 && needs.online >= online) return;
  }
  if (ready) throw bad(tr(wordsFor(w.job.net).quiet, { n: Math.max(1, Math.round(seconds / 60)) }));
  throw (await crmHears(w.at.door.crm)) ? new NoStart(409, 'mute', tr('Мост запустился, но не отвечает')) : bad(tr('CRM не открыла вход для моста. Посмотрите её журнал'));
}
/** Мост держит непереданное в памяти. CRM лежит: остановить его сейчас значит потерять эти сообщения. */
async function needCrm(w: Work): Promise<void> {
  const seconds = Math.min(20, (w.b.waits ?? WAITS).start);
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500)) if (await crmHears(w.at.door.crm)) return;
  throw bad(tr('CRM сейчас не отвечает, поэтому мост не трогаем: он держит сообщения, которые ещё не передал. Повторите, когда она заработает'));
}
const point = (w: Work, version: string, previous: string | null, on = true) => w.state.change((s) => void (s.nets[w.job.net] = { version, since: new Date().toISOString(), previous, on }));
/** Остаются нынешняя версия, прежняя и те, что нужны соседним копиям CRM. */
async function sweep(w: Work): Promise<void> {
  const now = (await w.state.load()).nets[w.job.net];
  const keep = [now?.version, now?.previous, ...(await w.b.others(w.job.net))];
  for (const name of await readdir(w.at.programs).catch(() => [])) if (name.endsWith(tail(w)) || (VERSION.test(name) && !keep.includes(name))) await rm(resolve(w.at.programs, name), { recursive: true, force: true });
}
async function place(w: Work, version: string): Promise<void> {
  const to = resolve(w.at.programs, version);
  // У соседней копии CRM эта же версия уже может работать: файл тот же самый, второй раз его не кладём.
  if ((await w.b.others(w.job.net)).includes(version) && (await isHere(to))) return rm(fresh(w, version), { recursive: true, force: true });
  await rm(to, { recursive: true, force: true });
  await swap(fresh(w, version), to);
}

// ——— Работы ———

export interface BridgeWork {
  version?: string;
  /** Только у команды crm: файл и список, которые администратор принёс сам. */
  file?: string;
  list?: string;
}
async function needHere(w: Work, working = false) {
  const now = (await w.state.load()).nets[w.job.net];
  if (!now) throw bad(tr('Мост не поставлен'));
  // Удалась ли новая версия, видно только по номерам на связи.
  if (working && !now.on) throw bad(tr('Мост выключен. Сначала включите его'));
  return now;
}
/** То же перед запуском. Без ключей приложения работающий мост не останавливают: обратно он бы уже не поднялся. */
async function needToRun(w: Work, working = false) {
  const now = await needHere(w, working);
  await appOf(w.h, w.b, w.job.net);
  return now;
}
/** Ничего не остаётся: ни программы, ни ключей номеров. */
async function clear(w: Work): Promise<void> {
  const { net } = w.job;
  await w.b.stop(net);
  await w.b.keep(net, false);
  await w.b.forget(net);
  for (const path of [w.at.data, w.at.before, `${w.at.before}.new`, `${w.at.data}.old`, resolve(w.h.paths.state, `bridge-${net}.json`)]) await rm(path, { recursive: true, force: true });
  await w.state.change((s) => void delete s.nets[net]);
  await sweep(w);
}
async function install(w: Work, o: BridgeWork): Promise<BridgeJob> {
  const now = (await w.state.load()).nets[w.job.net];
  if (now) throw bad(tr('Мост уже стоит, версия {version}', { version: now.version }));
  // До скачивания: иначе человек ждал бы десятки мегабайт ради отказа.
  await appOf(w.h, w.b, w.job.net);
  const r = await choose(w, o, null);
  w.job.to = r.version;
  await w.save();
  await bring(w, r, o.file);
  await w.stage('place');
  try {
    await place(w, r.version);
    await point(w, r.version, null);
    await w.b.setup(w.job.net);
    await doorFor(w.h, w.b, w.job.net);
    await launch(w, (w.b.waits ?? WAITS).start, null);
  } catch (e) {
    await clear(w);
    throw e;
  }
  await w.b.keep(w.job.net, true);
  return w.finish('ok');
}
const baseOf = (data: string): string => resolve(data, 'bridge.db');
/** Ставит сохранённые данные на место нынешних. Нынешние сначала отодвигаются: в какой бы миг ни погас свет, ключи номеров целы хотя бы в одной папке. */
async function putBack({ data, before }: BridgeAt): Promise<void> {
  await rm(`${data}.old`, { recursive: true, force: true });
  if (await isHere(data)) await rename(data, `${data}.old`);
  await swap(before, data);
  await rm(`${data}.old`, { recursive: true, force: true });
}
/** Возвращает прежнюю программу. Данные сначала нынешние: старые могут рассориться с сервисом, поэтому они запасной вариант, для базы, которую прежняя версия уже не читает. */
async function undo(w: Work, reason: unknown): Promise<BridgeJob> {
  const { b, at, job } = w;
  const e = plain(reason);
  const why = wordsOf(e);
  w.h.log(e instanceof AppError ? e.message : String((e as Error)?.stack ?? e));
  try {
    await b.stop(job.net);
    // Прошлый возврат оборвался посреди замены данных: ключи номеров остались только в сохранённой папке.
    let old = (await isHere(at.before)) && !(await isHere(baseOf(at.data)));
    if (old) await putBack(at);
    // К чему можно вернуться, видно по самим папкам: запись об этом могла уже смениться.
    const older = (await readdir(at.programs)).filter((v) => VERSION.test(v) && compareVersions(v, job.from!) < 0).sort(compareVersions).at(-1);
    await point(w, job.from!, older ?? null);
    const wait = (b.waits ?? WAITS).start;
    await launch(w, wait, null, false).catch(async (x) => {
      if (!(x instanceof Fell) || !BASE_CODES.includes(x.exit) || !(await isHere(at.before))) throw x;
      old = true;
      await b.stop(job.net);
      await putBack(at);
      await launch(w, wait, null, false);
    });
    await b.keep(job.net, true);
    for (const path of [at.before, `${at.before}.new`, `${at.data}.old`]) await rm(path, { recursive: true, force: true });
    await sweep(w);
    return await w.finish('undone', old ? phrase(wordsFor(job.net).older, { why }) : phrase('{why}. Работает прежняя версия', { why }));
  } catch (x) {
    w.h.log(x instanceof AppError ? x.message : String((x as Error)?.stack ?? x));
    // Включённым он и остаётся: служба попробует ещё раз при следующем обходе.
    await b.keep(job.net, true).catch(() => {});
    return w.finish('failed', phrase('{why}. Прежняя версия тоже не запустилась: {then}', { why, then: wordsOf(x) }));
  }
}
async function update(w: Work, o: BridgeWork): Promise<BridgeJob> {
  const { b, at, job } = w;
  const now = await needToRun(w, true);
  const r = await choose(w, o, now.version);
  if (compareVersions(r.version, now.version) <= 0) throw bad(tr('Новее версии {version} ставить нечего', { version: now.version }));
  job.to = r.version;
  await needCrm(w);
  await bring(w, r, o.file);
  const online = (await needsOf(b, job.net))?.online ?? 0;
  await w.stage('save');
  try {
    await b.keep(job.net, false);
    await b.stop(job.net);
    await rm(`${at.before}.new`, { recursive: true, force: true });
    await rm(at.before, { recursive: true, force: true });
    await b.copy(at.data, `${at.before}.new`);
    await swap(`${at.before}.new`, at.before);
    await w.stage('place');
    await place(w, r.version);
    await point(w, r.version, now.version);
    await launch(w, (b.waits ?? WAITS).update, online);
  } catch (e) {
    return undo(w, e);
  }
  await b.keep(job.net, true);
  // Ключи номеров лишний раз не храним: вернуться позже можно с нынешними данными.
  await rm(at.before, { recursive: true, force: true });
  await sweep(w);
  return w.finish('ok');
}
async function back(w: Work): Promise<BridgeJob> {
  const { b, job } = w;
  const now = await needToRun(w, true);
  if (!now.previous || !(await isHere(resolve(w.at.programs, now.previous)))) throw bad(tr('Прежней версии моста на сервере нет'));
  // Списка может не быть: возврат нужен и серверу без интернета. Отказываем, только когда отзыв виден.
  const old = bridgeIn(await listFor(w).catch(() => null), job.net, now.previous);
  if (old?.mark === 'stop') throw bad(tr('Эту версию моста больше не ставят: с ней нашли неполадки'));
  job.to = now.previous;
  await needCrm(w);
  const online = (await needsOf(b, job.net))?.online ?? 0;
  try {
    await w.stage('place');
    await b.keep(job.net, false);
    await b.stop(job.net);
    await point(w, now.previous, null);
    await launch(w, (b.waits ?? WAITS).update, online);
  } catch (e) {
    return undo(w, e);
  }
  await b.keep(job.net, true);
  await sweep(w);
  return w.finish('ok');
}
const WORKS: Record<BridgeJob['do'], (w: Work, o: BridgeWork) => Promise<BridgeJob>> = {
  install, update, back,
  async start(w) {
    const now = await needToRun(w);
    // Включён он с этой минуты: не поднялся сразу, поднимется при следующем обходе.
    await w.state.change((s) => void (s.nets[w.job.net] = { ...now, on: true }));
    await w.b.keep(w.job.net, true);
    await launch(w, (w.b.waits ?? WAITS).start, null);
    return w.finish('ok');
  },
  async restart(w) {
    await needToRun(w);
    await needCrm(w);
    await w.b.stop(w.job.net);
    return WORKS.start(w, {});
  },
  async stop(w) {
    const now = await needHere(w);
    await w.state.change((s) => void (s.nets[w.job.net] = { ...now, on: false }));
    await w.b.keep(w.job.net, false);
    await w.b.stop(w.job.net);
    return w.finish('ok');
  },
  async remove(w) {
    await needHere(w);
    await w.stage('clear');
    await clear(w);
    return w.finish('ok');
  },
};
const FIRST_STAGE: Record<BridgeJob['do'], BridgeStage> = { install: 'check', update: 'check', back: 'place', start: 'start', restart: 'start', stop: 'stop', remove: 'stop' };
async function work(w: Work, o: BridgeWork): Promise<BridgeJob> {
  try {
    // Остановить и убрать можно и там, где мосты запретили уже после установки.
    if (w.b.off && !(SHUT.includes(w.b.off) && ['stop', 'remove'].includes(w.job.do))) throw bad(tr(OFF[w.b.off]));
    if (!READY_NETS.includes(w.job.net)) throw bad(tr('Такого моста эта версия CRM ещё не знает'));
    return await WORKS[w.job.do](w, o);
  } catch (x) {
    const e = plain(x);
    // Ожидаемый отказ это одна понятная строка, а место в программе нужно, только когда она сломалась.
    w.h.log(e instanceof AppError ? e.message : String((e as Error)?.stack ?? e));
    if (w.job.to) await rm(fresh(w, w.job.to), { recursive: true, force: true });
    // Отказ видит тот, кто нажал кнопку: одной причины ему мало, нужно знать, что делать дальше.
    return w.finish('failed', e instanceof NoStart ? phrase('{why}. Подождите минуту и попробуйте ещё раз. Не помогло: причина видна в журнале, его на сервере показывает команда {command}', { why: wordsOf(e), command: w.b.logs(w.job.net) }) : wordsOf(e));
  }
}
export async function serveBridge(h: Hands, b: BridgeHands, a: Omit<BridgeAsk, 'id' | 'kind'> & { id?: string } & BridgeWork): Promise<BridgeJob> {
  const now = (await new BridgeState(h, b).load()).nets[a.net]?.version ?? null;
  const w = new Work(h, b, { id: a.id ?? randomUUID(), net: a.net, do: a.do, from: now, to: a.version ?? null, startedAt: new Date().toISOString(), finishedAt: null, stage: FIRST_STAGE[a.do], result: null, error: null, by: a.by });
  await w.stage(w.job.stage);
  return work(w, a);
}

/** Прошлая служба не дожила до конца работы: выключили свет или её остановили. Установка и обновление отменяются, остальное доделывается. */
export async function mendBridges(h: Hands, b: BridgeHands): Promise<BridgeJob | null> {
  const { job } = await new BridgeState(h, b).load();
  if (!job) return null;
  const w = new Work(h, b, job);
  const off = bad('Работа прервалась посередине: сервер перезапустили, или службе не хватило памяти');
  if (job.do === 'install') {
    await clear(w);
    return w.finish('failed', wordsOf(off));
  }
  if (job.do !== 'update' && job.do !== 'back') return work(w, {});
  if (job.stage !== 'check' && !b.off) return undo(w, off);
  await sweep(w);
  return w.finish('failed', wordsOf(off));
}
/** Обход: сказать CRM, можно ли здесь ставить мосты, поднять те, что должны работать, остановить запрещённые. */
export async function tendBridges(h: Hands, b: BridgeHands): Promise<void> {
  const state = new BridgeState(h, b);
  await mendBridges(h, b);
  const was = (await get<BridgesFile>(resolve(h.paths.state, BRIDGES_FILE)))?.off ?? null;
  const s = await state.change(() => {});
  for (const net of Object.keys(s.nets) as BridgeNet[]) {
    if (!s.nets[net]!.on) continue;
    try {
      // Запрещённый не должен пытаться запуститься и после перезагрузки сервера.
      if (was !== b.off) await b.keep(net, !b.off);
      // Исправление присмотра и перечня закрытых чатов до работающего моста само не дойдёт. CRM лежит: подождём, мост держит непереданное.
      if (!b.off && (await b.outdated?.(net)) && (await crmHears(b.at(net).door.crm))) await b.stop(net);
      // Запуск не ждём: мост сам дождётся CRM, а не поднялся, это покажет пульс.
      await (b.off ? b.stop(net) : b.start(net));
    } catch (e) {
      h.log(e instanceof AppError ? e.message : String((e as Error).stack ?? e));
    }
  }
}
