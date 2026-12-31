// Из чего выбирают в форме. Подходящие строки отдаёт сервер: условие поля к человеку не уходит, потому что в нём бывают скрытые поля.
// В образце формы и в пробном запуске сервер о форме ещё не знает, и условие подставляет сам экран.
import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState } from 'react';
import { bindSides, type Found } from '@crm/shared/cast';
import { fitsPeople, limitsPeople, NOTHING, picks, refsIn, siblingsIn, upTeams } from '@crm/shared/choose';
import { castEnv } from '@crm/shared/dry-run';
import type { ExprEnv } from '@crm/shared/expr';
import { isEmpty, toHuman, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { reachOf } from '@crm/shared/rights';
import { api, steady } from '../app/api';
import { useDirectory, useMe } from '../app/session';

export interface PickRow { id: string; title: string }
export interface PickPlace {
  /** Адрес, который знает форму: /bases/…/pick, /processes/…/pick, /tasks/…/pick, /issued/…/pick. */
  url?: string;
  /** Строка, которую правят или с которой запускают процесс. */
  rowId?: string | null;
  /** Что набрано, если сервер и сам знает остальное. Нет значения: вся форма. */
  data?: RowData;
  /** Образец или пробный запуск: сравнивать здесь не с чем, кроме набранного. */
  example?: { env: ExprEnv; look: (ref: string) => Found | Promise<Found>; near: (id: string) => FieldDef | undefined; values: RowData };
}
export const PickFrom = createContext<PickPlace>({});

/** Значение, которое не менялось четверть секунды: пока человек печатает, сервер не спрашиваем. */
export function useSettled(value: string): string {
  const [ready, setReady] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setReady(value), 250);
    return () => clearTimeout(timer);
  }, [value]);
  return ready;
}

/** Строки, которые можно выбрать в этом поле, и почему их нет. */
export function usePickRows(field: FieldDef, text: string, data: RowData = {}): { rows: PickRow[]; why?: string; loading: boolean; status?: number; again: () => void } {
  const place = useContext(PickFrom);
  const base = useDirectory().base(field.linkBaseId);
  const strict = picks(field) && !!(place.url || (place.example && field.where));
  const { [field.id]: _own, ...rest } = place.example ? place.example.values : (place.data ?? data);
  const near = useSettled(strict ? JSON.stringify(rest) : '');
  const read = async (): Promise<{ rows: PickRow[]; why?: string }> => {
    if (!strict) return { rows: await api.get<PickRow[]>(`/bases/${field.linkBaseId}/lookup?q=${encodeURIComponent(text)}`) };
    if (place.url) return api.post(place.url, { field: field.id, q: text, data: JSON.parse(near), ...(place.rowId ? { rowId: place.rowId } : {}) });
    return example(field, base!, text, place.example!);
  };
  const q = steady(useQuery<{ rows: PickRow[]; why?: string }, Error & { status?: number }>({
    // Адрес в ключе начинается с адреса базы: после правки её строк список читается заново.
    queryKey: [`/bases/${field.linkBaseId}/choose`, strict ? [place.url ?? 'example', place.rowId ?? null, field.id, field.where ?? null, near] : null, text],
    queryFn: read, enabled: !!field.linkBaseId && (!strict || !!place.url || !!base), staleTime: 0, placeholderData: (old) => old,
  }));
  return { rows: q.data?.rows ?? [], why: q.data?.why, loading: q.isFetching, status: q.error?.status, again: () => void q.refetch() };
}
async function example(field: FieldDef, base: { id: string; titleField: string | null; fields: FieldDef[] }, text: string, by: NonNullable<PickPlace['example']>): Promise<{ rows: PickRow[]; why?: string }> {
  const where = field.where!;
  const waits = [...siblingsIn(where, 'row'), ...siblingsIn(where, 'data')].map(by.near).find((f) => f && isEmpty(by.values[f.id]));
  if (waits) return { rows: [], why: tr('Сначала заполните «{name}»: от этого зависит, что можно выбрать', { name: waits.name }) };
  const sides = new Map(await Promise.all(refsIn(where).map(async (ref) => [ref, await by.look(ref)] as const)));
  const filter = bindSides(where, base.fields, (ref) => sides.get(ref) ?? NOTHING, castEnv({ values: [], env: by.env }));
  const { rows } = await api.post<{ rows: { id: string; no: number; data: RowData }[] }>(`/bases/${base.id}/query`, { filter, search: text, limit: 30 });
  const title = base.fields.find((f) => f.id === base.titleField);
  const list = rows.map((r) => { const v = title && toHuman(title, r.data[title.id], r.data); return { id: r.id, title: isEmpty((v ?? null) as Json) ? tr('№ {no}', { no: r.no }) : String(v) }; });
  return { rows: list, ...(list.length || text ? {} : { why: tr('Сейчас нет ни одной подходящей строки') }) };
}

