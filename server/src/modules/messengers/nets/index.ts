// Чем мессенджеры отличаются друг от друга для этого модуля. В остальных его файлах о конкретной сети нет ничего: берут её описание отсюда по каналу подключения.
// Новая сеть: файл рядом с wa.ts и строка в NETS. Способ подключения, предупреждение и программа моста описаны в shared/src/messengers.ts и shared/src/upgrade/bridges.ts.
import type { Phrase } from '@crm/shared/i18n';
import type { LoginField, LoginStep, NumberState } from '@crm/shared/messengers';
import type { BridgeNet } from '@crm/shared/upgrade/bridges';
import type { Channel } from '../../../core/channels.ts';
import type { Db } from '../../../db.ts';
import type { Wire } from '../kit.ts';
import { tg } from './tg.ts';
import { wa } from './wa.ts';

/** Почему чат не берём. */
export type Kind = 'personal' | 'group' | 'status' | 'channel' | 'self' | 'service';
export interface Wanted {
  chat: string;
  /** Наш аккаунт так, как его зовёт мост. */
  own: string;
  direct: boolean;
  /** Телефон собеседника цифрами, если сервис его назвал. */
  phone: string;
  /** Мост пометил собеседника ботом. */
  bot?: boolean;
}
/** Что мост рассказал о человеке. */
export interface Profile {
  /** Пусто: имени нет или вместо него подпись. */
  name: string;
  /** Цифрами. */
  phone: string;
  /** Без «@». */
  nick: string;
  bot: boolean;
}
/**
 * Слова самого моста вместо сообщения человека. hidden: само содержимое видно только в телефоне, caption: подпись клиента к нему.
 * words: то же сообщение нашими словами, каждый прочтёт их на своём языке. more: то, что сказал сам человек, строками ниже.
 */
