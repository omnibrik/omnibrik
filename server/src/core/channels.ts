// Договор каналов переписки. Почта, Телеграм, чат на сайте, расширения и внешний API подключаются одинаково:
//   registerChannel({ id, name, icon, address, limits, send })   канал объявляет себя при запуске модуля
//   receive(tx, { channel, address, name, text, files, externalId, at })   пришло сообщение или звонок
//   receiveAct(tx, { channel, address, externalId, kind, text })   клиент исправил, удалил, поставил отклик, печатает (channel-acts.ts)
//   setStatus(tx, { channel, externalId | id, status })   канал узнал, что доставлено или прочитано
//   changeAddress(tx, { channel, from, to })   у клиента сменился внутренний номер
// Всё остальное (диалоги, права, «Входящие», заявки, повторы, очередь, запрет рассылок) делает эта сторона, каналу о ней знать не нужно.
// Подробно, с примером: docs/ru/develop/channel.md. Подключения (номера и аккаунты): accounts.ts. Кому и когда можно написать: channel-rules.ts.
import { createReadStream, type ReadStream } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Json } from '@crm/shared/fields';
import { mark, phrase, recall, told, tr, type Phrase } from '@crm/shared/i18n';
import { nickOf } from '@crm/shared/messengers';
import { phoneFrom, phoneKey, type PhoneRule } from '@crm/shared/phones';
import { emptyInbox, fileWords, templateText, textSize, USUAL_REACTIONS, USUAL_VOICE, type ActKind, type AddressKind, type Call, type AccountAsk, type AccountFact, type ChannelState, type ChannelView, type ConnectField, type GuideStep, type InboxSettings, type MessageTemplate } from '@crm/shared/talk';
import { config } from '../config.ts';
import type { Db, Fragment, Sql } from '../db.ts';
import { doorPeople, ensureAccount, findAccount, isShut, pauseAccount, type Account } from './accounts.ts';
import { nthTime } from './bus.ts';
import { deliverActs, queueRead, type Act } from './channel-acts.ts';
import { isCold, refusal, type How, type Place } from './channel-rules.ts';
import { choiceOf } from './choices.ts';
import { bad, faultOf, missing, nowhere } from './errors.ts';
import { emit } from './events.ts';
import { outside } from './outside.ts';
import { loadPhoneRule, phoneKeySql } from './phones.ts';
import { openSecret, sealSecret } from './security.ts';

export interface OutgoingFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  open: () => ReadStream;
}
export interface Outgoing {
  /** Неповторимый номер нашего сообщения: если сервис умеет, передайте его как ключ от повторов. По нему же можно сообщить судьбу: setStatus({ id }). */
  id: string;
  /** Адрес клиента. Пишем первыми по телефону или нику (Channel.firstBy): phone:12025550123 или nick:anna, а настоящий адрес верните в Sent.address. */
  address: string;
  /** Через какой наш ящик, номер или бот. */
  account: string;
  name: string;
  text: string;
  files: OutgoingFile[];
  /** На какое сообщение отвечаем: externalId. */
  replyTo: string | null;
  /** Последнее входящее этого разговора и то, что канал прислал вместе с ним: тема письма, заголовки. null: пишем первыми. */
  last: { externalId: string; meta: Record<string, Json> } | null;
  /** То, что канал сам положил к этому сообщению в queueMessage: тема письма, оформление. */
  meta: Record<string, Json>;
  requestId: string | null;
  /** Сотрудник, который отвечает; null: процесс. */
  userId: string | null;
  /** Одобренный сервисом шаблон вместо обычного текста. В text он уже с подставленными значениями: так его видят сотрудники. */
  template?: { id: string; lang: string; values: string[] } | null;
  /** Время вышло. Новых частей и загрузок не начинайте: throw outOfTime(). Начатое доведите до конца, итог запишется, даже если он опоздал. */
  signal?: AbortSignal;
}
export interface Sent {
  externalId?: string | null;
  /** По умолчанию sent. */
  status?: 'sent' | 'delivered' | 'read';
  /** Сервис сообщение взял, а чем закончилось, скажет потом: setStatus({ id }). Сколько минут ждать ответа, прежде чем показать «неизвестно, дошло ли». */
  later?: number;
  /** Писали по телефону или нику: настоящий адрес клиента и то, как его показать. */
  address?: string;
  label?: string;
  name?: string;
  /** Телефон, который подтвердил сам сервис. */
  phone?: string;
}
export interface Channel {
  /** Латиницей, хранится в данных: mail, telegram, site. */
  id: string;
  /** Для людей, по-русски, через mark(). */
  name: string;
  /** Имя из набора значков интерфейса. */
  icon: string;
  /** Что за адреса в канале. По phone и email клиент сам находится в базе. */
  address: AddressKind;
  limits: { /** Знаков в сообщении. */ text: number; files: number; /** Байт в одном файле. */ fileSize: number };
  /** Пометка рядом с названием, через mark(): «неофициально». */
  note?: string;
  /** За что сервис берёт деньги, одной фразой через mark(). Её видит тот, кто собирается писать. */
  price?: string;
  /** Можно писать первым, пока клиент ещё не писал. */
  first?: boolean;
  /** Адрес это внутренний номер (address: 'id'), но начать переписку можно по телефону или нику из базы клиентов. Список: и по тому, и по другому. */
  firstBy?: 'phone' | 'nick' | ('phone' | 'nick')[];
  /**
   * Пишет с обычного аккаунта, поэтому только по одному. Рассылок через такой канал нет ни у кого, процессам и программам нужно разрешение и свежее
   * сообщение клиента, писать первыми можно с разрешения и не больше предела. Каналу следить за этим не нужно: channel-rules.ts.
   */
  oneByOne?: boolean;
  /** Сколько часов после слов клиента сервис принимает обычный ответ. Дальше только шаблон. Нет значения: всегда. */
  replyHours?: number;
  /** Что делать, когда этот срок вышел, одной фразой через mark(): «Напишите с телефона или дождитесь его сообщения». Нет значения: отправить шаблон или ждать. */
  lateReply?: string;
  /** Одобренные сервисом шаблоны этого подключения. Зовут внутри транзакции, поэтому берите их из своей таблицы, а не из сети. */
  templates?: (db: Db, account: string) => Promise<MessageTemplate[]>;
  /** Что канал умеет после отправки. Число: сколько минут это возможно, 0: без срока. */
  acts?: Partial<Record<ActKind, number>>;
  /** Сколько раз сервис даёт исправить одно сообщение. Считаем свои правки за сутки, поэтому срок в acts.edit должен быть короче. Нет значения: сколько угодно. */
  edits?: number;
  /** Правка, удаление, отклик, «прочитано», «печатает». Правила те же, что у send. Повтор с тем же id ничего не должен удвоить. */
  act?: (a: Act) => Promise<void>;
  /** Отклики, которые принимает сервис. Нет списка: обычные. */
  reactions?: string[];
  /** Какой звук сервис примет как голосовое, лучшее первым: audio/ogg это OPUS моно, audio/mp4 это AAC, audio/wav. Нет списка: то, что играет в любом браузере. */
  voice?: string[];
  /** Что из voice сервис голосовым не сочтёт, и клиент получит обычный файл. */
  voiceAsFile?: string[];
  /** Подписей к файлам у сервиса нет: канал отправляет файлы и текст отдельными сообщениями, и экран говорит об этом заранее. */
  apart?: true;
  /** Готов ли канал начать переписку прямо сейчас: например, подключён ли хоть один ящик. Нет функции: готов всегда. */
  ready?: (db: Db) => Promise<boolean>;
  /** Работает ли это подключение сейчас. Строка: почему нет. Тогда его сообщения ждут в очереди и попыток не тратят, а остальные подключения работают. */
  alive?: (db: Db, account: string) => Promise<true | string>;
  /** Почему именно этому клиенту отсюда сейчас не написать, хотя остальным можно: его чат больше не берём. Это видно вместо поля ответа, поэтому отвечайте быстро. null: можно. */
  shut?: (db: Db, contactId: string) => Promise<string | null>;
  /** Что сотруднику знать об этом чате до ответа, хотя писать можно: «Запрос на переписку. Ответите, и он будет принят». Отвечайте быстро. null: ничего. */
  hint?: (db: Db, contactId: string) => Promise<string | null>;
  /** В каких из этих диалогов чат ещё лежит в «Запросах»: пометка в списке. Один вопрос на всю страницу списка, ответ: id диалогов. */
  asks?: (db: Db, dialogIds: string[]) => Promise<string[]>;
  /** Почему через это подключение сейчас нельзя написать первым, хотя отвечать можно: сервис попросил не писать незнакомым. Это видно ещё до отправки. null: можно. */
  firstWait?: (db: Db, account: string) => Promise<string | null>;
  /** Сколько сообщений одного подключения отправлять разом. Обычно 8. */
  atOnce?: number;
  /** Время сообщения ставит отправитель, а не сервис: порядок диалогов по нему не строим. */
  senderClock?: boolean;
  /** Подключения заводят в «Настройках», «Каналы»: что вписать и как проверить связь. Записи лежат в channel_accounts, см. accounts.ts. */
  connect?: {
    fields: ConnectField[];
    /** Чего не хватает самому серверу, чтобы подключение заработало: например, адреса https. Это видно ещё до начала. null: всего хватает. */
    obstacle?: () => string | null;
    /** Работает ли подключение. Нет: throw new ChannelError('Что сделать человеку'). */
    check?: (sql: Sql, a: Account) => Promise<void>;
    /** Подключение убирают: выйти из аккаунта, снять подписку. Ключи ещё на месте. */
    off?: (sql: Sql, a: Account) => Promise<void>;
    /** Пошаговая инструкция. Тексты уже переведены через tr(). */
    guide?: () => GuideStep[];
    /** Из чего выбирать в полях с options: { id поля: список }. */
    options?: (db: Db) => Promise<Record<string, { value: string; label: string }[]>>;
    /** Поле, которое у двух подключений совпасть не может: номер, аккаунт. */
    unique?: string;
    /** Сведения или ключи в подключении поменяли, экраном, файлом настройки или агентом. was: какими были сведения, keys: вписали новые ключи. Забудьте то, что относилось к прежнему номеру и прежним ключам. */
    changed?: (tx: Db, a: Account, was: Record<string, string>, keys: boolean) => Promise<void>;
    /** Отключённое подключение этого же номера или аккаунта. Вместо нового вернётся оно, и переписка продолжится в тех же диалогах. Нет функции: ищется по unique. */
    same?: (tx: Db, data: Record<string, string>) => Promise<string | null>;
    /** Что показать о подключении: номер, срок ключа, последнее сообщение. */
    facts?: (db: Db, a: Account) => Promise<AccountFact[]>;
    /** Подключение отключили, а оно так ни разу и не заработало: переписки нет, возвращать нечего, и в «Отключены» его не показывают. */
    blank?: (db: Db, a: Account) => Promise<boolean>;
    /** Кто просится подключиться со своей стороны, и что сделать, когда администратор согласился или отказал. accept возвращает id подключения. */
    asks?: (db: Db) => Promise<AccountAsk[]>;
    accept?: (tx: Db, id: string, o: { userId: string }) => Promise<string>;
    refuse?: (tx: Db, id: string) => Promise<void>;
  };
  /** Канал сам решает, сколько сообщению ждать: у почты предел писем в час, и длинная рассылка уходит дольше, чем разрешает правило holdHours. */
  patient?: boolean;
  /** Для канала со своей страницей: работает ли он, одной строкой. */
  state?: (db: Db) => Promise<ChannelState>;
  /** Канал настраивают на другой странице. */
  page?: string;
  /** Выбирать для первого сообщения только после остальных каналов: почта есть у всех, а свой канал компания подключила намеренно. */
  last?: boolean;
  /**
   * Отправляет одно сообщение. Работает вне транзакции и не дольше 90 секунд, на каждый файл прибавляется время по его размеру: timeFor().
   * Ошибка: throw new ChannelError('Понятный текст', { fatal } | { retryAfter }). Любая другая ошибка считается сбоем связи, и отправка повторится.
   * Без send канал только принимает.
   */
  send?: (m: Outgoing) => Promise<Sent | void>;
  /** Через какой ящик или бот начинать переписку первым. */
  account?: (db: Db, o: { userId: string | null; requestId: string | null }) => Promise<string>;
}
export class ChannelError extends Error {
  /** Повторять бесполезно: адреса нет, нас заблокировали. */
  fatal: boolean;
  /** Секунд до следующей попытки, если сервис назвал их сам. */
  retryAfter: number | null;
  /** К чему в мастере подключения это относится: id поля или шага (GuideStep.id). Окно само откроется на этом месте. */
  at: string | null;
  /** Та же причина до перевода: каждый прочитает её на своём языке. */
  phrase: Phrase;
  constructor(message: string, o: { fatal?: boolean; retryAfter?: number; at?: string } = {}) {
    super(message);
    this.fatal = o.fatal ?? false;
    this.retryAfter = o.retryAfter ?? null;
    this.at = o.at ?? null;
    this.phrase = phraseOf(message);
  }
}
/** Фраза, из которой только что собрали этот текст. */
export const phraseOf = (text: string): Phrase => { const said = recall(text); return typeof said === 'string' ? { text: said } : said; };
/** Причина из базы на языке того, кто её читает. */
export const whyText = (m: { why?: Phrase | null; error: string | null }): string | null => (m.error === null ? null : told(m.why ?? { text: m.error }));
/** Эти слова есть в причине, когда сообщение могло и дойти. */
export const UNSURE = /неизвестно, дошло ли/i;
/** Сообщение могло и дойти: повторить решает человек, посмотрев на причину. */
export const isUnsure = (m: { why?: Phrase | null; error: string | null }): boolean => UNSURE.test(m.why?.text ?? m.error ?? '');
/** Вместо того, что делать с ключом: сотруднику в настройки не попасть, а администратор уведомление уже получил. */
export const DOWN = (name: string): Phrase => phrase('Подключение «{name}» не работает, администратор уже знает', { name });

