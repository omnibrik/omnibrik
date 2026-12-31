// Кабинет клиента, форма и чат на сайте: настройка и ответы сервера.
import type { FormField } from './process.ts';
import type { RowData } from './fields.ts';
import type { ExternalPage } from './runtime.ts';
import type { FreeTimes } from './slots.ts';
import { mark, tr } from './i18n.ts';
import type { Currency } from './money.ts';

export const PORTAL_WAYS = { email: mark('Код на почту'), sms: mark('Код по SMS'), telegram: mark('Код в Телеграм') } as const;
export type PortalWay = keyof typeof PORTAL_WAYS;
export const WAY_IDS = Object.keys(PORTAL_WAYS) as [PortalWay, ...PortalWay[]];

/** Чем заменить имя сотрудника. */
export const STAFF_NAMES = { name: mark('Имя'), role: mark('Роль'), hidden: mark('Одна подпись на всех') } as const;
export type StaffName = keyof typeof STAFF_NAMES;

/** Как показать значение. same: закрыто точками, если поле закрыто точками и у сотрудников. */
export const SHOWS = { same: mark('Как у сотрудников'), full: mark('Целиком'), dots: mark('Точками') } as const;
export type Show = keyof typeof SHOWS;
/** Что клиент читает о состоянии заявки. */
export const STATE_WORDS = {
  words: mark('Вашими словами, а где их нет, общими'), simple: mark('Только общими словами'), steps: mark('Названиями шагов, как у сотрудников'), none: mark('Не показывать'),
} as const;
export type StateWords = keyof typeof STATE_WORDS;
/** До каких пор открывается купленное. */
export const GOODS = { always: mark('В любой момент'), step: mark('Пока шаг ждёт ответа клиента') } as const;
export type Goods = keyof typeof GOODS;
/** Переписка в заявке другого человека из той же фирмы. */
export const FIRM_TALK = { none: mark('Не видят'), read: mark('Читают'), write: mark('Читают и пишут от своего имени') } as const;
export type FirmTalk = keyof typeof FIRM_TALK;
/** Письмо о новом ответе. */
export const LETTERS = { off: mark('Не писать'), link: mark('Сообщить, что есть ответ, и дать ссылку'), text: mark('Прислать и сам текст ответа') } as const;
export type LetterReply = keyof typeof LETTERS;
/** Кому из сотрудников что можно. edit: кто вправе менять строку клиента. */
export const STAFF_MAY = { settings: mark('Тот, кто меняет настройки системы'), edit: mark('Каждый, кто может менять строку этого клиента') } as const;
export type StaffMay = keyof typeof STAFF_MAY;
/** Когда чат спрашивает телефон или почту. */
export const ASK_CONTACT = { off: mark('Не спрашивать'), after: mark('После первого сообщения'), before: mark('До первого сообщения: без контакта не написать') } as const;
export type AskContact = keyof typeof ASK_CONTACT;

/** Состояния всей заявки. Остальные это id шагов процесса. */
export const STATE_IDS = { '@active': mark('В работе'), '@wait': mark('Ждёт вашего ответа'), '@done': mark('Готово'), '@failed': mark('Закрыта'), '@cancelled': mark('Отменена') } as const;

