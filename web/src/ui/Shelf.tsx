// Полка каталога: группы, которые раскрываются по одной, и поиск обычными словами. На ней стоят и шаблоны бизнеса, и готовые процессы.
import { ChevronRight, Search } from 'lucide-react';
import { useDeferredValue, type ReactNode } from 'react';
import { searchIn } from '@crm/shared/config/catalog';
import { tr } from '@crm/shared/i18n';
import { Icon } from './kit';
import './shelf.css';

export interface ShelfGroup {
  key: string;
  name: string;
  about?: string;
  icon: string;
}
/** Что ищут и какая группа раскрыта. Хранит тот, кто показывает полку: вернулись из карточки, а всё на месте. */
export interface ShelfPlace {
  query: string;
  open: string | null;
}
export const SHELF_START: ShelfPlace = { query: '', open: null };

/** Одна строка полки. note: почему она нашлась или откуда взята. */
export const ShelfRow = ({ icon, name, about, note, onClick }: { icon: string; name: string; about?: string; note?: ReactNode; onClick: () => void }) => (
  <button type="button" className="shelf-row" onClick={onClick}>
    <Icon name={icon} />
    <span><b>{name}</b>{about && <small>{about}</small>}{note && <small className="shelf-note">{note}</small>}</span>
    <ChevronRight size={16} aria-hidden="true" />
  </button>
);

export function Shelf<T extends { id: string }>({ groups, items, groupOf, weigh, row, label, hint, place, onPlace, foot, none }: {
  groups: ShelfGroup[];
  items: T[];
  groupOf: (x: T) => string;
  /** Тексты для поиска с весом, самое заметное первым. */
  weigh: (x: T) => [weight: number, text: string][];
  row: (x: T, query: string) => ReactNode;
  label: string;
  /** Пример запроса внутри поля. */
  hint: string;
  place: ShelfPlace;
  onPlace: (p: ShelfPlace) => void;
  /** Видно всегда, что бы ни искали. */
  foot?: ReactNode;
  /** Что посоветовать, когда ничего не нашлось. */
  none: string;
}) {
  const query = useDeferredValue(place.query.trim());
  const found = query ? searchIn(items, query, weigh) : [];
  const full = groups.map((g) => ({ ...g, list: items.filter((x) => groupOf(x) === g.key) })).filter((g) => g.list.length);
  return (
    <div className="shelf">
      <label className="shelf-search"><Search size={17} aria-hidden="true" /><input className="input" type="search" aria-label={label} placeholder={hint} value={place.query} onChange={(e) => onPlace({ ...place, query: e.target.value })} /></label>
      {query ? (
        <section aria-live="polite" aria-label={tr('Что нашлось')}>
          {found.length ? <ul className="panel">{found.map((x) => <li key={x.id}>{row(x, query)}</li>)}</ul> : <p className="hint shelf-none">{none}</p>}
        </section>
      ) : (
        <ul className="panel">
          {full.map((g) => {
            const on = place.open === g.key;
            return (
              <li key={g.key} data-open={on || undefined}>
                <button type="button" className="shelf-group" aria-expanded={on} onClick={() => onPlace({ ...place, open: on ? null : g.key })}>
                  <Icon name={g.icon} />
                  <span><b>{g.name}</b>{g.about && <small>{g.about}</small>}</span>
                  <span className="shelf-count">{g.list.length}</span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
                {on && <ul>{g.list.map((x) => <li key={x.id}>{row(x, '')}</li>)}</ul>}
              </li>
            );
          })}
        </ul>
      )}
      {foot}
    </div>
  );
}