/** Сработал Outgoing.signal: то, что уже ушло, записано частями, и повтор его не удвоит. */
export const outOfTime = (): ChannelError => new ChannelError(tr('Отправка заняла слишком много времени, и CRM её остановила. Нажмите «Повторить»: то, что уже дошло, второй раз не уйдёт'), { fatal: true });

/**
 * Что запретил владелец сервера. CRM_MESSENGERS=official: всё, чего не разрешают сами сервисы. off: ещё и официальные подключения мессенджеров.
 * Так же и с каналами, которые принёс модуль. Почта, боты Телеграма, сайт и кабинет подключений здесь не заводят, и запрет их не касается. null: можно.
 */
export const offLimits = (c: Pick<Channel, 'oneByOne' | 'connect'> | undefined): string | null =>
  config.messengers === 'off' && (c?.oneByOne || c?.connect) ? tr('На этом сервере мессенджеры выключены. Так решил тот, кто его настраивал')
    : config.messengers === 'official' && c?.oneByOne ? tr('На этом сервере разрешены только официальные подключения. Так решил тот, кто его настраивал') : null;

const channels = new Map<string, Channel>();
export const registerChannel = (c: Channel): void => void channels.set(c.id, c);
export const removeChannel = (id: string): void => void channels.delete(id);
export const getChannel = (id: string): Channel | undefined => channels.get(id);
export const channelView = (c: Channel): ChannelView => ({
  id: c.id, name: tr(c.name), icon: c.icon, ...(c.note ? { note: tr(c.note) } : {}), ...(c.price ? { price: tr(c.price) } : {}), sends: !!c.send, first: !!c.send && !!c.first, address: c.address, limits: c.limits, oneByOne: !!c.oneByOne, acts: c.act ? (c.acts ?? {}) : {}, reactions: c.reactions ?? USUAL_REACTIONS, replyHours: c.replyHours ?? null, voice: c.send && c.limits.files ? (c.voice ?? USUAL_VOICE) : [], ...(c.voiceAsFile ? { voiceAsFile: c.voiceAsFile } : {}), ...(c.apart ? { apart: true } : {}),
});
export const allChannels = (): Channel[] => [...channels.values()];
export const listChannels = (): ChannelView[] => allChannels().map(channelView);

/**
 * Каналы, которыми можно написать первым, в том порядке, в котором их стоит пробовать. robot: пишет не человек, и каналы «по одному» ему не подходят.
 * plain: шаблон выбрать некому, а обычный текст первым примет не каждый канал. template: на этот канал шаблон есть.
 */
export async function firstChannels(db: Db, o: { robot?: boolean; plain?: boolean; template?: string } = {}): Promise<Channel[]> {
  const out: Channel[] = [];
  const ready = async (c: Channel) => (c.ready ? c.ready(db) : !c.connect || (await db`select 1 from channel_accounts where channel = ${c.id} and archived_at is null limit 1`).length > 0);
  for (const c of channels.values()) if (c.send && c.first && !(o.robot && c.oneByOne) && offLimits(c) === null && !(o.plain && c.replyHours !== undefined && c.id !== o.template) && (await ready(c))) out.push(c);
  return out.sort((a, b) => Number(!!a.last) - Number(!!b.last));
}

export async function loadInbox(db: Db): Promise<InboxSettings> {
  const [s] = await db<{ value: Partial<InboxSettings> }[]>`select value from settings where key = 'inbox'`;
  return { ...emptyInbox(), ...s?.value };
}

// ——— Приём ———

export interface Incoming {
  channel: string;
  /** Через какой наш ящик, номер или бот пришло. Нужен, только если их несколько. */
  account?: string;
  /** Адрес клиента: телефон, почта, ник или id чата. */
  address: string;
  /** Как показать адрес, если сам он внутренний номер: телефон, ник. Без него диалог безымянного клиента назвался бы этим номером. */
  label?: string;
  name?: string;
  text?: string;
  /** id файлов, сохранённых через storeFile из modules/bases/files.ts. */
  files?: string[];
  /** Номер сообщения в канале. Повтор с тем же номером ничего не записывает, а звонок дополняет. */
  externalId: string;
  /** Когда написано на самом деле. По нему сообщение, которое опоздало из-за обрыва, встаёт на своё место. */
  at?: Date | string;
  /** До какого времени сервис примет обычный ответ. Без него срок считается от replyHours канала. */
  until?: Date | string;
  /** На какие наши сообщения отвечает клиент: externalId. По ним ответ находит свою заявку. */
  replyTo?: string[];
  /** Канал сам знает, о какой заявке пишут: клиент открыл её в кабинете. null: точно ни о какой. Не задано: заявку найдёт эта сторона. */
  requestId?: string | null;
  /** Только то, что канал проверил сам: Телеграм прислал контакт, письмо прошло SPF и DKIM. По ним диалоги одного человека сводятся сами. */
  confirmed?: { phone?: string; email?: string };
  /** Пригодится каналу для ответа, вернётся в Outgoing.last. Три слова понимает и переписка: byPhone: true, ответили с телефона; hidden: 'phone', содержимое видно только в приложении на телефоне; link: { url, name, note? }, на что сообщение ссылается, name и note до перевода (Phrase). */
  meta?: Record<string, Json>;
  /** Писали мы, но мимо CRM: например, с телефона. */
  out?: boolean;
  /** Автоответ или рассылка: не запускает процессы и не считается ответом клиента. */
  auto?: boolean;
  /** Отправителя канал не подтвердил: к заявке сообщение относится, только если это ответ на наше (replyTo). */
  unsure?: boolean;
  /** Не сводить с другими диалогами этого же человека. Без отметки так и будет, если подключение открыто не всем. */
  apart?: boolean;
  call?: Partial<Call>;
}
export interface Received {
  messageId: string;
  dialogId: string;
  /** Такое сообщение уже было. */
  repeated: boolean;
}
/** Событие очереди. Обрабатывает modules/talk: назначение, процессы, уведомления. */
export interface ClientEvent {
  messageId: string;
  /** Диалог новый или был закрыт. */
  opened: boolean;
  auto: boolean;
}

/** Один человек, а карточки у его диалогов разные. Обрабатывает modules/talk: спрашивает сотрудника. */
export interface CardsEvent {
  dialogId: string;
  rowIds: [string, string];
}

