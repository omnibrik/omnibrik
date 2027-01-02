// Мосты: отдельные программы, через которые CRM пишет с обычного аккаунта компании. Здесь то, что одинаково знают CRM, служба на сервере (deploy) и экран:
// подписанный список разрешённых версий, просьба к службе, её ответ и файлы, которыми обмениваются CRM, служба и мост. О переписке здесь нет ничего.
// Сам мост в CRM не входит: его скачивают у авторов. Поэтому рядом с ним всегда показаны название, версия, лицензия и исходники этой версии.
import { isObj } from '../config/doc.ts';
import type { Lang, Phrase } from '../i18n.ts';
import { live, mark, phrase } from '../i18n.ts';
import { ASK_ID, compareVersions, VERSION } from './system.ts';

// ——— Какие бывают ———

export type BridgeNet = 'wa' | 'tg' | 'ig' | 'x';
export interface BridgeKind {
  /** Канал переписки, который работает через этот мост: Channel.id. */
  channel: string;
  /** Мессенджер для людей. */
  name: string;
  /** То же после слов «из» и «для», если по-русски название меняется. */
  of?: string;
  /** Страница справки: риски, подключение и что делать, когда сервер не выходит на GitHub. */
  page: string;
  /** Имя файла программы. Оно же название для людей: это чужая программа, и зовётся она по-своему. */
  program: string;
  home: string;
  /** Сколько памяти программе обычно хватает, МБ. */
  usual: string;
  /** Перезапускать не чаще, чем раз в столько минут: каждый запуск это новые запросы к сервису, а частые он не прощает. Нет числа: когда угодно. */
  pause?: number;
}
export const BRIDGES: Record<BridgeNet, BridgeKind> = {
  wa: { channel: 'whatsapp_bridge', name: mark('WhatsApp'), page: mark('WhatsApp с обычного номера'), program: 'mautrix-whatsapp', home: 'https://github.com/mautrix/whatsapp', usual: '100' },
  tg: { channel: 'telegram_bridge', name: mark('Телеграм'), of: mark('Телеграма'), page: mark('Телеграм с обычного аккаунта'), program: 'mautrix-telegram', home: 'https://github.com/mautrix/telegram', usual: '100' },
  ig: { channel: 'instagram_bridge', name: mark('Instagram'), page: mark('Instagram с обычного аккаунта'), program: 'mautrix-instagram', home: 'https://github.com/mautrix/meta', usual: '80–120', pause: 60 },
  x: { channel: 'x_bridge', name: mark('X (Твиттер)'), page: mark('X с обычного аккаунта'), program: 'mautrix-twitter', home: 'https://github.com/mautrix/twitter', usual: '100' },
};
/**
 * Чаты, которых CRM не берёт никогда: статусы, объявления сервиса и его помощники. Перечень один на службу и CRM: служба вписывает его в настройку моста до первого запуска, CRM проверяет сама.
 * У Телеграма это чаты самого Телеграма (777000: туда приходят коды входа, 333000, 42777, 489001), коды других сервисов, BotFather, «Ответы», безымянный администратор, канал и защита от спама.
 * У Instagram заранее закрывать нечего: служебных чатов с кодами у него нет, а ИИ-помощника мост помечает сам.
 * 777000, 333000, 42777 и 489001 названы в UserObject.java из https://github.com/DrKLO/Telegram, остальные в UserManager.cpp из https://github.com/tdlib/td. Тем же перечнем пользуется и официальный способ: telegram/business.ts.
 */
export const BRIDGE_NEVER: Partial<Record<BridgeNet, readonly string[]>> = {
  wa: ['status@broadcast', '0@s.whatsapp.net', '16505361212@s.whatsapp.net', '13135550002@s.whatsapp.net', '867051314767696@bot'],
  tg: ['user:777000', 'user:489000', 'user:489001', 'user:333000', 'user:42777', 'user:93372553', 'user:1271266957', 'user:1087968824', 'user:136817688', 'user:5434988373'],
  ig: [],
};
export const BRIDGE_LICENSE = { name: 'AGPL-3.0', url: 'https://www.gnu.org/licenses/agpl-3.0.html' };
export const isBridgeNet = (x: unknown): x is BridgeNet => typeof x === 'string' && Object.hasOwn(BRIDGES, x);
export const netOf = (channel: string): BridgeNet | null => (Object.keys(BRIDGES) as BridgeNet[]).find((n) => BRIDGES[n].channel === channel) ?? null;

