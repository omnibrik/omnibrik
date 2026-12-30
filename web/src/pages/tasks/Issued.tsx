// Строки, выданные сотруднику: щелчок копирует значение, поля шага правятся на месте, всё доступно с клавиатуры.
import '../bases/bases.css';
import { Check, CornerUpLeft, ExternalLink } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { isComputed, isCovered, isEmpty, parseValue, type FieldDef, type FieldType, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { count } from '@crm/shared/plural';
import type { TaskDetail } from '@crm/shared/runtime';
import { api, ApiFail, queryClient, refresh } from '../../app/api';
import { useDirectory } from '../../app/session';
import { FieldValue, type Labels } from '../../ui/fields';
import { PickFrom } from '../../ui/picks';
import { copyFrom, Reveals } from '../../ui/secret';
import { Dialog } from '../../ui/kit';
import { say } from '../../ui/toast';
import { CellEditor } from '../bases/Table';
import { copy, copyText, span, useNow, when } from './parts';

type Group = TaskDetail['issued'][number];
type IssuedRow = Group['rows'][number];

const WIDTH: Partial<Record<FieldType, number>> = { long: 240, number: 110, money: 130, date: 110, datetime: 140, bool: 80, list: 140, currency: 90, phone: 140, secret: 210 };
/** Поля, которые можно начать набирать сразу, не открывая правку. */
const TYPED: FieldType[] = ['text', 'long', 'number', 'money', 'phone', 'email', 'url', 'secret'];
const reveal = (rowId: string, field: string, copy: boolean) => api.post<{ value: string }>(`/issued/${rowId}/reveal`, { field, copy }).then((r) => r.value);
const ACTIONS = 214;

interface Handlers {
  copy: (row: IssuedRow, field: FieldDef) => void;
  edit: (row: IssuedRow, r: number, c: number, start?: string) => void;
  save: (row: IssuedRow, field: FieldDef, value: Json, next: 'stay' | 'down' | 'right', r: number, c: number) => void;
  cancel: (r: number, c: number) => void;
  done: (row: IssuedRow, r: number, c: number) => void;
  giveBack: (row: IssuedRow) => void;
}

interface RowProps {
  row: IssuedRow;
  r: number;
  fields: FieldDef[];
  editable: Set<string>;
  labels: Labels;
  /** Ячейка, до которой доходит Tab. null: выбрана ячейка в другой строке. */
  active: number | null;
  editing: { c: number; start?: string } | null;
  /** Правки, которые ещё едут на сервер. */
  pending?: RowData;
  busy: boolean;
  /** Время до возврата, если у строк оно разное. */
  left: string | null;
  act: RefObject<Handlers>;
}
const Line = memo(function Line({ row, r, fields, editable, labels, active, editing, pending, busy, left, act }: RowProps) {
  const data = pending ? { ...row.data, ...pending } : row.data;
  const works = row.status === 'active';
  const tab = (c: number) => (active === c ? 0 : -1);
  return (
    <div className="tk-row" role="row" aria-rowindex={r + 2} data-status={row.status}>
      {fields.map((f, c) => {
        const can = works && editable.has(f.id);
        const value = data[f.id];
        const link = f.type === 'url' && /^https?:/i.test(String(value ?? '')) ? String(value) : null;
        return (
          <div
            key={f.id}
            role="gridcell"
            className="tk-cell"
            tabIndex={tab(c)}
            data-r={r}
            data-c={c}
            data-label={f.name}
            data-type={f.type}
            data-can={can || undefined}
            data-empty={isEmpty(value) || undefined}
            aria-readonly={!can}
            onClick={(e) => {
              // Щелчок по выпавшему списку тоже всплывает сюда, хотя сам список лежит вне ячейки.
              const target = e.target as Element;
              if (!e.currentTarget.contains(target) || target.closest('a, .cell-editor, .covered-actions') || getSelection()?.toString()) return;
              if (can) act.current.edit(row, r, c);
              else act.current.copy(row, f);
            }}
          >
            <span className="tk-value">
              {isCovered(f) && !(pending && f.id in pending) ? <Reveals url={`/issued/${row.id}`} can><FieldValue field={f} value={value} /></Reveals> : <FieldValue plain={f.type !== 'file'} field={f} value={value} labels={labels} data={data} />}
            </span>
            {link && <a href={link} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-label={tr('Открыть ссылку')}><ExternalLink size={14} /></a>}
            {editing?.c === c && (
              <PickFrom value={{ url: `/issued/${row.id}/pick`, data: pending ?? {} }}><CellEditor
                field={f}
                row={{ id: row.rowId, no: row.no, data, ownerId: null, teamId: null, authorId: null, version: 0, createdAt: '', updatedAt: '' }}
                labels={labels}
                start={editing.start}
                onSave={(v, next) => act.current.save(row, f, v, next, r, c)}
                onCancel={() => act.current.cancel(r, c)}
              /></PickFrom>
            )}
          </div>
        );
      })}
      <div role="gridcell" className="tk-cell tk-actions">
        {works ? (
          <>
            <button type="button" className="btn small" data-r={r} data-c={fields.length} tabIndex={tab(fields.length)} disabled={busy} onClick={() => act.current.done(row, r, fields.length)} aria-label={tr('Готово: строка № {no}', { no: row.no })}>
              <Check size={14} /> {tr('Строка готова')}
            </button>
            <button type="button" className="btn small" data-r={r} data-c={fields.length + 1} tabIndex={tab(fields.length + 1)} disabled={busy} onClick={() => act.current.giveBack(row)} aria-label={tr('Вернуть в базу: строка № {no}', { no: row.no })}>
              <CornerUpLeft size={14} /> {tr('Вернуть⟨строку⟩')}
            </button>
            {left && <small>{left}</small>}
          </>
        ) : (
          <span className="tk-ready"><Check size={14} /> {tr('Готова')}</span>
        )}
      </div>
    </div>
  );
});

export function Issued({ taskId, group, labels, saves }: { taskId: string; group: Group; labels: Labels; /** Сохранения, которых нужно дождаться, прежде чем закрывать задачу. */ saves: RefObject<Set<Promise<unknown>>> }) {
  const d = useDirectory();
  const now = useNow();
  const url = `/tasks/${taskId}`;
  const grid = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState({ r: 0, c: 0 });
  const [editing, setEditing] = useState<{ id: string; c: number; start?: string } | null>(null);
  const [pending, setPending] = useState<Record<string, RowData>>({});
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [returning, setReturning] = useState<IssuedRow | null>(null);
  /** Правки одной строки уходят по очереди, чтобы ответы не обогнали друг друга. */
  const queues = useRef(new Map<string, Promise<unknown>>());

  const rows = useMemo(() => group.rows.filter((r) => r.status !== 'returned'), [group.rows]);
  const editable = useMemo(() => new Set(group.editable), [group.editable]);
  // Поле, которое нигде не заполнено и которое нельзя заполнить, только занимает место.
  const fields = useMemo(() => group.fields.filter((f) => (editable.has(f.id) && !isComputed(f)) || rows.some((r) => !isEmpty(r.data[f.id]))), [group.fields, rows, editable]);
  const waiting = rows.filter((r) => r.status === 'active');
  const deadlines = [...new Set(waiting.map((r) => r.returnAt))];
  const back = deadlines.filter((x): x is string => !!x).sort()[0];
  const leftOf = (at: string | null) => (!at ? tr('Без срока возврата') : new Date(at).getTime() <= now ? tr('Возвращается в базу') : tr('Вернётся через {time}', { time: span(new Date(at).getTime() - now) }));

  const focus = (r: number, c: number) => {
    const row = Math.max(0, Math.min(rows.length - 1, r));
    for (let col = Math.max(0, c); col >= 0; col--) {
      const el = grid.current?.querySelector<HTMLElement>(`[data-r="${row}"][data-c="${col}"]:not(:disabled)`);
      if (!el) continue;
      el.focus();
      return;
    }
  };
  const patch = (id: string, change: (r: IssuedRow) => IssuedRow) =>
    queryClient.setQueryData<TaskDetail>([url], (t) => t && { ...t, issued: t.issued.map((g) => (g.rows.some((r) => r.id === id) ? { ...g, rows: g.rows.map((r) => (r.id === id ? change(r) : r)) } : g)) });
  const enqueue = (id: string, work: () => Promise<void>) => {
    const next = (queues.current.get(id) ?? Promise.resolve()).then(work);
    queues.current.set(id, next);
    saves.current.add(next);
    void next.finally(() => {
      saves.current.delete(next);
      if (queues.current.get(id) === next) queues.current.delete(id);
    });
  };

  const save = (row: IssuedRow, field: FieldDef, raw: Json): boolean => {
    const data = { ...row.data, ...pending[row.id] };
    const parsed = parseValue(field, raw, data);
    if (!parsed.ok) {
      say(`${field.name}: ${parsed.error.toLowerCase()}`);
      return false;
    }
    const value = parsed.value ?? null;
    if (JSON.stringify(value) === JSON.stringify(data[field.id] ?? null)) return true;
    setPending((p) => ({ ...p, [row.id]: { ...p[row.id], [field.id]: value } }));
    enqueue(row.id, async () => {
      try {
        const saved = await api.patch<{ data: RowData }>(`/issued/${row.id}`, { data: { [field.id]: value } });
        await queryClient.cancelQueries({ queryKey: [url] });
        patch(row.id, (r) => ({ ...r, data: saved.data }));
      } catch (e) {
        const fail = e as ApiFail;
        say(tr('Строка № {no} не сохранена. {fields}', { no: row.no, fields: fail.fields?.[field.id] ?? fail.message }));
        void refresh(url);
      }
      setPending((p) => {
        const { [field.id]: sent, ...rest } = p[row.id] ?? {};
        // Пока запрос шёл, ячейку могли поправить ещё раз: новую правку не трогаем.
        if (sent !== value) return p;
        const { [row.id]: _, ...others } = p;
        return Object.keys(rest).length ? { ...others, [row.id]: rest } : others;
      });
    });
    return true;
  };
  const finish = (row: IssuedRow, kind: 'done' | 'return') => {
    setBusy((b) => new Set(b).add(row.id));
    enqueue(row.id, async () => {
      try {
        await api.post(`/issued/${row.id}/${kind}`);
        await queryClient.cancelQueries({ queryKey: [url] });
        patch(row.id, (r) => (kind === 'done' ? { ...r, status: 'done' } : { ...r, status: 'returned', data: {} }));
        if (kind === 'return') say(tr('Строка № {no} вернулась в базу', { no: row.no }));
      } catch (e) {
        say((e as Error).message);
        void refresh(url);
      }
      setBusy((b) => { const next = new Set(b); next.delete(row.id); return next; });
    });
  };

  const handlers: Handlers = {
    copy: (row, field) => {
      const data = { ...row.data, ...pending[row.id] };
      if (isCovered(field)) {
        if (!isEmpty(data[field.id])) void copyFrom(() => reveal(row.id, field.id, true)).then(() => say(tr('Скопировано: {name}', { name: field.name })), (e: Error) => say(e.message));
        return;
      }
      const text = copyText(field, data[field.id], data, labels, d);
      if (text) void copy(text, tr('Скопировано: {text}', { text: text.length > 40 ? `${text.slice(0, 40)}…` : text }));
    },
    edit: (row, r, c, start) => {
      const field = fields[c];
      setActive({ r, c });
      if (field.type === 'bool') save(row, field, ({ ...row.data, ...pending[row.id] })[field.id] !== true);
      else setEditing({ id: row.id, c, start });
    },
    save: (row, field, value, next, r, c) => {
      if (!save(row, field, value)) return;
      setEditing(null);
      focus(next === 'down' ? r + 1 : r, next === 'right' ? c + 1 : c);
    },
    cancel: (r, c) => {
      setEditing(null);
      focus(r, c);
    },
    done: (row, r, c) => {
      const next = rows.findIndex((x, i) => i > r && x.status === 'active');
      if (next >= 0) focus(next, c);
      else focus(r, fields.length - 1);
      finish(row, 'done');
    },
    giveBack: setReturning,
  };
  // Набор начали прямо в ячейке: первая буква уже в поле, курсор должен стоять после неё.
  useEffect(() => {
    if (editing?.start === undefined) return;
    const input = grid.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>('.cell-editor input:not([type=email]), .cell-editor textarea');
    input?.setSelectionRange(input.value.length, input.value.length);
  }, [editing]);
  const act = useRef(handlers);
  act.current = handlers;

  const keys = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    const cell = (e.target as HTMLElement).closest<HTMLElement>('[data-r]');
    if (!cell) return;
    const [r, c] = [Number(cell.dataset.r), Number(cell.dataset.c)];
    const row = rows[r];
    const field = fields[c] as FieldDef | undefined;
    if (!row) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const can = !!field && row.status === 'active' && editable.has(field.id);
    if (e.key === 'ArrowDown') focus(r + 1, c);
    else if (e.key === 'ArrowUp') focus(r - 1, c);
    else if (e.key === 'ArrowRight') focus(r, Math.min(c + 1, fields.length + 1));
    else if (e.key === 'ArrowLeft') focus(r, c - 1);
    else if (e.key === 'PageDown') focus(r + 10, c);
    else if (e.key === 'PageUp') focus(r - 10, c);
    else if (e.key === 'Home') focus(ctrl ? 0 : r, 0);
    else if (e.key === 'End') focus(ctrl ? rows.length - 1 : r, fields.length + 1);
    else if (ctrl && e.key === 'Enter') { if (row.status === 'active') act.current.done(row, r, c); }
    else if (!field) return;
    else if (ctrl && e.code === 'KeyC' && !getSelection()?.toString()) act.current.copy(row, field);
    else if (e.key === 'Enter' || e.key === 'F2') (can ? act.current.edit(row, r, c) : act.current.copy(row, field));
    else if (can && (e.key === 'Delete' || e.key === 'Backspace')) act.current.save(row, field, null, 'stay', r, c);
    else if (can && !ctrl && !e.altKey && e.key.length === 1 && e.key !== ' ' && TYPED.includes(field.type)) act.current.edit(row, r, c, e.key);
    else return;
    e.preventDefault();
  }, [rows, fields, editable]);

  const name = d.base(group.baseId)?.name;
  const widths = fields.map((f) => WIDTH[f.type] ?? 170);
  const columns = `${widths.map((w) => `minmax(${w}px, ${w}fr)`).join(' ')} ${ACTIONS}px`;
  const returned = group.rows.length - rows.length;
  const current = Math.min(active.r, Math.max(0, rows.length - 1));
  return (
    <section className="tk-issued" aria-label={tr('Выданные строки')}>
      <header>
        <h2>{name ? tr('Выданные строки: {name}', { name }) : tr('Выданные строки')}</h2>
        <p>
          {waiting.length ? <b>{tr('Осталось {n} из {total}', { n: waiting.length, total: rows.length })}</b> : rows.length ? <b>{tr('Все строки обработаны')}</b> : <b>{tr('Все строки возвращены в базу')}</b>}
          {back && <span title={when(back)}>{new Date(back).getTime() <= now ? tr('Срок вышел, строки возвращаются в базу') : deadlines.length > 1 ? tr('Ближайшая вернётся в базу через {time}', { time: span(new Date(back).getTime() - now) }) : tr('Вернутся в базу через {time}', { time: span(new Date(back).getTime() - now) })}</span>}
          {returned > 0 && rows.length > 0 && <span>{tr('Возвращено: {returned}', { returned })}</span>}
          {rows.length > 3 && <button type="button" className="link tk-jump" onClick={() => document.querySelector('.tk-form')?.scrollIntoView()}>{tr('К форме ответа')}</button>}
        </p>
      </header>
      {rows.length > 0 && (
        <>
          <div className="tk-scroll">
            <div
              ref={grid}
              className="tk-grid"
              role="grid"
              aria-label={`${count(rows.length, ['строка', 'строки', 'строк'])}`}
              aria-rowcount={rows.length + 1}
              style={{ '--cols': columns, '--w': `${widths.reduce((a, b) => a + b, ACTIONS)}px` } as React.CSSProperties}
              onKeyDown={keys}
              onFocus={(e) => {
                const { r, c } = (e.target as HTMLElement).dataset;
                if (r !== undefined && c !== undefined) setActive({ r: Number(r), c: Number(c) });
              }}
            >
              <div className="tk-row tk-headrow" role="row">
                {fields.map((f) => <div key={f.id} role="columnheader" className="tk-cell">{f.name}</div>)}
                <div role="columnheader" className="tk-cell tk-actions"><span className="tk-hidden">{tr('Действия')}</span></div>
              </div>
              {rows.map((row, r) => (
                <Line
                  key={row.id} row={row} r={r} fields={fields} editable={editable} labels={labels} act={act}
                  active={current === r ? active.c : null}
                  editing={editing?.id === row.id ? editing : null}
                  pending={pending[row.id]}
                  busy={busy.has(row.id)}
                  left={deadlines.length > 1 && row.status === 'active' ? leftOf(row.returnAt) : null}
                />
              ))}
            </div>
          </div>
          <p className="hint tk-keys">{tr('Щелчок копирует значение, а в полях для заполнения открывает правку. С клавиатуры: стрелки, Enter, Ctrl+Enter отмечает строку готовой.')}</p>
        </>
      )}
      <Dialog open={!!returning} onOpenChange={(o) => !o && setReturning(null)} title={tr('Вернуть строку № {no} в базу?', { no: returning?.no ?? '' })} about={tr('Она уйдёт в общую очередь, и её сможет получить другой сотрудник. Забрать её обратно самому нельзя.')}>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => setReturning(null)}>{tr('Оставить у себя')}</button>
          <button type="button" className="btn danger" onClick={() => { if (returning) finish(returning, 'return'); setReturning(null); }}>{tr('Вернуть в базу')}</button>
        </div>
      </Dialog>
    </section>
  );
}