const clean = (text: string | undefined, max: number) => (text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
/** typed: адрес написал человек, а не прислал сервис. Местный номер тогда получает код страны, а из ссылки на человека берётся его ник. */
export function plainAddress(kind: AddressKind, raw: string, rule: PhoneRule | null, typed = false): string {
  const s = clean(raw, 500);
  return kind === 'phone' ? (typed ? phoneKey : phoneFrom)(s, rule) : kind === 'email' ? s.toLowerCase() : kind === 'nick' ? ((typed && nickOf(s)) || s.replace(/^@/, '').toLowerCase()) : s;
}

/** Опоздание меньше этого считаем обычным: часы сервера и сервиса расходятся, а время бывает с точностью до секунды. */
const ON_TIME = 120_000;
const TOO_OLD = 60 * 86_400_000;
/** Когда сообщение встало в разговор. Обычно сейчас, а то, что пришло после обрыва, встаёт на своё настоящее место. */
function turnOf(channel: Channel, at: Date, now: Date): Date {
  const behind = now.getTime() - at.getTime();
  return channel.senderClock || behind < ON_TIME || behind > TOO_OLD ? now : at;
}
const dateOr = (value: Date | string | undefined, other: Date | null): Date | null => {
  const at = value === undefined ? other : new Date(value);
  return at && !Number.isNaN(at.getTime()) ? at : other;
};
const lockAddress = (tx: Db, channel: string, account: string, address: string) => tx`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([channel, account, address])}, 1))`;

/** db должен быть транзакцией: сообщение, диалог и событие пишутся вместе. */
export async function receive(tx: Db, m: Incoming): Promise<Received> {
  const channel = channels.get(m.channel);
  if (!channel) throw bad(tr('Канала «{name}» нет. Сначала его нужно подключить', { name: m.channel }));
  const shut = offLimits(channel);
  if (shut !== null) throw bad(shut);
  const rule = await loadPhoneRule(tx);
  const address = plainAddress(channel.address, m.address, rule);
  if (!address) throw bad('Не указан адрес клиента');
  const externalId = clean(m.externalId, 500);
  if (!externalId) throw bad('Не указан номер сообщения в канале (externalId)');
  const account = m.account ?? '';
  const text = clean(m.text, 50_000);
  const files = [...new Set(m.files ?? [])];
  if (!m.call && !text && !files.length) throw bad('Пустое сообщение');
  const name = clean(m.name, 200);
  const label = clean(m.label, 200);
  const phone = m.confirmed?.phone ? phoneFrom(m.confirmed.phone, rule) : null;
  const email = m.confirmed?.email ? plainAddress('email', m.confirmed.email, rule) : null;

  const now = new Date();
  const said = dateOr(m.at, now)!;
  const at = said > now ? now : said;
  const when = turnOf(channel, at, now);

  // Замок по адресу: два первых сообщения одного человека не создадут два диалога.
  await lockAddress(tx, channel.id, account, address);
  let [contact] = await tx`select * from contacts where channel = ${channel.id} and account = ${account} and address = ${address}`;
  if (contact) {
    const [old] = await tx`select id, kind, dialog_id, call from client_messages where contact_id = ${contact.id} and external_id = ${externalId} for update`;
    if (old) {
      if (m.call && old.kind === 'call') await updateCall(tx, old as never, m.call, files);
      return { messageId: old.id, dialogId: old.dialog_id, repeated: true };
    }
  }
  const apart = m.apart ?? (await isShut(tx, channel.id, account));
  const twin = apart ? null : await sameClient(tx, phone, email, contact?.dialog_id ?? null);
  let fresh = false;
  if (!contact) {
    let dialogId = twin;
    if (!dialogId) {
      const [d] = await tx<{ id: string }[]>`insert into dialogs (name, last_at) values (${name || label || address}, ${when}) returning id`;
      dialogId = d.id;
      fresh = true;
    }
    [contact] = await tx`insert into contacts (dialog_id, channel, account, address, name, label, apart) values (${dialogId}, ${channel.id}, ${account}, ${address}, ${name}, ${label}, ${apart}) returning *`;
  } else if (twin && !contact.apart && (await mayMerge(tx, contact.dialog_id, twin))) {
    await mergeDialogs(tx, contact.dialog_id, twin);
    contact.dialog_id = twin;
  }
  // Окно ответа открывают только слова клиента. Опоздавшее сообщение его не укорачивает.
  const until = m.out ? null : dateOr(m.until, channel.replyHours === undefined ? null : new Date(at.getTime() + channel.replyHours * 3_600_000));
  await tx`update contacts set name = coalesce(nullif(${name}, ''), name), label = coalesce(nullif(${label}, ''), label), phone = coalesce(${phone}, phone), email = coalesce(${email}, email),
    last_in_at = ${m.out ? tx`last_in_at` : tx`greatest(last_in_at, ${when})`}, until = greatest(until, ${until}) where id = ${contact.id}`;
  const dialogId: string = contact.dialog_id;
  const [dialog] = await tx`select * from dialogs where id = ${dialogId} for update`;
  // Писали первыми по телефону, и диалог назывался им. Теперь имя известно.
  if (name && contact.label && dialog.name === contact.label) await tx`update dialogs set name = ${name} where id = ${dialogId}`;
  if (!dialog.row_id) {
    const settings = await loadInbox(tx);
    const found = await findRows(tx, settings, { phone, email });
    // Две строки с одним телефоном: выбрать должен человек.
    if (found.length === 1) await tx`update dialogs set row_id = ${found[0]} where id = ${dialogId}`;
  }

  const call = m.call ? fullCall(m.call) : null;
  const replyTo = (m.replyTo ?? []).slice(0, 100);
  const [quoted] = replyTo.length ? await tx`select id, request_id from client_messages where dialog_id = ${dialogId} and external_id = any(${replyTo}) order by at desc limit 1` : [];
  const requestId = m.requestId !== undefined ? m.requestId : (quoted?.request_id ?? (m.unsure ? null : await talkingRequest(tx, dialogId)));
  const [saved] = await tx<{ id: string }[]>`insert into client_messages ${tx({
    dialog_id: dialogId, contact_id: contact.id, incoming: !m.out, kind: call ? 'call' : 'text', text, call: call && tx.json(call as never), request_id: requestId, external_id: externalId,
    reply_to: quoted?.id ?? null, meta: tx.json((m.meta ?? {}) as never), status: m.out ? 'sent' : 'received', at,
  })} returning id`;
  await keepFiles(tx, saved.id, [...files, ...(call?.recording ? [call.recording] : [])]);

  // Опоздавшее сообщение: пока его не было, разговор ушёл дальше.
  const late = when !== now && !fresh && when < dialog.last_at;
  // Ответить на него могли с телефона, где его видели. Ответ из CRM не в счёт: там его ещё не было.
  const answered = late && !m.out && (await tx`select 1 from client_messages where dialog_id = ${dialogId} and not incoming and user_id is null and step_id is null and at > ${when} limit 1`).length > 0;
  const opened = !m.out && !answered && (fresh || dialog.status === 'closed');
  const waits = !m.out && !m.auto && !answered && (!call || call.missed);
  const since = when === now ? tx`now()` : tx`${when}::timestamptz`;
  // Опоздавший ответ с телефона относится только к тому, что клиент написал до него. Автоответ аккаунта («мы закрыты») ответом не считается.
  const waiting = m.out && m.auto ? tx`waiting_since` : m.out ? (late && dialog.waiting_since ? tx`(select min(x.at) from client_messages x where x.dialog_id = ${dialogId} and x.incoming and x.at > ${when})` : null) : waits ? tx`least(coalesce(waiting_since, ${since}), ${since})` : tx`waiting_since`;
  await tx`update dialogs set status = ${m.out || answered ? dialog.status : 'open'}, waiting_since = ${waiting} ${waits ? tx`, in_at = now()` : tx``}
    ${late ? tx`` : tx`, last_at = ${since}, last_out = ${!!m.out}, last_text = ${await brief(tx, text, files, !!call)}`} where id = ${dialogId}`;
  if (!m.out) await emit(tx, 'client_message', { messageId: saved.id, opened, auto: !!m.auto } satisfies ClientEvent);
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${dialogId}` });
  return { messageId: saved.id, dialogId, repeated: false };
}

async function brief(tx: Db, text: string, files: string[], call = false): Promise<string> {
  const said = text.replace(/\s+/g, ' ').slice(0, 200) || (call ? tr('Звонок') : '');
  if (said || !files.length) return said;
  return fileWords(await tx<{ name: string; mime: string }[]>`select name, mime from files where id = any(${files}::uuid[])`).slice(0, 200);
}
const fullCall = (c: Partial<Call>): Call => ({ state: c.state ?? 'ended', seconds: Math.max(0, Math.round(c.seconds ?? 0)), missed: c.missed ?? false, recording: c.recording ?? null, userIds: c.userIds ?? [], ...(c.unsure ? { unsure: true } : {}) });

/** Телефония присылает звонок несколько раз: зазвонил, взяли трубку, закончился, готова запись. */
async function updateCall(tx: Db, old: { id: string; dialog_id: string; call: Call }, patch: Partial<Call>, files: string[]): Promise<void> {
  const call = fullCall({ ...old.call, ...patch });
  await tx`update client_messages set call = ${tx.json(call as never)} where id = ${old.id}`;
  await keepFiles(tx, old.id, [...files, ...(call.recording ? [call.recording] : [])]);
  if (call.missed && !old.call.missed) {
    await tx`update dialogs set waiting_since = coalesce(waiting_since, now()), in_at = now() where id = ${old.dialog_id}`;
    await emit(tx, 'client_message', { messageId: old.id, opened: false, auto: false } satisfies ClientEvent);
  } else if (old.call.missed && !call.missed) {
    // Считали пропущенным, а на самом деле ответили: если ждать больше нечего, диалог уходит из «Без ответа».
    await tx`update dialogs d set waiting_since = null where id = ${old.dialog_id} and waiting_since is not null and not exists (select 1 from client_messages x where x.dialog_id = d.id and x.incoming and x.removed_at is null
      and (x.kind = 'text' or coalesce((x.call ->> 'missed')::boolean, false)) and x.created_at >= d.waiting_since)`;
  }
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${old.dialog_id}` });
}

export async function keepFiles(tx: Db, messageId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await tx`insert into client_files (message_id, file_id, position) select ${messageId}, f.id, array_position(${ids}::uuid[], f.id) from files f where f.id = any(${ids}::uuid[]) on conflict do nothing`;
  await tx`update files set used_at = coalesce(used_at, now()) where id = any(${ids}::uuid[])`;
}