export type Notice = { text: string } | { words: Phrase; more?: string } | { hidden: Phrase; caption?: string };
/** Сообщение без слов, которые вписал в него мост. tag: о чём они говорили, станет первой строкой. file: как назвать вложение, если своего имени у него нет. */
export interface Plain {
  c: Wire;
  tag?: Phrase;
  file?: string;
}
/** Вопрос моста до перевода: его прочтут на своём языке. Поля те же, что у LoginForm. */
export interface Asked {
  title: Phrase;
  text?: Phrase;
  fields: (Omit<LoginField, 'name' | 'hint' | 'options'> & { name: Phrase; hint?: Phrase; options?: { id: string; name: Phrase | string }[] })[];
  wrong?: Phrase;
  back?: boolean;
}
export interface Waited {
  text: Phrase;
  code?: string;
  back?: boolean;
}
/** Код причины от моста: что он значит для аккаунта. outdated: программу перестали принимать, и вход заново не поможет. tell: сказать администраторам, хотя аккаунт работает. */
export interface Code {
  state: Exclude<NumberState, 'new' | 'down' | 'shut'>;
  outdated?: true;
  tell?: (name: string) => Phrase;
  /** Мост об этом не знает и говорит «на связи», а узнали мы из отказа сервиса. Держится сутки или пока человек не нажмёт «Проверить». */
  holds?: true;
}
/** Отказ сервиса. Ничего, кроме слов: решает человек. */
export interface Refused {
  why: string;
  /** Через сколько секунд повторить самим. */
  again?: number;
  /** Это не отказ: то же самое уже сделано прошлой попыткой. */
  done?: true;
  /** Незнакомым пока писать нельзя: Words.cold. */
  cold?: true;
  /** Столько секунд сервис просит подождать весь аккаунт, а не одно сообщение: до тех пор не уходит ничего, Words.quiet. */
  quiet?: number;
  /** Ответа не было, и сообщение могло дойти. Нет отметки: сервис отказал сам, и у клиента его точно нет. */
  unsure?: true;
  /** Отказ относится ко всему аккаунту: ключ из Net.codes. */
  code?: string;
}
/** Свой аккаунт так, как его узнаёт человек. */
export interface Self {
  /** Как его зовёт мост. */
  own: string;
  phone: string;
  nick: string;
  name: string;
}
/** Чья переписка перешла в это подключение. same: открыта тем же, kept: по-прежнему прежним, а не выбранным сейчас, less: раньше видели все, all: всем и осталась. */
export type Moved = 'same' | 'kept' | 'less' | 'all';
/** Всё, где назван мессенджер или сказано «номер». */
export interface Words {
  /** Ещё не входили: сотруднику, администратору при проверке и при попытке выйти. */
  empty: () => string;
  enterFirst: () => string;
  neverIn: () => string;
  /** Подпись у номера или имени аккаунта среди сведений. */
  own: () => string;
  /** Мост здесь не поставить: писать отсюда нельзя. */
  away: () => string;
  /** Связь восстанавливается: коротко сотруднику, и администратору, когда прошло четверть часа. */
  waits: () => string;
  slow: () => string;
  /** Программы моста на этом сервере нет, а аккаунт в базе есть. */
  absent: () => string;
  /** Почему аккаунт не работает и что делать. Это видит администратор. */
  why: (state: NumberState, code: string | null) => string | null;
  /** Вход уже ведёт другой человек, аккаунт уже подключён, программа не отвечает. */
  busy: (name: string) => string;
  already: () => string;
  noBridge: () => string;
  /** Мост не ответил на просьбу войти. code: TIMEOUT, если он молчал, иначе до него не дошли. begun: вход уже шёл. fix: чем это исправить на той же странице. */
  silent: (code: string, begun: boolean) => { why: Phrase; fix?: 'keys' };
  /** Сервис не дал войти: код ошибки моста. */
  refused: (code: string) => { why: Phrase; fix?: 'keys' };
  /** Вошёл другой аккаунт. */
  other: (old: Self, now: Self) => Phrase;
  /** Вошли заново, а сообщений за время перерыва сервис не отдаст. from, to: даты. */
  gap?: (from: Phrase, to: Phrase) => Phrase;
  moved: (name: string, how: Moved) => Phrase;
  /** Вышли, и вышли, но мост в этом не уверен. */
  left: () => string;
  unsure: () => string;
  /** Отправка: чата нет, человека нет в сервисе, новый чат не открылся, сервис промолчал. */
  noChat: () => string;
  /** by: по чему искали. */
  noPerson: (by: 'phone' | 'nick') => string;
  notOpened: () => string;
  mute: () => string;
  /** Мост забыл чат, а по номеру, имени и телефону его не открыть. */
  closed?: () => string;
  /** Сервис просит не писать незнакомым: администраторам один раз, тому, кто пишет, и на карточке. until: до какого времени. */
  cold?: { tell: (name: string) => Phrase; why: (until: Date) => string; card: (until: Date) => string };
  /** Сервис просит подождать весь аккаунт: рядом с сообщением, которое ждёт, и на карточке. */
  quiet?: { why: (until: Date) => string; card: (until: Date) => string };
  /** Сообщение видно только в телефоне. */
  only: Phrase;
  /** Чат появился, а сообщения в нём нет: оно пришло, пока мост долго стоял. */
  behind?: Phrase;
  /** Мост назвал файл, которого здесь уже нет. Нет слов: просим клиента прислать ещё раз. */
  lost?: Phrase;
}

export interface Net {
  id: BridgeNet;
  /** Channel.id */
  channel: string;
  /** Бот самого моста. */
  bot: string;
  /** Имя, под которым мост показывает собеседника. По этому же выражению людей сети ищут в базе: в нём только то, что JavaScript и PostgreSQL понимают одинаково. */
  ghost: RegExp;
  /** Каналы и группы, которые мост показывает так же, как людей, и рассказывает о них при каждой встрече. Отвечаем «принято» и не храним: на отказ он повторял бы это без конца. */
  crowd?: RegExp;
  /** Каким канал видят «Входящие». */
  face: Pick<Channel, 'name' | 'icon' | 'first' | 'firstBy' | 'limits' | 'voice' | 'acts' | 'atOnce'>;