/** Процессор так, как его называют авторы мостов. */
export type BridgeArch = 'amd64' | 'arm64';
/** process.arch → процессор моста. null: для такого мостов нет. */
export const archOf = (cpu: string): BridgeArch | null => (cpu === 'x64' ? 'amd64' : cpu === 'arm64' ? 'arm64' : null);

// ——— Подписанный список ———

export interface BridgeFile {
  /** Страница авторов. У себя файл не держим и никому не пересылаем. */
  url: string;
  /** Байт. */
  size: number;
  sha256: string;
}
export interface BridgeRelease {
  /** 0.2612.0, без буквы v, с которой начинается метка у авторов. Сравнивает их compareVersions. */
  version: string;
  /** ГГГГ-ММ-ДД, когда выпустили авторы. */
  date: string;
  /** ok: проверена, можно ставить. stop: больше не ставить. Ту, что уже стоит, никто сам не выключает: человек видит предупреждение и решает. */
  mark: 'ok' | 'stop';
  /** Без этой версии связь пропадёт или уже пропала. Предупреждение видят все администраторы. */
  urgent: boolean;
  /** Почему срочно или почему остановлена, на каждом языке системы. */
  why: Partial<Record<Lang, string>>;
  /** Наименьшая версия CRM, с которой проверяли. */
  crm: string;
  /** Исходники именно этой версии: показать их рядом с программой просит её лицензия. */
  source: string;
  files: Partial<Record<BridgeArch, BridgeFile>>;
}
export interface BridgeList {
  /** Номер списка, только растёт. И CRM, и служба помнят наибольший: старый список с отозванной версией они уже не примут. */
  no: number;
  /** ГГГГ-ММ-ДД, когда подписали. */
  at: string;
  /** Новые версии сверху. */
  nets: Partial<Record<BridgeNet, BridgeRelease[]>>;
}
/** Имя файла в выпуске и на диске. Внутри { signed: «сам список текстом», sign: подпись base64 }, как у versions.json. */
export const BRIDGES_FILE = 'bridges.json';
/** Метка выпуска в хранилище CRM. Последним он не помечен: под словом latest лежит список версий самой CRM. */
export const BRIDGES_TAG = 'bridges';
/** Слово перед подписью. Ключ у проекта один, а слова разные: подпись списка мостов не подойдёт к выпуску CRM, и наоборот. */
const WORD = 'crm-bridges\n';
/** Что именно подписывают: этим же пользуется тот, кто подписывает (server/scripts/release/bridges.ts). */
export const bridgesToSign = (signed: string) => new TextEncoder().encode(WORD + signed);

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
/** Ключ или подпись испорчены: это тоже «не подходит», а не поломка. */
const fits = async (key: string, sign: string, signed: string): Promise<boolean> => {
  try {
    return await crypto.subtle.verify('Ed25519', await crypto.subtle.importKey('raw', bytesOf(key), 'Ed25519', false, ['verify']), bytesOf(sign), bridgesToSign(signed));
  } catch {
    return false;
  }
};
const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
/** Проверяет подпись и разбирает список. keys: RELEASE_KEYS. CRM и служба проверяют его каждая сама: служба словам CRM не верит. */
export async function readBridgeList(text: string, keys: readonly string[]): Promise<{ list: BridgeList; wrong: null } | { list: null; wrong: Phrase }> {
  const no = (why: string) => ({ list: null, wrong: phrase(why) });
  const raw = parsed(text);
  if (!isObj(raw) || typeof raw.signed !== 'string' || typeof raw.sign !== 'string') return no(mark('По этому адресу нет списка мостов'));
  for (const key of keys) {
    if (!(await fits(key, raw.sign, raw.signed))) continue;
    const list = listOf(parsed(raw.signed));
    return list ? { list, wrong: null } : no(mark('Список мостов записан по-новому. Сначала обновите CRM'));
  }
  return no(mark('Подпись списка мостов не сходится: его выпустил кто-то другой или изменили. Брать его нельзя'));
}

