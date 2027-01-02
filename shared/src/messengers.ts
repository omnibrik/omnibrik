// Мессенджеры на странице «Каналы»: какими способами каждый можно подключить и чем они отличаются. Новый способ это запись здесь и канал с таким же id в registerChannel.
// Пока канала нет, способ показан как ещё не готовый. Каждое утверждение о сервисе взято из его документации, ссылки в docs/ru/admin/channels.md.
import { mark } from './i18n.ts';
import type { BridgeNet } from './upgrade/bridges.ts';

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
      { id: 'bridge', name: mark('С обычного аккаунта, по QR'), official: false, channel: 'telegram_bridge', lines: [mark('Входят кодом с экрана, как в Телеграм на компьютере. Отвечать можно когда угодно. Писать первыми тоже, если вы это разрешите.'), mark('Телеграм следит за неофициальными программами строже: за рассылку и жалобы он блокирует аккаунт, иногда навсегда.'), alone] },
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
      { id: 'bridge', name: mark('С обычного аккаунта, по паролю'), official: false, channel: 'instagram_bridge', lines: [mark('Входят именем и паролем. Отвечать можно когда угодно. Писать первыми тоже, если вы это разрешите.'), mark('Первое сообщение нового человека иногда остаётся только в телефоне.'), mark('Instagram это запрещает и может заблокировать аккаунт навсегда. Вернуть его мы не сможем.'), alone] },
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
 * Шаг входа. Какой следующий, решает мост, экран рисует его по виду, а не по сети.
 * starting: ждём первый код. qr: код на экране, следующий придёт сам. form: мост просит пароль, код или выбор. wait: ждёт, пока вход подтвердят на телефоне. sending: ответ человека проверяется.
 * done: вошли. expired: время вышло, нужно начать сначала. canceled: остановил человек. passkey: аккаунт просит ключ доступа, и подключить его так нельзя. unsupported: мост просит то, чего CRM не умеет.
 * other: вошёл не тот номер, что был в этом подключении. failed: не вышло, почему: why.
 */
export type LoginStep = 'starting' | 'qr' | 'form' | 'wait' | 'sending' | 'done' | 'expired' | 'canceled' | 'passkey' | 'unsupported' | 'other' | 'failed';
/** Вход ещё идёт. */
export const LOGIN_GOING: readonly LoginStep[] = ['starting', 'qr', 'form', 'wait', 'sending'];
/** Что просят вписать. picture: знаки с картинки src. */
export interface LoginField {
  id: string;
  kind: 'password' | 'code' | 'text' | 'phone' | 'select' | 'picture';
  name: string;
  hint?: string;
  /** Что сюда подойдёт, выражением целиком, и что сказать, если вписали другое. Проверяют это и экран, и сервер: неверный ответ не должен стоить человеку попытки. */
  fits?: string;
  odd?: string;
  /** Только у select. theirs: это слова самого сервиса, чужие и обычно английские: CRM их не узнала. */
  options?: { id: string; name: string; theirs?: true }[];
  /** Только у picture: сама картинка адресом data:. Живёт, пока открыт этот шаг. */
  src?: string;
  /** Те же знаки голосом, адресом data:. Есть не всегда. */
  sound?: string;
}
/** Шаг form. Самих ответов здесь не бывает: пароль живёт, пока идёт один запрос. */
export interface LoginForm {
  title: string;
  text?: string;
  fields: LoginField[];
  /** Прошлый ответ не подошёл: почему. */
  wrong?: string;
  /** Можно вернуться и выбрать другой способ. */
  back?: boolean;
}
/** Шаг wait. */
export interface LoginWait {
  text: string;
  /** Число или знак, который нужно сверить с телефоном. */
  code?: string;
  back?: boolean;
}
export interface LoginView {
  step: LoginStep;
  /** Картинка SVG. Есть только на шаге qr: код открывает весь номер, поэтому живёт меньше минуты и отдаётся только тому, кто подключает. */
  qr?: string;
  /** Который это код и сколько их всего в одной попытке. */
  n?: number;
  of?: number;
  /** До какого времени он действует. */
  until?: string;
  /** Метка шага form или wait: с ней отправляют ответ, LoginAnswer.key. Как и сам шаг, она есть только у того, кто начал вход. */
  key?: string;
  form?: LoginForm;
  wait?: LoginWait;
  /** Когда кончится весь вход, если это нужно показать: на шагах form, wait и sending. */
  ends?: string;
  /** Что случилось и что делать. */
  why?: string;
  /** Чем это исправить прямо здесь. keys: ключами приложения. */
  fix?: 'keys';
  /** Есть ли смысл пробовать сразу. later: нет, сначала нужно подождать или сделать что-то в телефоне. rest: вход закрыт, и до какого времени, уже сказано в why. free: до сервиса не дошло, и попыткой это не считается. Нет поля: можно. */
  retry?: 'later' | 'rest' | 'free';
  /** Кто начал вход, id сотрудника: второй человек не должен сбить первого. */
  by: string;
  startedAt: string;
}

