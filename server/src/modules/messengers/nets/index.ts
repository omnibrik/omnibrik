// Чем мессенджеры отличаются друг от друга для этого модуля. В остальных его файлах о конкретной сети нет ничего: берут её описание отсюда по каналу подключения.
// Новая сеть: файл рядом с wa.ts и строка в NETS. Способ подключения, предупреждение и программа моста описаны в shared/src/messengers.ts и shared/src/upgrade/bridges.ts.
import type { Phrase } from '@crm/shared/i18n';
import type { LoginField, LoginStep, NumberState } from '@crm/shared/messengers';
import type { BridgeNet } from '@crm/shared/upgrade/bridges';
import type { Channel } from '../../../core/channels.ts';
import type { Db } from '../../../db.ts';
import type { Wire } from '../kit.ts';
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
/** Слова самого моста вместо сообщения человека. hidden: само содержимое видно только в телефоне, caption: подпись клиента к нему. */
export type Notice = { text: string } | { hidden: Phrase; caption?: string };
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
  /** Мост не ответил на просьбу войти. fix: чем это исправить на той же странице. */
  silent: () => { why: Phrase; fix?: 'keys' };
  /** Сервис не дал войти: код ошибки моста. */
  refused: (code: string) => Phrase;
  /** Вошёл другой аккаунт. */
  other: (old: string, now: string) => Phrase;
  moved: (name: string, how: Moved) => Phrase;
  /** Вышли, и вышли, но мост в этом не уверен. */
  left: () => string;
  unsure: () => string;
  /** Отправка: чата нет, человека нет в сервисе, новый чат не открылся, сервис промолчал. */
  noChat: () => string;
  noPerson: () => string;
  notOpened: () => string;
  mute: () => string;
  /** Сообщение видно только в телефоне. */
  only: Phrase;
}

export interface Net {
  id: BridgeNet;
  /** Channel.id */
  channel: string;
  /** Бот самого моста. */
  bot: string;
  /** Имя, под которым мост показывает собеседника. По этому же выражению людей сети ищут в базе: в нём только то, что JavaScript и PostgreSQL понимают одинаково. */
  ghost: RegExp;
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
  /** null: чат берём. Непонятное не берём: лучше пропустить, чем впустить группу. */
  unwanted: (x: Wanted) => Kind | null;
  /** Здесь людей знают и по @имени. */
  nicks: boolean;
  /** Кто это. profile: то, что мост назвал в этот раз, иногда одно поле. */
  person: (profile: Record<string, unknown> | null | undefined) => Profile;
  /**
   * Где лежат контакты телефона. here: у нас, по ним ищут «Личное» и подписывают тех, кто напишет. bridge: у моста, и карточки без чата не храним вовсе.
   * Людей из групп не храним нигде.
   */
  contacts: 'here' | 'bridge';

  // ——— Вход ———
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
  /** Отказ сервиса словами. again: через сколько секунд повторить самим. */
  fail: (info: string) => { why: string; again?: number };
  /** Слова моста вместо сообщения. undefined: это обычное сообщение, null: показывать нечего. */
  notice: (type: string, c: Wire) => Notice | null | undefined;
  /** Из чего выбирать в опросе. */
  choices: (c: Wire) => string[];
  /** Имя файла, которое придумал сам мост: по-английски и ничего не говорит. */
  given: RegExp;
  words: Words;
}

/** Сети, с которыми эта версия умеет переписываться. */
export const NETS: Net[] = [wa];
export const netFor = (channel: string): Net | null => NETS.find((n) => n.channel === channel) ?? null;
export const channels = (): string[] => NETS.map((n) => n.channel);