export interface PortalProcess {
  id: string;
  /** Как процесс называется для клиента. Пусто: как у сотрудников. */
  name: string;
  about: string;
  /** Клиент сам создаёт такую заявку. */
  start: boolean;
  /** Поле формы запуска «Связь с базой», в котором стоит клиент: по нему он видит и заявки, созданные сотрудниками. */
  by: string | null;
  /** Клиент может отменить открытую заявку. */
  cancel: boolean;
  /** На каких шагах её ещё можно отменить. Пусто: пока она открыта. */
  cancelSteps: string[];
  /** Сколько дней видна закрытая заявка. null: всегда. 0: сразу пропадает. */
  closedDays: number | null;
  /** Клиент переписывается прямо в заявке. */
  talk: boolean;
  /** Видимые поля заявки. name пусто: как у сотрудников. */
  fields: { id: string; name: string; show: Show }[];
  stateWords: StateWords;
  /** Что клиент читает о состоянии: id шага или STATE_IDS → его слова. */
  states: { id: string; name: string }[];
  /** Показать, почему заявку закрыли без результата или отменили. */
  reason: boolean;
  goods: Goods;
  /** Шаги «по ссылке», на которые отвечает клиент. Остальные внешние участники ему не видны. */
  answers: string[];
}
export interface PortalSite {
  /** Чат на сайте. */
  chat: boolean;
  /** Кому можно встраивать чат и формы: https://example.com. */
  sites: string[];
  /** Процессы, форму которых можно встроить. */
  forms: string[];
  title: string;
  hello: string;
  contact: AskContact;
  /** Посетитель прикладывает файлы. */
  files: boolean;
  /** Сколько дней без сообщений посетитель ещё видит прежнюю переписку. */
  days: number;
  /** Защита от спама: новых посетителей с одного адреса в час и сообщений одного посетителя в день. */
  visitors: number;
  messages: number;
}
export interface PortalSettings {
  on: boolean;
  /** База клиентов. */
  baseId: string | null;
  /** По каким полям базы узнаём клиента. */
  emailField: string | null;
  phoneField: string | null;
  ways: PortalWay[];
  /** open: незнакомый человек регистрируется сам. invite: входят только приглашённые. */
  signup: 'open' | 'invite';
  /** Какой команде достаётся строка нового клиента. null: никакой, её видит тот, кому открыта вся база. */
  signupTeam: string | null;
  /** Сколько дней без посещений вход остаётся открытым. */
  sessionDays: number;
  /** Поле базы клиентов: у кого оно одинаковое, тот из одной фирмы и видит общие заявки. null: каждый видит только своё. */
  firmField: string | null;
  /** Поле «Да или нет»: заявки коллег видит только тот, у кого стоит «Да». null: видят все. */
  firmLead: string | null;
  /** Что ещё открыто в заявке коллеги, кроме её полей и состояния. */
  firm: { act: boolean; documents: boolean; goods: boolean; talk: FirmTalk };
  title: string;
  hello: string;
  staff: StaffName;
  /** Подпись вместо имени: «Поддержка». */
  staffLabel: string;
  processes: PortalProcess[];
  /** Номер заявки: по нему видно, сколько их всего. */
  numbers: boolean;
  /** Документы по каким шаблонам видит клиент. */
  papers: string[];
  /** Отдавать и файл Word. Документ, у которого есть только Word, виден всегда. */
  word: boolean;
  /** Что клиент видит и меняет в своей карточке. */
  profile: { id: string; name: string; show: Show; edit: boolean }[];
  /** Общая переписка, не про заявку. */
  talk: boolean;
  /** Клиент прикладывает файлы в переписке. */
  files: boolean;
  letters: { reply: LetterReply; ask: boolean; /** Не чаще одного письма об ответах за столько минут. */ minutes: number };
  /** Кто приглашает клиента и закрывает ему доступ. */
  openBy: StaffMay;
  /** Кто смотрит кабинет глазами клиента и сколько минут открыт просмотр. */
  lookBy: StaffMay;
  lookMinutes: number;
  site: PortalSite;
}
export const emptyPortal = (): PortalSettings => ({
  on: false, baseId: null, emailField: null, phoneField: null, ways: ['email'], signup: 'invite', signupTeam: null, sessionDays: 30, firmField: null, firmLead: null, firm: { act: true, documents: true, goods: false, talk: 'read' }, title: '', hello: '', staff: 'hidden', staffLabel: '',
  processes: [], numbers: true, papers: [], word: false, profile: [], talk: true, files: true, letters: { reply: 'link', ask: true, minutes: 15 }, openBy: 'edit', lookBy: 'settings', lookMinutes: 30,
  site: { chat: false, sites: [], forms: [], title: '', hello: '', contact: 'after', files: true, days: 90, visitors: 20, messages: 300 },
});
export const newPortalProcess = (id: string): PortalProcess => ({
  id, name: '', about: '', start: true, by: null, cancel: false, cancelSteps: [], closedDays: null, talk: true, fields: [], stateWords: 'words', states: [], reason: false, goods: 'always', answers: [],
});

