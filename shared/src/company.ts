// Жизнь компании: объявления, чаты, «Кто есть кто». Сами сообщения описаны в talk.ts: чат это ещё одно место для них.
import type { FieldDef, Json } from './fields.ts';
import { mark } from './i18n.ts';

// ——— Кому открыто ———

/** Всем, ролям или командам. Роль и команда складываются: достаточно подойти по одной. */
export interface Audience {
  everyone: boolean;
  roles: string[];
  /** Команда вместе с вложенными в неё и её руководителем. */
  teams: string[];
}
export const EVERYONE: Audience = { everyone: true, roles: [], teams: [] };
export const NOBODY: Audience = { everyone: false, roles: [], teams: [] };
export interface Who {
  roleIds: string[];
  /** Своя команда, все отделы над ней и команды под своим руководством. */
  teamIds: string[];
}
export const inAudience = (a: Audience, w: Who): boolean => a.everyone || a.roles.some((r) => w.roleIds.includes(r)) || a.teams.some((t) => w.teamIds.includes(t));
export const isNobody = (a: Audience): boolean => !a.everyone && !a.roles.length && !a.teams.length;

// ——— Отклики ———

export const REACTIONS = { like: mark('Нравится'), heart: mark('Спасибо'), done: mark('Сделано'), look: mark('Смотрю'), party: mark('Ура'), laugh: mark('Смешно'), sad: mark('Жаль') } as const;
export type ReactionKind = keyof typeof REACTIONS;
export const REACTION_IDS = Object.keys(REACTIONS) as ReactionKind[];
export interface Reaction {
  kind: ReactionKind;
  userIds: string[];
}

// ——— Чаты ———

/** all: вся компания, team: команда или отдел, group: своя группа, direct: личный. */
export type ChatKind = 'all' | 'team' | 'group' | 'direct';
export interface ChatCard {
  id: string;
  kind: ChatKind;
  /** Пусто у чата всей компании: он называется сам. */
  name: string;
  /** У личного чата: второй человек. */
  userId: string | null;
  people: number;
  lastAt: string | null;
  lastText: string;
  lastUserId: string | null;
  /** Больше 99 не считаем. */
  unread: number;
  /** Среди непрочитанных меня позвали через @. */
  called: boolean;
  muted: boolean;
}
/** GET /api/chats/:id */
export interface ChatDetail extends ChatCard {
  members: { userId: string; admin: boolean }[];
  /** Можно ли переименовать группу и убирать из неё людей. */
  manages: boolean;
  /** Сколько дней удалённую группу можно вернуть. null: удалить её этот человек не может. */
  removable: number | null;
  /** Почему сюда нельзя писать. null: можно. */
  closed: string | null;
  /** С какого времени написанное может читать администратор. null: чаты ему закрыты. */
  openSince: string | null;
  /** Сколько месяцев хранятся сообщения. null: всегда. */
  keepMonths: number | null;
  /** Каким процессом становится сообщение по кнопке «Сделать поручение». null: кнопки нет. */
  taskProcessId: string | null;
}
/** GET /api/chats/deleted: удалённые группы, которые этот человек может вернуть. */
export interface DeletedChat {
  id: string;
  name: string;
  people: number;
  deletedAt: string;
  deletedBy: string | null;
  /** Когда переписка сотрётся насовсем. */
  until: string;
}
/** GET /api/chats/open: чаты, которые может прочитать администратор. */
export interface OpenChat {
  id: string;
  kind: ChatKind;
  name: string;
  userIds: string[];
  lastAt: string;
  /** Сколько сообщений написано, пока чаты были открыты. */
  messages: number;
}
/** GET /api/chats/open/:id */
export interface OpenChatPage {
  chat: Omit<OpenChat, 'lastAt' | 'messages'>;
  /** Имена файлов без самих файлов: их открывают только участники. */
  messages: { id: string; userId: string; text: string; files: string[]; at: string }[];
  more: boolean;
}
/** GET /api/chats/search */
export interface ChatHit {
  id: string;
  chatId: string;
  chat: string;
  userId: string;
  text: string;
  at: string;
}
/** GET /api/company/unread: число у пункта меню. */
export interface CompanyUnread {
  chats: number;
  /** Важные объявления, которые человек не подтвердил. */
  news: number;
}
/** GET /api/company/card: карточка вместо ссылки. Приходит только тому, кому открыт сам объект. */
export interface LinkCard {
  link: string;
  icon: string;
  title: string;
  about: string;
  status: { name: string; color: string } | null;
}