const line = (x: unknown, max = 200): x is string => typeof x === 'string' && x.length > 0 && x.length <= max && !/[\u0000-\u001f]/.test(x);
const link = (x: unknown): x is string => line(x, 1000) && /^https:\/\/\S+$/.test(x);
const day = (x: unknown): x is string => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);
const version = (x: unknown): x is string => typeof x === 'string' && VERSION.test(x);
const count = (x: unknown, max: number): x is number => Number.isSafeInteger(x) && (x as number) > 0 && (x as number) <= max;
/** Больше ни один мост не весит: с такой длиной дело не в мосте. */
export const MAX_BRIDGE = 300 * 1024 * 1024;

function releaseOf(x: unknown): BridgeRelease | null {
  if (!isObj(x) || !version(x.version) || !day(x.date) || !version(x.crm) || !link(x.source) || !isObj(x.files) || !isObj(x.why)) return null;
  const files: BridgeRelease['files'] = {};
  for (const arch of ['amd64', 'arm64'] as const) {
    const f = x.files[arch];
    if (f === undefined) continue;
    if (!isObj(f) || !link(f.url) || !count(f.size, MAX_BRIDGE) || typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) return null;
    files[arch] = { url: f.url, size: f.size, sha256: f.sha256 };
  }
  const why = Object.fromEntries((['ru', 'en'] as const).flatMap((l) => (line((x.why as Record<string, unknown>)[l], 1000) ? [[l, (x.why as Record<string, unknown>)[l]]] : [])));
  // Отметка, которой эта CRM не знает, не повод ставить.
  return { version: x.version, date: x.date, mark: x.mark === 'ok' ? 'ok' : 'stop', urgent: x.urgent === true, why, crm: x.crm, source: x.source, files };
}
/** null: список не читается. Сеть, которой эта CRM ещё не знает, пропускается. */
function listOf(x: unknown): BridgeList | null {
  if (!isObj(x) || !count(x.no, 1e9) || !day(x.at) || !isObj(x.nets)) return null;
  const nets: BridgeList['nets'] = {};
  for (const [net, all] of Object.entries(x.nets)) {
    if (!isBridgeNet(net)) continue;
    if (!Array.isArray(all)) return null;
    const list = all.map(releaseOf);
    if (list.some((r) => !r)) return null;
    nets[net] = (list as BridgeRelease[]).sort((a, b) => compareVersions(b.version, a.version));
  }
  return { no: x.no, at: x.at, nets };
}

// ——— Какую версию ставить ———

export const bridgeIn = (list: BridgeList | null, net: BridgeNet, v: string): BridgeRelease | null => list?.nets[net]?.find((r) => r.version === v) ?? null;
export interface Here {
  /** Версия CRM. */
  crm: string;
  arch: BridgeArch | null;
}
/** Почему поставить эту версию здесь нельзя. null: можно. Спрашивает и CRM до просьбы, и служба до работы. */
export function bridgeRefusal(r: BridgeRelease | null, here: Here): Phrase | null {
  if (!r) return phrase('Этой версии моста нет в списке проверенных');
  if (r.mark === 'stop') return phrase('Эту версию моста больше не ставят: с ней нашли неполадки');
  if (compareVersions(here.crm, r.crm) < 0) return phrase('Для этой версии моста нужна CRM {version} или новее. Сначала обновите CRM', { version: r.crm });
  return here.arch && r.files[here.arch] ? null : phrase('Для процессора этого сервера моста нет');
}
/** Самая новая версия, которую здесь можно поставить. now: что уже стоит, старее и то же самое не предлагаем. */
export const bridgeFor = (list: BridgeList | null, net: BridgeNet, here: Here, now: string | null = null): BridgeRelease | null =>
  list?.nets[net]?.find((r) => !bridgeRefusal(r, here) && (!now || compareVersions(r.version, now) > 0)) ?? null;

// ——— Просьба к службе ———