/** Что в этой настройке открывает клиенту или наружу больше обычного. Ключ нужен, чтобы заметить новое, текст читает человек. */
export function portalRisks(s: PortalSettings, names: { process: (id: string) => string; field: (id: string) => string; masked: (processId: string | null, fieldId: string) => boolean }): { key: string; text: string }[] {
  const out: { key: string; text: string }[] = [];
  const add = (key: string, text: string) => out.push({ key, text });
  for (const p of s.processes) {
    const process = names.process(p.id);
    if (p.stateWords === 'steps') add(`steps:${p.id}`, tr('«{process}»: клиент прочитает названия шагов так, как их написали для сотрудников', { process }));
    if (p.reason) add(`reason:${p.id}`, tr('«{process}»: клиент прочитает причину отказа дословно, как её написал сотрудник', { process }));
    for (const f of p.fields) if (f.show === 'full' && names.masked(p.id, f.id)) add(`full:${p.id}:${f.id}`, tr('«{process}»: поле закрыто точками даже у сотрудников, а клиент увидит его целиком', { process }));
  }
  for (const f of s.profile) if (f.show === 'full' && names.masked(null, f.id)) add(`full::${f.id}`, tr('Поле «{name}» закрыто точками у сотрудников, а в карточке клиента будет видно целиком', { name: names.field(f.id) }));
  if (s.firmField && s.firm.goods) add('goods', tr('Любой человек из фирмы откроет ключи и коды, которые купил его коллега'));
  if (s.letters.reply === 'text') add('letter', tr('Текст ответов уйдёт обычным письмом: его прочитает каждый, у кого есть доступ к этому ящику'));
  if (s.lookBy === 'edit') add('look', tr('Сотрудник, которому открыта строка клиента, увидит и его заявки, документы и переписку, даже если сами они ему закрыты'));
  return out;
}

/** «Example.com/» → «https://example.com». Годится и https://*.example.com. null: это не адрес сайта. */
export function siteOrigin(raw: string): string | null {
  const text = raw.trim().toLowerCase().replace(/\/+$/, '');
  const m = /^(?:(https?):\/\/)?((?:\*\.)?(?:[a-z0-9\u0430-\u044f\u0451](?:[a-z0-9\u0430-\u044f\u0451-]{0,61}[a-z0-9\u0430-\u044f\u0451])?\.)*[a-z0-9\u0430-\u044f\u0451](?:[a-z0-9\u0430-\u044f\u0451-]{0,61}[a-z0-9\u0430-\u044f\u0451])?)(:\d{1,5})?$/.exec(text);
  if (!m) return null;
  const [, scheme = 'https', host, port = ''] = m;
  // Сайт без точки в имени это только собственный компьютер разработчика. Звёздочка без имени открыла бы всех.
  if (!host.includes('.') && host !== 'localhost') return null;
  if (host.startsWith('*.') && host.split('.').length < 3) return null;
  try {
    // Кириллический адрес в заголовке ответа записывается латиницей.
    const plain = new URL(`${scheme}://${host.replace(/^\*\./, '')}`).hostname;
    return `${scheme}://${host.startsWith('*.') ? '*.' : ''}${plain}${port}`;
  } catch {
    return null;
  }
}
/** Разрешён ли сайт. origin: как его назвал браузер. */
export const siteAllowed = (sites: string[], origin: string): boolean => sites.some((s) => {
  const wild = /^(https?:\/\/)\*\.(.+)$/.exec(s);
  return wild ? origin.startsWith(wild[1]) && origin.endsWith(`.${wild[2]}`) && origin.length > s.length - 1 : s === origin;
});

/** Прошло ли условие «не позже чем за N часов». */
export const mayCancel = (at: string, hours: number | null, now = Date.now()): boolean => hours !== null && new Date(at).getTime() - now >= hours * 3_600_000;

// ——— Что видит клиент ———

/** GET /api/portal/look: до входа. */
export interface PortalLook {
  title: string;
  hello: string;
  ways: { id: PortalWay; name: string }[];
  signup: 'open' | 'invite';
  /** Нужны полям с деньгами: справочника у кабинета нет. */
  currencies: Currency[];
  currency: string | null;
}
export type SigninReply =
  | { next: 'in' }
  /** Один адрес стоит у нескольких клиентов: за кого войти. */
  | { next: 'choose'; clients: { id: string; name: string }[] }
  | { next: 'register'; form: FormField[]; values: RowData };
