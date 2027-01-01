// Строки карточками: для телефона.
import { useVirtualizer } from '@tanstack/react-virtual';
import { Check } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { isEmpty } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { FieldValue, LeadButton } from '../../ui/fields';
import { Empty, Loading } from '../../ui/kit';
import { LimitBar } from './Limit';
import { leadOf, PAGE, titleField, titleOf, useRows, valueOf, type BaseInfo, type Column, type Look } from './data';

export function RowList({ base, look, columns, onOpen, picked = null, onPick, kept }: {
  base: BaseInfo; look: Look; columns: Column[]; onOpen: (id: string) => void;
  /** Выбирают несколько строк: нажатие отмечает строку, а не открывает её. */
  picked?: Set<string> | null; onPick?: (picked: Set<string>) => void;
  /** Отбор задал раздел, а не человек. */
  kept?: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState([0]);
  // На телефоне важнее свежее: новые строки сверху.
  const order = useMemo(() => ({ ...look, sort: look.sort.length ? look.sort : [{ field: '@no', desc: true }] }), [look]);
  const { rows, labels, total, error, limit } = useRows(base.id, order, null, pages);
  const extra = columns.filter((c) => !c.hidden).slice(1, 5).map((c) => c.field);
  const virtual = useVirtualizer({ count: total ?? 0, getScrollElement: () => scroller.current, estimateSize: () => 92, overscan: 8 });
  const items = virtual.getVirtualItems();
  const wanted = [...new Set(items.map((v) => Math.floor(v.index / PAGE)))];
  const key = wanted.join();
  useEffect(() => {
    if (wanted.length) setPages(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    onPick?.(next);
  };
  if (error) return <Empty title={tr('Строки не загрузились')} text={error.message} />;
  if (total === null && limit) return <Empty title={tr('Предел просмотров')} text={limit} />;
  if (total === null) return <Loading />;
  if (!total) return <Empty title={kept && look.filter ? tr('Пока пусто') : look.search || look.filter ? tr('Ничего не нашлось') : tr('Строк пока нет')} text={kept && look.filter ? tr('Появятся, когда в базе будут подходящие строки') : look.search || look.filter ? tr('Измените поиск или фильтр.') : tr('Здесь появятся строки этой базы.')} />;
  return (
    <div className="row-list" ref={scroller}>
      <LimitBar text={limit} />
      <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
        {items.map((v) => {
          const row = rows.get(v.index);
          const lead = row && !picked ? leadOf([titleField(base), ...extra], row) : null;
          return (
            <div key={v.key} ref={virtual.measureElement} data-index={v.index} className="row-item" style={{ transform: `translateY(${v.start}px)` }}>
              {row ? (
                <button type="button" aria-pressed={picked ? picked.has(row.id) : undefined} onClick={() => (picked ? toggle(row.id) : onOpen(row.id))}>
                  {picked && <i className="row-check" aria-hidden="true">{picked.has(row.id) && <Check size={16} strokeWidth={3} />}</i>}
                  <b>{titleOf(base, row)}</b>
                  <span className="row-facts">
                    {extra.filter((f) => !isEmpty(valueOf(row, f))).map((f) => (
                      <span key={f.id} title={f.name}><FieldValue plain field={f} value={valueOf(row, f)} labels={labels} data={row.data} /></span>
                    ))}
                  </span>
                </button>
              ) : <span className="ghost" />}
              {lead && <LeadButton className="row-lead" href={lead.href} label={tr('Открыть ссылку: {name}', { name: lead.name })} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