/** Кого можно выбрать в поле «Сотрудник». Решает сервер, а здесь список сразу короче. */
export function useFitting(field: FieldDef): (u: { teamId: string | null; roleIds: string[] }) => boolean {
  const d = useDirectory();
  const me = useMe();
  if (!limitsPeople(field.people)) return () => true;
  const up = upTeams(d.teams);
  return (u) => fitsPeople(field.people!, u, reachOf(me.access), up);
}

// ——— Начальные значения ———

/** Чем заполнить форму новой строки. Дальше это обычные значения: человек видит их и может поменять или стереть. */
export function useInitial(fields: FieldDef[]): RowData {
  const d = useDirectory();
  const me = useMe();
  const up = upTeams(d.teams);
  const out: RowData = {};
  for (const f of fields) {
    if (!f.initial) continue;
    const moving: Record<string, Json> = { today: new Date().toLocaleDateString('sv-SE', { timeZone: d.timezone }), now: new Date().toISOString(), me: me.id, 'my.team': me.teamId };
    const value = 'ref' in f.initial ? moving[f.initial.ref] : f.initial.value;
    const person = f.type === 'user' ? d.user(String(value)) : undefined;
    if (f.type === 'user' && (!person?.active || (limitsPeople(f.people) && !fitsPeople(f.people, person, reachOf(me.access), up)))) continue;
    if (!isEmpty(value)) out[f.id] = value;
  }
  return out;
}
/** Нетронутое начальное значение сервер поставит сам: время станет тем, когда строку сохранили, а не когда открыли форму. */
export const toSend = (values: RowData, first: RowData): RowData => Object.fromEntries(Object.entries(values).filter(([id, v]) => !(id in first) || JSON.stringify(v) !== JSON.stringify(first[id])));

// ——— Образец и пробный запуск ———

/** «Я», моя команда, сегодня и сейчас: одинаково в образце и в пробном запуске. */
function useNowAndMe(): (ref: string) => Found {
  const d = useDirectory();
  const me = useMe();
  return (ref) => ({
    me: { field: { id: ref, name: '', type: 'user' as const }, value: me.id }, 'my.team': { field: { id: ref, name: '', type: 'team' as const }, value: me.teamId },
    today: { field: { id: ref, name: '', type: 'date' as const }, value: new Date().toLocaleDateString('sv-SE', { timeZone: d.timezone }) }, now: { field: { id: ref, name: '', type: 'datetime' as const }, value: new Date().toISOString() },
  })[ref] ?? NOTHING;
}
/** Образец формы базы: поля ещё не сохранены, поэтому сервер об их условиях не знает. */
export function useExample(fields: FieldDef[], values: RowData, env: ExprEnv): PickPlace {
  const d = useDirectory();
  const usual = useNowAndMe();
  const look = async (ref: string): Promise<Found> => {
    const [root, id, sub] = ref.split('.');
    if (root !== 'row') return usual(ref);
    const field = fields.find((f) => f.id === id);
    if (!sub) return { field, value: values[id], data: values };
    const rowId = Array.isArray(values[id]) ? String((values[id] as Json[])[0]) : null;
    if (!rowId) return NOTHING;
    const { row } = await api.get<{ row: { data: RowData } }>(`/rows/${rowId}`);
    return { field: d.base(field?.linkBaseId)?.fields.find((f) => f.id === sub), value: row.data[sub], data: row.data };
  };
  return { example: { env, look, values, near: (id) => fields.find((f) => f.id === id) } };
}
/** Пробный запуск: values это всё, что уже известно о заявке, по ссылкам. fields: что в ней бывает. */
export function useTrial(fields: { ref: string; field: FieldDef }[], values: RowData, env: ExprEnv): PickPlace {
  const usual = useNowAndMe();
  const find = (ref: string) => fields.find((v) => v.ref === ref)?.field;
  const look = (ref: string): Found => (ref in values || find(ref) ? { field: find(ref), value: values[ref], data: values } : usual(ref));
  return { example: { env, look, values, near: (id) => { const field = find(`data.${id}`); return field && { ...field, id: `data.${id}` }; } } };
}
