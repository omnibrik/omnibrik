// Мессенджеры на странице «Каналы»: какими способами каждый можно подключить и чем они отличаются. Новый способ это запись здесь и канал с таким же id в registerChannel.
// Пока канала нет, способ показан как ещё не готовый. Каждое утверждение о сервисе взято из его документации, ссылки в docs/ru/admin/channels.md.
import { mark } from './i18n.ts';

export interface Way {
  id: string;
  name: string;
  /** Разрешён самим сервисом. */
  official: boolean;
  /** id канала. null: такого канала в CRM нет и пока не будет. */
  channel: string | null;
  lines: string[];
}
export interface Messenger {
  id: string;
  name: string;
  icon: string;
  ways: Way[];
}
const alone = mark('Только личные ответы: рассылок здесь нет ни у кого.');

export const MESSENGERS: Messenger[] = [
  {
    id: 'whatsapp', name: mark('WhatsApp'), icon: 'message-circle',
    ways: [
      {
        id: 'official', name: mark('Официально, через Meta'), official: true, channel: 'whatsapp',
        lines: [
          mark('Разрешено WhatsApp. Номер подключают у самой Meta, без посредников.'),
          mark('Платно. Первые 1000 ответов за месяц с каждого номера бесплатны, за остальные ответы и за шаблоны Meta берёт деньги.'),
          mark('Обычным текстом отвечают 24 часа после сообщения клиента. Позже и первыми пишут одобренным шаблоном.'),
          mark('В приложении на телефоне этот номер работать перестаёт. Оставить его и там, и здесь может только партнёр Meta, а CRM им пока не является.'),
        ],
      },
      { id: 'bridge', name: mark('С обычного номера'), official: false, channel: 'whatsapp_bridge', lines: [mark('Номер работает и на телефоне, и в CRM. Платить Meta не нужно, срока ответа нет.'), mark('WhatsApp этого не разрешает: номер могут заблокировать навсегда, и вернуть его мы не сможем.'), alone] },
    ],
  },
  {
    id: 'telegram', name: mark('Телеграм'), icon: 'send',
    ways: [
      {
        id: 'account', name: mark('С обычного аккаунта, официально'), official: true, channel: 'telegram_business',
        lines: [
          mark('Клиенты пишут обычному аккаунту компании, а сотрудники отвечают от его имени из CRM. Телефон работает как раньше.'),
          mark('Разрешено Телеграмом. Premium не нужен, нужен свой бот: он только передаёт сообщения.'),
          mark('Отвечают 24 часа после сообщения клиента. Позже и первыми можно написать с телефона.'),
        ],
      },
      { id: 'bot', name: mark('Через бота'), official: true, channel: 'telegram', lines: [mark('Клиенты пишут боту, а не человеку. Бот показывает меню и принимает заявки по формам.'), mark('Срока ответа нет.'), mark('Первыми писать нельзя: клиент сам открывает бота.')] },
      { id: 'bridge', name: mark('С обычного аккаунта, через мост'), official: false, channel: 'telegram_bridge', lines: [mark('Для тех, кто пишет первым или отвечает позже суток.'), mark('Телеграм может показывать собеседникам, что аккаунт работает в неофициальной программе, и ограничить его.'), alone] },
    ],
  },
  {
    id: 'instagram', name: mark('Instagram'), icon: 'camera',
    ways: [
      {
        id: 'official', name: mark('Официально, через Meta'), official: true, channel: 'instagram',
        lines: [
          mark('Разрешено Instagram. Нужны профессиональный аккаунт и своё приложение Meta.'),
          mark('Отвечают 24 часа после сообщения клиента. Первыми писать нельзя.'),
          mark('Пока Meta не проверила приложение, сообщения могут приходить только от людей, которых вы в него добавили.'),
        ],
      },
      { id: 'bridge', name: mark('С обычного аккаунта, через мост'), official: false, channel: 'instagram_bridge', lines: [mark('Для тех, кому не подошло приложение Meta.'), mark('Понадобятся данные входа. Instagram этого не разрешает и может ограничить аккаунт.'), alone] },
    ],
  },
  {
    id: 'x', name: mark('X (Твиттер)'), icon: 'megaphone',
    ways: [
      { id: 'official', name: mark('Официально'), official: true, channel: null, lines: [mark('Официального подключения к личным сообщениям X в CRM пока нет.')] },
      { id: 'bridge', name: mark('С обычного аккаунта, через мост'), official: false, channel: 'x_bridge', lines: [mark('Личные сообщения обычного аккаунта. X этого не разрешает и может ограничить аккаунт.'), alone] },
    ],
  },
  { id: 'mail', name: mark('Почта'), icon: 'mail', ways: [{ id: 'mail', name: mark('Ящики компании'), official: true, channel: 'mail', lines: [mark('Письма клиентов приходят во «Входящие», ответ уходит с того же ящика. Срока ответа нет, писать первыми можно.')] }] },
  {
    id: 'site', name: mark('Сайт'), icon: 'globe',
    ways: [
      { id: 'site', name: mark('Чат на сайте'), official: true, channel: 'site', lines: [mark('Окно чата и форма заявки на страницах вашего сайта.')] },
      { id: 'portal', name: mark('Кабинет клиента'), official: true, channel: 'portal', lines: [mark('Клиент входит по коду, видит свои заявки и пишет в них.')] },
    ],
  },
];

