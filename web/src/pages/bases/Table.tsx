// Таблица: видимая часть 100 000 строк, правка в ячейке, стрелки, ширина и порядок колонок, группы, выбор строк.
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, EyeOff, Maximize2, Plus, Rows3, Settings2 } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type PointerEvent as RPointerEvent } from 'react';
import { useLocation } from 'wouter';
import { decimalText, hrefOf, isComputed, isCovered, isEmpty, kindOf, toHuman, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { formatMoney } from '@crm/shared/money';
import { count as counted } from '@crm/shared/plural';
import { inScope } from '@crm/shared/rights';
import { isStay } from '@crm/shared/slots';
import { api, useSend } from '../../app/api';
import { useMe } from '../../app/session';
import { FieldInput, FieldValue, type Labels } from '../../ui/fields';
import { PickFrom } from '../../ui/picks';
import { SlotsFrom } from '../../ui/slot';
import { Empty, IconButton, Loading } from '../../ui/kit';
import { say } from '../../ui/toast';
import { LimitBar } from './Limit';
import { canEditField, canSort, closedText, PAGE, patchOf, putRow, titleField, TYPE_ICONS, useRows, valueOf, type BaseInfo, type Column, type ColumnConfig, type Group, type Look, type Row, type ViewConfig } from './data';

const HEIGHT = 38;
const NO_WIDTH = 76;
/** Поля, которые правятся обычной строкой ввода: их можно начать набирать сразу. */
const TYPED = ['text', 'long', 'number', 'money', 'phone', 'email', 'url'];
const PICKED = ['list', 'user', 'team', 'currency'];

/** Бронь по дням занимает два поля, и одно без другого сервер не примет: из ячейки любого из них открывается общий календарь. */
type Pair = [from: FieldDef, until: FieldDef];
function pairOf(base: BaseInfo, f: FieldDef): Pair | undefined {
  const from = base.fields.find((x) => isStay(x) && [x.id, x.stay!.until].includes(f.id));
  const until = from && base.fields.find((x) => x.id === from.stay!.until);
  return until && canEditField(base, from) && canEditField(base, until) ? [from, until] : undefined;
}

/** Правка одной ячейки. Сохраняет по Enter, Tab и щелчку мимо; Escape отменяет. pair: значение это оба дня брони сразу. */
export function CellEditor({ field, pair, row, labels, start, onSave, onCancel }: { field: FieldDef; pair?: Pair; row: Row; labels: Labels; start?: string; onSave: (value: Json, next: 'stay' | 'down' | 'right') => void; onCancel: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState<Json | undefined>(() => (pair ? Object.fromEntries(pair.map((f) => [f.id, row.data[f.id] ?? null])) : (start ?? valueOf(row, field))));
  const latest = useRef({ value, onSave, onCancel, changed: start !== undefined });
  latest.current = { ...latest.current, value, onSave, onCancel };
  const finish = useCallback((next: 'stay' | 'down' | 'right') => {
    const l = latest.current;
    if (l.changed) l.onSave(l.value ?? null, next);
    else l.onCancel();
  }, []);
  useEffect(() => {
    // У полей с выбором сразу открываем список, у остальных ставим курсор.
    const el = box.current!;
    const input = el.querySelector<HTMLElement>('input:not([hidden]), textarea');
    if (input) {
      input.focus();
      if (start === undefined) {
        if (input instanceof HTMLInputElement && ['text', 'url', 'tel', 'email'].includes(input.type)) input.select();
      } else if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
        // Первая буква уже в поле, а курсор браузер ставит перед ней. Новое значение переносит его в конец, и это работает даже там, где выделение запрещено: почта, число.
        const typed = input.value;
        input.value = '';
        input.value = typed;
      }
    } else if (pair) el.focus();
    else if (isCovered(field)) el.querySelector<HTMLButtonElement>('button')?.focus();
    else el.querySelector<HTMLButtonElement>('button.select')?.click();
    const outside = (e: globalThis.PointerEvent) => {
      const target = e.target as Element;
      if (!el.contains(target) && !target.closest('.menu')) finish('stay');
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
    // Поле и пара собираются заново при каждой перерисовке таблицы, а ячейка та же.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finish, start, field.id]);
  const keys = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') onCancel();
    // По дням и часам ходят клавишей Tab, а выбирают их клавишей Enter.
    else if ((e.target as Element).closest('.slot button') || (pair && e.key === 'Tab')) return;
    else if (e.key === 'Enter' && !(field.type === 'long' && !e.ctrlKey) && !(e.target as Element).closest('.menu, .file, .files')) finish('down');
    else if (e.key === 'Tab') finish('right');
    else return;
    e.preventDefault();
  };
  return (
    <div className="cell-editor" ref={box} tabIndex={-1} onKeyDown={keys} data-type={pair ? 'stay' : field.type} data-covered={isCovered(field) || undefined} onDoubleClick={(e) => e.stopPropagation()}>
      {pair ? (
        <FieldInput field={{ ...pair[0], required: false }} until={pair[1]} value={(value as RowData)[pair[0].id]} data={{ ...row.data, ...(value as RowData) }} onChange={() => undefined}
          onData={(patch) => {
            const both = { ...(latest.current.value as RowData), ...patch };
            setValue(both);
            latest.current.changed = true;
            latest.current.value = both;
            if (Object.keys(patch).length > 1) finish('stay');
          }} />
      ) : <FieldInput
        field={field}
        value={value}
        labels={labels}
        data={row.data}
        onChange={(v) => {
          setValue(v);
          latest.current.changed = true;
          latest.current.value = v;
          if (PICKED.includes(field.type)) finish('stay');
        }}
      />}
    </div>
  );
}

interface HeadProps {
  column: Column;
  first: boolean;
  base: BaseInfo;
  config: ViewConfig;
  onConfig: (patch: Partial<ViewConfig>) => void;
  onWidth: (width: number, done: boolean) => void;
  onMove: (id: string) => void;
}
const GROUPS = ['list', 'bool', 'user', 'team', 'currency'];
export const canGroup = (f: FieldDef) => GROUPS.includes(kindOf(f));

function Head({ column, first, base, config, onConfig, onWidth, onMove }: HeadProps) {
  const { field, closed } = column;
  const [, go] = useLocation();
  const [over, setOver] = useState(false);
  const sort = config.sort.find((s) => s.field === field.id);
  const I = TYPE_ICONS[field.type];
  const resize = (e: RPointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const from = e.clientX;
    const width = (x: number) => Math.min(900, Math.max(60, Math.round(column.width + x - from)));
    const move = (m: globalThis.PointerEvent) => onWidth(width(m.clientX), false);
    const up = (m: globalThis.PointerEvent) => {
      document.removeEventListener('pointermove', move);
      onWidth(width(m.clientX), true);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up, { once: true });
  };
  return (
    <div
      role="columnheader"
      className="cell head"
      data-first={first || undefined}
      data-over={over || undefined}
      style={{ width: column.width }}
      aria-sort={sort ? (sort.desc ? 'descending' : 'ascending') : undefined}
      onDragOver={(e) => { if (!first && e.dataTransfer.types.includes('crm/column')) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { setOver(false); onMove(e.dataTransfer.getData('crm/column')); }}
    >
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button type="button" className="head-button" draggable={!first} onDragStart={(e) => { e.dataTransfer.setData('crm/column', field.id); e.dataTransfer.effectAllowed = 'move'; }}>
            <I size={14} aria-hidden="true" />
            <span>{field.name}</span>
            {sort && (sort.desc ? <ArrowDown size={14} /> : <ArrowUp size={14} />)}
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu" align="start" sideOffset={2}>
            {closed && <p className="hint pad">{closedText()}</p>}
            {!closed && canSort(base, field) && <DropdownMenu.Item className="menu-item" onSelect={() => onConfig({ sort: [{ field: field.id }] })}><ArrowUp size={15} /> {tr('По возрастанию')}</DropdownMenu.Item>}
            {!closed && canSort(base, field) && <DropdownMenu.Item className="menu-item" onSelect={() => onConfig({ sort: [{ field: field.id, desc: true }] })}><ArrowDown size={15} /> {tr('По убыванию')}</DropdownMenu.Item>}
            {!closed && canGroup(field) && <DropdownMenu.Item className="menu-item" onSelect={() => onConfig({ group: config.group === field.id ? null : field.id })}><Rows3 size={15} /> {config.group === field.id ? tr('Убрать группы') : tr('Сгруппировать')}</DropdownMenu.Item>}
            {!first && <DropdownMenu.Item className="menu-item" onSelect={() => onConfig({ columns: hide(base, config, field.id) })}><EyeOff size={15} /> {tr('Скрыть колонку')}</DropdownMenu.Item>}
            {base.manages && !field.id.startsWith('@') && <DropdownMenu.Item className="menu-item" onSelect={() => go(`/bases/${base.id}/settings?field=${field.id}`)}><Settings2 size={15} /> {tr('Настроить поле')}</DropdownMenu.Item>}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <span className="resize" onPointerDown={resize} aria-hidden="true" />
    </div>
  );
}
const hide = (_base: BaseInfo, config: ViewConfig, id: string): ColumnConfig[] => (config.columns.some((c) => c.id === id) ? config.columns.map((c) => (c.id === id ? { ...c, hidden: true } : c)) : [...config.columns, { id, hidden: true }]);

type Item = { kind: 'row'; index: number } | { kind: 'group'; group: Group; n: number } | { kind: 'add' };

export function Table({ base, look, config, columns, onConfig, onOpen, selected, onSelect, onSelectAll, onAdd, kept }: {
  base: BaseInfo;
  look: Look;
  config: ViewConfig;
  columns: Column[];
  onConfig: (patch: Partial<ViewConfig>) => void;
  onOpen: (rowId: string) => void;
  selected: Set<string>;
  onSelect: (ids: Set<string>) => void;
  onSelectAll: () => void;
  /** Создаёт строку с таким названием. false: нужна форма, она уже открыта. */
  onAdd: (title: string) => Promise<boolean>;
  /** Отбор задал раздел, а не человек: пустой список здесь обычное дело, советовать «измените фильтр» некому. */
  kept?: boolean;
}) {
  const me = useMe();
  const scroller = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState<number[]>([0]);
  const [closed, setClosed] = useState<Set<number>>(new Set());
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [active, setActive] = useState<{ row: number; col: number } | null>(null);
  const [editing, setEditing] = useState<{ start?: string } | null>(null);
  const [adding, setAdding] = useState('');
  const group = config.group && base.fields.some((f) => f.id === config.group && canGroup(f)) || config.group?.startsWith('@') ? config.group! : null;
  // Без своего порядка новые строки встают вниз, рядом с местом, где их добавляют.
  const order = useMemo(() => ({ ...look, sort: look.sort.length ? look.sort : [{ field: '@no' }] }), [look]);
  const { rows, labels, total, groups, error, loading, limit } = useRows(base.id, order, group, pages);
  useEffect(() => { setClosed(new Set()); setActive(null); setEditing(null); }, [group, look]);

  const shown = columns.filter((c) => !c.hidden).map((c) => (widths[c.field.id] ? { ...c, width: widths[c.field.id] } : c));
  const groupField = group ? columns.find((c) => c.field.id === group)?.field : undefined;

  // Строки и заголовки групп одним списком. Для каждой группы хранится только её начало, а не все строки.
  const parts = useMemo(() => {
    if (!groups) return null;
    let [at, row] = [0, 0];
    return groups.map((g, n) => {
      const part = { g, n, at, row };
      at += 1 + (closed.has(n) ? 0 : g.count);
      row += g.count;
      return { ...part, end: at };
    });
  }, [groups, closed]);
  const length = parts ? (parts.at(-1)?.end ?? 0) : (total ?? 0);
  const canAdd = base.grant.create;
  const itemAt = useCallback((i: number): Item => {
    if (i >= length) return { kind: 'add' };
    if (!parts) return { kind: 'row', index: i };
    let [a, b] = [0, parts.length - 1];
    while (a < b) {
      const m = (a + b) >> 1;
      if (parts[m].end <= i) a = m + 1;
      else b = m;
    }
    const p = parts[a];
    return i === p.at ? { kind: 'group', group: p.g, n: p.n } : { kind: 'row', index: p.row + i - p.at - 1 };
  }, [parts, length]);

  const virtual = useVirtualizer({ count: length + (canAdd ? 1 : 0), getScrollElement: () => scroller.current, estimateSize: () => HEIGHT, overscan: 10, scrollPaddingStart: HEIGHT, scrollPaddingEnd: HEIGHT });
  const items = virtual.getVirtualItems();
  const needed = [...new Set(items.flatMap((v) => { const x = itemAt(v.index); return x.kind === 'row' ? [Math.floor(x.index / PAGE)] : []; }))];
  const wanted = needed.length ? needed : [0];
  const key = wanted.join();
  useEffect(() => {
    // Во время быстрой прокрутки промежуточные куски не загружаем.
    const timer = setTimeout(() => setPages(wanted), pages.length && wanted.every((p) => pages.includes(p)) ? 0 : 70);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const rowAt = (i: number): Row | undefined => {
    const x = itemAt(i);
    return x.kind === 'row' ? rows.get(x.index) : undefined;
  };
  const mayEdit = (row: Row | undefined, f: FieldDef) => !!row && canEditField(base, f) && inScope(me.access, base.grant.edit, row.ownerId, row.teamId);

  const save = useSend(({ row, patch }: { row: Row; patch: ReturnType<typeof patchOf> }) => api.patch<{ row: Row; labels: Labels }>(`/rows/${row.id}`, { version: row.version, ...patch }), {
    onDone: (r) => putRow(base.id, r.row, r.labels),
  });
  const write = (row: Row, field: FieldDef, value: Json) =>
    save.mutate({ row, patch: pairOf(base, field) ? { data: value as RowData } : patchOf(field.id, value) }, { onError: (e) => {
      const [id, text] = Object.entries(e.fields)[0] ?? [];
      if (text) say(`${base.fields.find((f) => f.id === id)?.name ?? field.name}: ${text}`);
      if (e.status === 409) virtual.measure();
    } });

  const move = (dRow: number, dCol: number) => {
    setActive((a) => {
      const now = a ?? { row: 0, col: 0 };
      let row = Math.max(0, Math.min(length - 1, now.row + dRow));
      // Заголовок группы пропускаем в сторону движения.
      while (itemAt(row).kind === 'group' && row + Math.sign(dRow || 1) >= 0 && row + Math.sign(dRow || 1) < length) row += Math.sign(dRow || 1);
      virtual.scrollToIndex(row);
      return { row, col: Math.max(0, Math.min(shown.length - 1, now.col + dCol)) };
    });
  };
  const focus = () => scroller.current?.focus({ preventScroll: true });
  const begin = (row: Row, f: FieldDef, start?: string) => {
    if (!mayEdit(row, f)) {
      if (base.dashed?.some((x) => x.id === f.id)) say(closedText());
      else if (isComputed(f)) say(tr('Это поле считается само'));
      return;
    }
    if (f.type === 'bool') write(row, f, row.data[f.id] !== true);
    // Скрытое открывают и меняют в карточке: там есть кнопки и видно, чьё оно.
    else if (isCovered(f)) onOpen(row.id);
    else setEditing({ start });
  };
  const keys = (e: KeyboardEvent) => {
    if (editing || (e.target as HTMLElement).closest('input, button')) return;
    const row = active ? rowAt(active.row) : undefined;
    const f = active ? shown[active.col]?.field : undefined;
    const steps: Record<string, [number, number]> = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1], PageDown: [15, 0], PageUp: [-15, 0], Tab: [0, e.shiftKey ? -1 : 1] };
    if (e.key === 'Tab' && (!active || (e.shiftKey ? active.col === 0 : active.col === shown.length - 1))) return;
    if (steps[e.key]) move(...steps[e.key]);
    else if (e.key === 'Home') move(e.ctrlKey ? -length : 0, -shown.length);
    else if (e.key === 'End') move(e.ctrlKey ? length : 0, shown.length);
    else if (e.key === 'Escape') setActive(null);
    else if (!row || !f) return;
    else if (e.key === 'Enter' && e.altKey) {
      const href = hrefOf(f, valueOf(row, f), row.data);
      if (href) window.open(href, '_blank', 'noopener,noreferrer');
    } else if (e.key === 'Enter' || e.key === 'F2') begin(row, f);
    else if (e.key === ' ') onOpen(row.id);
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (mayEdit(row, f) && !isEmpty(valueOf(row, f))) {
        if (isCovered(f)) onOpen(row.id);
        else write(row, f, pairOf(base, f) ? Object.fromEntries(pairOf(base, f)!.map((x) => [x.id, null])) : null);
      }
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && TYPED.includes(f.type)) begin(row, f, e.key);
    else return;
    e.preventDefault();
  };
  const copy = (e: ClipboardEvent) => {
    const row = active && rowAt(active.row);
    const f = active && shown[active.col]?.field;
    if (editing || !row || !f || (e.target as HTMLElement).closest('input')) return;
    if (isCovered(f)) {
      e.preventDefault();
      return say(tr('Скрытое значение копируется кнопкой в карточке строки'));
    }
    const text = scroller.current?.querySelector('[data-active]')?.textContent ?? '';
    const human = toHuman(f, valueOf(row, f), row.data);
    e.clipboardData.setData('text/plain', kindOf(f) === 'number' || kindOf(f) === 'money' ? decimalText(String(human ?? '')) : text);
    e.preventDefault();
  };
  const paste = (e: ClipboardEvent) => {
    const row = active && rowAt(active.row);
    const f = active && shown[active.col]?.field;
    if (editing || !row || !f || (e.target as HTMLElement).closest('input')) return;
    e.preventDefault();
    if (!mayEdit(row, f)) return;
    if (['user', 'team', 'link', 'file', 'datetime'].includes(f.type) || pairOf(base, f)) return say(tr('Это значение выберите в самой ячейке: нажмите Enter'));
    write(row, f, e.clipboardData.getData('text/plain').trim().split('\n')[0] || null);
  };

  const resize = (id: string, width: number, done: boolean) => {
    if (!done) return setWidths((w) => ({ ...w, [id]: width }));
    setWidths(({ [id]: _, ...rest }) => rest);
    onConfig({ columns: columns.map((c) => ({ id: c.field.id, width: c.field.id === id ? width : c.width, hidden: c.hidden })) });
  };
  const reorder = (id: string, before: string) => {
    if (!id || id === before) return;
    const moved = columns.find((c) => c.field.id === id);
    if (!moved) return;
    const rest = columns.filter((c) => c !== moved);
    const from = columns.indexOf(moved);
    const to = columns.findIndex((c) => c.field.id === before);
    rest.splice(rest.findIndex((c) => c.field.id === before) + (from < to ? 1 : 0), 0, moved);
    onConfig({ columns: rest.map((c) => ({ id: c.field.id, width: c.width, hidden: c.hidden })) });
  };

  if (error) return <Empty title={tr('Строки не загрузились')} text={error.message} />;
  if (total === null && limit) return <Empty title={tr('Предел просмотров')} text={limit} />;
  if (total === null) return <Loading />;
  const width = NO_WIDTH + shown.reduce((s, c) => s + c.width, 0);
  const title = titleField(base);
  const left = (i: number) => (i === 0 ? { position: 'sticky' as const, left: NO_WIDTH, zIndex: 1 } : undefined);

  return (
    <div className="grid" ref={scroller} tabIndex={0} role="grid" aria-label={base.name} aria-rowcount={total} aria-colcount={shown.length + 1} aria-activedescendant={active ? `c-${active.row}-${active.col}` : undefined} onKeyDown={keys} onCopy={copy} onPaste={paste}>
      <div className="grid-head" role="row" style={{ width }}>
        <div className="cell no head" role="columnheader">
          <input type="checkbox" aria-label={tr('Выбрать все строки')} checked={total > 0 && selected.size >= Math.min(total, 5000)} ref={(el) => { if (el) el.indeterminate = selected.size > 0 && selected.size < Math.min(total, 5000); }} onChange={() => (selected.size ? onSelect(new Set()) : onSelectAll())} />
        </div>
        {shown.map((c, i) => (
          <Head key={c.field.id} column={c} first={i === 0 && c.field === title} base={base} config={config} onConfig={onConfig} onWidth={(w, done) => resize(c.field.id, w, done)} onMove={(id) => reorder(id, c.field.id)} />
        ))}
      </div>
      <LimitBar text={limit} />
      {total === 0 && !loading && (
        <div className="grid-empty">
          <Empty title={kept && look.filter ? tr('Пока пусто') : look.search || look.filter ? tr('Ничего не нашлось') : tr('Строк пока нет')} text={kept && look.filter ? tr('Появятся, когда в базе будут подходящие строки') : look.search || look.filter ? tr('Измените поиск или фильтр.') : canAdd ? tr('Впишите первую строку ниже или загрузите таблицу из Excel.') : tr('Здесь появятся строки, которые вам доступны.')} />
        </div>
      )}
      <div style={{ height: virtual.getTotalSize(), width, position: 'relative' }}>
        {items.map((v) => {
          const item = itemAt(v.index);
          const place = { transform: `translateY(${v.start}px)`, height: HEIGHT, width };
          if (item.kind === 'add') {
            return (
              <form key="add" className="grid-row grid-add" style={place} onSubmit={async (e) => {
                e.preventDefault();
                if (await onAdd(adding.trim())) {
                  setAdding('');
                  requestAnimationFrame(() => virtual.scrollToIndex(length));
                }
              }}>
                <label style={{ position: 'sticky', left: 0 }}>
                  <Plus size={16} aria-hidden="true" />
                  <input placeholder={title && base.writable.includes(title.id) ? tr('Новая строка: {name} и Enter', { name: title.name.toLowerCase() }) : tr('Новая строка: нажмите Enter')} aria-label={tr('Новая строка')} value={adding} onChange={(e) => setAdding(e.target.value)} />
                </label>
              </form>
            );
          }
          if (item.kind === 'group') {
            const open = !closed.has(item.n);
            return (
              <div key={`g${item.n}`} className="grid-row grid-group" style={place} role="row">
                <button type="button" style={{ position: 'sticky', left: 0 }} aria-expanded={open} onClick={() => setClosed((c) => { const next = new Set(c); if (open) next.add(item.n); else next.delete(item.n); return next; })}>
                  {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  {item.group.value !== null && groupField ? <FieldValue plain field={groupField} value={kindOf(groupField) === 'bool' ? item.group.value === 'true' : item.group.value} /> : <span className="hint">{tr('Не заполнено')}</span>}
                  <span className="hint">{counted(item.group.count, [tr('строка'), tr('строки'), tr('строк')])}</span>
                </button>
              </div>
            );
          }
          const row = rows.get(item.index);
          const picked = !!row && selected.has(row.id);
          return (
            <div key={row?.id ?? `i${item.index}`} className="grid-row" style={place} role="row" aria-rowindex={item.index + 2} aria-selected={picked || undefined} data-picked={picked || undefined}>
              <div className="cell no" role="gridcell">
                {row && (
                  <>
                    <span className="row-no">{row.no}</span>
                    <input type="checkbox" aria-label={tr('Выбрать строку № {no}', { no: row.no })} checked={picked} onChange={() => { const next = new Set(selected); if (picked) next.delete(row.id); else next.add(row.id); onSelect(next); }} />
                    <IconButton label={tr('Открыть карточку')} onClick={() => onOpen(row.id)}><Maximize2 size={14} /></IconButton>
                  </>
                )}
              </div>
              {shown.map((c, i) => {
                const on = active?.row === v.index && active.col === i;
                return (
                  <div
                    key={c.field.id}
                    id={`c-${v.index}-${i}`}
                    role="gridcell"
                    className="cell"
                    data-type={kindOf(c.field)}
                    data-first={i === 0 || undefined}
                    data-active={on || undefined}
                    data-locked={(row && !mayEdit(row, c.field)) || undefined}
                    style={{ width: c.width, ...left(i) }}
                    onClick={() => { if (!on || !editing) { setActive({ row: v.index, col: i }); setEditing(null); focus(); } }}
                    onDoubleClick={() => row && begin(row, c.field)}
                  >
                    {on && editing && row ? (
                      <SlotsFrom value={`/slots?row=${row.id}&`}><PickFrom value={{ url: `/bases/${base.id}/pick`, rowId: row.id, data: {} }}><CellEditor field={{ ...c.field, required: false }} pair={pairOf(base, c.field)} row={row} labels={labels} start={editing.start} onCancel={() => { setEditing(null); focus(); }}
                        onSave={(value, next) => { setEditing(null); write(row, c.field, value); focus(); if (next !== 'stay') move(next === 'down' ? 1 : 0, next === 'right' ? 1 : 0); }} /></PickFrom></SlotsFrom>
                    ) : row && c.closed ? (
                      <span className="cell-value hint" title={closedText()}>—</span>
                    ) : row ? (
                      <span className="cell-value"><FieldValue plain leads field={c.field} value={valueOf(row, c.field)} labels={labels} data={row.data} /></span>
                    ) : (
                      <span className="ghost" />
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Суммы по числовым колонкам. Разные валюты не складываются. */
export const sumText = (parts: { currency: string | null; sum: number }[], money: boolean) =>
  (parts.some((p) => p.sum) ? parts.filter((p) => p.sum) : parts.slice(0, 1)).map((p) => (money ? formatMoney(p.sum, p.currency) : p.sum.toLocaleString(locale(), { maximumFractionDigits: 4 }))).join(' + ');