/** Другой диалог, где тот же человек подтвердил этот телефон или почту. */
async function sameClient(tx: Db, phone: string | null, email: string | null, except: string | null): Promise<string | null> {
  if (!phone && !email) return null;
  const list = await tx<{ dialog_id: string }[]>`select distinct dialog_id from contacts where (phone = ${phone} or email = ${email}) and not apart and dialog_id is distinct from ${except} limit 2`;
  return list.length === 1 ? list[0].dialog_id : null;
}
/** Диалоги уже связаны с разными строками: значит, человек решил, что это разные клиенты. */
async function mayMerge(tx: Db, a: string, b: string): Promise<boolean> {
  const list = await tx<{ row_id: string }[]>`select distinct row_id from dialogs where id in (${a}, ${b}) and row_id is not null`;
  return list.length < 2;
}
export async function mergeDialogs(tx: Db, from: string, into: string): Promise<void> {
  const both = await tx`select * from dialogs where id in (${from}, ${into}) order by id for update`;
  const [a, b] = [both.find((d) => d.id === from), both.find((d) => d.id === into)];
  if (!a || !b || from === into) throw missing('Такого диалога нет');
  await tx`update contacts set dialog_id = ${into} where dialog_id = ${from}`;
  await tx`update client_messages set dialog_id = ${into} where dialog_id = ${from}`;
  await tx`update requests set dialog_id = ${into} where dialog_id = ${from}`;
  await tx`update timers set payload = payload || jsonb_build_object('dialogId', ${into}::text) where done_at is null and kind = 'reply' and payload ->> 'dialogId' = ${from}`;
  await tx`update dialog_notes set dialog_id = ${into} where dialog_id = ${from}`;
  // Человек видел только один из двух диалогов: сообщение из второго остаётся непрочитанным. Если отвечать на него ему.
  const leads: string | null = b.assignee_id ?? a.assignee_id;
  await tx`insert into dialog_reads (dialog_id, user_id, seen_at, marked)
    select ${into}, u.id, greatest(x.seen_at, y.seen_at), coalesce(x.marked, false) or coalesce(y.marked, false)
        or (${leads}::uuid is null or u.id = ${leads}) and (coalesce(a.in_at > coalesce(x.seen_at, p.since, u.created_at), false) or coalesce(b.in_at > coalesce(y.seen_at, p.since, u.created_at), false))
      from users u join dialogs a on a.id = ${from} join dialogs b on b.id = ${into} left join inbox_people p on p.user_id = u.id
      left join dialog_reads x on x.user_id = u.id and x.dialog_id = a.id left join dialog_reads y on y.user_id = u.id and y.dialog_id = b.id where x.user_id is not null or y.user_id is not null
    on conflict (user_id, dialog_id) do update set seen_at = excluded.seen_at, marked = excluded.marked`;
  const last = a.last_at > b.last_at ? a : b;
  const waiting = [a.waiting_since, b.waiting_since].filter((x): x is Date => !!x).sort((x, y) => x.getTime() - y.getTime())[0] ?? null;
  await tx`update dialogs set row_id = ${b.row_id ?? a.row_id}, assignee_id = ${b.assignee_id ?? a.assignee_id}, assigned_at = ${b.assigned_at ?? a.assigned_at}, team_id = ${b.team_id ?? a.team_id},
    status = ${a.status === 'open' || b.status === 'open' ? 'open' : 'closed'}, waiting_since = ${waiting}, last_at = ${last.last_at}, last_text = ${last.last_text}, last_out = ${last.last_out}, in_at = greatest(in_at, (select in_at from dialogs where id = ${from})) where id = ${into}`;
  // Прежнего диалога больше нет, а уведомления и открытые страницы ведут на него. Второй номер в теме говорит странице, откуда перейти: follow в web/src/app/api.ts.
  const told = await tx<{ user_id: string }[]>`update notifications set link = replace(link, ${from}, ${into}) where link like ${`/inbox/${from}%`} returning user_id`;
  await tx`delete from dialogs where id = ${from}`;
  if (told.length) await emit(tx, 'push', { userIds: [...new Set(told.map((n) => n.user_id))], topic: 'notifications' });
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${into}:${from}` });
}

/**
 * Два адреса одного подключения оказались одним человеком, и переписка у них теперь общая. Права при этом не расширяются: подключение у обоих одно.
 * Прежний диалог вливается целиком, вместе с заявками, ожиданиями, заметками, карточкой и ответственным. Но если в нём есть и другие адреса, а карточки разные или часть переписки открыта не всем,
 * эти адреса остаются на месте: уходит только сменившийся адрес, его сообщения и заявки, которые вели разговор через него. Тогда ответ true.
 */
async function joinDialogs(tx: Db, old: { id: string; dialog_id: string; channel: string; account: string }, into: string): Promise<boolean> {
  const from = old.dialog_id;
  const [a, b] = await tx<{ id: string; row_id: string | null; assignee_id: string | null }[]>`select id, row_id, assignee_id from dialogs where id in (${from}, ${into}) order by id = ${into} for update`;
  const near = await tx<{ id: string; dialog_id: string; channel: string; account: string }[]>`select id, dialog_id, channel, account from contacts where dialog_id in (${from}, ${into}) and id <> ${old.id}`;
  const others = near.filter((c) => c.channel !== old.channel || c.account !== old.account);
  const twoCards = !!a.row_id && !!b.row_id && a.row_id !== b.row_id;
  let shut = false;
  for (const c of others) shut ||= await isShut(tx, c.channel, c.account);
  const parted = near.some((c) => c.dialog_id === from) && (twoCards || shut);
  if (parted) await moveRequests(tx, old.id, from, into);
  else {
    await mergeDialogs(tx, from, into);
    // Ответственный пришёл из прежнего диалога, а рядом переписка, которая ему не открыта: пусть новый диалог возьмёт тот, кому можно.
    if (!b.assignee_id && a.assignee_id) {
      for (const c of others) {
        const only = await doorPeople(tx, c.channel, c.account);
        if (only && !only.has(a.assignee_id)) await tx`update dialogs set assignee_id = null, assigned_at = null where id = ${into}`;
      }
    }
  }
  // Какая карточка верная, знает только человек.
  if (twoCards) await emit(tx, 'client_cards', { dialogId: into, rowIds: [b.row_id!, a.row_id!] } satisfies CardsEvent);
  return parted;
}
/** Заявки и ожидания, которые вели разговор через этот адрес. Сами сообщения ещё в диалоге from. */
async function moveRequests(tx: Db, contactId: string, from: string, into: string): Promise<void> {
  const mine = tx`(select m.contact_id from client_messages m where m.request_id = r.id and m.dialog_id = ${from} order by m.at desc, m.id desc limit 1) = ${contactId}`;
  await tx`update timers t set payload = payload || jsonb_build_object('dialogId', ${into}::text) from requests r where r.id = t.request_id and t.done_at is null and t.kind = 'reply' and t.payload ->> 'dialogId' = ${from} and ${mine}`;
  await tx`update requests r set dialog_id = ${into} where dialog_id = ${from} and ${mine}`;
}
/**
 * Писали по @имени тому, с кем уже говорили (openAddress в modules/talk/dialogs.ts), а имя теперь у другого человека. У него будет свой диалог, и карточка, по которой писали, уходит к нему.
 * Прежний владелец имени остаётся со своей перепиской и, если ждал ответа, ждёт дальше.
 */
async function partNick(tx: Db, old: { id: string; dialog_id: string; label: string; last_in_at: Date | null; until: Date | null }, name: string): Promise<void> {
  const from = old.dialog_id;
  const [d] = await tx<{ id: string }[]>`insert into dialogs (name, row_id, assignee_id, assigned_at, team_id) select ${name || old.label}, row_id, assignee_id, assigned_at, team_id from dialogs where id = ${from} returning id`;
  await moveRequests(tx, old.id, from, d.id);
  await tx`update client_messages set dialog_id = ${d.id} where contact_id = ${old.id}`;
  await tx`update contacts set dialog_id = ${d.id}, last_in_at = null, until = null where id = ${old.id}`;
  await recount(tx, from, d.id, old.id);
  // Прежнему владельцу могли ответить, пока сообщение было в пути: тогда он уже не ждёт. А новый ещё ничего не писал, и ждать ему нечего.
  await tx`update dialogs set row_id = null, waiting_since = coalesce(waiting_since, (select min(m.waited_since) from client_messages m where m.contact_id = ${old.id}
    and not exists (select 1 from client_messages x where x.dialog_id = ${from} and not x.incoming and x.status <> 'failed' and x.at > m.at))) where id = ${from}`;
  await tx`update client_messages set waited_since = null where contact_id = ${old.id}`;
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${from}` });
  Object.assign(old, { dialog_id: d.id, last_in_at: null, until: null });
}
/** Сообщения одного адреса ушли из диалога from в диалог into: кто ждёт ответа и что было последним, теперь считается заново у обоих. */
async function recount(tx: Db, from: string, into: string, contactId: string): Promise<void> {
  const [a] = await tx<{ waiting_since: Date | null }[]>`select waiting_since from dialogs where id = ${from}`;
  const waits = (contact: Fragment) => tx<{ at: Date | null }[]>`select min(at) as at from client_messages where incoming and removed_at is null and at >= ${a.waiting_since} and ${contact}`;
  if (a.waiting_since) {
    const [[moved], [left]] = [await waits(tx`contact_id = ${contactId}`), await waits(tx`dialog_id = ${from}`)];
    await tx`update dialogs set waiting_since = ${left.at} where id = ${from}`;
    if (moved.at) await tx`update dialogs set waiting_since = least(coalesce(waiting_since, ${moved.at}), ${moved.at}), status = 'open' where id = ${into}`;
  }
  for (const id of [from, into]) {
    await tx`update dialogs d set last_at = m.at, last_out = not m.incoming, last_text = coalesce(nullif(left(regexp_replace(m.text, '\\s+', ' ', 'g'), 200), ''), d.last_text)
      from (select at, incoming, text from client_messages where dialog_id = ${id} order by at desc, id desc limit 1) m where d.id = ${id}`;
  }
}

/**
 * У клиента сменился адрес: сервис перевёл телефон на внутренний номер или мы узнали настоящий, написав первыми по телефону. Переписка остаётся той же.
 * Если по новому адресу уже есть своя, это один человек: сообщения сходятся вместе. false: прежнего адреса нет.
 */
