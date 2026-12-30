// Список полей, которые видит клиент: порядок, название для него и, если можно, право менять.
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { tr } from '@crm/shared/i18n';
import { SHOWS, type Show } from '@crm/shared/portal';
import { IconButton, Picker, Select, Toggle } from '../../../ui/kit';

export interface Shown {
  id: string;
  name: string;
  show: Show;
  edit?: boolean;
}
export function Fields<T extends Shown>({ list, all, add, onChange, may }: { list: T[]; all: { id: string; name: string; /** У сотрудников закрыто точками. */ masked?: boolean }[]; /** Новая строка списка. */ add: (id: string) => T; onChange: (list: T[]) => void; /** Какие поля можно дать менять. Без него права менять нет. */ may?: (x: T) => boolean }) {
  const move = (i: number, by: number) => { const next = [...list]; [next[i], next[i + by]] = [next[i + by], next[i]]; onChange(next); };
  const put = (i: number, patch: Partial<T>) => onChange(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const free = all.filter((f) => !list.some((x) => x.id === f.id));
  return (
    <div className="ps-fields">
      {list.length > 0 && (
        <ul className="panel">
          {list.map((x, i) => {
            const f = all.find((y) => y.id === x.id);
            const name = f?.name ?? tr('Поле удалено');
            // «Как у сотрудников» имеет смысл только там, где у сотрудников точки: у остальных это то же, что «Целиком».
            const shows: Show[] = f?.masked ? ['same', 'full', 'dots'] : ['full', 'dots'];
            return (
              <li key={x.id}>
                <span className="ps-move"><IconButton label={tr('Выше: {name}', { name })} disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={16} /></IconButton><IconButton label={tr('Ниже: {name}', { name })} disabled={i === list.length - 1} onClick={() => move(i, 1)}><ArrowDown size={16} /></IconButton></span>
                <b>{name}</b>
                <input className="input" maxLength={80} aria-label={tr('Как назвать для клиента: {name}', { name })} placeholder={tr('Для клиента так же')} value={x.name} onChange={(e) => put(i, { name: e.target.value } as Partial<T>)} />
                <Select<Show> label={tr('Как показать: {name}', { name })} value={x.show === 'same' && !f?.masked ? 'full' : x.show} options={shows.map((v) => ({ value: v, label: v === 'same' ? tr('Точками, как у сотрудников') : tr(SHOWS[v]) }))} onChange={(show) => put(i, { show } as Partial<T>)} />
                {may && (may(x) ? <Toggle on={!!x.edit} onChange={(edit) => put(i, { edit } as Partial<T>)}>{tr('Меняет сам')}</Toggle> : <span className="hint ps-only">{tr('Только видит')}</span>)}
                <IconButton label={tr('Не показывать: {name}', { name })} side="left" onClick={() => onChange(list.filter((_, j) => j !== i))}><X size={16} /></IconButton>
              </li>
            );
          })}
        </ul>
      )}
      {free.length > 0 && <Picker multiple label={tr('Добавить поле')} placeholder={tr('Добавить поле')} value={[]} options={free.map((f) => ({ value: f.id, label: f.name }))} onChange={(ids) => onChange([...list, ...ids.map(add)])} />}
    </div>
  );
}
