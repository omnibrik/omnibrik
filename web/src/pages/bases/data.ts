// Типы ответов и общие запросы раздела «Базы».
import { useQueries } from '@tanstack/react-query';
import { useMemo, useRef } from 'react';
import {
  AlignLeft, Banknote, Calculator, Calendar, CalendarClock, Coins, CornerDownRight, Hash, Link, Link2, List, ListChecks, LockKeyhole, Mail, Paperclip, Phone, Sigma, ToggleLeft, Type, User, Users, type LucideIcon,
} from 'lucide-react';
import type { CalendarMode } from '@crm/shared/agenda';
import { hrefOf, isMasked, kindOf, ownerFieldOf, SYSTEM_FIELDS, toHuman, type FieldDef, type FieldType, type Filter, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { ownZone } from '@crm/shared/zone';
import { findRate, type RateBook } from '@crm/shared/money';
import type { ExprEnv } from '@crm/shared/expr';
import { revealsAll, type BaseGrant } from '@crm/shared/rights';
import { api, ApiFail, queryClient, steady, useGet } from '../../app/api';
import { useDirectory } from '../../app/session';
import type { Labels } from '../../ui/fields';

export interface BaseInfo {
  id: string;
  key: string | null;
  name: string;
  icon: string;
  about: string;
  titleField: string | null;
  fields: FieldDef[];
  writable: string[];
  grant: BaseGrant;
  manages: boolean;
  /** Может делать виды общими и менять общие. */
  sharesViews: boolean;
  /** Сводные поля, значения которых этому человеку закрыты: вместо числа прочерк. after: за каким полем стоит. */
  dashed?: { id: string; name: string; type: FieldType; after: string | null }[];
  /** По каким полям искать похожую строку при добавлении. null: по телефонам и почте. */
  doubles?: string[] | null;
}
export interface Row {
  id: string;
  no: number;
  data: RowData;
  ownerId: string | null;
  teamId: string | null;
  authorId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface Sort {
  field: string;
  desc?: boolean;
}
export interface ColumnConfig {
  id: string;
  width?: number;
  hidden?: boolean;
}
export interface ViewConfig {
  filter?: Filter | null;
  sort: Sort[];
  group?: string | null;
  columns: ColumnConfig[];
  boardField?: string | null;
  dateField?: string | null;
  /** Каким открыть календарь. Нет значения: месяц. */
  calendar?: CalendarMode | null;
}
export type ViewType = 'table' | 'board' | 'calendar';
export interface View {
  id: string;
  name: string;
  type: ViewType;
  config: ViewConfig;
  shared: boolean;
}
export interface Look {
  filter: Filter | null;
  sort: Sort[];
  search: string;
}
export interface Group {
  value: string | null;
  count: number;
}
export interface QueryReply {
  rows: Row[];
  total: number;
  groups?: Group[];
  labels: Labels;
  /** Сколько минут длятся записи на время, если об этом спросили. */
  lengths?: Record<string, number>;
  /** Предел просмотров: часть строк не показана. */
  limit?: { text: string; shown: number; asked: number };
}
/** Текст о пределе: он приходит вместе с частью строк или вместо них. */
export const limitText = (data: QueryReply | undefined, error: Error | null): string | null => (error instanceof ApiFail && error.code === 'limit' ? error.message : (data?.limit?.text ?? null));

export const useBase = (id: string) => useGet<BaseInfo>(`/bases/${id}`);
export const timeZone = ownZone();
export const PAGE = 100;

const queryKey = (baseId: string, body: object) => [`/bases/${baseId}/query`, body];
export const rowsQuery = (baseId: string, body: object) => ({ queryKey: queryKey(baseId, body), queryFn: () => api.post<QueryReply>(`/bases/${baseId}/query`, body), gcTime: 60_000 });

/** Строки кусками по 100: загружаются только те, что видны. Пока новый кусок едет, прошлые размеры списка остаются. */
export function useRows(baseId: string, look: Look, group: string | null, pages: number[]) {
  const results = useQueries({ queries: pages.map((p) => rowsQuery(baseId, { ...look, group, limit: PAGE, offset: p * PAGE })) }).map(steady);
  const last = useRef<{ total: number; groups?: Group[] } | null>(null);
  const fresh = results.find((r) => r.data)?.data;
  if (fresh) last.current = { total: fresh.total, groups: fresh.groups };
  const rows = new Map<number, Row>();
  const labels: Labels = {};
  results.forEach((r, i) => {
    r.data?.rows.forEach((row, k) => rows.set(pages[i] * PAGE + k, row));
    Object.assign(labels, r.data?.labels);
  });
  return { rows, labels, total: last.current?.total ?? null, groups: group ? last.current?.groups : undefined,
    limit: results.map((r) => limitText(r.data, r.error)).find(Boolean) ?? null, error: results.find((r) => r.error && !limitText(undefined, r.error))?.error ?? null, loading: results.some((r) => r.isLoading) };
}

/** Сразу показывает сохранённую строку во всех открытых списках, не дожидаясь перезагрузки. */
export function putRow(baseId: string, row: Row, labels: Labels = {}): void {
  queryClient.setQueriesData<QueryReply>({ predicate: (q) => q.queryKey[0] === `/bases/${baseId}/query` }, (old) =>
    old && old.rows.some((r) => r.id === row.id) ? { ...old, rows: old.rows.map((r) => (r.id === row.id ? row : r)), labels: { ...old.labels, ...labels } } : old,
  );
}

// ——— Поля и колонки ———

export const TYPE_ICONS: Record<FieldType, LucideIcon> = {
  text: Type, long: AlignLeft, number: Hash, money: Banknote, date: Calendar, datetime: CalendarClock, list: List, multi: ListChecks, bool: ToggleLeft, phone: Phone,
  email: Mail, url: Link, file: Paperclip, user: User, team: Users, link: Link2, formula: Sigma, currency: Coins, secret: LockKeyhole, rollup: Calculator, lookup: CornerDownRight,
};
/** Порядок по скрытому рассказал бы о нём, поэтому он есть только у тех, кому скрытое открыто. */
export const canSort = (base: BaseInfo, f: FieldDef) => f.type !== 'secret' && (!isMasked(f) || revealsAll(base.grant));
const COLUMN_WIDTH: Partial<Record<FieldType, number>> = { long: 260, number: 120, money: 140, date: 120, datetime: 150, bool: 90, currency: 100, link: 200, text: 200 };
/** Служебные колонки, которые можно включить в таблице. Номер показан всегда. */
export const EXTRA_FIELDS = SYSTEM_FIELDS.filter((f) => f.id !== '@no');

export interface Column {
  field: FieldDef;
  width: number;
  hidden: boolean;
  /** Значение человеку закрыто: показываем прочерк. */
  closed?: boolean;
}
export const closedText = () => tr('Значение закрыто: вам открыта не вся база, из которой оно берётся');
/** Все поля по порядку вместе с теми, у которых вместо значения прочерк. */
export function allFields(base: Pick<BaseInfo, 'fields' | 'dashed'>): FieldDef[] {
  const list = [...base.fields];
  for (const { id, name, type, after } of base.dashed ?? []) {
    const i = after === null ? -1 : list.findIndex((f) => f.id === after);
    list.splice(i < 0 && after !== null ? list.length : i + 1, 0, { id, name, type });
  }
  return list;
}
/** Первая ссылка, которую открыло бы нажатие на значение этих полей. */
export function leadOf(fields: (FieldDef | undefined)[], row: Row): { href: string; name: string } | null {
  for (const f of fields) {
    const href = f && hrefOf(f, valueOf(row, f), row.data);
    if (href) return { href, name: f.name };
  }
  return null;
}
export const isTitle = (f: FieldDef) => ['text', 'long', 'phone', 'email', 'url', 'number', 'date', 'list', 'formula'].includes(f.type);
export const titleField = (base: Pick<BaseInfo, 'fields' | 'titleField'>) => base.fields.find((f) => f.id === base.titleField && isTitle(f)) ?? base.fields.find((f) => ['text', 'phone', 'email'].includes(f.type));

/** Колонки в порядке из вида. Поля, которых вид ещё не знает, встают в конец, название всегда первое. */
export function columnsOf(base: BaseInfo, config: ColumnConfig[]): Column[] {
  const all = [...allFields(base), ...EXTRA_FIELDS];
  const known = config.flatMap((c) => all.filter((f) => f.id === c.id));
  const list = [...known, ...all.filter((f) => !known.includes(f))];
  const title = titleField(base);
  const sorted = title ? [title, ...list.filter((f) => f !== title)] : list;
  return sorted.map((field) => {
    const c = config.find((x) => x.id === field.id);
    return { field, width: c?.width ?? COLUMN_WIDTH[kindOf(field)] ?? 160, ...(base.dashed?.some((x) => x.id === field.id) ? { closed: true } : {}), hidden: field !== title && (c?.hidden ?? field.id.startsWith('@')) };
  });
}

export function valueOf(row: Row, field: FieldDef): Json | undefined {
  switch (field.id) {
    case '@no': return row.no;
    case '@owner': return row.ownerId;
    case '@team': return row.teamId;
    case '@author': return row.authorId;
    case '@created': return row.createdAt;
    case '@updated': return row.updatedAt;
    default: return row.data[field.id];
  }
}
export function titleOf(base: Pick<BaseInfo, 'fields' | 'titleField'>, row: Row): string {
  const f = titleField(base);
  const v = f && toHuman(f, row.data[f.id], row.data);
  return v === null || v === undefined || v === '' ? tr('№ {no}', { no: row.no }) : String(v);
}
/** Что можно менять прямо в ячейке. */
/** Ответственного задаёт поле базы: менять его может тот, кто меняет само поле. */
export const canEditField = (base: BaseInfo, f: FieldDef): boolean => {
  const lead = f.id === '@owner' ? ownerFieldOf(base.fields) : undefined;
  return lead ? base.writable.includes(lead.id) : f.id === '@owner' || f.id === '@team' || base.writable.includes(f.id);
};
/** Тело запроса на правку одного поля: ответственный и команда хранятся отдельно от полей. */
export const patchOf = (fieldId: string, value: Json) => (fieldId === '@owner' ? { ownerId: value } : fieldId === '@team' ? { teamId: value } : { data: { [fieldId]: value } });

/** Функции «курс», «конвертация» и «сегодня» в формулах браузера. */
export function useExprEnv(): ExprEnv {
  const book = useGet<RateBook>('/rates').data;
  const { timezone } = useDirectory();
  return useMemo(() => ({ rate: (from, to, set) => (book ? findRate(book, from, to, set) : null), timezone }), [book, timezone]);
}

/** Форма длинная: показываем первое поле, которое нужно исправить. */
export const showFirstError = () => setTimeout(() => document.querySelector('.drawer .form-error')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50);

/** Поле изменили или удалили, а оно стоит в процессах, отчётах и документах: их названия добавляются к сообщению. */
export async function withUses(text: string, fieldId: string): Promise<string> {
  const used = await api.get<string[]>(`/fields/${fieldId}/used`).catch(() => []);
  if (!used.length) return text;
  const list = used.slice(0, 5).join(', ');
  return tr('{text}. Проверьте, где оно стоит: {list}', { text, list: used.length > 5 ? `${list}…` : list });
}

/** Скачивает файл, который сервер отдаёт на POST. */
export async function downloadFile(url: string, body: object): Promise<void> {
  const r = await fetch(`/api${url}`, { method: 'POST', headers: { 'x-crm': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error?.message ?? tr('Не удалось выгрузить'));
  const name = /filename\*=UTF-8''([^;]+)/.exec(r.headers.get('content-disposition') ?? '')?.[1];
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await r.blob());
  link.download = name ? decodeURIComponent(name) : tr('Выгрузка');
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

/** Базу вернули из корзины. lost: поля, которые брали значения из базы, которой больше нет: они остались в корзине. */
export interface RestoredBase { ok: true; lost: string[] }
export const restoredText = ({ lost }: RestoredBase): string => (lost.length ? tr('База возвращена. В корзине остались поля, которым больше неоткуда брать значения: {list}', { list: lost.join(', ') }) : tr('База возвращена'));