export interface PortalMe {
  name: string;
  /** Кабинет смотрит сотрудник: менять ничего нельзя. */
  preview: boolean;
  title: string;
  hello: string;
  talk: boolean;
  documents: boolean;
  profile: boolean;
  /** Можно приложить файл к сообщению. */
  files: boolean;
  /** Что можно создать самому. */
  start: { id: string; name: string; about: string }[];
  /** Новые ответы в общей переписке. */
  unread: number;
  /** Часы компании: по ним показано время записей. */
  timezone: string;
}
/** Цвет состояния: ждём клиента, в работе, хорошо закончилось, закрыто. */
export type StateTone = 'wait' | 'work' | 'done' | 'closed';
export interface PortalCard {
  id: string;
  /** null: номера клиенту не показывают. */
  no: number | null;
  name: string;
  /** Пусто: состояние клиенту не показывают. */
  state: string;
  tone: StateTone;
  createdAt: string;
  closed: boolean;
  /** Одно-два значения, по которым заявку узнают. */
  about: string;
  /** Ближайшая запись на время. */
  booked: string | null;
  /** Если ближайшая запись это бронь по дням: первый и последний день. */
  days?: { from: string; until: string };
  /** Чья заявка, если это другой человек из той же фирмы. */
  owner: string | null;
  /** Новые ответы в переписке этой заявки. */
  unread: number;
}
/** Значение уже готово к показу: ни id, ни лишних вариантов списка в нём нет. */
export interface PortalValue {
  name: string;
  /** booking: время записи, его показывают по часам компании. */
  kind: 'text' | 'long' | 'date' | 'datetime' | 'booking' | 'file' | 'url';
  text: string;
  files?: PortalFile[];
}
export interface PortalFile {
  id: string;
  name: string;
  size: number;
}
export interface PortalDocument {
  id: string;
  title: string;
  number: string;
  at: string;
  pdf: string | null;
  word: string | null;
  /** Ответ на просьбу о согласии ещё ждут: адрес страницы /agree/…. */
  agree: string | null;
  agreed: 'agreed' | 'refused' | null;
  sheet: string | null;
}
export interface PortalBooking {
  id: string;
  name: string;
  at: string;
  minutes: number;
  /** Бронь по дням: первый и последний день, ГГГГ-ММ-ДД. */
  days?: { from: string; until: string };
  /** К кому или куда. Пусто: клиенту это не показывают. */
  who: string;
  cancel: boolean;
  /** До какого времени можно отменить. */
  until: string | null;
}
export interface PortalRequest extends PortalCard {
  /** Почему закрыта, если администратор разрешил это показать. */
  reason: string | null;
  fields: PortalValue[];
  tasks: { id: string; title: string }[];
  /** Купленное: открывается кнопкой. row: строка, если их куплено несколько. */
  goods: { task: string; n: number; row: string | null; name: string }[];
  documents: PortalDocument[];
  bookings: PortalBooking[];
  /** read: переписку ведёт другой человек из фирмы. */
  talk: 'none' | 'read' | 'write';
  cancel: boolean;
}
export interface PortalMessage {
  id: string;
  /** Написал клиент. */
  mine: boolean;
  who: string;
  text: string;
  files: PortalFile[];
  at: string;
}
export interface PortalTalk {
  messages: PortalMessage[];
  more: boolean;
}

// ——— Сайт ———

/** GET /api/site/look */
export interface SiteLook {
  title: string;
  hello: string;
  contact: AskContact;
  files: boolean;
  /** Пропуск для первой отправки: без него сообщение не примут. */
  check: string;
}
export interface SiteReply {
  /** Метка посетителя. Приходит один раз, вместе с первым сообщением. */
  visitor?: string;
  messages: PortalMessage[];
}

// ——— Для сотрудников ———