export async function changeAddress(tx: Db, c: { channel: string; account?: string; from: string; to: string; label?: string; name?: string; phone?: string }): Promise<boolean> {
  const rule = await loadPhoneRule(tx);
  const kind = channels.get(c.channel)?.address ?? 'id';
  const account = c.account ?? '';
  const [from, to] = [plainAddress(kind, c.from, rule), plainAddress(kind, c.to, rule)];
  if (!to) throw bad('Не указан адрес клиента');
  for (const x of [from, to].sort()) await lockAddress(tx, c.channel, account, x);
  const list = await tx`select * from contacts where channel = ${c.channel} and account = ${account} and address in (${from}, ${to})`;
  const old = list.find((x) => x.address === from);
  if (!old) return false;
  const taken = from === to ? undefined : list.find((x) => x.address === to);
  const phone = c.phone ? phoneFrom(c.phone, rule) : null;
  const more = { name: clean(c.name, 200), label: clean(c.label, 200) };
  // По самому @имени клиент написать не может: время его слов стоит здесь, только если адрес завёл openAddress рядом с прежним.
  if (from !== to && from.startsWith('nick:') && old.last_in_at && taken?.dialog_id !== old.dialog_id) await partNick(tx, old as never, more.name);
  if (!taken) await tx`update contacts set address = ${to}, name = coalesce(nullif(${more.name}, ''), name), label = coalesce(nullif(${more.label}, ''), label), phone = coalesce(${phone}, phone) where id = ${old.id}`;
  else {
    const parted = old.dialog_id !== taken.dialog_id && (await joinDialogs(tx, old as never, taken.dialog_id));
    // Одно и то же сообщение могло прийти под обоими адресами.
    await tx`delete from client_messages m using client_messages x where m.contact_id = ${old.id} and x.contact_id = ${taken.id} and x.external_id = m.external_id`;
    await tx`update client_messages set contact_id = ${taken.id}, dialog_id = ${taken.dialog_id} where contact_id = ${old.id}`;
    await tx`update client_acts set contact_id = ${taken.id} where contact_id = ${old.id}`;
    await tx`update contacts set name = coalesce(nullif(${more.name}, ''), nullif(name, ''), ${old.name}), label = coalesce(nullif(${more.label}, ''), nullif(label, ''), ${old.label}), phone = coalesce(${phone}, phone, ${old.phone}),
      last_in_at = greatest(last_in_at, ${old.last_in_at}), until = greatest(until, ${old.until}) where id = ${taken.id}`;
    await tx`update dialogs set in_at = greatest(in_at, (select in_at from dialogs where id = ${old.dialog_id})) where id = ${taken.dialog_id}`;
    await tx`delete from contacts where id = ${old.id}`;
    if (parted) await recount(tx, old.dialog_id, taken.dialog_id, taken.id);
  }
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${taken?.dialog_id ?? old.dialog_id}` });
  return true;
}

/** Строки базы клиентов с таким телефоном, почтой или ником. phone: цифры с кодом страны. */
export async function findRows(db: Db, s: InboxSettings, by: { phone?: string | null; email?: string | null; nick?: string | null }): Promise<string[]> {
  if (!s.baseId) return [];
  const none = db`false`;
  const phone = by.phone && s.phoneField ? db`${phoneKeySql(db, db`r.data ->> ${s.phoneField}`, await loadPhoneRule(db))} = ${by.phone}` : none;
  const email = by.email && s.emailField ? db`lower(r.data ->> ${s.emailField}) = ${by.email}` : none;
  const nick = by.nick && s.nickField ? db`ltrim(lower(r.data ->> ${s.nickField}), '@') = ${by.nick}` : none;
  return (await db<{ id: string }[]>`select r.id from rows r where r.base_id = ${s.baseId} and r.deleted_at is null and (${phone} or ${email} or ${nick}) order by r.created_at limit 5`).map((r) => r.id);
}

/** О какой заявке сейчас идёт разговор: по последнему нашему сообщению, а если его не было, самая новая открытая. Заявка могла спросить и не своего клиента: пока она ждёт ответа, разговор о ней. */
async function talkingRequest(db: Db, dialogId: string): Promise<string | null> {
  const [r] = await db<{ id: string }[]>`select r.id from requests r
      left join lateral (select max(m.at) as at from client_messages m where m.request_id = r.id and m.dialog_id = ${dialogId} and not m.incoming) x on true
    where r.id in (select id from requests where dialog_id = ${dialogId} union select request_id from timers where kind = 'reply' and done_at is null and payload ->> 'dialogId' = ${dialogId})
      and r.status in ('active', 'error') order by x.at desc nulls last, r.created_at desc limit 1`;
  return r?.id ?? null;
}

/**
 * К какой заявке относится ответ, если её не назвали. Клиент ждёт его там, где спросил: в той же заявке, даже закрытой, или в общей переписке кабинета.
 * Если после его слов появилась новая заявка, разговор уже о ней.
 */
async function answeredRequest(db: Db, dialogId: string, contact: { id: string; channel: string }, replyTo: string | null): Promise<string | null> {
  const [last] = await db<{ request_id: string | null; newer: boolean }[]>`select m.request_id, exists (select 1 from requests r where r.dialog_id = ${dialogId} and r.status in ('active', 'error') and r.created_at > m.at) as newer
    from client_messages m where m.dialog_id = ${dialogId} and m.kind = 'text' and ${replyTo ? db`m.id = ${replyTo}` : db`m.contact_id = ${contact.id} and m.incoming`} order by m.at desc limit 1`;
  // Кабинет сам говорит, где написано сообщение. В остальных каналах пустая заявка значит только «неизвестно».
  if (last && (replyTo || !last.newer) && (last.request_id || contact.channel === 'portal')) return last.request_id;
  return talkingRequest(db, dialogId);
}

// ——— Отправка ———

export interface NewMessage {
  dialogId: string;
  /** Не выбран: туда, откуда клиент писал в последний раз. */
  contactId?: string | null;
  text: string;
  files?: string[];
  /** id сообщения этого же диалога. */
  replyTo?: string | null;
  userId: string | null;
  requestId?: string | null;
  stepId?: string | null;
  /** Настоящий текст, если в нём есть секрет для клиента. В text вместо секрета точки: его увидят в переписке. */
  sealed?: string | null;
  /** Вернётся каналу в Outgoing.meta: тема письма, оформление. Секретам здесь не место. */
  meta?: Record<string, Json>;
  /** Это рассылка: шаг в «Для каждой строки» или запуск процесса сразу по многим строкам. В канал «по одному» она не уйдёт. */
  many?: boolean;
  /** Пишет программа по ключу или ИИ-агент, хоть и от имени сотрудника. Без сотрудника так и считается. */
  robot?: boolean;
  /** Одобренный сервисом шаблон из Channel.templates вместо текста. */
  template?: { id: string; values: string[] } | null;
  /** Метка нажатия: у каждого нового сообщения своя. С той же меткой второе не появится, даже если нажали дважды или ответ сервера потерялся и запрос повторили. */
  press?: string;
}
const howOf = (m: Pick<NewMessage, 'many' | 'robot' | 'userId' | 'template'>): How => ({ many: m.many, robot: m.robot ?? !m.userId, template: !!m.template });
/** Адреса диалога, на которые можно писать. Первым тот, откуда клиент писал последним. */
const places = async (db: Db, dialogId: string, requestId: string | null): Promise<Place[]> => (await db<Place[]>`select c.id, c.channel, c.account, c.last_in_at, c.until from contacts c
    left join lateral (select max(m.at) as at from client_messages m where m.contact_id = c.id and m.incoming and m.request_id = ${requestId}) x on true
  where c.dialog_id = ${dialogId} order by x.at desc nulls last, c.last_in_at desc nulls last, c.created_at desc`).filter((c) => channels.get(c.channel)?.send);
/** Процесс принёс и текст, и шаблон на запас. Куда отправить шаблон. null: обычный текст примут, и шаблон не нужен. */
export async function templateContact(db: Db, dialogId: string, requestId: string | null, how: How, channel: string): Promise<string | null> {
  const open = await places(db, dialogId, requestId);
  for (const c of open) if (!(await refusal(db, c, { ...how, template: false }))) return null;
  for (const c of open) if (c.channel === channel && !(await refusal(db, c, { ...how, template: true }))) return c.id;
  return null;
}
/** Куда уйдёт ответ по умолчанию: туда, где клиент писал последним и где ответ сейчас примут. Не примут нигде: туда, где писал последним. */
export async function replyContact(db: Db, dialogId: string, requestId: string | null = null, how: How = {}): Promise<string | null> {
  const open = await places(db, dialogId, requestId);
  for (const c of open) if (!(await refusal(db, c, how))) return c.id;
  return open[0]?.id ?? null;
}
const templateFor = async (db: Db, channel: Channel, account: string, wanted: { id: string; values: string[] }): Promise<{ text: string; meta: NonNullable<Outgoing['template']> }> => {
  const t = (await channel.templates?.(db, account))?.find((x) => x.id === wanted.id);
  if (!t) throw nowhere('Такого шаблона у этого подключения нет. Обновите список шаблонов');
  const values = t.fields.map((_, i) => clean(wanted.values[i], 1000));
  const empty = t.fields.find((_, i) => !values[i]);
  if (empty !== undefined) throw nowhere(tr('Шаблон не заполнен до конца: впишите «{name}»', { name: empty }));
  return { text: templateText(t.text, values), meta: { id: t.id, lang: t.lang, values } };
};

/** Можно ли сейчас написать по этому адресу. Нельзя: понятный отказ. Возвращает, считается ли это письмом незнакомому: такие канал «по одному» считает за сутки. */
async function allowed(tx: Db, place: Place, how: How): Promise<boolean> {
  const channel = channels.get(place.channel);
  const cold = !!channel?.oneByOne && (await isCold(tx, place));
  // Двое пишут новым людям одновременно: предел за сутки считается по очереди.
  if (cold) await tx`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['cold', place.channel, place.account])}, 1010))`;
  const no = await refusal(tx, place, how);
  if (no || !channel) throw nowhere(no!.text);
  return cold;
}

/** Ставит сообщение клиенту в очередь. Единственный путь наружу: внутреннее обсуждение лежит в другой таблице и сюда попасть не может. */
export async function queueMessage(tx: Db, m: NewMessage): Promise<{ id: string; contactId: string }> {
  const [dialog] = await tx`select id, waiting_since from dialogs where id = ${m.dialogId} for update`;
  if (!dialog) throw missing('Такого диалога нет');
  const [had] = m.press ? await tx<{ id: string; contact_id: string }[]>`select id, contact_id from client_messages where dialog_id = ${m.dialogId} and not incoming and meta ->> 'press' = ${m.press} and user_id is not distinct from ${m.userId} limit 1` : [];
  if (had) return { id: had.id, contactId: had.contact_id };
  const how = howOf(m);
  const contactId = m.contactId ?? (await replyContact(tx, m.dialogId, m.requestId ?? null, how));
  if (!contactId) throw nowhere('Ответить некуда: ни один канал этого клиента не принимает сообщения');
  const [contact] = await tx`select * from contacts where id = ${contactId} and dialog_id = ${m.dialogId}`;
  if (!contact) throw bad('Этот адрес не из диалога с клиентом');
  const cold = await allowed(tx, contact as unknown as Place, how);
  const channel = channels.get(contact.channel)!;
  const template = m.template ? await templateFor(tx, channel, contact.account, m.template) : null;
  const text = template?.text ?? clean(m.text, 100_000);
  const files = [...new Set(m.files ?? [])];
  if (!text && !files.length) throw bad('Напишите сообщение');
  const sealed = m.sealed ? clean(m.sealed, 100_000) : null;
  if (Math.max(textSize(text), textSize(sealed ?? '')) > channel.limits.text) throw bad(tr('Сообщение слишком длинное для канала «{name}»: не больше {n} {n|знака|знаков|знаков}', { name: tr(channel.name), n: channel.limits.text }));
  if (files.length > channel.limits.files) throw bad(tr('К сообщению в канале «{name}» можно приложить не больше {n} {n|файла|файлов|файлов}', { name: tr(channel.name), n: channel.limits.files }));
  if (files.length) {
    const inner = await tx`select 1 from talk_files where file_id = any(${files}::uuid[]) and own limit 1`;
    if (inner.length) throw bad('Этот файл из внутреннего обсуждения. Если клиенту можно его видеть, загрузите файл заново');
    const found = await tx<{ name: string; size: number }[]>`select name, size from files where id = any(${files}::uuid[])`;
    if (found.length < files.length) throw bad('Одного из файлов больше нет. Загрузите его заново');
    const big = found.find((f) => f.size > channel.limits.fileSize);
    if (big) throw bad(tr('Файл «{file}» слишком большой для канала «{name}»', { file: big.name, name: tr(channel.name) }));
  }
  if (m.replyTo) {
    const [quoted] = await tx`select 1 from client_messages where id = ${m.replyTo} and dialog_id = ${m.dialogId}`;
    if (!quoted) throw bad('Сообщения, на которое вы отвечаете, в этом диалоге нет');
  }
  const [saved] = await tx<{ id: string }[]>`insert into client_messages ${tx({
    dialog_id: m.dialogId, contact_id: contactId, incoming: false, text, user_id: m.userId, request_id: m.requestId ?? (await answeredRequest(tx, m.dialogId, contact as never, m.replyTo ?? null)), step_id: m.stepId ?? null, reply_to: m.replyTo ?? null, status: 'queued', cold, waited_since: dialog.waiting_since, meta: tx.json({ ...m.meta, ...(template ? { template: template.meta } : {}), ...(m.press ? { press: m.press } : {}) } as never),
  })} returning id`;
  if (sealed) await tx`insert into sealed_messages (message_id, value) values (${saved.id}, ${sealSecret(sealed)})`;
  await keepFiles(tx, saved.id, files);
  await tx`update dialogs set status = 'open', waiting_since = null, last_at = now(), last_out = true, last_text = ${await brief(tx, text, files)} where id = ${m.dialogId}`;
  // Ответили, значит прочитали: клиент увидит обе галочки.
  await queueRead(tx, contactId, m.userId);
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${m.dialogId}` });
  return { id: saved.id, contactId };
}
/**
 * Отправить ещё раз то, что не ушло. Решает человек: сообщение могло дойти. Правила те же, что у нового сообщения: пока оно лежало, окно ответа могло закрыться, а разрешение писать первыми пропасть.
 * robot: просит программа по ключу или ИИ-агент.
 */
