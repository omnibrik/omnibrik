// Доска: колонки это варианты списка, карточку перетаскивают или переносят через её меню.
import { MoreHorizontal, Plus } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { DropdownMenu } from 'radix-ui';
import { useState } from 'react';
import { isEmpty, type FieldDef, type Filter, type ListOption, type RowData } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { inScope } from '@crm/shared/rights';
import { api, refresh, steady, useSend } from '../../app/api';
import { useMe } from '../../app/session';
import { FieldValue, LeadButton } from '../../ui/fields';
import { IconButton, Loading, Pill } from '../../ui/kit';
import { say } from '../../ui/toast';
import { LimitBar } from './Limit';
import { leadOf, limitText, rowsQuery, titleField, titleOf, valueOf, type BaseInfo, type Column, type Look, type Row } from './data';

interface Drag { row: Row; from: string | null }

function Lane({ base, look, field, option, cards, drag, setDrag, onMove, onOpen, onCreate }: {
  base: BaseInfo; look: Look; field: FieldDef; option: ListOption | null; cards: FieldDef[]; drag: Drag | null;
  setDrag: (d: Drag | null) => void; onMove: (row: Row, to: string | null) => void; onOpen: (id: string) => void; onCreate: (start: RowData) => void;
}) {
  const me = useMe();
  const [limit, setLimit] = useState(50);
  const [over, setOver] = useState(false);
  const own: Filter = { match: 'all', items: [{ id: 'lane', field: field.id, op: option ? 'eq' : 'empty', ...(option ? { value: option.id } : {}) }, ...(look.filter ? [look.filter] : [])] };
  const { data, error } = steady(useQuery({ ...rowsQuery(base.id, { ...look, filter: own, limit, offset: 0 }), placeholderData: (old) => old }));
  const writable = base.writable.includes(field.id);
  const to = option?.id ?? null;
  // Колонку «Не заполнено» показываем, только если в ней что-то есть.
  if (!option && !data?.total) return null;
  return (
    <section
      className="lane"
      aria-label={option?.label ?? tr('Не заполнено')}
      data-over={(over && drag?.from !== to) || undefined}
      onDragOver={(e) => { if (drag) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (drag && drag.from !== to) onMove(drag.row, to); setDrag(null); }}
    >
      <header>
        {option ? <Pill color={option.color}>{option.label}</Pill> : <span className="hint">{tr('Не заполнено')}</span>}
        <span className="hint">{data?.total.toLocaleString(locale()) ?? ''}</span>
        {base.grant.create && writable && <IconButton label={tr('Добавить: {label}', { label: option?.label ?? tr('без значения') })} onClick={() => onCreate(option ? { [field.id]: option.id } : {})}><Plus size={16} /></IconButton>}
      </header>
      <div className="lane-cards">
        <LimitBar text={limitText(data, error)} />
        {!data && !error && <Loading />}
        {data?.rows.map((row) => {
          const mine = writable && inScope(me.access, base.grant.edit, row.ownerId, row.teamId);
          const lead = leadOf([titleField(base), ...cards], row);
          return (
            <article key={row.id} className="board-card" draggable={mine} data-dragging={drag?.row.id === row.id || undefined} onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', titleOf(base, row)); setDrag({ row, from: to }); }} onDragEnd={() => setDrag(null)}>
              <button type="button" className="board-open" onClick={() => onOpen(row.id)}>
                <b>{titleOf(base, row)}</b>
                {cards.filter((f) => !isEmpty(valueOf(row, f))).map((f) => (
                  <span key={f.id} className="board-fact"><small>{f.name}</small> <FieldValue plain field={f} value={valueOf(row, f)} labels={data.labels} data={row.data} /></span>
                ))}
              </button>
              {lead && <LeadButton className="row-lead" href={lead.href} label={tr('Открыть ссылку: {name}', { name: lead.name })} />}
              {mine && (
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Перенести «{base}»', { base: titleOf(base, row) })}><MoreHorizontal size={15} /></button></DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content className="menu" align="end">
                      <p className="menu-title">{tr('Перенести в')}</p>
                      {field.options?.filter((o) => o.id !== to).map((o) => (
                        <DropdownMenu.Item key={o.id} className="menu-item" onSelect={() => onMove(row, o.id)}><i className="dot" data-color={o.color ?? 'slate'} /> {o.label}</DropdownMenu.Item>
                      ))}
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              )}
            </article>
          );
        })}
        {data && data.total > data.rows.length && limit < 500 && <button type="button" className="link" onClick={() => setLimit(Math.min(500, limit + 100))}>{tr('Показать ещё')}</button>}
        {data && data.total > 500 && limit >= 500 && <p className="hint">{tr('Показаны первые 500. Уточните фильтр, чтобы найти остальные.')}</p>}
      </div>
    </section>
  );
}

export function Board({ base, look, columns, field, onOpen, onCreate }: { base: BaseInfo; look: Look; columns: Column[]; field: FieldDef; onOpen: (id: string) => void; onCreate: (start: RowData) => void }) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const move = useSend(({ row, to }: { row: Row; to: string | null }) => api.patch<{ row: Row }>(`/rows/${row.id}`, { version: row.version, data: { [field.id]: to } }), {
    refresh: [`/bases/${base.id}`],
    onDone: ({ row: next }, { row }) =>
      say(tr('«{base}» перенесена', { base: titleOf(base, row) }), () => void api.patch(`/rows/${row.id}`, { version: next.version, data: { [field.id]: row.data[field.id] ?? null } }).then(() => refresh(`/bases/${base.id}`), (e: Error) => say(e.message))),
  });
  const onMove = (row: Row, to: string | null) => move.mutate({ row, to }, { onError: (e) => { const text = Object.values(e.fields)[0]; if (text) say(text); void refresh(`/bases/${base.id}`); } });
  const cards = columns.filter((c) => !c.hidden && c.field.id !== field.id).slice(1, 6).map((c) => c.field);
  return (
    <div className="board">
      {[null, ...(field.options ?? [])].map((o) => (
        <Lane key={o?.id ?? ''} base={base} look={look} field={field} option={o} cards={cards} drag={drag} setDrag={setDrag} onMove={onMove} onOpen={onOpen} onCreate={onCreate} />
      ))}
    </div>
  );
}
