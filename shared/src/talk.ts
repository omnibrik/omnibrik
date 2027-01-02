// Обсуждение внутри, переписка с клиентами и обучение: ответы сервера и логика, общая для сервера и интерфейса.
import type { Reaction } from './company.ts';
import type { FieldDef, RowData } from './fields.ts';
import { mark, tr } from './i18n.ts';
import type { MailMark } from './mail.ts';
import type { Guide } from './process.ts';

// ——— Безопасные ссылки и видео ———

/** Адрес, на который можно вести человека. javascript:, data: и прочие схемы превращаются в null. */
export function safeLink(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** Адрес проигрывателя для ссылки на YouTube или Vimeo. null: с такого адреса видео не встраиваем. */
export function videoEmbed(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.replace(/^(www|m)\./, '');
  const [first, second] = url.pathname.split('/').filter(Boolean);
  if (['youtube.com', 'youtube-nocookie.com', 'youtu.be'].includes(host)) {
    const id = host === 'youtu.be' ? first : first === 'watch' ? url.searchParams.get('v') : ['embed', 'shorts', 'live'].includes(first ?? '') ? second : null;
    return id && /^[\w-]{6,20}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null;
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const id = first === 'video' ? second : first;
    return id && /^\d{5,12}$/.test(id) ? `https://player.vimeo.com/video/${id}` : null;
  }
  return null;
}

// ——— Обучение ———

export const emptyGuide = (): Guide => ({ show: true, blocks: [], checks: [], must: false, rev: 1 });
export const guideEmpty = (g: Guide | undefined): boolean => !g || (!g.checks.some((c) => c.trim()) && !g.blocks.some((b) => (b.kind === 'text' ? b.text.trim() : b.kind === 'video' ? b.url.trim() : b.kind === 'article' ? b.articleId : b.file)));
/** Инструкция, которую увидит сотрудник. */
export const shownGuide = (g: Guide | undefined): Guide | null => (g?.show && !guideEmpty(g) ? g : null);

/** Замечания к инструкции: их показывает конструктор и проверяет публикация. */
export function guideProblems(g: Guide | undefined): string[] {
  if (!g?.show) return [];
  const out: string[] = [];
  if (g.must && guideEmpty(g)) out.push(tr('Инструкцию нужно прочитать, но она пустая'));
  for (const b of g.blocks) {
    if (b.kind === 'video' && b.url.trim() && !videoEmbed(b.url)) out.push(tr('Видео по ссылке встраивается только с YouTube и Vimeo. Другое видео загрузите файлом'));
    if (b.kind === 'article' && !b.articleId) out.push(tr('К инструкции приложена статья, но сама статья не выбрана'));
    if ((b.kind === 'image' || b.kind === 'videoFile') && !b.file) out.push(tr('В инструкции есть место для файла, но сам файл не загружен'));
  }
  return [...new Set(out)];
}

/** GET /api/processes/:id/learning: что видит автор процесса. */
export interface LearningStats {
  steps: {
    /** '': общая инструкция процесса. */
    stepId: string;
    name: string;
    /** Редакция в работающей версии; null: инструкции в ней нет. */
    rev: number | null;
    must: boolean;
    read: { userId: string; at: string; /** Прочитал прошлую редакцию. */ old: boolean }[];
    /** Получали задачи этого шага, но инструкцию не прочитали. */
    waiting: string[];
    /** Сколько раз за 90 дней нажали «Не получается». */
    stuck: number;
  }[];
}
/** GET /api/learning/me */
export interface MyLearning {
  /** Показывать ли обучение сейчас. */
  on: boolean;
  /** Выбор сотрудника; null: как задано для его ролей. */
  own: boolean | null;
}

// ——— Обсуждение внутри ———

export type MentionKind = 'user' | 'role' | 'team';
export interface Mention {
  kind: MentionKind;
  id: string;
  name: string;
}
export interface TalkFile {
  id: string;
  name: string;
  mime: string;
  size: number;
}
export interface TalkMessage {
  id: string;
  userId: string;
  /** У удалённого пустой. */
  text: string;
  files: TalkFile[];
  mentions: Mention[];
  replyTo: { id: string; userId: string; text: string } | null;
  reactions: Reaction[];
  at: string;
  editedAt: string | null;
  deleted: boolean;
  /** Что мне можно: менять только своё и пока не вышел срок, удалять ещё и чужое, если так решила компания. */
  mayEdit: boolean;
  mayRemove: boolean;
}
/** GET /api/talk/{requests,rows,chats,news}/:id */
export interface Talk {
  messages: TalkMessage[];
  /** Есть ещё более старые: ?before=<id первого>. */
  more: boolean;
  /** Открыто место вокруг одного сообщения (?around=<id>), и новее есть ещё. */
  later: boolean;
  unread: number;
  /** У чата наоборот: false значит «без звука». */
  follows: boolean;
  /** Почему сюда нельзя писать. null: можно. */
  closed: string | null;
}
/** GET /api/talk/…/:id/people: кого можно упомянуть. Только те, кто и так видит этот объект. */
export type MentionOptions = Mention[];

const LETTER = /[\p{L}\p{N}_]/u;
/** Находит в тексте @Имя. Длинные имена важнее коротких: «@Анна Петрова» это не «@Анна». */
export function findMentions<T extends { name: string }>(text: string, list: T[]): { at: number; length: number; items: T[] }[] {
  const names = new Map<string, T[]>();
  for (const x of list) {
    const name = x.name.trim().toLowerCase();
    if (name) names.set(name, [...(names.get(name) ?? []), x]);
  }
  const order = [...names.keys()].sort((a, b) => b.length - a.length);
  const low = text.toLowerCase();
  const out: { at: number; length: number; items: T[] }[] = [];
  for (let i = low.indexOf('@'); i >= 0; i = low.indexOf('@', i + 1)) {
    // Почта ivan@company.com упоминанием не считается.
    if (i > 0 && LETTER.test(text[i - 1])) continue;
    const name = order.find((n) => low.startsWith(n, i + 1) && !LETTER.test(text[i + 1 + n.length] ?? ' '));
    if (name) out.push({ at: i, length: name.length + 1, items: names.get(name)! });
  }
  return out;
}

// ——— Переписка с клиентом ———

export type ClientStatus = 'received' | 'queued' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed';
export const CLIENT_STATUS: Record<ClientStatus, string> = {
  received: mark('Получено'), queued: mark('Отправляется'), sending: mark('Отправляется'), sent: mark('Отправлено'),
  delivered: mark('Доставлено'), read: mark('Прочитано'), failed: mark('Не отправлено'),
};
/** Каким способом канал называет человека. По телефону и почте клиент находится в базе. */
export type AddressKind = 'phone' | 'email' | 'nick' | 'id';
/** Что можно сделать с сообщением после отправки: исправить, удалить у клиента, поставить отклик. read и typing относятся ко всему диалогу. */
export type ActKind = 'edit' | 'remove' | 'react' | 'read' | 'typing';
/** Отклики, если сервис не ограничил их своим списком. */
export const USUAL_REACTIONS = ['👍', '❤', '🔥', '👏', '🙏', '😢'];
/** Голосовое, если канал не назвал своего вида: играет в любом браузере и почтовой программе. */
export const USUAL_VOICE = ['audio/mp4', 'audio/wav'];
export interface ChannelView {
  id: string;
  name: string;
  /** Сколько стоит написать, одной фразой. Нет: сервис денег не берёт. */
  price?: string;
  icon: string;
  /** Пометка рядом с названием, например «неофициально». */
  note?: string;
  /** В канал можно писать. */
  sends: boolean;
  /** Можно написать первым, пока клиент ещё не писал. */
  first: boolean;
  address: AddressKind;
  limits: { text: number; files: number; fileSize: number };
  /** Только личные сообщения: рассылок здесь нет. */
  oneByOne: boolean;
  /** Что канал умеет после отправки. Число: сколько минут это возможно, 0: без срока. */
  acts: Partial<Record<ActKind, number>>;
  reactions: string[];
  /** Сколько часов после слов клиента можно отвечать обычным текстом. null: всегда. */
  replyHours: number | null;
  /** Какой звук канал примет как голосовое, лучшее первым. Пусто: звук сюда не отправить. */
  voice: string[];
  /** Что из voice клиент получит не голосовым, а обычным файлом: сказать об этом нужно до записи. */
  voiceAsFile?: string[];
  /** Подписей к файлам у этого сервиса нет: файлы и текст клиент получит отдельными сообщениями. */
  apart?: true;
  /** Сообщений оттуда не будет: подключений у канала нет, ни в одно ещё не вошли, или его закрыл владелец сервера. Только в GET /api/inbox/channels. */
  off?: true;
  /** Подключить его здесь нельзя: так решила компания или владелец сервера. Выбирать его не предлагаем. Тоже только там. */
  hidden?: true;
}
/** Сообщение, которое сервис одобрил заранее: им пишут первыми и после окна ответа. */
export interface MessageTemplate {
  id: string;
  name: string;
  lang: string;
  /** Текст с местами {{1}}, {{2}}. */
  text: string;
  /** Как назвать каждое место: столько же, сколько мест. */
  fields: string[];
  /** Пример значения для каждого места, если сервис его знает. */
  examples?: string[];
  /** Кнопки под сообщением. В text они стоят последним куском. */
  buttons?: { text: string; to?: string }[];
}
/** GET /api/inbox/templates/ready: шаблоны всех подключений, открытых сотруднику. Один шаблон у нескольких номеров назван один раз. */
export interface ReadyTemplate extends MessageTemplate {
  channel: string;
  channelName: string;
}
/** Сколько в тексте знаков. Предел канала (limits.text) сервер и экран считают одинаково: смайлик это два знака. */
export const textSize = (text: string): number => text.length;
/** Где в тексте пауза, лучшая первой: между абзацами, строками, предложениями, словами. */
const PAUSES = [/\n\s*\n/g, /\n/g, /(?<=[.!?…])\s/g, /\s/g];
/** Длинный текст частями не длиннее max, по порядку. Режем на паузе. Слово длиннее max делится как есть, но не посреди смайлика. */
export function splitText(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (textSize(rest) > max) {
    const head = rest.slice(0, max + 1);
    const ends = PAUSES.map((x) => [...head.matchAll(x)].at(-1)?.index ?? 0);
    // Обрывок в начале хуже разрыва между словами: лучшую паузу ищем во второй половине.
    const at = ends.find((n) => n >= max / 2) ?? ends.at(-1)!;
    const end = at || max - (/[\uD800-\uDBFF]/.test(rest[max - 1]) ? 1 : 0);
    out.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  return rest ? [...out, rest] : out;
}
/** Начало текста не длиннее max: целыми словами и с многоточием, чтобы обрыв не выглядел потерей. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  // Знак из двух частей, например смайлик, пополам не режем.
  const part = text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
  const at = part.search(/\s+\S*$/);
  return `${(at > max / 2 ? part.slice(0, at) : part).replace(/[\s.,;:!?…-]+$/, '')}…`;
}
/** Что прислали без единого слова: в списке, уведомлении и цитате «Фото» говорит больше, чем «Файл». */
export function fileWords(files: { name: string; mime?: string }[]): string {
  const kinds = new Set(files.map((f) => f.mime?.split('/')[0]));
  const only = kinds.size === 1 ? [...kinds][0] : '';
  if (!files.length) return '';
  if (files.length > 1) return only === 'image' ? tr('Фото: {n}', { n: files.length }) : tr('Файлы: {n}', { n: files.length });
  // Голосовые у мессенджеров и у нашей записи всегда в ogg или webm, музыка в них почти не встречается.
  return only === 'image' ? tr('Фото') : only === 'video' ? tr('Видео') : only === 'audio' ? (/ogg|opus|webm/.test(files[0].mime!) ? tr('Голосовое') : tr('Аудио')) : files[0].name || tr('Файл');
}
const placeAt = (text: string, n: number): RegExpExecArray | null => new RegExp(`\\{\\{\\s*${n}\\s*\\}\\}`).exec(text);
/** Слова вокруг места шаблона: «Ваш заказ … готов». По ним понятно, что сюда вписать. Пусто: вокруг ничего нет. */
export function placeLabel(text: string, n: number): string {
  const at = placeAt(text, n);
  if (!at) return '';
  // Только своё предложение, и не дальше соседнего места.
  const before = text.slice(0, at.index).split(/[.!?…\n]|\}\}/).at(-1)!.replace(/^[\s,;:)»-]+/, '').split(/\s+/).slice(-4).join(' ');
  const after = text.slice(at.index + at[0].length).split(/[.!?…\n]|\{\{/)[0].split(/\s+/).slice(0, 4).join(' ').replace(/[\s,;:(«-]+$/, '');
  return /[\p{L}\p{N}]/u.test(before + after) ? `${before}${before && !/[\s«"(#№-]$/.test(before) ? ' ' : ''}…${after}`.trim() : '';
}
/** Сюда просится имя: место стоит сразу после приветствия. */
// без перевода: по этим словам узнают приветствие в чужом шаблоне
export const isNamePlace = (text: string, n: number): boolean => { const at = placeAt(text, n); return !!at && /(здравствуйте|добрый день|добрый вечер|доброе утро|приветствуем|привет|уважаем\p{L}*|hello|hi|hey|dear|good (?:morning|afternoon|evening))[\s,]*$/iu.test(text.slice(0, at.index)); };
/** Места шаблона, в которые вписали значения. */
export const templateText = (text: string, values: string[]): string => text.replace(/\{\{\s*(\d{1,2})\s*\}\}/g, (all, n: string) => values[Number(n) - 1] ?? all);

// ——— Подключения каналов: номера и аккаунты компании ———

/** Что вписывает человек, когда подключает номер. Секрет назад не показывается никогда. */
export interface ConnectField {
  id: string;
  name: string;
  hint?: string;
  secret?: boolean;
  required?: boolean;
  /** Адрес сервера, на который уходят ключи. Сменился: ключи нужно вписать заново. */
  server?: boolean;
  /** Как выглядит верное значение: регулярное выражение на всю строку. */
  pattern?: string;
  /** Что сказать, если вписали другое: «Здесь только цифры». */
  wrong?: string;
  /** Выбирают из списка, а не вписывают. Список отдаёт сам канал: Channel.connect.options. */
  options?: { value: string; label: string }[];
  /** Чего нет в списке, заводят прямо здесь. bot: бота Телеграма. */
  make?: 'bot';
}
/** Шаг инструкции: что сделать у сервиса и что вписать здесь. Её видит человек в окне подключения, а ИИ-агент в messengers.list. */
export interface GuideStep {
  /** По нему причина сбоя находит свой шаг, если дело не в поле: ChannelError({ at }). */
  id?: string;
  title: string;
  /** Абзацы. */
  text: string[];
  /** Куда перейти. */
  link?: { name: string; url: string };
  /** Что скопировать отсюда и вставить в кабинете сервиса. */
  copy?: { name: string; value: string }[];
  /** Какие поля заполняют на этом шаге: id из fields. */
  fields?: string[];
}
/** Что известно о подключении: сам номер, срок ключа, когда пришло последнее сообщение. */
export interface AccountFact {
  name: string;
  text: string;
  tone?: 'warn' | 'bad';
}
/** Аккаунт просится сам: его владелец начал подключение у сервиса. Пока администратор не подтвердил, что он свой, сообщения не берутся. */
export interface AccountAsk {
  id: string;
  channel: string;
  name: string;
  text: string;
}
/** Кому открыто подключение и как через него пишут. */
export interface AccountRules {
  roleIds: string[];
  teamIds: string[];
  /** Сотрудники могут писать первыми. */
  first: boolean;
  /** Скольким новым людям за сутки. */
  firstDaily: number;
  /** Могут отвечать процессы, ИИ-агенты и программы. */
  robots: boolean;
  /** Больше сообщений за минуту: отправка встаёт на паузу. */
  perMinute: number;
  /** Когда клиент видит «прочитано»: ему ответили или диалог открыли. */
  reads: 'answer' | 'open';
}
export const usualRules = (): AccountRules => ({ roleIds: [], teamIds: [], first: false, firstDaily: 20, robots: false, perMinute: 20, reads: 'answer' });
export interface AccountView extends AccountRules {
  /** null: подключение ведёт модуль, и правил для него ещё не задавали. */
  id: string | null;
  channel: string;
  account: string;
  name: string;
  data: Record<string, string>;
  /** Какие ключи уже вписаны. Самих ключей здесь нет. */
  secrets: string[];
  status: 'new' | 'ok' | 'error';
  error: string | null;
  /** Где это исправить: id поля или шага инструкции. null: не здесь. */
  errorAt: string | null;
  checkedAt: string | null;
  /** Почему отправка остановлена. null: работает. */
  paused: string | null;
  /** Сколько сообщений ждут отправки. */
  waiting: number;
  facts: AccountFact[];
}
/** Подключение, которое отключили: переписка осталась, и его можно вернуть. */
export interface GoneAccount {
  id: string;
  channel: string;
  name: string;
  /** Когда отключили. */
  at: string;
}
/** Способ подключить мессенджер: официальный, бот, обычный аккаунт. */
export interface WayView {
  id: string;
  name: string;
  official: boolean;
  /** Чем этот способ отличается от остальных. */
  lines: string[];
  /** Канал этого способа. null: в CRM его ещё нет. */
  channel: string | null;
  /** ready: можно подключить, soon: ещё не готово, off: владелец сервера оставил только официальные. */
  state: 'ready' | 'soon' | 'off';
  /** Настраивают на другой странице. null: прямо здесь. */
  page: string | null;
  /** Работает ли то, что настроено на другой странице. */
  status: ChannelState | null;
  /** Чего не хватает серверу, чтобы этот способ заработал. null: всего хватает. */
  obstacle: string | null;
  /** Компания решила такие способы не показывать: правило officialWays. Сервер новое подключение этим способом не примет. */
  hidden?: true;
}
export interface ChannelState {
  tone: 'ok' | 'warn' | 'bad' | 'off';
  text: string;
}
export interface MessengerView {
  id: string;
  name: string;
  icon: string;
  ways: WayView[];
}
/** GET /api/channels */
export interface ChannelsPage {
  /** Все мессенджеры и способы, в том числе те, которых ещё нет. */
  messengers: MessengerView[];
  /** Официальные способы показываем: так ответили на правило officialWays, или других хозяин сервера не оставил. */
  official?: boolean;
  /** Кто просится подключиться. */
  asks: AccountAsk[];
  channels: (ChannelView & {
    fields: ConnectField[];
    guide: GuideStep[];
    /** Подключения заводят прямо здесь. */
    connects: boolean;
    /** Связь можно проверить кнопкой. */
    checks: boolean;
    /** Чего не хватает серверу, чтобы подключение заработало. */
    obstacle: string | null;
    /** Канал настраивают на другой странице. */
    page: string | null;
  })[];
  accounts: AccountView[];
  /** Роли и команды, в которых переписку кто-то увидит: у человека есть «Входящие». Администраторы не в счёт, они видят всё. Остальным открыть подключение можно, но толку от этого не будет. */
  readers?: string[];
  /** Отключённые, последние сверху. */
  gone: GoneAccount[];
}

export interface Call {
  state: 'ringing' | 'talk' | 'ended';
  /** Сколько говорили. */
  seconds: number;
  missed: boolean;
  /** Чем закончился, неизвестно: сервис сказал о начале и промолчал о конце. missed здесь значит «лучше перезвонить». */
  unsure?: boolean;
  /** id файла с записью. */
  recording: string | null;
  /** Кому из сотрудников звонят или кто говорил. */
  userIds: string[];
}
export interface ClientMessage {
  id: string;
  contactId: string;
  channel: string;
  incoming: boolean;
  kind: 'text' | 'call';
  text: string;
  files: TalkFile[];
  call: Call | null;
  /** Сотрудник, который ответил. У ответа процесса null. */
  userId: string | null;
  /** Ответили с телефона, мимо CRM: кто именно, неизвестно. */
  byPhone?: boolean;
  requestId: string | null;
  replyTo: { id: string; incoming: boolean; text: string } | null;
  status: ClientStatus;
  /** Только у неотправленного: могло и дойти. Связь прервалась, или сервис промолчал. */
  unsure?: boolean;
  error: string | null;
  at: string;
  editedAt: string | null;
  /** Удалено у клиента: им самим или нами. */
  removed: boolean;
  /** Почему сообщения здесь нет. phone: видно только в приложении на телефоне, например снимок на один просмотр. timer: исчезло само, так настроил клиент. */
  hidden?: 'phone' | 'timer';
  /** Отклики: клиента и наш. */
  reactions: { client: string | null; ours: string | null };
  /** Правка, удаление или отклик ещё не дошли до клиента. error: и уже не дойдут. */
  act: { kind: Exclude<ActKind, 'read' | 'typing'>; error: string | null } | null;
  /** Что с этим сообщением можно сделать мне. */
  may: ActKind[];
  /** Только у писем: тема и отметки. */
  mail?: MailMark;
  /** О чём это сообщение, если само оно ссылка: история, на которую ответили, чужая публикация. Показываем под текстом. */
  link?: MessageLink;
}
export interface MessageLink {
  url: string;
  /** «Открыть в Instagram» */
  name: string;
  /** О чём предупредить до перехода: «Автор может увидеть просмотр». */
  note?: string;
  /** Первая строка text сказана системой, а не клиентом: «Ответ на вашу историю». */
  tagged?: true;
}
export interface ContactView {
  id: string;
  channel: string;
  address: string;
  name: string;
  /** Как показать адрес, если сам он внутренний номер канала. */
  label: string;
  /** Телефон, который назвал канал. */
  phone: string;
  /** Через какой наш номер или аккаунт пишет клиент. Пусто: он в канале один. */
  account: string;
  /** Номеров у этого мессенджера несколько: без названия не понять, на какой пишут. */
  several?: boolean;
  /** Через этот адрес можно ответить. */
  sends: boolean;
  /** До какого времени канал принимает обычный ответ. null: срока нет. */
  until: string | null;
  /** Почему сюда сейчас нельзя написать. null: можно. */
  closed: string | null;
  /** Что знать до ответа: «Запрос на переписку. Ответите, и он будет принят». */
  hint?: string;
  /** Отправка через это подключение остановлена: ответ написать можно, но он ждёт. id и name: подключение, waiting: сколько сообщений ждёт во всех его диалогах. */
  paused?: { id: string; name: string; why: string; waiting: number };
  /** Окно ответа закрыто, но сервис примет одобренный шаблон. */
  template: boolean;
}
export interface DialogCard {
  id: string;
  no: number;
  name: string;
  channels: string[];
  /** На какие наши номера пишет клиент. Только там, где номеров у мессенджера несколько: официальный и обычный WhatsApp тоже считаются вместе. */
  doors?: { channel: string; name: string }[];
  assigneeId: string | null;
  teamId: string | null;
  closed: boolean;
  waitingSince: string | null;
  lastAt: string;
  lastText: string;
  /** Последними писали мы. */
  lastOut: boolean;
  /** Сколько сообщений клиента я ещё не видел. Только в моих и свободных диалогах: чужие ведёт коллега. */
  unread: number;
  /** Оставлен непрочитанным вручную, или мне его только что передали. */
  marked: boolean;
  /** Есть сообщение, которое не ушло. */
  failed: boolean;
  /** Вместе с failed: все такие сообщения могли и дойти. */
  unsure?: boolean;
  /** В самом мессенджере чат ещё лежит в «Запросах»: первый ответ его примет. */
  asks?: true;
  /** До какого времени клиент, который ждёт, примет обычный ответ. null: срока нет или никто не ждёт. */
  until: string | null;
  /** Поиск нашёл слово в переписке: последнее такое сообщение. */
  hit?: { id: string; text: string } | null;
}
export type InboxTab = 'waiting' | 'mine' | 'all' | 'closed' | 'any';
/** GET /api/inbox/filters: из чего выбирать в отборе. Только то, что сотруднику открыто. */
export interface InboxFilters {
  /** accounts: наши номера и ящики. Названы, только если их у канала несколько. */
  channels: { id: string; name: string; icon: string; accounts: { account: string; name: string }[] }[];
  /** Кто ведёт хоть один открытый мне диалог. */
  people: string[];
}
/** GET /api/inbox/:id/takers: кому этот диалог можно передать. */
export interface Takers {
  ids: string[];
  /** Из них те, кому наш номер или ящик не открыт: увидят только этот диалог, зато целиком. */
  strangers: string[];
}
/** GET /api/inbox/unread: сколько диалогов с новыми сообщениями, число у пункта меню. */
export interface InboxUnread {
  unread: number;
}
/** GET /api/inbox/mine: привычки сотрудника. Чего он не выбирал, решают «Правила» компании. */
export interface InboxHabits {
  /** Чем отправляется ответ. Вторая клавиша начинает новую строку. */
  enter: 'ctrl' | 'enter';
  sound: boolean;
  popup: boolean;
}
/** GET /api/inbox/alerts/:id: что показать в уведомлении браузера. */
export interface ClientAlert {
  dialogId: string;
  name: string;
  text: string;
  channel: string;
}
/** Заметка коллеге при передаче диалога. Клиент её не видит. */
export interface DialogNote {
  id: string;
  userId: string;
  toUserId: string | null;
  toTeamId: string | null;
  text: string;
  at: string;
}
/** GET /api/inbox/:id/linked: строки других баз, которые ссылаются на этого клиента, например его сделки. */
export interface LinkedBase {
  baseId: string;
  name: string;
  icon: string;
  /** Поле, в котором строка ссылается на клиента. */
  field: string;
  /** Можно добавить новую. */
  create: boolean;
  rows: { id: string; title: string; status: { text: string; color: string } | null }[];
  more: boolean;
}
/** GET /api/inbox */
export interface InboxList {
  items: DialogCard[];
  /** Сколько диалогов ждут ответа в моей области. */
  waiting: number;
  more: boolean;
}
export interface ClientRow {
  id: string;
  baseId: string;
  title: string;
  /** Пустые, если строка сотруднику не открыта. */
  fields: FieldDef[];
  data: RowData;
  labels: Record<string, string>;
}
/** GET /api/inbox/:id */
export interface DialogDetail extends DialogCard {
  contacts: ContactView[];
  messages: ClientMessage[];
  more: boolean;
  row: ClientRow | null;
  /** Похожие строки базы клиентов: ник, почта или телефон совпали, но не подтверждены. */
  similar: { id: string; title: string }[];
  /** Заявки этого клиента, которые открыты сотруднику. */
  requests: { id: string; no: number; title: string; status: string }[];
  /** Куда уйдёт ответ, если адрес не выбрать. null: ответить некуда. */
  replyVia: string | null;
  /** Значения для новой строки клиента: имя и адреса. null: создавать строки нельзя. */
  newRow: { baseId: string; data: RowData } | null;
  /** Первое сообщение, которого я ещё не видел: над ним стоит черта «Новые». */
  newFrom: string | null;
  /** Заметки коллег, по порядку. */
  notes: DialogNote[];
  /** Другие диалоги этого же клиента. joins: их можно объединить с этим. */
  twins: { id: string; name: string; channels: string[]; doors?: DialogCard['doors']; lastAt: string; joins: boolean }[];
}
/** GET /api/inbox/request/:id: вкладка «Клиент» в заявке. */
export interface RequestClient {
  /** Заявка связана с диалогом или со строкой, по которой можно написать первым. */
  available: boolean;
  /** Диалог целиком открыт во «Входящих». */
  dialogId: string | null;
  name: string;
  contacts: ContactView[];
  messages: ClientMessage[];
  /** Чем написать первым по строке клиента. Диалог уже есть: только те наши номера, с которых ему ещё не писали. */
  first: FirstWay[];
  replyVia: string | null;
  canWrite: boolean;
}
/** Чем написать первым. account: через какое из наших подключений, пусто: канал выберет сам. */
export interface FirstWay {
  channel: string;
  address: string;
  account: string;
  accountName: string;
  /** Первым сервис примет только одобренный шаблон. */
  template: boolean;
  /** Почему прямо сейчас первым отсюда не написать и до какого времени. Отвечать тем, кто писал сам, можно. */
  wait?: string;
}
/** GET /api/rows/:id/contact: чем написать клиенту первым прямо из его карточки. Самого адреса здесь нет, он может быть скрыт. */
export interface RowContact {
  channels: { id: string; name: string; icon: string; account: string; accountName: string; template: boolean; wait?: string }[];
  /** Диалог, который уже есть и открыт сотруднику. */
  dialogId: string | null;
}
export interface ReplyTemplate {
  id: string;
  name: string;
  /** Подстановки {{client.<поле базы клиентов>}}, {{name}}, {{me}}. */
  text: string;
}
/** Заготовка в списке, из которого её выбирают: имя клиента и прочее система подставит, когда заготовку вставят. */
export const replyLook = (text: string): string => text.replace(/\{\{[^{}]+\}\}/g, '…');
/** Заготовки, где есть все набранные слова. Сначала те, чьё название с них начинается, потом с ними в названии, потом в тексте. */
export function findReplies<T extends Pick<ReplyTemplate, 'name' | 'text'>>(list: T[], typed: string): T[] {
  const plain = (s: string) => s.toLowerCase().replaceAll('ё', 'е');
  const words = plain(typed).split(/\s+/).filter(Boolean);
  const rank = (t: T): number => {
    const [name, text] = [plain(t.name), plain(replyLook(t.text))];
    if (!words.every((w) => name.includes(w) || text.includes(w))) return -1;
    return name.startsWith(words.join(' ')) ? 0 : words.every((w) => name.includes(w)) ? 1 : 2;
  };
  return list.map((t) => ({ t, n: rank(t) })).filter((x) => x.n >= 0).sort((a, b) => a.n - b.n).map((x) => x.t);
}

/** Откуда брать адреса клиентов и кому доставаться новым диалогам. */
export interface InboxSettings {
  baseId: string | null;
  phoneField: string | null;
  emailField: string | null;
  nickField: string | null;
  assign: {
    /** manual: берут сами; round: по кругу среди роли; rules: первое подходящее правило. */
    mode: 'manual' | 'round' | 'rules';
    roleId: string | null;
    rules: AssignRule[];
  };
}
export interface AssignRule {
  /** Пусто: любой канал. */
  channels: string[];
  /** Пусто: любой текст. */
  words: string[];
  to: { kind: 'owner' } | { kind: 'role'; roleId: string } | { kind: 'team'; teamId: string };
}
export const emptyInbox = (): InboxSettings => ({ baseId: null, phoneField: null, emailField: null, nickField: null, assign: { mode: 'manual', roleId: null, rules: [] } });


const flat = (s: string): string => s.toLowerCase().replaceAll('ё', 'е').replace(/\s+/g, ' ').trim();
/**
 * Есть ли в сообщении одно из слов. Слово ищут с начала, а не внутри другого, и дефис считают его частью: «стоп» не находит ни «стопку», ни «стоп-сигнал».
 * У слова длиннее четырёх букв может быть другое окончание: «доставка» находит «доставку», если вписать «доставк».
 */
export const hasWord = (text: string, words: string[]): boolean => {
  const list = words.map(flat).filter(Boolean);
  const low = flat(text);
  return !list.length || list.some((w) => {
    const short = w.length <= 4;
    for (let at = low.indexOf(w); at >= 0; at = low.indexOf(w, at + 1)) {
      if (!/[\p{L}\p{N}]/u.test(low[at - 1] ?? '') && !(short && (low[at - 1] === '-' || /^[\p{L}\p{N}-]/u.test(low.slice(at + w.length))))) return true;
    }
    return false;
  });
};