export async function retryMessage(tx: Db, id: string, o: { robot?: boolean } = {}): Promise<void> {
  // В том же порядке, что и queueMessage: сначала диалог.
  const [dialog] = await tx<{ id: string; waiting_since: Date | null }[]>`select id, waiting_since from dialogs where id = (select dialog_id from client_messages where id = ${id}) for update`;
  const [m] = await tx`select * from client_messages where id = ${id} and status = 'failed' and removed_at is null and not incoming for update`;
  if (!m) throw bad('Повторить можно только сообщение, которое не ушло');
  const [contact] = await tx`select * from contacts where id = ${m.contact_id}`;
  const cold = await allowed(tx, contact as unknown as Place, { robot: o.robot, template: !!m.meta.template });
  // created_at у нашего сообщения: когда его поставили в очередь. По нему считаются срок ожидания и предел первых сообщений за сутки.
  await tx`update client_messages set status = 'queued', error = null, attempts = 0, next_at = now(), created_at = now(), cold = ${cold}, waited_since = coalesce(waited_since, ${dialog.waiting_since}) where id = ${id}`;
  // Ответ снова в пути. Если клиент с тех пор написал ещё, он по-прежнему ждёт.
  await answeredBy(tx, id);
  await emit(tx, 'push', { userIds: 'all', topic: `inbox:${m.dialog_id}` });
}

/** Сообщение ушло или уходит: ждут ответа только те слова клиента, что написаны после него. */
export async function answeredBy(tx: Db, messageId: string): Promise<void> {
  await tx`update dialogs d set waiting_since = (select min(x.at) from client_messages x where x.dialog_id = d.id and x.incoming and x.removed_at is null and (x.kind = 'text' or coalesce((x.call ->> 'missed')::boolean, false)) and x.at > m.at)
    from client_messages m where m.id = ${messageId} and d.id = m.dialog_id and d.waiting_since is not null and d.waiting_since <= m.at`;
}
/** Ответ не ушёл, а других после слов клиента не было: он снова ждёт, и с того же времени. true: диалог вернулся в «Без ответа». */
export async function stillWaits(tx: Db, dialogId: string): Promise<boolean> {
  return (await tx`update dialogs d set waiting_since = x.since from (select min(m.waited_since) as since from client_messages m where m.dialog_id = ${dialogId} and not m.incoming and m.status = 'failed'
      and m.at > coalesce((select max(o.at) from client_messages o where o.dialog_id = ${dialogId} and not o.incoming and o.status <> 'failed'), '-infinity')) x
    where d.id = ${dialogId} and d.status = 'open' and x.since is not null and (d.waiting_since is null or d.waiting_since > x.since) returning 1`).length > 0;
}

const RANK = ['queued', 'sending', 'failed', 'sent', 'delivered', 'read'];
/** Наше же сообщение могло вернуться от сервиса раньше, чем мы записали его номер: тогда в переписке их два. Остаётся то, которое написано в CRM. */
async function dropEcho(tx: Db, id: string, externalId: string | null | undefined): Promise<void> {
  if (externalId) await tx`delete from client_messages x using client_messages m where m.id = ${id} and x.contact_id = m.contact_id and x.external_id = ${externalId} and x.id <> m.id and not x.incoming and x.user_id is null and x.step_id is null`;
}
/** Сообщение ушло: настоящий текст с секретом больше не нужен, а заявка, которая этого ждала, идёт дальше. revived: его уже считали неотправленным. */
async function gone(tx: Db, m: { id: string; request_id: string | null; step_id: string | null }, revived = false): Promise<void> {
  await tx`delete from sealed_messages where message_id = ${m.id}`;
  if (revived) await emit(tx, 'client_revived', { messageId: m.id });
  if (m.step_id && (await tx`select 1 from timers where request_id = ${m.request_id} and step_id = ${m.step_id} and kind = 'sent' and done_at is null limit 1`).length) await emit(tx, 'client_sent', { messageId: m.id });
}
interface News {
  channel: string;
  account?: string;
  address?: string;
  /** id сообщения CRM (Outgoing.id). Нужен, когда о судьбе узнали раньше, чем номер сервиса записан: externalId тогда запомнится. */
  id?: string;
  externalId?: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  error?: string;
  /** Прочитано или доставлено и всё, что мы писали этому клиенту раньше. */
  before?: boolean;
  /** Речь об одной части сообщения: остальные могли дойти раньше. Поэтому failed действует и после «доставлено» с «прочитано». */
  part?: boolean;
}
/** Канал узнал судьбу сообщения. false: такого сообщения нет. Статус не идёт назад: «прочитано» не станет «доставлено», а отказ после доставки бывает только у части сообщения. */
export async function setStatus(tx: Db, s: News): Promise<boolean> {
  const id = s.id && /^[0-9a-f-]{36}$/i.test(s.id) ? s.id : null;
  if (!id && !s.externalId) return false;
  const [m] = await tx`select m.id, m.status, m.dialog_id, m.contact_id, m.external_id, m.request_id, m.step_id, m.at from client_messages m join contacts c on c.id = m.contact_id
    where c.channel = ${s.channel} and ${id ? tx`m.id = ${id}` : tx`m.external_id = ${s.externalId!}`} and not m.incoming ${s.account === undefined ? tx`` : tx`and c.account = ${s.account}`}
      ${s.address === undefined ? tx`` : tx`and c.address = ${plainAddress(channels.get(s.channel)?.address ?? 'id', s.address, await loadPhoneRule(tx))}`} order by m.at desc limit 1 for update of m`;
  if (!m) return false;
  if (id && s.externalId && m.external_id !== s.externalId) {
    await dropEcho(tx, id, s.externalId);
    await tx`update client_messages set external_id = ${s.externalId} where id = ${id}`;
  }
  if (s.before && s.status !== 'failed') {
    const older = s.status === 'read' ? ['sent', 'delivered'] : ['sent'];
    await tx`update client_messages set status = ${s.status} where contact_id = ${m.contact_id} and not incoming and at < ${m.at} and status = any(${older})`;
  }
  const back = s.status === 'failed' ? !s.part && ['delivered', 'read'].includes(m.status) : RANK.indexOf(s.status) <= RANK.indexOf(m.status);
  if (!back) {
    const error = s.status === 'failed' ? clean(s.error, 500) || tr('Канал не доставил сообщение') : null;
    // Отправку отменили, а сообщение всё-таки дошло: в переписке оно снова видно, и удалить его можно у клиента.
    await tx`update client_messages set status = ${s.status}, error = ${error}, why = ${error === null ? null : tx.json(phraseOf(error) as never)}, removed_at = ${m.status === 'failed' && !error ? null : tx`removed_at`} where id = ${m.id}`;
    if (s.status === 'failed') {
      // Об этом сообщении уже сказали: меняется только причина.
      if (m.status !== 'failed') await emit(tx, 'client_failed', { messageId: m.id });
    } else if (['queued', 'sending', 'failed'].includes(m.status)) await gone(tx, m as never, m.status === 'failed');
  }
  if (!back || s.before) await emit(tx, 'push', { userIds: 'all', topic: `inbox:${m.dialog_id}` });
  return true;
}

