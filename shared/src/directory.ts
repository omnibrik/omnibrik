// Ответы общих маршрутов: кто вошёл и какие справочники нужны формам и конструкторам.
import type { FieldDef } from './fields.ts';
import type { Habits } from './habits.ts';
import type { Lang } from './i18n.ts';
import type { MenuEntry } from './menu.ts';
import type { Currency, RateSet } from './money.ts';
import type { FormField } from './process.ts';
import type { Access, BaseGrant, ProcessGrant } from './rights.ts';
import type { CompanyLook, OwnLook, SkinId } from './skins.ts';

/** GET /api/me */
export interface Me {
  id: string;
  login: string;
  name: string;
  teamId: string | null;
  mustChangePassword: boolean;
  /** Свой язык сотрудника, а если он не выбран, язык компании. */
  lang: Lang;
  access: Access;
  /** Непрочитанные уведомления. */
  unread: number;
  /** Файл с фотографией. */
  photo?: string | null;
  /** Своя тема и свой цвет выделения. Пусто: как у компании. Администратор запретил выбирать: пусто всегда. */
  look: OwnLook;
  /** Через сколько минут без действий система попросит войти снова. */
  idleMinutes?: number;
  /** С какой даты человеку понадобится второй шаг входа, а он его ещё не настроил. null: ничего не нужно. */
  secondSince?: string | null;
  sections: { id: string; name: string; icon: string }[];
  /** Готовое боковое меню: порядок, группы и только то, на что есть права. */
  menu: MenuEntry[];
  /** Полоса внизу на телефоне, без «Меню»: оно там всегда. id: search и notices, у остальных есть адрес. */
  bar: MenuEntry[];
  /** Каким разделом заменена главная для ролей этого человека. */
  home: string | null;
}

/** GET /api/directory: всё, что сотруднику можно видеть по названиям. */
export interface Directory {
  /** Основная валюта; null, пока её не выбрали. */
  currency: string | null;
  /** Часовой пояс компании. */
  timezone?: string;
  currencies: Currency[];
  /** Остальные включённые валюты одной строкой, когда их много: «AED2 JPY0». Разбирает unpackCurrencies из money.ts. */
  moreCurrencies?: string;
  rateSets: RateSet[];
  roles: { id: string; key: string | null; name: string; color: string }[];
  /** parentId: отдел, в который входит команда. */
  teams: { id: string; name: string; leadId: string | null; parentId: string | null }[];
  /** Уволенные тоже здесь (active: false), чтобы в истории были имена. */
  users: { id: string; name: string; teamId: string | null; roleIds: string[]; active: boolean; /** ИИ-агент, а не человек. */ agent?: boolean; /** Файл с фотографией. */ photo?: string }[];
  /** Доступные базы. Редакторам процессов видны все, grant показывает настоящие права. */
  bases: { id: string; key: string | null; name: string; icon: string; titleField: string | null; fields: FieldDef[]; grant: BaseGrant }[];
  kinds: { id: string; key: string | null; name: string; icon: string; color: string }[];
  processes: {
    id: string;
    key: string | null;
    kindId: string;
    name: string;
    icon: string;
    isBlock: boolean;
    published: boolean;
    /** Форма запуска опубликованной версии. */
    form: FormField[];
    startKind: string;
    /** База, со строки которой процесс начинается. */
    startBaseId?: string | null;
    grant: ProcessGrant;
  }[];
  categories: { id: string; key: string | null; name: string; kind: 'income' | 'expense' }[];
  /** companyId: чей это счёт. */
  accounts: { id: string; name: string; currency: string; companyId?: string }[];
  /** Группы в Телеграме, куда пишут процессы. Только у того, кто собирает процессы или настраивает ботов. */
  telegramGroups?: { id: string; name: string }[];
  /** Наши компании, открытые этому сотруднику. Основная первая. */
  companies?: { id: string; name: string; main: boolean }[];
  /** Реквизиты нашей компании: значения our.<id> в процессах и документах. */
  companyFields?: FieldDef[];
  projects: { id: string; name: string }[];
  /** Уровни сотрудников по порядку. line: линейка, к которой относится уровень. */
  grades?: { id: string; name: string; color: string; lineId: string; line: string }[];
  /** Только имена, значения сервер не отдаёт никогда. */
  secrets: string[];
}

/** GET /api/brand, доступно без входа. */
export interface Brand {
  name: string;
  /** Имя цвета из COLORS для выделений; null: свой цвет темы. */
  color: string | null;
  logo: string | null;
  logoDark: string | null;
  /** Значок для экрана телефона, квадратный PNG. Есть всегда: без картинок рисуется знак цветом компании. */
  icon: string;
  /** Для значка выбрали отдельную картинку. */
  ownIcon: boolean;
  /** Язык компании: для страницы входа, новых сотрудников и писем. */
  lang: Lang;
  /** С какого дня неделя, вид дат на английском, размер бумаги. */
  habits: Habits;
  /** Тема компании и какие темы сотрудники могут выбрать себе. */
  look: CompanyLook;
  /** В какой теме страницы для клиентов: кабинет, запись, ссылки из писем. */
  clientSkin: SkinId;
}

export interface ApiError {
  error: { code: string; message: string; fields?: Record<string, string> };
}

/** Цвета ролей, видов процессов и вариантов списка. Значения заданы в styles.css: --c-<имя>. */
export const COLORS = ['slate', 'blue', 'teal', 'green', 'gold', 'orange', 'red', 'pink', 'violet', 'indigo', 'brown', 'cyan'] as const;
export type Color = (typeof COLORS)[number];
