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
export interface ChannelView {
  id: string;
  name: string;
  icon: string;
  /** В канал можно писать. */
  sends: boolean;
  /** Можно написать первым, пока клиент ещё не писал. */
  first: boolean;
  address: AddressKind;
  limits: { text: number; files: number; fileSize: number };
}

export interface Call {
  state: 'ringing' | 'talk' | 'ended';
  /** Сколько говорили. */
  seconds: number;
  missed: boolean;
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
  requestId: string | null;
  replyTo: { id: string; incoming: boolean; text: string } | null;
  status: ClientStatus;
  error: string | null;
  at: string;
  /** Только у писем: тема и отметки. */
  mail?: MailMark;
}
export interface ContactView {
  id: string;
  channel: string;
  address: string;
  name: string;
  /** Через этот адрес можно ответить. */
  sends: boolean;
}
export interface DialogCard {
  id: string;
  no: number;
  name: string;
  channels: string[];
  assigneeId: string | null;
  teamId: string | null;
  closed: boolean;
  waitingSince: string | null;
  lastAt: string;
  lastText: string;
  /** Последними писали мы. */
  lastOut: boolean;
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
  /** Адреса из строки клиента, если диалога ещё нет. */
  first: { channel: string; address: string }[];
  replyVia: string | null;
  canWrite: boolean;
}
export interface ReplyTemplate {
  id: string;
  name: string;
  /** Подстановки {{client.<поле базы клиентов>}}, {{name}}, {{me}}. */
  text: string;
}
/** Заготовка в списке, из которого её выбирают: имя клиента и прочее система подставит, когда заготовку вставят. */
export const replyLook = (text: string): string => text.replace(/\{\{[^{}]+\}\}/g, '…');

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