// ——— Номер, подключённый через мост: server/src/modules/messengers ———
// Сам номер это обычное подключение из channel_accounts: название, кому открыт (roleIds, teamIds), писать ли первыми, процессы, предел в минуту и «прочитано»
// (reads) у него те же, что у всех (AccountRules в talk.ts). Здесь только то, чего у остальных каналов нет.

/** new: ещё не входили. on: работает. wait: связь пропала и восстанавливается сама. out: вышел, нужно войти заново. limited: сервис ограничил или заблокировал номер. failed: не работает по другой причине. down: стоит сам мост. shut: такие подключения запретил тот, кто настраивал сервер. */
export type NumberState = 'new' | 'on' | 'wait' | 'out' | 'limited' | 'failed' | 'down' | 'shut';
export const NUMBER_STATES: Record<NumberState, string> = {
  new: mark('Не подключён'), on: mark('Работает'), wait: mark('Связь восстанавливается'), out: mark('Нужно войти заново'), limited: mark('Номер ограничен'), failed: mark('Не работает⟨подключение⟩'), down: mark('Программа моста не работает'), shut: mark('Закрыто на этом сервере'),
};

/**
 * Шаг входа по QR. starting: ждём первый код. qr: код на экране, следующий придёт сам. done: вошли. expired: коды кончились, нужно начать сначала. canceled: остановил человек.
 * passkey: аккаунт просит ключ доступа, и подключить его так нельзя. other: вошёл не тот номер, что был в этом подключении. failed: не вышло, почему: why.
 */
export type LoginStep = 'starting' | 'qr' | 'done' | 'expired' | 'canceled' | 'passkey' | 'other' | 'failed';
export interface LoginView {
  step: LoginStep;
  /** Картинка SVG. Есть только на шаге qr: код открывает весь номер, поэтому живёт меньше минуты и отдаётся только тому, кто подключает. */
  qr?: string;
  /** Который это код и сколько их всего в одной попытке. */
  n?: number;
  of?: number;
  /** До какого времени он действует. */
  until?: string;
  /** Что случилось и что делать. */
  why?: string;
  /** Кто начал вход, id сотрудника: второй человек не должен сбить первого. */
  by: string;
  startedAt: string;
}

/** Исчезающие сообщения и звонки. Хранятся в channel_accounts.data, поэтому переносятся вместе с настройкой. */
export interface NumberRules {
  /** Сообщение исчезло у клиента по таймеру. wipe: стереть и в CRM. keep: оставить сотрудникам. */
  vanish: 'wipe' | 'keep';
  /** Клиент звонит в мессенджере. wait: запись в диалоге, и он ждёт ответа. note: только запись. off: ничего. Ответить на звонок из CRM нельзя. */
  calls: 'wait' | 'note' | 'off';
}
export const usualNumberRules = (): NumberRules => ({ vanish: 'wipe', calls: 'wait' });
/** Поля, которые канал просит в connect.fields, и ответы на них. */
export const NUMBER_FIELDS: { [K in keyof NumberRules]: { name: string; hint: string; options: Record<NumberRules[K], string> } } = {
  vanish: { name: mark('Исчезающие сообщения'), hint: mark('Клиент включил таймер, и срок сообщения вышел. Если хранить, клиент об этом не узнает: проверьте, можно ли так по закону вашей страны'), options: { wipe: mark('Стирать и в CRM'), keep: mark('Хранить в CRM') } },
  calls: { name: mark('Звонки в мессенджере'), hint: mark('Ответить на такой звонок можно только в телефоне. В CRM останется запись, что клиент звонил'), options: { wait: mark('Записать и ждать ответа'), note: mark('Только записать'), off: mark('Не показывать') } },
};
/** Ответ, которого здесь нет, заменяется обычным: его мог принести файл настройки. */
export function numberRules(data: Record<string, string>): NumberRules {
  const usual = usualNumberRules();
  return {
    vanish: Object.hasOwn(NUMBER_FIELDS.vanish.options, data.vanish) ? (data.vanish as NumberRules['vanish']) : usual.vanish,
    calls: Object.hasOwn(NUMBER_FIELDS.calls.options, data.calls) ? (data.calls as NumberRules['calls']) : usual.calls,
  };
}

