// Личный кабинет: из чего он состоит и что сотрудник меняет в нём сам. Одни и те же правила читают сервер, кабинет и страница настроек.
import { isComputed, type FieldDef, type RowData } from './fields.ts';
import { live, mark } from './i18n.ts';
import type { NoticeKind } from './notices.ts';

export type Mode = 'hidden' | 'view' | 'ask' | 'edit';
export const MODES: Record<Mode, string> = { hidden: mark('Скрыто'), view: mark('Видно'), ask: mark('Меняет с подтверждения HR'), edit: mark('Сотрудник может менять') };
export const MODE_IDS = Object.keys(MODES) as Mode[];
/** Несколько ролей: действует самое широкое, как и у остальных прав. */
export const widestMode = (list: Mode[]): Mode => MODE_IDS[Math.max(...list.map((m) => MODE_IDS.indexOf(m)))];

export type BlockId = 'profile' | 'work' | 'growth' | 'pay' | 'away' | 'notices' | 'security' | 'learning' | 'lang' | 'look';
/** modes: что вообще можно выбрать. Один вариант: блок есть у всех, и спрятать его нельзя. */
export const BLOCKS: Record<BlockId, { name: string; about: string; modes: Mode[] }> = {
  profile: { name: mark('Профиль'), about: mark('Фото, имя, роли, команда и поля из карточки сотрудника'), modes: ['view'] },
  work: { name: mark('Моя работа'), about: mark('Часы, смены и статистика. Пока за человеком ведётся учёт времени, блок виден ему всегда'), modes: ['hidden', 'view'] },
  growth: { name: mark('Мой рост'), about: mark('Уровень и что осталось до следующего, внутри «Моей работы»'), modes: ['hidden', 'view'] },
  pay: { name: mark('Мои начисления'), about: mark('Сколько начислено и ждёт ведомости, внутри «Моей работы»'), modes: ['hidden', 'view'] },
  away: { name: mark('Отпуск и заместитель'), about: mark('Когда человека нет и кто получает его задачи'), modes: ['hidden', 'view', 'edit'] },
  notices: { name: mark('Уведомления'), about: mark('Какие уведомления получать'), modes: ['hidden', 'edit'] },
  security: { name: mark('Вход и безопасность'), about: mark('Пароль, второй шаг входа и свои устройства. Без этого блока человек не защитит свой вход'), modes: ['edit'] },
  learning: { name: mark('Обучение'), about: mark('Показывать ли инструкции и что уже пройдено'), modes: ['hidden', 'edit'] },
  lang: { name: mark('Язык'), about: mark('Язык системы, внутри «Профиля». Виден, когда готово больше одного языка'), modes: ['hidden', 'edit'] },
  look: { name: mark('Оформление'), about: mark('Своя тема и свой цвет выделения. Если скрыть, у человека будет тема компании, а выбранное им вернётся, когда блок снова откроют'), modes: ['hidden', 'edit'] },
};
export const BLOCK_IDS = Object.keys(BLOCKS) as BlockId[];

/** Поля, которые есть у каждого, даже если карточки в базе «Сотрудники» нет. Логин и роли сотрудник не меняет никогда. */
export const OWN_FIELDS: { id: string; name: string; type: FieldDef['type']; modes: Mode[]; mode: Mode }[] = live([
  { id: '@photo', name: mark('Фото'), type: 'file', modes: ['hidden', 'view', 'ask', 'edit'], mode: 'edit' },
  { id: '@name', name: mark('Имя'), type: 'text', modes: ['view', 'ask', 'edit'], mode: 'ask' },
  { id: '@login', name: mark('Логин'), type: 'text', modes: ['hidden', 'view'], mode: 'view' },
  { id: '@roles', name: mark('Роли'), type: 'text', modes: ['hidden', 'view'], mode: 'view' },
  { id: '@team', name: mark('Команда'), type: 'team', modes: ['hidden', 'view'], mode: 'view' },
  { id: '@lead', name: mark('Руководитель'), type: 'user', modes: ['hidden', 'view'], mode: 'view' },
]);
/** Эти поля карточки повторяют имя, вход и команду, поэтому отдельно не показываются. */
const SAME = ['st_name', 'st_user', 'st_team', 'st_status'];
/** От этих зависит зарплата: сотрудник их не меняет даже с подтверждением. */
const PAY_FIELDS = ['st_rate', 'st_currency', 'st_rate_from', 'st_hired', 'st_left'];
/** С чего начинает новая система. Остальные поля карточки скрыты, пока администратор их не откроет. */
const FIRST: Record<string, Mode> = { st_job: 'view', st_hired: 'view', st_phone: 'ask', st_birth: 'ask' };
/** Что действует, пока администратор ничего не выбрал. */
export const firstField = (id: string): Mode => OWN_FIELDS.find((f) => f.id === id)?.mode ?? FIRST[id] ?? 'hidden';
export const firstBlock = (id: BlockId): Mode => BLOCKS[id].modes.at(-1)!;

