// Телеграм: боты, меню, группы, привязка сотрудников. Общие типы сервера и интерфейса.
import { mark } from './i18n.ts';
import type { NoticeKind } from './notices.ts';

export const BOT_KINDS = {
  staff: { name: mark('Для сотрудников'), about: mark('Уведомления, задачи и запуск процессов. Работает только у тех, кто привязал свой Телеграм') },
  client: { name: mark('Для клиентов'), about: mark('Открыт всем: принимает заявки по формам и переписку. Внутренних данных не показывает') },
} as const;
export type BotKind = keyof typeof BOT_KINDS;

export const MENU_KINDS = {
  start: { name: mark('Запустить процесс'), icon: 'rocket' },
  tasks: { name: mark('Мои задачи'), icon: 'list-checks' },
  growth: { name: mark('Мой рост и начисления'), icon: 'award' },
  report: { name: mark('Показать отчёт'), icon: 'chart-column' },
  text: { name: mark('Прислать текст'), icon: 'message-circle' },
} as const;
export type MenuKind = keyof typeof MENU_KINDS;
/** Клиенту открыты только заявки и готовые ответы. */
export const CLIENT_MENU: MenuKind[] = ['start', 'text'];

export interface BotMenuItem {
  id: string;
  kind: MenuKind;
  /** Надпись на кнопке. */
  name: string;
  /** Команда без косой черты. Пусто: только кнопка. */
  command: string;
  /** Кому видна. Пусто: всем сотрудникам. */
  roleIds: string[];
  processId: string | null;
  reportId: string | null;
  text: string;
  /** Для «Мой рост и начисления»: показывать суммы. */
  sums: boolean;
}
export const COMMAND = /^[a-z][a-z0-9_]{0,31}$/;
/** Эти команды у бота свои. */
export const OWN_COMMANDS = ['start', 'menu', 'cancel'];

export type BotMode = 'poll' | 'hook';
export interface BotView {
  id: string;
  name: string;
  kind: BotKind;
  teamId: string | null;
  username: string;
  hasToken: boolean;
  mode: BotMode;
  status: 'new' | 'ok' | 'error';
  error: string | null;
  seenAt: string | null;
  menu: BotMenuItem[];
  greeting: string;
  /** Сколько сотрудников получают уведомления через этого бота. */
  people: number;
}

export const GROUP_EVENTS = {
  started: mark('Новая заявка'),
  step: mark('Заявка пришла на шаг'),
  step_done: mark('Шаг выполнен'),
  late: mark('Срок шага прошёл'),
  stuck: mark('Заявка остановилась'),
  finished: mark('Заявка закрыта'),
} as const;
export type GroupEvent = keyof typeof GROUP_EVENTS;
/** Эти события относятся к шагу, и для них можно выбрать шаги. */
export const STEP_EVENTS: GroupEvent[] = ['step', 'step_done', 'late'];
export interface GroupRule {
  /** null: любой процесс. */
  processId: string | null;
  /** Пусто: любой шаг. */
  stepIds: string[];
  events: GroupEvent[];
}
export interface GroupView {
  id: string;
  botId: string;
  name: string;
  /** Название чата в Телеграме. null: чат ещё не выбран. */
  chat: string | null;
  /** Бота из чата убрали. */
  gone: boolean;
  /** Кто добавил бота в чат. */
  addedBy: { name: string; known: boolean } | null;
  rules: GroupRule[];
}

export interface TelegramSettings {
  /** От этих видов уведомлений сотрудник отказаться не может. */
  must: NoticeKind[];
  /** Процессы, о которых бот пишет подробно. */
  details: string[];
}
export interface LinkedPerson {
  userId: string;
  name: string;
  username: string;
  botId: string | null;
  /** Человек остановил бота: сообщения не доходят. */
  stopped: boolean;
  since: string;
}
/** GET /api/telegram */
export interface TelegramPage {
  bots: BotView[];
  groups: GroupView[];
  settings: TelegramSettings;
  people: LinkedPerson[];
  /** CRM открыта по https, и веб-хук возможен. */
  hooks: boolean;
}

/** GET /api/telegram/choices: из чего администратор собирает меню и правила групп. */
export interface TelegramChoices {
  processes: {
    id: string;
    name: string;
    /** Начинается по ссылке: такой процесс может запустить клиент. */
    open: boolean;
    /** Зарплата, люди и права: решают и запускают только в CRM, подробности не отправляются. */
    closed: boolean;
    /** Мне видны все заявки этого процесса. Иначе отправлять о них что-то в чат я не вправе. */
    watch: boolean;
    steps: { id: string; name: string }[];
  }[];
  reports: { id: string; name: string }[];
}
/** POST /api/telegram/bots/:id/check */
export interface BotCheck {
  ok: boolean;
  error: string | null;
  /** Бота можно добавлять в группы: это разрешает владелец бота в BotFather. */
  joins: boolean;
}

/** GET /api/telegram/mine */
export interface MyTelegram {
  /** Боты, которых сотрудник может подключить. Пусто: Телеграма в системе нет. */
  bots: { id: string; name: string; username: string }[];
  link: { username: string; name: string; botId: string | null; kinds: NoticeKind[]; quiet: { from: string; to: string } | null; stopped: boolean; since: string } | null;
  must: NoticeKind[];
}
/** POST /api/telegram/link: ссылка с одноразовым кодом. */
export interface TelegramLink {
  url: string;
  qr: string;
  until: string;
}
/** С чего начинает тот, кто только что подключился: то, что ждёт именно его. */
export const FIRST_KINDS: NoticeKind[] = ['task', 'approval', 'free', 'returned', 'late', 'message', 'mention', 'client', 'stuck', 'error', 'growth', 'time', 'system'];
