// Можно ли сейчас написать по этому адресу и почему нет. Единственное место, где это решается: отсюда ответ берут queueMessage, выбор адреса и экран.
// Канал «по одному» (oneByOne) это обычный аккаунт компании в чужом мессенджере: за рассылку и письма незнакомым его блокируют навсегда.
import { CHOICES } from '@crm/shared/choices';
import { tr } from '@crm/shared/i18n';
import { MESSENGERS } from '@crm/shared/messengers';
import { config } from '../config.ts';
import type { Db } from '../db.ts';
import { findAccount } from './accounts.ts';
import { getChannel, offLimits } from './channels.ts';
import { choiceOf } from './choices.ts';

export interface How {
  /** Рассылка: шаг внутри «Для каждой строки» или запуск процесса сразу по многим строкам. */
  many?: boolean;
  /** Пишет не человек: процесс, ИИ-агент, программа по ключу. */
  robot?: boolean;
  /** Одобренный сервисом шаблон: он уходит и после окна ответа. Строка: шаблон есть только у этого канала. */
  template?: boolean | string;
}
export interface Place {
  /** null: адреса в переписке ещё нет, собираемся написать первыми. */
  id: string | null;
  channel: string;
  account: string;
  last_in_at: Date | null;
  until: Date | null;
}
export interface Refusal {
  text: string;
  /** Обычный текст не уйдёт, а одобренный шаблон уйдёт. */
  template: boolean;
}

const DAY = 86_400_000;
const no = (text: string, template = false): Refusal => ({ text, template });

/** Клиент не писал сюда ни разу или давно молчит: для сервиса это «пишут незнакомому». */
export const isCold = async (db: Db, c: Pick<Place, 'last_in_at'>): Promise<boolean> => !c.last_in_at || c.last_in_at.getTime() < Date.now() - (await choiceOf(db, 'coldDays')) * DAY;

/** Скольким другим людям за сутки уже написали первыми через это подключение. */
const coldToday = async (db: Db, c: Place): Promise<number> =>
  (await db<{ n: number }[]>`select count(distinct m.contact_id) as n from client_messages m join contacts k on k.id = m.contact_id
    where m.cold and m.created_at > now() - interval '1 day' and k.channel = ${c.channel} and k.account = ${c.account} and m.contact_id is distinct from ${c.id}`)[0].n;

/** null: можно писать. */
export async function refusal(db: Db, c: Place, how: How = {}): Promise<Refusal | null> {
  const channel = getChannel(c.channel);
  const name = channel ? tr(channel.name) : c.channel;
  if (!channel?.send) return no(tr('Через канал «{name}» отвечать нельзя', { name }));
  const banned = offLimits(channel);
  if (banned !== null) return no(banned);
  const a = await findAccount(db, c.channel, c.account);
  if (a?.archived_at) return no(tr('Подключение «{name}» отключено, и писать через него нельзя', { name: a.name }));
  const shut = c.id ? await channel.shut?.(db, c.id) : null;
  if (shut) return no(shut);
  if (channel.oneByOne) {
    if (how.many) return no(tr('Рассылки через «{name}» не отправляются: за них сервис блокирует номер. Здесь пишут только по одному', { name }));
    if (how.robot) {
      if (!a?.robots) return no(tr('Процессам и программам нельзя писать через «{name}». Разрешить это может администратор в «Настройках», «Каналы»', { name }));
      if (!c.last_in_at || c.last_in_at.getTime() < Date.now() - DAY) return no(tr('Клиент не писал сюда больше суток, а процессам и программам через «{name}» можно только отвечать', { name }));
    } else if (await isCold(db, c)) {
      if (!a?.first) return no(tr('Клиент сам сюда не писал или давно молчит, а писать первыми через «{name}» не разрешено. Разрешить это может администратор в «Настройках», «Каналы»', { name }));
      if ((await coldToday(db, c)) >= a.first_daily) return no(tr('Через «{name}» за сутки уже написали первыми стольким людям, сколько разрешено: {n}. Следующему можно написать завтра', { name, n: a.first_daily }));
    }
  }
  const now = Date.now();
  const late = channel.replyHours !== undefined ? !c.until || c.until.getTime() <= now : !!c.until && c.until.getTime() <= now;
  if (!late || how.template === true || how.template === c.channel) return null;
  const text = !c.last_in_at ? tr('Клиент ещё не писал сюда, а первым через «{name}» можно отправить только одобренный шаблон', { name })
    : tr('{late}. {what}', { late: channel.replyHours === undefined ? tr('Клиент давно не писал, и обычный ответ «{name}» уже не примет', { name }) : tr('После сообщения клиента прошло больше {n} {n|часа|часов|часов}, и обычный ответ «{name}» уже не примет', { n: channel.replyHours, name }),
      what: channel.templates ? tr('Отправьте одобренный шаблон или дождитесь его сообщения') : channel.lateReply ? tr(channel.lateReply) : tr('Дождитесь его сообщения') });
  return no(text, !!channel.templates);
}

// ——— Какие способы подключения показывать ———

/** Официальный способ мессенджера, который можно подключить и с обычного аккаунта. Бот, почта и сайт сюда не относятся: их настраивают на своих страницах. */
const twoWays = (channel: string): boolean => !getChannel(channel)?.page && MESSENGERS.some((m) => m.ways.some((w) => !w.official) && m.ways.some((w) => w.official && w.channel === channel));
/** Показывать ли официальные способы всем: так ответила компания, или хозяин сервера других не оставил, и без них подключать было бы нечего. */
export const showsOfficial = async (db: Db): Promise<boolean> => config.messengers === 'official' || (await choiceOf(db, 'officialWays'));
/** Почему этим способом здесь сейчас не подключают: компания его не показывает. null: можно. Уже подключённое видно всегда, и второй такой же номер рядом с ним завести можно. */
export async function hiddenWay(db: Db, channel: string): Promise<string | null> {
  if (!twoWays(channel) || (await showsOfficial(db)) || (await db`select 1 from channel_accounts where channel = ${channel} and archived_at is null limit 1`).length) return null;
  return tr('Официальное подключение «{name}» здесь не показывают: так решила компания. Включить его может администратор в «Настройках», «Правила»: «{rule}»', { name: tr(getChannel(channel)?.name ?? channel), rule: tr(CHOICES.officialWays.ask) });
}