/** Отдаёт сообщение каналу. Другого способа вызвать send нет: в пробной копии канал ничего не отправляет. */
async function hand(db: Db, channel: Channel, m: Outgoing, contactId: string): Promise<Sent> {
  return outside<Sent>(db, async () => {
    // Вместо секрета здесь точки, как и в переписке.
    const [own] = await db<{ text: string }[]>`select text from client_messages where id = ${m.id}`;
    const subject = Object.values(m.meta).map((x) => (typeof x === 'object' && x !== null && 'subject' in x ? String(x.subject) : '')).find(Boolean);
    return {
      kind: 'message', to: [m.name, m.address].filter(Boolean).join(', '), title: [tr(channel.name), subject].filter(Boolean).join(': '),
      body: [own?.text ?? m.text, ...m.files.map((f) => tr('Файл: {name}', { name: f.name }))].filter(Boolean).join('\n'), requestId: m.requestId, contactId,
    };
  }, async () => (await channel.send!(m)) ?? {}, () => ({ externalId: `copy-${m.id}`, status: 'delivered' }));
}
/** Мимо очереди и переписки: код входа или согласия, который сотрудники видеть не должны. Через канал «по одному» коды не ходят: это та же рассылка незнакомым. */
export async function sendVia(db: Db, channel: Channel, m: Outgoing, contactId: string): Promise<Sent> {
  if (channel.oneByOne) throw new ChannelError(tr('Коды и ссылки через «{name}» не отправляются', { name: tr(channel.name) }), { fatal: true });
  const no = await codeRefusal(db, contactId);
  if (no !== null) throw new ChannelError(no, { fatal: true });
  return hand(db, channel, m, contactId);
}
/** Почему код сюда сейчас не дойдёт: отправка стоит, подключение отключено или вышел срок ответа. null: дойдёт. Очереди у кода нет, ждать он не может. */
export async function codeRefusal(db: Db, contactId: string): Promise<string | null> {
  const [c] = await db<Place[]>`select id, channel, account, last_in_at, until from contacts where id = ${contactId}`;
  if (!c) return tr('Чата с клиентом больше нет');
  const no = (await refusal(db, c, { robot: true }))?.text;
  if (no !== undefined) return no;
  const why = await standing(db, c);
  return why && told(why);
}

// ——— Очередь. У каждого подключения она своя: номер без связи не задерживает почту ———

/** Столько отправок процесс ведёт разом. Дальше каждому подключению достаётся по одной, но достаётся всегда. */
const AT_ONCE = 32;
const MOST = 20;
/** Сколько ждать канал, в миллисекундах. Меняют это только тесты. */
export const patience = {
  send: 90_000,
  /** На каждый файл сверх общего времени. Ещё к нему прибавляется дорога по медленной связи, 256 КБ в секунду. */
  file: 60_000,
  /** Время вышло, и канал об этом знает: столько ждём, пока он закончит начатое. */
  grace: 15_000,
  /** Сколько повтор ждёт прежнюю отправку, которая зависла. */
  stray: 10 * 60_000,
};
const LONGEST = 30 * 60_000;
/** Сколько миллисекунд ждать отправку с такими файлами. */
export const timeFor = (files: { size: number }[]): number => Math.ceil(Math.min(LONGEST, files.reduce((ms, f) => ms + patience.file + f.size / 256, patience.send)));
/** Паузы между попытками, в секундах. После последней сообщение считается неотправленным. */
export const PAUSES = [5, 30, 120, 600, 1800];
/** Подключение не работает: через столько секунд проверяем его очередь снова. */
const HOLD = 15;
interface Lane {
  channel: string;
  account: string;
}
const laneOf = (x: Lane): string => JSON.stringify([x.channel, x.account]);
/** Счёт подключения в таблице hits. channel: сколько ушло за эту минуту, channel-stood: until у него минута после того, как очередь в последний раз стояла. */
const hitOf = (name: 'channel' | 'channel-stood', x: Lane): string => `${name}:${x.channel}:${x.account}`.slice(0, 300);
const busy = new Map<string, { lane: string; work: Promise<void> }>();
/** Ждёт начатые отправки: нужна тестам и остановке сервера. */
export const channelsIdle = async (): Promise<void> => void (await Promise.all([...busy.values()].map((x) => x.work)));
/** Время вышло, сообщение помечено неотправленным, а канал всё ещё его отправляет. Повтор подождёт: иначе клиент получит то же самое дважды. */
const stray = new Set<string>();
export const busyIds = (): string[] => [...busy.keys(), ...stray];
/** Начинает дело, если у подключения есть место. */
export function begin(id: string, lane: Lane, work: () => Promise<void>): void {
  const key = laneOf(lane);
  const mine = [...busy.values()].filter((x) => x.lane === key).length;
  if (mine >= (busy.size < AT_ONCE ? Math.min(MOST, channels.get(lane.channel)?.atOnce ?? 8) : 1)) return;
  busy.set(id, { lane: key, work: work().catch((e) => console.error(tr('Отправка клиенту:'), faultOf(e))).finally(() => busy.delete(id)) });
}
/** Почему подключение сейчас не отправляет. null: отправляет. */
export async function standing(db: Db, x: Lane): Promise<Phrase | null> {
  const shut = offLimits(channels.get(x.channel));
  if (shut !== null) return phraseOf(shut);
  const a = await findAccount(db, x.channel, x.account);
  if (a?.paused_at) return a.paused_why ?? { text: '' };
  const alive = config.sandbox ? true : ((await channels.get(x.channel)?.alive?.(db, x.account)) ?? true);
  return alive === true ? null : phraseOf(alive);
}
/** Дольше канал не ждём: завис он или нет, другие сообщения этого клиента стоять не должны. */
export async function inTime<T>(work: Promise<T>, late: () => ChannelError, limit = patience.send): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const no = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(late()), limit);
  });
  return Promise.race([no, work]).finally(() => clearTimeout(timer));
}
export interface Failure {
  text: string;
  why: Phrase;
  /** Секунд до новой попытки. null: больше не пробуем. */
  pause: number | null;
  /** Паузу назначил сам сервис: попытка не считается. */
  free: boolean;
}
/** Отложенное ждёт не дольше срока, который выбрала компания: виноват ключ, предел сервиса или наш сервер, клиенту всё равно. */
export const tooOld = async (db: Db, since: Date): Promise<boolean> => since.getTime() < Date.now() - (await choiceOf(db, 'holdHours')) * 3_600_000;
/** С какого времени сообщение ждёт. Пока очередь уходит по пределу за минуту, срок считается заново: meta.inTurn. m: таблица client_messages. */
const waitsFrom = (db: Db) => db`greatest(m.created_at, (m.meta ->> 'inTurn')::timestamptz)`;
const IN_TURN = mark('Сообщений накопилось много, и они уходят по очереди');
/**
 * Сколько сообщений только что написали: так узнаём рассылку. Накопленное, пока очередь стояла, не в счёт: остановку снял человек, а обрыв связи и просьба сервиса подождать рассылкой не бывают.
 * Отправленное с телефона через очередь не шло, попыток у него нет.
 */
const justWritten = async (db: Db, x: Lane): Promise<number> => (await db<{ n: number }[]>`select count(*)::int as n from client_messages m join contacts c on c.id = m.contact_id where c.channel = ${x.channel} and c.account = ${x.account} and not m.incoming and (m.attempts > 0 or m.status in ('queued', 'sending'))
  and m.created_at > greatest(now() - interval '1 minute', (select until - interval '1 minute' from hits where key = ${hitOf('channel-stood', x)}))`)[0].n;
/** Предел за минуту кончился, а на рассылку это не похоже. Всё, что ждёт в очереди подключения, ждёт следующей минуты, и первым снова пойдёт самое старое. Срок ожидания, который уже вышел, это не продлевает. */
async function nextMinute(sql: Sql, id: string, x: Lane): Promise<void> {
  const text = tr(IN_TURN);
  await record(sql, async (tx) => {
    const hours = await choiceOf(tx, 'holdHours');
    await tx`update client_messages set status = 'queued', attempts = attempts - 1 where id = ${id} and status = 'sending'`;
    const list = await tx<{ was: string | null }[]>`with x as (select m.id, m.error from client_messages m join contacts c on c.id = m.contact_id where c.channel = ${x.channel} and c.account = ${x.account} and m.status = 'queued' and (m.id = ${id} or (m.attempts = 0 and m.next_at <= now())) for update of m skip locked)
      update client_messages m set error = ${text}, why = ${tx.json({ text: IN_TURN })}, next_at = coalesce((select until from hits where key = ${hitOf('channel', x)}), now()),
        meta = case when ${waitsFrom(tx)} < now() - make_interval(hours => ${hours}) then m.meta else m.meta || jsonb_build_object('inTurn', now()) end from x where m.id = x.id returning x.error as was`;
    if (list.some((m) => m.was !== text)) await emit(tx, 'push', { userIds: 'all', topic: 'inbox' });
  });
}
const NO_LINK = mark('Нет связи с каналом');
export function failureOf(e: unknown, channel: string, attempts: number): Failure {
  const known = e instanceof ChannelError ? e : null;
  if (!known) console.error(tr('Канал {channel}:', { channel }), faultOf(e));
  return { text: known?.message ?? tr('Нет связи с каналом'), why: known?.phrase ?? { text: NO_LINK }, pause: known?.fatal ? null : (known?.retryAfter ?? PAUSES[attempts - 1] ?? null), free: known?.retryAfter != null };
}