/** install: поставить и запустить. back: вернуть прежнюю версию. remove: остановить и стереть программу вместе с ключами номеров. */
export type BridgeDo = 'install' | 'start' | 'stop' | 'restart' | 'update' | 'back' | 'remove';
const DOES: readonly string[] = ['install', 'start', 'stop', 'restart', 'update', 'back', 'remove'] satisfies BridgeDo[];
/** Файл в папке ask, рядом с остальными просьбами. Ни адресов, ни команд в нём быть не может. */
export interface BridgeAsk {
  id: string;
  kind: 'bridge';
  net: BridgeNet;
  do: BridgeDo;
  /** Только у install и update, и там обязательна. */
  version?: string;
  by: string | null;
}
/** Просьбу пишет CRM, а её могли взломать: лишнее поле, чужое слово или не то место версии, и просьбы нет. */
export function readBridgeAsk(x: unknown): BridgeAsk | null {
  if (!isObj(x) || x.kind !== 'bridge' || typeof x.id !== 'string' || !ASK_ID.test(x.id) || !isBridgeNet(x.net) || typeof x.do !== 'string' || !DOES.includes(x.do) || !(x.by === null || line(x.by))) return null;
  if (Object.keys(x).some((k) => !['id', 'kind', 'net', 'do', 'version', 'by'].includes(k))) return null;
  const needs = x.do === 'install' || x.do === 'update';
  if (needs ? !version(x.version) : x.version !== undefined) return null;
  return { id: x.id, kind: 'bridge', net: x.net, do: x.do as BridgeDo, ...(needs ? { version: x.version as string } : {}), by: x.by };
}

// ——— Ответ службы ———

export const BRIDGE_STAGES = live({
  check: 'Проверить, что файл настоящий',
  save: 'Сохранить прежнюю программу и её данные',
  place: 'Поставить программу',
  start: 'Запустить',
  wait: 'Дождаться связи',
  stop: 'Остановить',
  clear: 'Стереть программу и её данные',
});
export type BridgeStage = 'check' | 'save' | 'place' | 'start' | 'wait' | 'stop' | 'clear';
export const BRIDGE_JOB_STAGES: Record<BridgeDo, BridgeStage[]> = {
  install: ['check', 'place', 'start', 'wait'],
  update: ['check', 'save', 'place', 'start', 'wait'],
  back: ['place', 'start', 'wait'],
  start: ['start', 'wait'],
  restart: ['start', 'wait'],
  stop: ['stop'],
  remove: ['stop', 'clear'],
};
export interface BridgeJob {
  id: string;
  net: BridgeNet;
  do: BridgeDo;
  from: string | null;
  to: string | null;
  startedAt: string;
  finishedAt: string | null;
  stage: BridgeStage;
  /** undone: новая версия не заработала, вернулась прежняя. */
  result: 'ok' | 'failed' | 'undone' | null;
  error: Phrase | null;
  by: string | null;
}
/** Почему службы мостов здесь нет. plain: CRM запустили без службы, так бывает и на Windows. folder: служба есть, но CRM работает из папки. image: старый образ Docker. arch: не тот процессор. password: в Docker базу открывает пароль, который знают все. checking: служба в Docker после обновления ещё не просыпалась, и про образ пока неизвестно. */
export type BridgesOff = 'plain' | 'folder' | 'image' | 'arch' | 'copy' | 'closed' | 'password' | 'checking';
export const BRIDGES_OFF: Record<BridgesOff, string> = live({
  plain: 'Здесь это подключение не поставить: CRM запущена без службы на сервере. Нужен сервер с Ubuntu, на который CRM поставили командой установки, или Docker.',
  folder: 'Здесь это подключение не поставить: CRM запущена из папки, и отделить от неё чужую программу нечем. Нужен сервер с Ubuntu, на который CRM поставили командой установки, или Docker.',
  image: 'Этот образ Docker собран раньше, чем появилось такое подключение. Соберите его заново на сервере, в папке с compose.yml: git pull, потом docker compose build --pull, потом docker compose up -d. Данные останутся на месте.',
  arch: 'Для процессора этого сервера такой программы нет.',
  password: 'Сначала смените пароль базы: сейчас он обычный, его знают все, а программа моста работает рядом с базой. Как это сделать, написано в справке, страница «Docker на сервере», раздел «Сменить пароль базы».',
  checking: 'Служба на сервере ещё проверяет, можно ли здесь поставить программу. Ответ появится на этой странице сам, обычно в течение 15 минут.',
  copy: 'В пробной копии номера не подключают: наружу она ничего не отправляет.',
  closed: 'На этом сервере разрешены только официальные подключения. Так решил тот, кто его настраивал.',
});

