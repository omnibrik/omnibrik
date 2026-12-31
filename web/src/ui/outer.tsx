// Строки базы для человека без входа в CRM: карточки с названием и тем, что отметил автор процесса. Справочников здесь нет, поэтому useDirectory вызывать нельзя.
import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { isEmpty } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { OuterRow, OuterRows } from '@crm/shared/runtime';
import { api, steady } from '../app/api';
import type { InputProps } from './fields';
import { useSettled } from './picks';

/** Адрес страницы, у которой спрашивают строки, и строки, которые в форме уже стояли. */
export const RowsFrom = createContext<{ url: string; picked?: Record<string, OuterRow> } | null>(null);

/** Короткий список человек видит целиком, длинный ищет. */
const SHORT = 8;

export function OuterPick({ field, value, onChange, data = {}, invalid }: InputProps) {
  const from = useContext(RowsFrom);
  const many = !!field.outside?.many;
  const ids = Array.isArray(value) ? value.map(String) : [];
  const [text, setText] = useState('');
  const [open, setOpen] = useState(!ids.length || many);
  const q = useSettled(text.trim());
  // Сервер сам сказал, от каких ответов зависит список: остальные его не меняют.
  const near = useSettled(JSON.stringify(Object.fromEntries((field.outside?.near ?? []).flatMap((id) => (isEmpty(data[id]) ? [] : [[id, data[id]]])))));
  const list = steady(useQuery<OuterRows, Error>({
    queryKey: [`${from?.url}/pick`, field.id, near, q], enabled: !!from, staleTime: 0, placeholderData: (old) => old,
    queryFn: () => api.post<OuterRows>(`${from!.url}/pick`, { field: field.id, q, data: JSON.parse(near) }),
  }));
  const { refetch } = list;
  const known = useRef<Record<string, OuterRow>>({});
  Object.assign(known.current, from?.picked, Object.fromEntries((list.data?.rows ?? []).map((r) => [r.id, r])));
  // Сервер не принял строку: её только что заняли, и список устарел.
  useEffect(() => {
    if (!invalid) return;
    setOpen(true);
    void refetch();
  }, [invalid, refetch]);
  // Ответ, от которого зависит список, сменили: прежний выбор мог перестать подходить.
  const was = useRef(near);
  const all = list.data && !list.data.more && !q && !list.isPlaceholderData ? list.data.rows : null;
  useEffect(() => {
    if (was.current === near || !all) return;
    was.current = near;
    const left = ids.filter((id) => all.some((r) => r.id === id));
    if (left.length === ids.length) return;
    onChange(left.length ? left : null);
    setOpen(true);
  });
  if (!from) return null;
  const card = (r: OuterRow) => <span className="outer-row"><b>{r.title}</b>{r.about.length > 0 && <small>{r.about.map((x) => `${x.name}: ${x.text}`).join(' · ')}</small>}</span>;
  if (!open && ids.length) {
    return (
      <div className="outer-picked">
        {known.current[ids[0]] ? card(known.current[ids[0]]) : <span className="hint">{list.isFetching ? tr('Загружаем…') : tr('Выбранного в списке уже нет')}</span>}
        <button type="button" className="btn small" onClick={() => setOpen(true)}>{tr('Выбрать другое')}</button>
      </div>
    );
  }
  const rows = list.data?.rows ?? [];
  // Выбранное не пропадает из виду, когда ищут следующее.
  const shown = many ? [...ids.filter((id) => !rows.some((r) => r.id === id) && known.current[id]).map((id) => known.current[id]), ...rows] : rows;
  const press = (id: string) => {
    if (many) return onChange(ids.includes(id) ? (ids.length > 1 ? ids.filter((x) => x !== id) : null) : [...ids, id]);
    onChange([id]);
    setOpen(false);
  };
  return (
    <div className="outer-pick" data-invalid={invalid || undefined}>
      {(rows.length > SHORT || list.data?.more || !!text) && <input className="input" type="search" maxLength={100} aria-label={tr('Найти: {name}', { name: field.name })} placeholder={tr('Найти по названию')} value={text} onChange={(e) => setText(e.target.value)} />}
      {list.error ? <p className="form-error" role="alert">{list.error.message}</p> : !list.data ? <p className="hint" role="status">{tr('Загружаем…')}</p> : !shown.length ? (
        <p className="hint">{list.data.why ?? (q ? tr('Ничего не нашлось') : tr('Сейчас выбрать нечего'))}</p>
      ) : (
        <div className="outer-rows" role="group" aria-label={field.name}>
          {shown.map((r) => <button key={r.id} type="button" className="outer-card" aria-pressed={ids.includes(r.id)} onClick={() => press(r.id)}>{card(r)}</button>)}
        </div>
      )}
      {list.data?.more && <small className="hint">{tr('Показаны не все. Остальное найдётся по названию.')}</small>}
      {many && ids.length > 0 && <small className="hint">{tr('Выбрано: {n}', { n: ids.length })}</small>}
    </div>
  );
}