  // ——— Адреса ———
  /** Чат → собеседник и обратно. Пусто: по имени собеседника чат не узнать. */
  peerOf: (chat: string) => string;
  chatOf: (peer: string) => string;
  /** Телефон → чат. Пусто: номер чата в этой сети из телефона не следует. */
  chatOfPhone: (digits: string) => string;
  /** Телефон, если он виден в самом номере чата. */
  phoneOf: (chat: string) => string;
  /** Кому открыть новый чат: адрес, phone:цифры или nick:имя → то, что понимает мост. */
  whom: (address: string) => string;
  /** Мост поставили заново, и по номеру чата он человека уже не откроет: по чему ещё его найти, лучшее первым. */
  also?: (who: { phone: string; nick: string }) => string[];
  /** null: чат берём. Непонятное не берём: лучше пропустить, чем впустить группу. */
  unwanted: (x: Wanted) => Kind | null;
  /** Здесь людей знают и по @имени. */
  nicks: boolean;
  /** Так кончаются @имена ботов. Признак бота мост называет один раз, а на вопрос «кто это» о нём молчит: если CRM признака не знает, решает имя. Как и ghost, это выражение понимает и база. */
  botNick?: RegExp;
  /** Кто это. profile: то, что мост назвал в этот раз, иногда одно поле. */
  person: (profile: Record<string, unknown> | null | undefined) => Profile;
  /**
   * Где лежат контакты телефона. here: у нас, по ним ищут «Личное» и подписывают тех, кто напишет. bridge: у моста, и карточки без чата не храним вовсе.
   * Людей из групп не храним нигде.
   */
  contacts: 'here' | 'bridge';

  // ——— Вход ———
  /** Чаты, которых в CRM не должно быть никогда: в них приходят коды входа в сам аккаунт. Запрет на них стоит в настройке моста, и без подтверждения вход не начинаем. open: запрета не было, silent: мост промолчал. */
  never?: { chats: readonly string[]; open: Phrase; silent: Phrase };
  /** Какой способ входа просить у моста. */
  flow: string;
  /** Сколько миллисекунд живёт каждый код. Пусто: мост меняет их сам, и сколько их будет, неизвестно. */
  lives: number[];
  /** Сколько миллисекунд есть на весь вход: дольше мост его не держит. */
  loginLife: number;
  /** Чем закончить вход, если мост просит то, чего CRM не умеет. */
  strange: LoginStep;
  /** Слова для вопроса моста. base: собранное из видов полей, без слов самого моста, они английские. */
  form?: (x: Wire, base: Asked) => Asked;
  wait?: (x: Wire, base: Waited) => Waited;
  /** Телефон, имя и @имя аккаунта из ответа моста whoami. Нет функции: наш аккаунт это и есть телефон. */
  self?: (login: Wire) => { phone: string; name: string; nick: string };
  /** Почему этот аккаунт здесь подключать нельзя. Зовут под замком, до записи. null: можно. */
  taken?: (tx: Db, own: string) => Promise<Phrase | null>;
  codes: Record<string, Code>;

  // ——— Переписка ———
  /** Номер сообщения в самом сервисе. Из номера сообщения CRM: повтор уходит с ним же, и второго у клиента не будет. */
  txn: (outId: string, part: number) => string;
  /** Номер сообщению даёт сам сервис. Связь оборвалась посреди отправки: наше же сообщение вернётся как новое, и узнаём мы его по тексту. */
  blind?: true;
  fail: (info: string) => Refused;
  /** Исчезнувшее по таймеру приходит обычным удалением от имени автора: у таких сообщений таймер отмечен заранее. */
  timed?: true;
  /** Правка подписи к файлу у этого моста требует назвать и сам файл. */
  whole?: true;
  /** Слова, которые мост вписал в само сообщение: «переслано», «в ответ на». Зовут до notice. */
  plain?: (type: string, c: Wire) => Plain;
  /** Звонок закончился. Об этом приходит второе событие, и оно дополняет запись о первом. seconds: сколько говорили, 0: не ответили. null: это не о звонке. Нет функции: о звонке сервис говорит один раз. */
  hangup?: (c: Wire) => { seconds: number } | null;
  /** Слова моста вместо сообщения. undefined: это обычное сообщение, null: показывать нечего. */
  notice: (type: string, c: Wire) => Notice | null | undefined;
  /** Из чего выбирать в опросе. */
  choices: (c: Wire) => string[];
  /** Имя файла, которое придумал сам мост: по-английски и ничего не говорит. */
  given: RegExp;
  words: Words;
}

/** Сети, с которыми эта версия умеет переписываться. */
export const NETS: Net[] = [wa, tg];
export const netFor = (channel: string): Net | null => NETS.find((n) => n.channel === channel) ?? null;
export const channels = (): string[] => NETS.map((n) => n.channel);
