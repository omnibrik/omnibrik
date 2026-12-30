// Способы входа: что выбирает администратор и что видит сотрудник.
import { mark } from './i18n.ts';

/** Чем можно пройти второй шаг. Имена хранятся в настройке и базе, менять их нельзя. */
export const WAYS = {
  app: { name: mark('Приложение с кодами'), about: mark('Google Authenticator, 1Password и любые другие. Работает без интернета и бесплатно') },
  key: { name: mark('Ключ входа'), about: mark('Face ID, отпечаток, код блокировки телефона или аппаратный ключ. Самый надёжный способ') },
  sms: { name: mark('Код по SMS'), about: mark('Отправляет сервис, с которым договорилась компания. Сообщения платные') },
  email: { name: mark('Код на почту'), about: mark('Приходит письмом на подтверждённый адрес') },
  telegram: { name: mark('Код в Телеграм'), about: mark('Присылает бот компании тем, кто привязал свой Телеграм') },
} as const;
export type WayKind = keyof typeof WAYS;
export const WAY_KINDS = Object.keys(WAYS) as [WayKind, ...WayKind[]];
/** Способы, где код присылает система. */
export const CODE_KINDS = ['sms', 'email', 'telegram'] as const;
export type CodeKind = (typeof CODE_KINDS)[number];
export const isCodeKind = (x: string): x is CodeKind => (CODE_KINDS as readonly string[]).includes(x);

export type ContactKind = 'email' | 'phone';
export const CONTACTS: Record<ContactKind, string> = { email: mark('Почта'), phone: mark('Телефон') };

export interface Hours {
  /** 1 понедельник … 7 воскресенье. */
  days: number[];
  from: string;
  /** Раньше начала: смена заканчивается на следующий день. */
  to: string;
}
export interface RoleRule {
  /** Второй шаг обязателен. */
  second: boolean;
  /** С какой даты, ГГГГ-ММ-ДД. null: сразу. */
  since: string | null;
  /** Откуда можно войти. Пусто: отовсюду. */
  ips: string[];
  /** Когда можно войти. null: в любое время. */
  hours: Hours | null;
}
export const NO_RULE: RoleRule = { second: false, since: null, ips: [], hours: null };

export interface SmsService {
  url: string;
  method: 'GET' | 'POST';
  headers: { name: string; value: string }[];
  /** {{phone}} номер с плюсом, {{number}} только цифры, {{code}} код, {{secret}} значение секрета. */
  body: string;
  /** Имя секрета из настроек. */
  secret: string | null;
  /** Если этот текст есть в ответе, сообщение не принято: многие сервисы сообщают об ошибке с кодом 200. */
  wrong: string;
}
export interface SigninSettings {
  /** Включённые способы второго шага. */
  ways: WayKind[];
  /** По id роли. Если ролей несколько, действуют требования каждой. */
  rules: Record<string, RoleRule>;
  /** «Запомнить это устройство», дней. 0: не предлагать. */
  rememberDays: number;
  /** Самый долгий сеанс, дней. */
  sessionDays: number;
  /** Выход без действий, минут. */
  idleMinutes: number;
  /** Вход по ключу без пароля. */
  keyLogin: boolean;
  /** Чем сотрудник сам восстанавливает пароль. Пусто: только через администратора. */
  recovery: CodeKind[];
  sms: SmsService | null;
}
/** Поведение системы, в которой ничего не настраивали. */
export const SIGNIN_DEFAULT: SigninSettings = { ways: [], rules: {}, rememberDays: 30, sessionDays: 30, idleMinutes: 720, keyLogin: false, recovery: [], sms: null };