/** Предупреждение, без согласия с которым вход не начнётся. Поменялся смысл: версия на единицу больше, и у каждого номера спросим заново при следующем входе. */
export interface Agreement {
  version: number;
  title: string;
  /** Главное, первым абзацем. */
  text: string;
  lines: string[];
  /** Подпись у галочки. */
  confirm: string;
  /** О самой программе. Название, лицензию и ссылки даёт BridgeView.program. */
  program: string;
}
/** id канала → предупреждение. */
export const AGREEMENTS: Record<string, Agreement> = {
  whatsapp_bridge: {
    version: 1,
    title: mark('Это неофициальное подключение'),
    text: mark('WhatsApp его не разрешает: он может ограничить или навсегда заблокировать номер, и вернуть его мы не сможем.'),
    lines: [
      mark('Подключайте рабочий номер, к которому готовы на такой случай. Личный не подключайте.'),
      mark('Во «Входящие» попадут все личные чаты этого номера с этой минуты. Группы, статусы и старая переписка не берутся. Номера, которые брать не нужно, впишите до входа.'),
      mark('Через несколько минут после входа CRM получит все контакты телефона: имена и номера. По ним она подписывает тех, кто напишет. Снимки не хранятся.'),
      mark('На номер могут приходить коды от банков и сервисов. Откройте его только тем, кому можно их видеть.'),
      mark('Телефон должен выходить в сеть хотя бы раз в две недели, иначе WhatsApp отключит CRM.'),
      mark('Когда сотрудник отвечает, клиент видит, что его сообщения прочитаны. Отключить это нельзя.'),
      mark('Рассылок здесь нет. Отвечайте тем, кто написал сам.'),
    ],
    confirm: mark('Номер могут заблокировать навсегда, и компания к этому готова'),
    program: mark('Связь держит отдельная программа {name}. Её авторы не связаны ни с нами, ни с WhatsApp, и CRM её не меняет.'),
  },
};

/** Номер на странице «Каналы»: дополняет AccountView с тем же id. */
export interface NumberView {
  /** channel_accounts.id */
  id: string;
  channel: string;
  /** С кодом страны, как показать. Пусто: ещё не входили. */
  phone: string;
  state: NumberState;
  /** С какого времени. */
  since: string | null;
  /** Почему не работает и что делать. У работающего номера предупреждение: телефон давно не в сети. */
  why: string | null;
  /** Сервис больше не принимает эту версию программы: вход заново не поможет, нужна новая. */
  outdated?: boolean;
  /** Идёт вход или только что закончился. */
  login: LoginView | null;
  /** Кто согласился с предупреждением и с какой его версией. null: при входе спросим. */
  agreed: { at: string; /** id сотрудника. */ by: string; version: number } | null;
  rules: NumberRules;
  /** Сколько чатов в списке «Личное». */
  personal: number;
}
/** GET /api/messengers */
export interface MessengersPage {
  numbers: NumberView[];
}
/** POST /api/messengers/:id/login */
export interface StartLogin {
  /** Agreement.version, с которой согласились. */
  agree: number;
  /** Телефоны, которые не брать с первой минуты. */
  personal?: string[];
}
/** Чат из списка «Личное»: в CRM он не попадает. */
export interface PersonalChat {
  id: string;
  /** Имя из контактов телефона. Пусто: вписан только номер. */
  name: string;
  phone: string;
  at: string;
  by: string | null;
}
/** Контакт телефона: из них выбирают «Личное». */
export interface PhoneContact {
  id: string;
  name: string;
  phone: string;
  personal: boolean;
  /** Уже писал, и диалог есть во «Входящих». */
  inbox: boolean;
}
/** POST /api/messengers/:id/personal. wipe: стереть и то, что уже пришло. Нет ответа, а переписка есть: сервер ничего не меняет и спрашивает, см. AddedPersonal.known. */
export interface AddPersonal {
  phones?: string[];
  /** PhoneContact.id */
  contacts?: string[];
  wipe?: boolean;
}
export interface AddedPersonal {
  added: number;
  /** С этими людьми уже переписывались здесь. Повторите запрос с wipe. */
  known?: Pick<PhoneContact, 'name' | 'phone'>[];
}