/** Файл bridges.json в папке состояния службы (CRM_SYSTEM): пишет его только она. Чего там нет, того служба не ставила. */
export interface BridgesFile {
  /** null: ставить можно. */
  off: Extract<BridgesOff, 'folder' | 'image' | 'arch' | 'closed' | 'password'> | null;
  arch: BridgeArch | null;
  /** Наибольший номер списка, который служба видела. */
  listNo: number;
  nets: Partial<Record<BridgeNet, {
    version: string;
    since: string;
    /** К чему можно вернуться. */
    previous: string | null;
    /** Человек его включил. Выключенный не поднимается и после перезагрузки сервера. */
    on: boolean;
  }>>;
  /** Идёт сейчас. */
  job: BridgeJob | null;
  /** Последняя законченная работа каждой сети. */
  last: Partial<Record<BridgeNet, BridgeJob>>;
}
/** Вход к работающему мосту: файл bridge-<сеть>.json там же. Читать его может только CRM. Путей CRM сама не вычисляет: на каждом способе установки они свои. */
export interface BridgeDoor {
  net: BridgeNet;
  /** Сокет моста: сюда обращается CRM. */
  bridge: string;
  /** Сокет CRM: его она открывает сама, сюда обращается мост. */
  crm: string;
  /** Файл BridgePulse. */
  pulse: string;
  /** Файл BridgeNeeds: его пишет CRM. */
  needs: string;
  /** Этим мост представляется CRM. */
  asToken: string;
  /** Этим CRM представляется мосту. */
  hsToken: string;
  /** Ключ к входу и выходу номеров. */
  shared: string;
  /** Случайное слово, с которого начинается команда мосту: в обычном сообщении его не бывает. */
  prefix: string;
}
/** Что заметил присмотр за мостом. logout: выйти из сервиса не получилось, хотя мост ответил «готово». limited: сервис просит обращаться реже. silent: CRM не отвечала дольше BRIDGE_PATIENCE, и мост остановили до её возвращения. */
export type BridgeSign = 'logout' | 'limited' | 'silent';
/** Жив ли мост прямо сейчас. Файл раз в 15 секунд переписывает присмотр (deploy/bridge-run.ts). Остановился мост: файла нет. */
export interface BridgePulse {
  at: string;
  startedAt: string;
  version: string;
  /** Память моста, МБ. 0: ещё не известна, он только что запустился. */
  memory: number;
  /** Когда это было в последний раз. */
  signs: Partial<Record<BridgeSign, string>>;
  /**
   * Только у Instagram: когда сервис сказал, что в «Запросах» что-то появилось. Последние BRIDGE_REQUESTS отметок, старые первыми. Чьё это сообщение, отметка не знает, и само оно могло не прийти:
   * сверяет их CRM. Поля нет: мост этой сети отметок не даёт.
   */
  requests?: string[];
}
/** Сколько последних отметок о запросах держит пульс. */
export const BRIDGE_REQUESTS = 20;
/** Сколько памяти, МБ, мосту позволено занять: предел стоит в службе crm-bridge@. Обычно он занимает намного меньше. */
export const BRIDGE_MEMORY = 400;
/** Сколько минут мост ждёт ответа CRM. Своих повторов ему хватает примерно на 17, дальше он теряет то, что уже принял. */
export const BRIDGE_PATIENCE = 15;
/** Файл не обновлялся дольше: присмотра уже нет, даже если файл остался. */
export const beats = (p: BridgePulse | null, now = Date.now()): p is BridgePulse => !!p && now - Date.parse(p.at) < 60_000;

/** Что CRM просит вписать мосту в настройку и по чему служба судит, удалось ли обновление. Имён и телефонов здесь нет, только номера чатов. */
export interface BridgeNeeds {
  at: string;
  /** Чаты, которые не берём. receiver: номер компании. null: у всех номеров. */
  deny: { chat: string; receiver: string | null }[];
  /** Сколько номеров вошло и сколько сейчас на связи. */
  numbers: number;
  online: number;
}
const CHAT = /^[\w.:@+-]{1,120}$/;
/** Файл пишет CRM, поэтому служба читает его как чужой. Непонятная строка пропускается, остальные запреты действуют. */
export function readBridgeNeeds(x: unknown): BridgeNeeds | null {
  if (!isObj(x) || !Array.isArray(x.deny)) return null;
  const whole = (n: unknown) => (Number.isSafeInteger(n) && (n as number) >= 0 ? (n as number) : 0);
  const deny = x.deny.slice(0, 50_000).flatMap((d) => (isObj(d) && typeof d.chat === 'string' && CHAT.test(d.chat) && (d.receiver === null || (typeof d.receiver === 'string' && CHAT.test(d.receiver))) ? [{ chat: d.chat, receiver: d.receiver }] : []));
  return { at: typeof x.at === 'string' ? x.at.slice(0, 40) : '', deny, numbers: whole(x.numbers), online: whole(x.online) };
}