/** POST /api/messengers/:id/login/step. Ответ на шаг form или «назад». */
export interface LoginAnswer {
  /** LoginView.key */
  key: string;
  /** LoginField.id → ответ. */
  values?: Record<string, string>;
  /** Выбрать другой способ: только если его разрешил сам шаг. */
  back?: true;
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
/** О чём спрашивать у подключения этой сети. Таймеру Телеграма его правила мешать запрещают, а Instagram о таймере не рассказывает: исчезнувшее там стирается и в CRM. */
export const numberFields = (net: BridgeNet): (keyof NumberRules)[] => (net === 'tg' || net === 'ig' ? ['calls'] : ['vanish', 'calls']);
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
  telegram_bridge: {
    version: 1,
    title: mark('Это неофициальная программа'),
    text: mark('Телеграм разрешает сторонние программы, но следит за ними строже. За рассылку и жалобы он блокирует аккаунт, иногда навсегда, и вернуть его мы не сможем.'),
    lines: [
      mark('Подключайте рабочий аккаунт, к которому готовы на такой случай.'),
      mark('Во «Входящие» попадут все личные чаты с этой минуты. Группы, каналы, боты и старая переписка не берутся. Кого не брать, впишите до входа.'),
      mark('Тех, кто есть в контактах, сотрудники увидят под именами из вашего телефона. Имена людей из ваших групп программа тоже видит, но CRM стирает их не позже чем через 10 минут.'),
      mark('Коды входа от Телеграма CRM не берёт. Код, который пришлёт обычный человек, увидят те, кому открыт аккаунт.'),
      mark('Ответили из CRM: клиент видит, что его сообщения прочитаны. Отключить это нельзя. Удалённое здесь удаляется у обоих.'),
      mark('Рассылок здесь нет. Отвечайте тем, кто написал сам.'),
    ],
    confirm: mark('Аккаунт могут заблокировать, и компания к этому готова'),
    program: mark('Связь держит отдельная программа {name}, она работает через Telegram API. Её авторы не связаны ни с нами, ни с Телеграмом, и CRM её не меняет.'),
  },
  instagram_bridge: {
    version: 1,
    title: mark('Instagram это запрещает'),
    text: mark('Программа входит в аккаунт так, будто это приложение Instagram на телефоне Google Pixel 8 Pro. Правила Instagram это запрещают. Аккаунт могут заблокировать навсегда, и вернуть его мы не сможем.'),
    lines: [
      mark('Подключайте рабочий аккаунт, к которому готовы на такой случай. Страницу, на которой держится весь бизнес, не подключайте.'),
      mark('Имя и пароль вы вводите в CRM. Пароль уходит в Instagram и нигде не сохраняется, а ключ входа хранит программа на вашем сервере.'),
      mark('Instagram может прислать код, попросить подтвердить вход на телефоне или отказать. Не пробуйте много раз подряд.'),
      mark('Первое сообщение от нового человека может не прийти. Раз в день открывайте «Запросы» на телефоне.'),
      mark('Во «Входящие» попадут все личные чаты с этой минуты. Группы и старая переписка не берутся. Кого не брать, впишите до входа.'),
      mark('Когда сотрудник отвечает, клиент видит, что его сообщения прочитаны. Отключить это нельзя. Удалённое здесь удаляется у обоих.'),
      mark('Рассылок здесь нет. Отвечайте тем, кто написал сам.'),
    ],
    confirm: mark('Аккаунт могут заблокировать навсегда, и компания к этому готова'),
    program: mark('Связь держит отдельная программа {name}. Её авторы не связаны ни с нами, ни с Meta, и CRM её не меняет.'),
  },
};