const FORM = [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }];
const JSON_BODY = [{ name: 'Content-Type', value: 'application/json' }];
/** Готовые заготовки международных сервисов. Формат запросов взят из их документации. Любой другой сервис подключают своим адресом. */
export const SMS_PRESETS: { id: string; name: string; about: string; service: Omit<SmsService, 'secret'> }[] = [
  { id: 'twilio', name: 'Twilio', about: mark('В секрет вставьте ключ API и его секрет через двоеточие. В адресе замените ACCOUNT_SID своим, в теле укажите номер отправителя'), service: { url: 'https://api.twilio.com/2010-04-01/Accounts/ACCOUNT_SID/Messages.json', method: 'POST', headers: [...FORM, { name: 'Authorization', value: 'Basic {{secret}}' }], body: mark('To={{phone}}&From=+10000000000&Body=Код для входа: {{code}}'), wrong: '' } },
  { id: 'vonage', name: 'Vonage', about: mark('В секрет вставьте ключ API и его секрет через двоеточие. В теле замените CRM именем или номером отправителя'), service: { url: 'https://api.nexmo.com/v1/messages', method: 'POST', headers: [...JSON_BODY, { name: 'Authorization', value: 'Basic {{secret}}' }], body: mark('{"channel": "sms", "message_type": "text", "from": "CRM", "to": "{{number}}", "text": "Код для входа: {{code}}"}'), wrong: '' } },
  { id: 'infobip', name: 'Infobip', about: mark('В секрет вставьте ключ API. В адресе укажите свой адрес из кабинета Infobip, в теле замените CRM именем отправителя'), service: { url: 'https://api.infobip.com/sms/3/messages', method: 'POST', headers: [...JSON_BODY, { name: 'Authorization', value: 'App {{secret}}' }], body: mark('{"messages": [{"sender": "CRM", "destinations": [{"to": "{{number}}"}], "content": {"text": "Код для входа: {{code}}"}}]}'), wrong: '"REJECTED"' } },
];

// ——— Ответы сервера ———

/** GET /api/settings/signin */
export interface SigninPage {
  settings: SigninSettings;
  /** Способы, которые есть в системе. why: почему способ сейчас не работает. null: работает. */
  ways: { kind: WayKind; why: string | null }[];
  /** Сколько людей с этой ролью и сколько из них уже настроили второй шаг. */
  roles: { id: string; name: string; color: string; admin: boolean; people: number; ready: number }[];
  /** Адрес, с которого открыта эта страница. */
  ip: string;
  timezone: string;
}

/** Что нужно, чтобы пройти второй шаг. */
export interface SecondAsk {
  /** to: куда придёт код, часть адреса скрыта. */
  ways: { kind: WayKind; to: string | null }[];
  /** Есть ли неиспользованные запасные коды. */
  backup: boolean;
  /** 0: запоминать устройство нельзя. */
  rememberDays: number;
}
/** Ответ на вход и на подтверждение. second: пароль верный, нужен второй шаг. */
export type SigninReply = { ok: true } | { ok: false; second: SecondAsk };

/** GET /api/signin/options, доступно без входа. */
export interface SigninOptions {
  keyLogin: boolean;
  recovery: CodeKind[];
  /** Систему только что установили, и войти ещё некому, кроме первого администратора. Приходит только на этот же компьютер и в частную сеть. */
  first?: true;
}

/** GET /api/signin/mine */
export interface MySignin {
  ways: { id: string; kind: WayKind; name: string; createdAt: string; seenAt: string | null }[];
  /** Что можно настроить. to: подтверждённый адрес, null: его ещё нет. */
  offers: { kind: WayKind; to: string | null }[];
  contacts: { kind: ContactKind; value: string; confirmedAt: string }[];
  /** Какие контакты сейчас можно подтвердить. */
  contactKinds: ContactKind[];
  /** Осталось запасных кодов. */
  backup: number;
  /** Второй шаг обязателен с этой даты (бывает и прошедшей); null: по желанию. */
  since: string | null;
}
/** Ответ на добавление способа. codes: запасные коды, их показывают один раз, вместе с первым способом. */
export interface WayAdded {
  codes: string[] | null;
}

/** GET /api/signin/devices */
export interface DeviceView {
  /** Сеанс; null: устройство запомнено, но сейчас с него не вошли. */
  sessionId: string | null;
  deviceId: string | null;
  /** «Chrome, Windows». */
  name: string;
  ip: string | null;
  createdAt: string;
  seenAt: string;
  current: boolean;
  /** Второй шаг на нём не спрашивается. */
  trusted: boolean;
}

/** GET /api/users/:id/signin: для карточки сотрудника. */
export interface UserSignin {
  ways: WayKind[];
  mayReset: boolean;
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** Открыт ли вход. day: номер дня недели, now: минуты с начала суток по часам компании. */
export function hoursOpen(h: Hours, day: number, now: number): boolean {
  const [from, to] = [minutes(h.from), minutes(h.to)];
  if (from < to) return h.days.includes(day) && now >= from && now < to;
  return (h.days.includes(day) && now >= from) || (h.days.includes(day === 1 ? 7 : day - 1) && now < to);
}