export interface CabinetField {
  field: FieldDef;
  modes: Mode[];
  /** Что действует, пока администратор ничего не выбрал. */
  mode: Mode;
}
/** Все поля кабинета: свои и из карточки. */
export function cabinetFields(card: FieldDef[]): CabinetField[] {
  return [
    ...OWN_FIELDS.map(({ id, name, type, modes, mode }) => ({ field: { id, name, type }, modes, mode })),
    ...card.filter((f) => !SAME.includes(f.id)).map((field): CabinetField => ({
      field, mode: firstField(field.id),
      // Секрет нельзя пересказать в заявке, а формулу и посчитанное от неё человек не вводит.
      modes: isComputed(field) || PAY_FIELDS.includes(field.id) ? ['hidden', 'view'] : field.type === 'secret' ? ['hidden', 'view', 'edit'] : ['hidden', 'view', 'ask', 'edit'],
    })),
  ];
}

export interface Line<T extends string = string> {
  id: T;
  mode: Mode;
}
/** Отличия одной роли от общих правил. Чего здесь нет, то у роли как у всех. */
export interface RoleCabinet {
  blocks: Partial<Record<BlockId, Mode>>;
  fields: Record<string, Mode>;
}
export interface CabinetSettings {
  /** По порядку показа. */
  blocks: Line<BlockId>[];
  fields: Line[];
  roles: Record<string, RoleCabinet>;
}

const fit = (mode: unknown, modes: Mode[], first: Mode): Mode => (modes.includes(mode as Mode) ? (mode as Mode) : first);
/** Сохранённое вместе с тем, что появилось позже. Исчезнувшие поля и недопустимые режимы отбрасываются. */
export function fullCabinet(saved: Partial<CabinetSettings> | null | undefined, fields: CabinetField[]): CabinetSettings {
  const lines = <T extends string>(list: Line<T>[] | undefined, all: { id: T; modes: Mode[]; first: Mode }[]): Line<T>[] => {
    const known = (list ?? []).flatMap((x) => { const a = all.find((y) => y.id === x.id); return a ? [{ id: a.id, mode: fit(x.mode, a.modes, a.first) }] : []; });
    return [...known, ...all.filter((a) => !known.some((x) => x.id === a.id)).map((a) => ({ id: a.id, mode: a.first }))];
  };
  const pick = <T extends string>(own: Partial<Record<T, Mode>> | undefined, all: { id: T; modes: Mode[] }[]) =>
    Object.fromEntries(Object.entries(own ?? {}).filter(([id, mode]) => all.find((a) => a.id === id)?.modes.includes(mode as Mode))) as Record<T, Mode>;
  const [blocks, own] = [BLOCK_IDS.map((id) => ({ id, modes: BLOCKS[id].modes, first: firstBlock(id) })), fields.map((f) => ({ id: f.field.id, modes: f.modes, first: f.mode }))];
  return {
    blocks: lines(saved?.blocks, blocks), fields: lines(saved?.fields, own),
    roles: Object.fromEntries(Object.entries(saved?.roles ?? {}).map(([id, r]) => [id, { blocks: pick(r?.blocks, blocks), fields: pick(r?.fields, own) }] as const).filter(([, r]) => Object.keys(r.blocks).length + Object.keys(r.fields).length)),
  };
}
/** Что действует для человека с этими ролями. */
export function cabinetFor(s: CabinetSettings, roleIds: string[]): { blocks: Line<BlockId>[]; fields: Line[] } {
  const mode = (kind: 'blocks' | 'fields', x: Line): Mode => (roleIds.length ? widestMode(roleIds.map((r) => (s.roles[r]?.[kind] as Record<string, Mode> | undefined)?.[x.id] ?? x.mode)) : x.mode);
  return { blocks: s.blocks.map((x) => ({ ...x, mode: mode('blocks', x) })), fields: s.fields.map((x) => ({ ...x, mode: mode('fields', x) })) };
}

// ——— Ответы сервера ———

/** Изменение, о котором ещё не решили или решили недавно. */
export interface ChangeView {
  id: string;
  requestId: string;
  fields: string[];
  status: 'waiting' | 'done' | 'declined';
  at: string;
}
/** GET /api/cabinet */
export interface Cabinet {
  blocks: Line<BlockId>[];
  /** Только видимые этому человеку, по порядку. */
  fields: { field: FieldDef; mode: Mode }[];
  values: RowData;
  labels: Record<string, string>;
  /** Есть ли карточка в базе «Сотрудники». Без неё поля карточки пусты и менять их некуда. */
  card: boolean;
  changes: ChangeView[];
  muted: NoticeKind[];
  /** Виды, которые администратор сделал обязательными: отказаться от них нельзя. */
  must: NoticeKind[];
}
/** GET /api/cabinet/learning */
export interface Passed {
  processId: string;
  process: string;
  /** Пусто: инструкция ко всему процессу. */
  step: string;
  at: string;
  /** Инструкцию с тех пор изменили. */
  old: boolean;
}
/** GET /api/settings/cabinet */
export interface CabinetSetup {
  settings: CabinetSettings;
  fields: { field: FieldDef; modes: Mode[] }[];
  /** Процесс подтверждения. null: его ещё нет, он появится, когда выберут «с подтверждения HR». */
  process: { id: string; name: string; working: boolean } | null;
}