const PAGES: [RegExp, BridgeNet][] = [[/^(t\.me|telegram\.me)\//i, 'tg'], [/^instagram\.com\//i, 'ig']];
/** Это разделы сайта Instagram, а не люди. */
const PARTS = /^(p|reel|reels|stories|explore|direct|tv|accounts)$/i;
/** '@имя', 'имя' или 't.me/имя' → строчными без «@». null: это не имя, а телефон или что-то ещё. net: для какой сети. Тогда ссылка на чужую страницу не подойдёт, а имя проверим по правилам этой: в Instagram оно начинается и с цифры. */
export function nickOf(text: string, net?: BridgeNet): string | null {
  const line = text.trim().replace(/^(https?:\/\/)?(www\.)?/i, '');
  const page = PAGES.find(([x]) => x.test(line));
  if (page && page[1] !== net && PAGES.some(([, x]) => x === net)) return null;
  const nick = (page ? line.replace(page[0], '') : text.trim()).replace(/^@/, '').replace(/[/?#].*$/, '');
  if (net !== 'ig') return /^[a-z][a-z0-9_.]{2,31}$/i.test(nick) ? nick.toLowerCase() : null;
  // Одни цифры это скорее телефон, а его Instagram не знает.
  return /^[a-z0-9_.]{1,30}$/i.test(nick) && !PARTS.test(nick) && (page || text.trim().startsWith('@') || !/^\d{5,}$/.test(nick)) ? nick.toLowerCase() : null;
}

/** Номер на странице «Каналы»: дополняет AccountView с тем же id. */
export interface NumberView {
  /** channel_accounts.id */
  id: string;
  channel: string;
  net?: BridgeNet;
  /** С кодом страны, как показать. Пусто: ещё не входили или сервис его не назвал. */
  phone: string;
  /** Имя и @имя самого аккаунта, если сеть их даёт. nick без «@». Показываем то, что есть: @имя, телефон, имя. */
  name?: string;
  nick?: string;
  state: NumberState;
  /** С какого времени. */
  since: string | null;
  /** Почему не работает и что делать. У работающего номера предупреждение: телефон давно не в сети, сервис просит подождать или не писать незнакомым. */
  why: string | null;
  /** До какого времени не начинаем новых чатов: сервис попросил не писать незнакомым. */
  cold?: string;
  /** Сервис больше не принимает эту версию программы: вход заново не поможет, нужна новая. */
  outdated?: boolean;
  /** Отказов подряд было слишком много: до этого времени новый вход не начнётся, иначе сервис принял бы его за взлом. Срок общий на все аккаунты этого мессенджера. */
  rest?: string;
  /** Есть только там, где первые сообщения попадают в «Запросы» и могут не дойти. Когда одно из них, похоже, потерялось: посмотреть его можно только в телефоне. null: всё дошло. Снимает POST /api/messengers/:id/checked. */
  missed?: string | null;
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
  /** Кого не брать с первой минуты: телефон, а там, где ищут и по имени, ещё и @имя. */
  personal?: string[];
}
/** Чат из списка «Личное»: в CRM он не попадает. */
export interface PersonalChat {
  id: string;
  /** Имя из контактов телефона. Пусто: вписан только номер. */
  name: string;
  phone: string;
  nick?: string;
  at: string;
  by: string | null;
}
/** Контакт телефона: из них выбирают «Личное». */
export interface PhoneContact {
  id: string;
  name: string;
  phone: string;
  nick?: string;
  personal: boolean;
  /** Уже писал, и диалог есть во «Входящих». */
  inbox: boolean;
}
/** POST /api/messengers/:id/personal. wipe: стереть и то, что уже пришло. Нет ответа, а переписка есть: сервер ничего не меняет и спрашивает, см. AddedPersonal.known. */
export interface AddPersonal {
  phones?: string[];
  /** @имена: только там, где сеть их знает. */
  nicks?: string[];
  /** PhoneContact.id */
  contacts?: string[];
  wipe?: boolean;
}
export interface AddedPersonal {
  added: number;
  /** С этими людьми уже переписывались здесь. Повторите запрос с wipe. */
  known?: Pick<PhoneContact, 'name' | 'phone' | 'nick'>[];
}

// ——— «Забрать переписку»: человек написал, а сообщение осталось в «Запросах» ———

/** GET /api/messengers/pull. Откуда этому сотруднику можно забрать переписку: аккаунты, которые ему открыты и в которых первое сообщение может не дойти. Таких нет: список пуст, и кнопки нет. */
export interface PullPlace {
  /** channel_accounts.id */
  id: string;
  channel: string;
  /** Название подключения. */
  name: string;
  /** То же, что NumberView.missed. */
  missed: string | null;
}
/** POST /api/messengers/:id/pull. Собеседнику ничего не уходит, и запрос не принимается. Нет такого имени или переписки: 404, слишком часто: 429 и через сколько секунд повторить. */
export interface PullChat {
  /** '@имя', 'имя' или ссылка на страницу человека. */
  nick: string;
}
export interface PulledChat {
  dialogId: string;
  /** Чат уже был в CRM, и нового из него не взять. Сообщения не видно: оно осталось в телефоне. */
  known?: true;
}