/** GET /api/portal-clients: у кого есть доступ. */
export interface PortalClient {
  rowId: string;
  name: string;
  state: 'invited' | 'active' | 'closed';
  invitedAt: string | null;
  seenAt: string | null;
}
/** GET /api/portal-clients. limit: предел просмотров базы кончился, показаны не все. */
export interface PortalClients {
  items: PortalClient[];
  more: boolean;
  limit?: { text: string };
}
/** GET /api/portal-clients/:rowId: одна строка базы клиентов. shown false: это не база клиентов, или кабинет выключен. */
export interface PortalAccess {
  shown: boolean;
  /** none: ни разу не входил, и его не приглашали. */
  state: 'none' | 'invited' | 'active' | 'closed';
  /** Можно прислать приглашение письмом. */
  email: boolean;
  /** Сотрудник может пригласить и закрыть доступ. */
  edit: boolean;
  /** Сотрудник может посмотреть кабинет глазами этого клиента. */
  look: boolean;
  link: string;
  seenAt: string | null;
}
/** GET /api/settings/portal: настройка и то, из чего её собирают. */
export interface PortalWorld {
  settings: PortalSettings;
  problems: string[];
  /** Адрес кабинета. */
  url: string;
  /** Настроены ли сейчас способы прислать код. */
  ways: { id: PortalWay; name: string; ready: boolean }[];
  papers: { id: string; name: string }[];
  processes: PortalWorldProcess[];
}
export interface PortalWorldProcess {
  id: string;
  name: string;
  /** Клиент может начать такую заявку сам. */
  start: boolean;
  /** Адрес формы для сайта. null: процесс не запускается по ссылке. */
  form: string | null;
  fields: { id: string; name: string; type: string; linkBaseId?: string; /** У сотрудников закрыто точками. */ masked?: boolean }[];
  /** Все шаги по порядку. ask: шаг выполняет человек снаружи. */
  steps: { id: string; name: string; ask: boolean }[];
}
export type { FreeTimes };

/** Замечания к настройке. Пока они есть, кабинет не включить. */
export function portalProblems(s: PortalSettings, fieldName: (id: string) => string | undefined, world: { required: string[]; locked: string[] }): string[] {
  const out: string[] = [];
  if (!s.baseId) return [tr('Выберите базу, в которой лежат клиенты')];
  if (!s.emailField && !s.phoneField) out.push(tr('Выберите поле базы с почтой или телефоном: по нему система узнаёт клиента'));
  if (!s.ways.length) out.push(tr('Выберите хотя бы один способ входа'));
  if (s.ways.includes('email') && !s.emailField) out.push(tr('Для входа по почте выберите поле с почтой'));
  if (s.ways.includes('sms') && !s.phoneField) out.push(tr('Для входа по SMS выберите поле с телефоном'));
  for (const f of s.profile) if (f.edit && f.show === 'dots') out.push(tr('Поле «{name}» закрыто точками, поэтому менять его клиент не может. Покажите его целиком или оставьте только просмотр', { name: fieldName(f.id) ?? '' }));
  for (const f of s.profile) if (f.edit && world.locked.includes(f.id)) out.push(tr('Поле «{name}» клиент менять не может: по нему система решает, кто он и что ему видно', { name: fieldName(f.id) ?? '' }));
  if (s.signup === 'open') {
    const asked = new Set(s.profile.filter((f) => f.edit).map((f) => f.id));
    if (!s.ways.some((w) => w !== 'telegram')) out.push(tr('Для самостоятельной регистрации нужен вход по почте или SMS: в Телеграме код получает только тот, с кем уже переписывались'));
    for (const id of world.required) {
      const name = fieldName(id) ?? '';
      // Почту и телефон при регистрации человек не вписывает, а подтверждает кодом.
      if (id === s.emailField || id === s.phoneField) {
        if (s.ways.includes(id === s.emailField ? 'sms' : 'email')) out.push(tr('Поле «{name}» обязательное, а тот, кто входит другим способом, его не подтвердит. Сделайте поле необязательным или оставьте один способ входа', { name }));
      } else if (!asked.has(id)) out.push(tr('Поле «{name}» обязательное, а при регистрации его не спрашивают. Разрешите клиенту его заполнять или сделайте необязательным', { name }));
    }
  }
  return out;
}
/** GET /api/portal/profile */
export interface PortalProfile {
  values: (PortalValue & { id: string })[];
  /** Поля, которые клиент меняет сам, и их нынешние значения. */
  form: FormField[];
  data: RowData;
}
/** GET /api/site/forms/:token */
export interface SiteForm {
  page: ExternalPage;
  check: string;
}