// ——— Ключи приложения ———

/** Файл app-<сеть>.json в папке bridges: ключи, которые компания получила у самого сервиса. Без них мост этой сети не запускается. Пишет его CRM, читает служба. */
export interface BridgeApp {
  net: BridgeNet;
  id: number;
  /** Наружу не показывается никогда: ни на экран, ни в журнал. */
  hash: string;
}
/** Каким сетям нужны свои ключи и что сказать, пока их нет. Говорит это и CRM до просьбы, и служба до работы. */
const APPS: Partial<Record<BridgeNet, string>> = {
  tg: mark('Сначала впишите ключи Телеграма на странице «Каналы». Их получают один раз на my.telegram.org, без них программа моста не запустится'),
};
export const needsApp = (net: BridgeNet): boolean => !!APPS[net];
export const appLacks = (net: BridgeNet): Phrase => phrase(APPS[net] ?? '');
export const appFile = (net: BridgeNet): string => `app-${net}.json`;
/** Файл пишет CRM, поэтому служба читает его как чужой: лишнее поле или не тот вид, и ключей нет. */
export function readBridgeApp(x: unknown): BridgeApp | null {
  if (!isObj(x) || Object.keys(x).some((k) => !['net', 'id', 'hash'].includes(k)) || !isBridgeNet(x.net) || !needsApp(x.net)) return null;
  return count(x.id, 2 ** 31 - 1) && typeof x.hash === 'string' && /^[0-9a-f]{32}$/.test(x.hash) ? { net: x.net, id: x.id, hash: x.hash } : null;
}

// ——— Экран ———

/** Мост на странице «Каналы»: что стоит, работает ли, чем занята служба. Тексты уже на языке читающего. */
export interface BridgeView {
  net: BridgeNet;
  channel: string;
  /** Название, лицензия и исходники чужой программы. Версия та, что стоит, а если ничего не стоит, та, что поставится. */
  program: { name: string; version: string | null; license: string; licenseUrl: string; home: string; source: string | null };
  /** none: не поставлен. busy: служба им занята. on: работает. off: выключен человеком. down: должен работать, а не работает. */
  state: 'none' | 'busy' | 'on' | 'off' | 'down';
  version: string | null;
  previous: string | null;
  /** null: неизвестно. */
  memory: number | null;
  /** Рядом уже стоит другой мост, а этот ещё нет: сколько памяти свободно на сервере, сколько ему обычно хватает и сколько он может занять, МБ. Не запрет, а совет посмотреть до установки. */
  room?: { free: number; usual: string; most: number };
  /** Запускали недавно, и перезапустить снова можно только с этого времени: BridgeKind.pause. */
  rest?: string;
  /** Чем занята служба. loading: CRM ещё скачивает файл у авторов. waits: служба доделывает другое, например резервную копию. */
  job: { do: BridgeDo; stage: BridgeStage | 'loading' | 'waits'; text: string; startedAt: string } | null;
  /** Последняя неудача словами: что случилось и что делать. */
  error: string | null;
  /** Если это не вышло обновить или вернуть: до какой версии и когда. */
  failed: { do: 'update' | 'back'; version: string; at: string } | null;
  /** Что можно поставить. */
  next: { version: string; date: string; bytes: number; urgent: boolean; why: string | null } | null;
  /** Стоящую версию отозвали: почему. */
  stopped: string | null;
  /** Сколько номеров работает через него: без них его можно убрать. */
  numbers: number;
  /** Ключи приложения: номер, кто и когда их вписал. null: нужны, но ещё не вписаны. Нет поля: этой сети они не нужны. */
  app?: { id: number; /** Имя сотрудника. */ by: string | null; at: string } | null;
}
/** PUT /api/bridges/:net/app. Ответ: BridgesPage. */
export interface SetBridgeApp {
  id: number;
  hash: string;
}
/** GET /api/bridges */
export interface BridgesPage {
  /** Почему здесь мост не поставить. null: можно. */
  off: { id: BridgesOff; text: string } | null;
  list: { no: number | null; checkedAt: string | null; error: string | null };
  bridges: BridgeView[];
}