// ——— Объявления ———

export interface NewsItem {
  id: string;
  title: string;
  text: string;
  authorId: string;
  audience: Audience;
  pinned: boolean;
  must: boolean;
  reactionsOn: boolean;
  commentsOn: boolean;
  state: 'draft' | 'planned' | 'published';
  /** Автор просит опубликовать: на какое время. at пусто: сразу. */
  asked: { at: string | null } | null;
  publishAt: string | null;
  publishedAt: string | null;
  editedAt: string | null;
  reactions: Reaction[];
  comments: number;
  /** Подтвердил ли я важное. */
  confirmed: boolean;
  seen: boolean;
  /** Могу ли я менять это объявление и видеть, кто его прочитал. */
  edit: boolean;
  rev: number;
}
export interface NewsPage {
  items: NewsItem[];
  more: boolean;
}
/** GET /api/news/:id/readers */
export interface NewsReaders {
  people: { userId: string; seenAt: string | null; confirmedAt: string | null }[];
}
/** GET /api/news/scope: кому человек может писать. null: никому. */
export interface NewsScope {
  /** Право на объявления всей компании. */
  all: boolean;
  /** Команды, которыми человек руководит. */
  teams: string[];
  /** Публикует не он, а тот, кто ведёт объявления. */
  check: boolean;
}

// ——— Кто есть кто ———

/** off: никому; own: решает сам человек, сначала скрыто; all: видно всем. */
export type ContactMode = 'off' | 'own' | 'all';
export const CONTACT_MODES: Record<ContactMode, string> = { off: mark('Скрыто'), own: mark('Решает сам человек'), all: mark('Видно всем') };
/** Какие поля карточки сотрудника годятся в контакты. Секреты, скрытые значения и файлы сюда не попадают никогда. */
export const contactField = (f: FieldDef): boolean => ['text', 'phone', 'email', 'url', 'list', 'date'].includes(f.type) && !f.mask && !f.pick && !['st_name', 'st_status', BIRTH].includes(f.id);
/** Дата рождения в базе «Сотрудники». */
export const BIRTH = 'st_birth';

export interface Colleague {
  id: string;
  name: string;
  photo: string | null;
  roleIds: string[];
  teamId: string | null;
  leadId: string | null;
  contacts: { field: FieldDef; value: Json; text: string }[];
  /** ММ-ДД. Года здесь нет нигде. */
  birthday: string | null;
  /** Сейчас в отпуске: последний день и кто вместо. */
  away: { until: string | null; substituteId: string | null } | null;
  /** Сейчас на смене. until: конец по графику, ЧЧ:ММ по часам компании. null: не на смене, либо это видно не всем. */
  shift: { until: string | null } | null;
}
/** GET /api/company/me: что коллеги видят обо мне и что из этого я решаю сам. */
export interface MyCard {
  contacts: { field: FieldDef; text: string; mode: ContactMode; shown: boolean }[];
  /** null: дни рождения выключены или дата не указана. */
  birthday: { date: string; shown: boolean } | null;
}

// ——— Настройка ———

export interface CompanySettings {
  /** Поля базы «Сотрудники» в «Кто есть кто». Чего здесь нет, то скрыто. */
  contacts: Record<string, ContactMode>;
  birthdays: boolean;
  /** Чат всей компании. */
  common: boolean;
  /** Сколько месяцев хранить сообщения в чатах. null: всегда. */
  keepMonths: number | null;
  /** Каким процессом становится сообщение по кнопке «Сделать поручение». null: кнопки нет. */
  taskProcessId: string | null;
}
export const FIRST_CONTACTS: Record<string, ContactMode> = { st_job: 'all', st_phone: 'own' };
/** GET /api/settings/company */
export interface CompanySetup {
  settings: CompanySettings;
  fields: FieldDef[];
  /** Сколько сообщений в чатах сейчас. */
  messages: number;
}