/** Итог отправки записываем до конца: помешала соседняя работа с базой, пробуем ещё. Иначе ушедшее сообщение показалось бы потерянным. */
async function record(sql: Sql, work: (tx: Db) => Promise<void>): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return void (await sql.begin(work));
    } catch (e) {
      if (i >= 4 || !['40P01', '40001', '55P03'].includes(String((e as { code?: unknown }).code))) throw e;
      await sleep(50 * 2 ** i);
    }
  }
}
async function deliver(sql: Sql, id: string): Promise<void> {
  // Отметка ставится до отправки: второй процесс сервера это сообщение уже не возьмёт.
  const [m] = await sql`with x as (select id from client_messages where id = ${id} and status = 'queued' and next_at <= now() for update skip locked)
    update client_messages m set status = 'sending', attempts = attempts + 1, next_at = now() + interval '3 minutes' from x where m.id = x.id returning m.*, ${waitsFrom(sql)} as since`;
  if (!m) return;
  const [c] = await sql`select * from contacts where id = ${m.contact_id}`;
  const channel = channels.get(c.channel);
  let sent: Sent = {};
  let failure: Failure | null = null;
  const finish = (to: Finish) => settle(sql, m as never, c as never, to);
  try {
    if (!channel?.send) throw new ChannelError(tr('Канал отключён'), { fatal: true });
    if (!channel.patient && (await tooOld(sql, m.since))) {
      // Ждало из-за ключа: что с ним делать, знает администратор, а не тот, кто отвечал клиенту.
      const broken = await findAccount(sql, c.channel, c.account);
      const why: Phrase | string = broken?.status === 'error' ? DOWN(broken.name) : (m.why ?? m.error ?? '');
      throw new ChannelError(why ? tr('Сообщение ждало отправки слишком долго и уже могло устареть. Проверьте его и нажмите «Повторить». {why}', { why }) : tr('Сообщение ждало отправки слишком долго и уже могло устареть. Проверьте его и нажмите «Повторить»'), { fatal: true });
    }
    // Модуль объявил канал «по одному», а подключение в настройках не заводили: предел отправки действует и на него.
    const a = channel.oneByOne ? await sql.begin((tx) => ensureAccount(tx, c.channel, c.account, [tr(channel.name), c.account].filter(Boolean).join(', '))) : await findAccount(sql, c.channel, c.account);
    if (a?.archived_at) throw new ChannelError(tr('Подключение «{name}» отключено, и писать через него нельзя', { name: a.name }), { fatal: true });
    // Считаем сообщения, а не попытки: то, что сервис попросил повторить, рассылкой не становится. Человек нажал «Повторить»: это снова новое, и created_at у него другой.
    const counted = `channel-message:${id}:${m.created_at.getTime()}`;
    const fresh = !!a && channel.oneByOne && (await nthTime(sql, counted, 86_400)) === 1;
    if (a && fresh && (await nthTime(sql, hitOf('channel', c as never), 60)) > a.per_minute) {
      // Оно не ушло и в свою минуту считается заново: иначе остаток очереди прошёл бы без предела.
      await sql`delete from hits where key = ${counted}`;
      if ((await justWritten(sql, c as never)) <= a.per_minute) return await nextMinute(sql, id, c as never);
      await pauseAccount(sql, a, phrase('За минуту ушло больше сообщений, чем разрешено этому подключению: {n}. Проверьте, что это не рассылка, и включите отправку снова', { n: a.per_minute }));
      throw new ChannelError(tr('Отправка остановлена'), { retryAfter: 0 });
    }
    const files = await sql`select f.id, f.name, f.mime, f.size, f.path from client_files x join files f on f.id = x.file_id where x.message_id = ${id} order by x.position`;
    const [quoted] = m.reply_to ? await sql`select external_id from client_messages where id = ${m.reply_to}` : [];
    const [last] = await sql`select external_id, meta from client_messages where contact_id = ${m.contact_id} and incoming and kind = 'text'
      order by id = ${m.reply_to} desc nulls last, request_id = ${m.request_id} desc nulls last, at desc limit 1`;
    const [hidden] = await sql<{ value: Buffer }[]>`select value from sealed_messages where message_id = ${id}`;
    const limit = timeFor(files as unknown as { size: number }[]);
    if (files.length) await sql`update client_messages set next_at = now() + make_interval(secs => ${Math.ceil((limit + patience.grace) / 1000) + 90}) where id = ${id} and status = 'sending'`;
    const time = new AbortController();
    const stop = setTimeout(() => time.abort(), limit);
    const work = hand(sql, channel, {
      id, address: c.address, account: c.account, name: c.name, text: hidden ? openSecret(hidden.value) : m.text, replyTo: quoted?.external_id ?? null, last: last ? { externalId: last.external_id, meta: last.meta } : null, meta: m.meta, requestId: m.request_id, userId: m.user_id, template: m.meta.template ?? null,
      files: files.map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, open: () => createReadStream(resolve(config.dataDir, 'files', f.path)) })), signal: time.signal,
    }, c.id).finally(() => clearTimeout(stop));
    sent = await inTime(work, () => {
      // Канал не послушался и всё ещё отправляет. Дойдёт: в переписке это появится, а повтор до тех пор подождёт.
      stray.add(id);
      void Promise.race([work.then((late) => finish({ sent: late, failure: null, late: true })), sleep(patience.stray, undefined, { ref: false })]).catch(() => {}).finally(() => stray.delete(id));
      return new ChannelError(tr('Канал не ответил вовремя, и неизвестно, дошло ли сообщение. Проверьте и нажмите «Повторить»'), { fatal: true });
    }, limit + patience.grace);
  } catch (e) {
    failure = failureOf(e, c.channel, m.attempts);
  }
  await finish({ sent, failure });
}
interface Finish {
  sent: Sent;
  failure: Failure | null;
  /** Итог пришёл, когда сообщение уже пометили неотправленным. */
  late?: boolean;
}
/** Записывает, чем кончилась отправка. */
async function settle(sql: Sql, m: { id: string; dialog_id: string }, c: { channel: string; account: string; address: string }, { sent, failure, late }: Finish): Promise<void> {
  const { id } = m;
  const flying = late ? ['sending', 'failed', 'queued'] : ['sending'];
  await record(sql, async (tx) => {
    if (!failure) {
      if (sent.address) {
        await changeAddress(tx, { channel: c.channel, account: c.account, from: c.address, to: sent.address, label: sent.label, name: sent.name, phone: sent.phone });
        // По настоящему адресу этот человек уже мог ждать ответа: это сообщение и есть ответ. Не дойдёт: stillWaits вернёт его в «Без ответа». А отказ иногда приходит раньше этой записи.
        const [live] = await tx`update client_messages m set waited_since = coalesce(m.waited_since, case when d.waiting_since <= m.at then d.waiting_since end) from dialogs d where m.id = ${id} and d.id = m.dialog_id and m.status <> 'failed' returning 1 as ok`;
        if (live) await answeredBy(tx, id);
      }
      await dropEcho(tx, id, sent.externalId);
      // Номер запоминаем, даже если о судьбе сообщения канал успел рассказать раньше: setStatus({ id }).
      await tx`update client_messages m set external_id = case when ${sent.externalId ?? null}::text is null or exists (select 1 from client_messages x where x.contact_id = m.contact_id and x.external_id = ${sent.externalId ?? null} and x.id <> m.id) then external_id else ${sent.externalId ?? null} end where id = ${id}`;
      if (sent.later) await tx`update client_messages set next_at = now() + make_interval(mins => ${sent.later}), error = null where id = ${id} and status = 'sending'`;
      else {
        const [now] = await tx`update client_messages set status = ${sent.status ?? 'sent'}, error = null, removed_at = case when status = 'failed' then null else removed_at end where id = ${id} and status = any(${flying}) returning id, request_id, step_id`;
        if (now) await gone(tx, now as never, late);
      }
    }
    else if (failure.pause !== null) await tx`update client_messages set status = 'queued', error = ${failure.text}, why = ${tx.json(failure.why as never)}, attempts = attempts - ${failure.free ? 1 : 0}, next_at = now() + make_interval(secs => ${failure.pause}) where id = ${id} and status = 'sending'`;
    else {
      const [now] = await tx`update client_messages set status = 'failed', error = ${failure.text}, why = ${tx.json(failure.why as never)} where id = ${id} and status = 'sending' returning id`;
      if (now) await emit(tx, 'client_failed', { messageId: id });
    }
    await emit(tx, 'push', { userIds: 'all', topic: `inbox:${m.dialog_id}` });
  });
}

/** Подключение не отправляет: его сообщения ждут с понятной причиной и попыток не тратят. Срок ожидания решает компания. */
async function holdBack(sql: Sql, lane: Lane, ids: string[], why: Phrase): Promise<void> {
  const text = told(why);
  await sql.begin(async (tx) => {
    const hours = await choiceOf(tx, 'holdHours');
    await tx`insert into hits (key, n, until) values (${hitOf('channel-stood', lane)}, 1, now() + interval '1 minute') on conflict (key) do update set until = excluded.until`;
    const list = await tx<{ id: string; status: string; dialog_id: string; was: string | null }[]>`with x as (select id, error from client_messages where id = any(${ids}::uuid[]) and status = 'queued' for update skip locked)
      update client_messages m set error = ${text}, why = ${tx.json(why as never)}, next_at = now() + make_interval(secs => ${HOLD}), status = case when ${waitsFrom(tx)} < now() - make_interval(hours => ${hours}) then 'failed' else 'queued' end from x where m.id = x.id returning m.id, m.status, m.dialog_id, x.error as was`;
    for (const m of list) {
      if (m.status === 'failed') await emit(tx, 'client_failed', { messageId: m.id });
      if (m.status === 'failed' || m.was !== text) await emit(tx, 'push', { userIds: 'all', topic: `inbox:${m.dialog_id}` });
    }
  });
}

const LOST = mark('Связь прервалась во время отправки, и неизвестно, дошло ли сообщение. Проверьте и нажмите «Повторить»');
/** Начинает отправку и сразу отпускает очередь событий: медленный канал не задерживает остальную работу. */
export async function channelTick(sql: Sql): Promise<void> {
  // Отметка и событие пишутся вместе: сервер мог упасть между ними, и заявка ждала бы судьбы сообщения вечно.
  await sql.begin(async (tx) => {
    const lost = await tx<{ id: string }[]>`update client_messages set status = 'failed', error = ${tr(LOST)}, why = ${tx.json({ text: LOST })}
      where status = 'sending' and next_at < now() and id <> all(${busyIds()}::uuid[]) returning id`;
    for (const { id } of lost) await emit(tx, 'client_failed', { messageId: id });
  });
  // Сообщения одному адресу уходят по порядку: следующее ждёт, пока решится судьба прошлого. Каждое подключение берёт из своей очереди.
  const due = await sql<(Lane & { id: string })[]>`select id, channel, account from (select m.id, m.next_at, c.channel, c.account, row_number() over (partition by c.channel, c.account order by m.next_at, m.id) as n
      from client_messages m join contacts c on c.id = m.contact_id where m.status = 'queued' and m.next_at <= now() and m.id <> all(${busyIds()}::uuid[])
        and not exists (select 1 from client_messages x where x.contact_id = m.contact_id and x.status in ('queued', 'sending') and x.id < m.id and x.id <> all(${[...stray]}::uuid[]))) q where n <= ${MOST} order by next_at, id`;
  for (const list of Map.groupBy(due, laneOf).values()) {
    const why = await standing(sql, list[0]);
    if (why !== null) await holdBack(sql, list[0], list.map((m) => m.id), why);
    else for (const m of list) begin(m.id, m, () => deliver(sql, m.id));
  }
  await deliverActs(sql);
}
