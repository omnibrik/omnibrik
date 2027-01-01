// Экран базы: вкладки видов, панель с фильтром и порядком, сами строки в выбранном виде и карточка строки.
import { ArrowUpDown, CalendarDays, Columns3, Combine, CopyCheck, Download, Filter as FilterIcon, Kanban, ListChecks, MoreHorizontal, Pencil, Play, Plus, Rows3, Search, Settings2, Smartphone, Table2, Trash2, Upload, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { DropdownMenu, Popover } from 'radix-ui';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { calendarModes, calendarName } from '@crm/shared/agenda';
import { inTotals } from '@crm/shared/choose';
import { cleanFilter, everything, kindOf, type FieldDef, type Filter, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { doubleFields } from '@crm/shared/match';
import { revealsAll } from '@crm/shared/rights';
import { api, ApiFail, refresh, useGet, useSend } from '../../app/api';
import { FilterEditor } from '../../ui/FilterEditor';
import { FieldInput, FieldsForm, type Labels } from '../../ui/fields';
import { PickFrom, toSend, useInitial } from '../../ui/picks';
import { Dialog, Empty, Icon, IconButton, Loading, Picker, Segmented, Select, Toggle } from '../../ui/kit';
import { useNarrow } from '../../ui/media';
import { say } from '../../ui/toast';
import { useDirectory } from '../../app/session';
import { Board } from './Board';
import { BulkStart, startable } from './BulkStart';
import { Calendar, planHint } from './Calendar';
import { canSort, columnsOf, downloadFile, EXTRA_FIELDS, patchOf, showFirstError, timeZone, titleField, useBase, type BaseInfo, type Look, type Row, type Sort, type View, type ViewConfig, type ViewType } from './data';
import { useChoices } from '../settings/Choices';
import { ModuleButtons } from '../settings/plugins/Spots';
import { ImportDialog } from './ImportDialog';
import { MergeById, similarText, useSimilar, type Similar } from './Merge';
import { PhoneCalendar } from './Phone';
import { RowList } from './RowList';
import { RowCard } from './RowCard';
import { canGroup, sumText, Table } from './Table';
import { TrashDialog } from './Trash';
import { WhyRemove } from './WhyRemove';

const TYPE_ICON = { table: Table2, board: Kanban, calendar: CalendarDays };
const DYN = [{ ref: 'me', label: tr('Я') }, { ref: 'my.team', label: tr('Моя команда') }, { ref: 'today', label: tr('Сегодня') }];
/** По сводному полю и формуле с датой календарь тоже строится, только перенести строку на другой день нельзя. */
const isDate = (f: FieldDef) => ['date', 'datetime'].includes(kindOf(f));
const EMPTY: ViewConfig = { sort: [], columns: [] };

function useLater<T>(value: T, ms: number): T {
  const [late, setLate] = useState(value);
  const text = JSON.stringify(value);
  useEffect(() => {
    const timer = setTimeout(() => setLate(value), ms);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, ms]);
  return late;
}

/** Кнопка панели, под которой открываются настройки. */
function Pop({ icon, label, on, children }: { icon: ReactNode; label: string; on?: boolean; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="btn small tool" data-on={on || undefined} aria-label={label} title={label}>{icon}<span>{label}</span></button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="menu tool-menu" align="start" sideOffset={6} collisionPadding={8}>{children}</Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function SortEditor({ sort, fields, onChange }: { sort: Sort[]; fields: FieldDef[]; onChange: (sort: Sort[]) => void }) {
  return (
    <div className="filter">
      {!sort.length && <p className="hint">{tr('Сейчас по порядку добавления')}</p>}
      {sort.map((s, i) => (
        <div key={i} className="rule-row">
          <Picker label={tr('Поле')} value={[s.field]} options={fields.map((f) => ({ value: f.id, label: f.name }))} onChange={([v]) => onChange(v ? sort.map((x, k) => (k === i ? { ...x, field: v } : x)) : sort.filter((_, k) => k !== i))} />
          <Segmented label={tr('Направление')} value={s.desc ? 'desc' : 'asc'} options={[{ value: 'asc', label: tr('А–Я') }, { value: 'desc', label: tr('Я–А') }]} onChange={(v) => onChange(sort.map((x, k) => (k === i ? { ...x, desc: v === 'desc' } : x)))} />
          <IconButton label={tr('Убрать')} onClick={() => onChange(sort.filter((_, k) => k !== i))}><X size={15} /></IconButton>
        </div>
      ))}
      {sort.length < 5 && <button type="button" className="add" onClick={() => onChange([...sort, { field: fields.find((f) => !sort.some((s) => s.field === f.id))!.id }])}><Plus size={15} /> {tr('Поле')}</button>}
    </div>
  );
}

function ViewDialog({ base, view, config, onClose, onSaved }: { base: BaseInfo; view: View | null; config: ViewConfig; onClose: () => void; onSaved: (v: View) => void }) {
  const [name, setName] = useState(view?.name ?? '');
  const [type, setType] = useState<ViewType>(view?.type ?? 'table');
  const [shared, setShared] = useState(view?.shared ?? false);
  const [calendar, setCalendar] = useState(config.calendar ?? 'month');
  const lists = base.fields.filter((f) => f.type === 'list');
  const dates = base.fields.filter(isDate);
  const date = dates.find((f) => f.id === config.dateField) ?? dates[0];
  const modes = date ? calendarModes(kindOf(date), base.fields.some((f) => f.id === date.stay?.until)) : [];
  const save = useSend(() => {
    const body = { name, type, shared, config: { ...config, boardField: config.boardField ?? lists[0]?.id ?? null, dateField: config.dateField ?? dates[0]?.id ?? null, ...(type === 'calendar' && (view || calendar !== 'month') ? { calendar } : {}) } };
    return view ? api.patch<View>(`/views/${view.id}`, body) : api.post<View>(`/bases/${base.id}/views`, body);
  }, { refresh: [`/bases/${base.id}/views`], onDone: onSaved });
  const missing = type === 'board' && !lists.length ? tr('Для доски нужно поле типа «Список»: его варианты станут колонками.') : type === 'calendar' && !dates.length ? tr('Для календаря нужно поле с датой.') : null;
  return (
    <Dialog open onOpenChange={onClose} title={view ? tr('Настройка вида') : tr('Новый вид')} about={view ? undefined : tr('Вид запоминает фильтр, порядок и колонки, которые сейчас на экране.')}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <label className="input-field">
          <span>{tr('Название')}</span>
          <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('Например, Мои в работе')} />
        </label>
        <div className="input-field">
          <span>{tr('Как показывать')}</span>
          <Segmented label={tr('Как показывать')} value={type} onChange={setType} options={[{ value: 'table', label: tr('Таблица') }, { value: 'board', label: tr('Доска') }, { value: 'calendar', label: tr('Календарь') }]} />
          {missing && <small className="form-error">{missing}</small>}
        </div>
        {type === 'calendar' && modes.length > 1 && (
          <div className="input-field">
            <span>{tr('Каким открывать')}</span>
            <Segmented label={tr('Каким открывать')} value={modes.includes(calendar) ? calendar : 'month'} onChange={setCalendar} options={modes.map((m) => ({ value: m, label: calendarName(m) }))} />
            <small className="hint">{modes.includes('plan') ? planHint() : tr('Каждый может переключить вид сам, и браузер это запомнит')}</small>
          </div>
        )}
        {base.sharesViews && <Toggle on={shared} onChange={setShared}>{tr('Показывать всем, кому открыта база')}</Toggle>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
          <button type="submit" className="btn primary" disabled={!name.trim() || !!missing || save.isPending}>{view ? tr('Сохранить') : tr('Создать вид')}</button>
        </div>
      </form>
    </Dialog>
  );
}

function SimilarHint({ base, values }: { base: BaseInfo; values: RowData }) {
  const similar = useSimilar(base, values);
  const [open, setOpen] = useState<string | null>(null);
  if (!similar.length) return null;
  return (
    <div className="similar" role="status">
      <b>{tr('Похоже, такая строка уже есть')}</b>
      {similar.map((x) => <button key={x.id} type="button" className="similar-item" onClick={() => setOpen(x.id)}><b>{x.title}</b><small>{similarText(x)}</small></button>)}
      {open && <RowCard key={open} id={open} base={base} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Форма новой строки: для телефона и для баз, где одного названия мало. */
export function CreateRowDialog({ base, start, labels, onClose, onCreated }: { base: BaseInfo; start: RowData; /** Названия строк, которые уже стоят в start. */ labels?: Labels; onClose: () => void; onCreated?: (row: Row) => void }) {
  const fields = base.fields.filter((f) => base.writable.includes(f.id));
  const [first] = useState(useInitial(fields));
  const [values, setValues] = useState<RowData>({ ...first, ...Object.fromEntries(Object.entries(start).filter(([id]) => base.writable.includes(id))) });
  // В календаре нажали на столбец человека, а выбирать, к кому запись, роли нельзя: молча потерять этот выбор нельзя.
  const lost = base.fields.filter((f) => f.id in start && !base.writable.includes(f.id));
  const create = useSend(() => api.post<{ row: Row; labels: Labels }>(`/bases/${base.id}/rows`, { data: toSend(values, first) }), {
    refresh: [`/bases/${base.id}`],
    done: tr('Строка добавлена'),
    onDone: ({ row }) => { onCreated?.(row); onClose(); },
  });
  return (
    <Dialog open side onOpenChange={onClose} title={tr('Новая строка')}>
      <form className="card-form" onSubmit={(e) => { e.preventDefault(); if (!create.isPending) create.mutate(undefined, { onError: showFirstError }); }}>
        <ModuleButtons of={base.id} subject={{ kind: 'form', id: null, baseId: base.id }} values={values} onSet={(set) => setValues((old) => ({ ...old, ...set }))} />
        {lost.map((f) => <p key={f.id} className="hint" role="note">{tr('Поле «{name}» вам менять нельзя: кто или что будет в нём, выберет система', { name: f.name })}</p>)}
        {fields.length ? <PickFrom value={{ url: `/bases/${base.id}/pick` }}><FieldsForm addRows fields={fields} values={values} labels={labels} onChange={setValues} errors={create.error?.fields} /></PickFrom> : <p className="hint">{tr('В этой базе нет полей, которые вы можете заполнить.')}</p>}
        <SimilarHint base={base} values={values} />
        <footer className="card-foot">
          <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
          <button type="submit" className="btn primary" disabled={create.isPending}>{tr('Добавить строку')}</button>
        </footer>
      </form>
    </Dialog>
  );
}

function BulkBar({ base, selected, onClear }: { base: BaseInfo; selected: Set<string>; onClear: () => void }) {
  const [editing, setEditing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [merging, setMerging] = useState(false);
  const runs = startable(useDirectory().processes, base.id).length > 0;
  const [fieldId, setFieldId] = useState<string | null>(null);
  const [value, setValue] = useState<Json>(null);
  const ids = [...selected];
  const report = (r: { done: number; failed: number; errors: { no: number | null; message: string }[] }, text: string, undo?: () => void) =>
    say(r.failed ? `${text}: ${r.done}. ${tr('Не вышло: {n}', { n: r.failed })}. ${r.errors[0].no ? tr('№ {no}: {text}', { no: r.errors[0].no, text: r.errors[0].message }) : r.errors[0].message}` : `${text}: ${r.done}`, r.done ? undo : undefined);
  const bulk = useSend((body: object) => api.post<{ done: number; failed: number; errors: { id: string; no: number | null; message: string }[] }>(`/bases/${base.id}/bulk`, { ids, ...body }), { refresh: [`/bases/${base.id}`] });
  const fields = [...EXTRA_FIELDS.filter((f) => f.id === '@owner' || f.id === '@team'), ...base.fields.filter((f) => base.writable.includes(f.id) && f.type !== 'file')];
  const field = fields.find((f) => f.id === fieldId);
  const [removing, setRemoving] = useState(false);
  const needsWhy = useChoices().data?.values.rowReason;
  const remove = (reason = '') =>
    bulk.mutate({ action: 'delete', reason }, {
      onSuccess: (r) => {
        setRemoving(false);
        onClear();
        report(r, tr('Удалено'), () => void api.post(`/bases/${base.id}/bulk`, { ids, action: 'restore' }).then(() => refresh(`/bases/${base.id}`), (e: Error) => say(e.message)));
      },
    });
  return (
    <div className="bulk" role="region" aria-label={tr('Действия над выбранными')}>
      <b>{tr('Выбрано: {size}', { size: selected.size })}</b>
      {base.grant.edit !== 'none' && <button type="button" className="btn small" onClick={() => setEditing(true)}><Pencil size={14} /> {tr('Изменить поле')}</button>}
      {base.grant.remove !== 'none' && <button type="button" className="btn small" disabled={bulk.isPending} onClick={() => (needsWhy ? setRemoving(true) : remove())}><Trash2 size={14} /> {tr('Удалить')}</button>}
      {base.grant.edit !== 'none' && base.grant.remove !== 'none' && selected.size > 1 && selected.size <= 10 && <button type="button" className="btn small" onClick={() => setMerging(true)}><Combine size={14} /> {tr('Объединить')}</button>}
      {runs && <button type="button" className="btn small" onClick={() => setStarting(true)}><Play size={14} /> {tr('Запустить процесс')}</button>}
      <button type="button" className="link" onClick={onClear}>{tr('Снять выбор')}</button>
      {merging && <MergeById base={base} ids={ids} onClose={() => setMerging(false)} onDone={() => { setMerging(false); onClear(); }} />}
      {removing && <WhyRemove n={ids.length} busy={bulk.isPending} onClose={() => setRemoving(false)} onRemove={remove} />}
      {starting && <BulkStart baseId={base.id} ids={ids} onClose={(started) => { setStarting(false); if (started) onClear(); }} />}
      <Dialog open={editing} onOpenChange={setEditing} title={tr('Изменить {n} {n|строку|строки|строк}', { n: selected.size })}>
        <form onSubmit={(e) => {
          e.preventDefault();
          if (!field) return;
          bulk.mutate({ action: 'edit', ...patchOf(field.id, value) }, { onSuccess: (r) => { setEditing(false); onClear(); report(r, tr('Изменено')); } });
        }}>
          <div className="input-field">
            <span>{tr('Что изменить')}</span>
            <Picker label={tr('Поле')} value={fieldId ? [fieldId] : []} options={fields.map((f) => ({ value: f.id, label: f.name }))} onChange={([v]) => { setFieldId(v ?? null); setValue(null); }} />
          </div>
          {field && (
            <div className="input-field">
              <span>{tr('Новое значение')}</span>
              <PickFrom value={{ url: `/bases/${base.id}/pick`, rowId: ids.length === 1 ? ids[0] : null }}><FieldInput field={{ ...field, required: false, hint: undefined }} value={value ?? undefined} onChange={setValue} /></PickFrom>
              <small className="hint">{tr('Пустое значение очистит поле у всех выбранных строк.')}</small>
            </div>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setEditing(false)}>{tr('Отмена')}</button>
            <button type="submit" className="btn primary" disabled={!field || bulk.isPending}>{bulk.isPending ? tr('Меняем…') : tr('Изменить')}</button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

function Totals({ base, look, fields }: { base: BaseInfo; look: Look; fields: FieldDef[] }) {
  const body = { filter: look.filter, search: look.search, fields: fields.map((f) => f.id) };
  // Адрес в ключе начинается с адреса базы, поэтому итоги обновляются вместе со строками.
  const { data: sums } = useQuery({ queryKey: [`/bases/${base.id}/totals`, body], queryFn: () => api.post<Record<string, { currency: string | null; sum: number }[]>>(`/bases/${base.id}/totals`, body), placeholderData: (old) => old });
  return (
    <div className="totals">
      {sums && fields.filter((f) => sums[f.id]?.length).map((f) => (
        <span key={f.id}>{f.name}: <b>{sumText(sums[f.id], kindOf(f) === 'money')}</b></span>
      ))}
    </div>
  );
}

export function BasePage({ id }: { id: string }) {
  const base = useBase(id);
  const views = useGet<View[]>(base.data && base.data.grant.view !== 'none' ? `/bases/${id}/views` : null);
  if (base.error) return <Empty title={tr('База недоступна')} text={base.error.status === 403 ? tr('У вашей роли нет доступа к этой базе. Попросите его у администратора.') : base.error.message} />;
  if (!base.data || (base.data.grant.view !== 'none' && !views.data)) return <Loading />;
  return <Opened base={base.data} views={views.data ?? []} />;
}

function Opened({ base, views }: { base: BaseInfo; views: View[] }) {
  const [, go] = useLocation();
  const query = new URLSearchParams(useSearch());
  const directory = useDirectory();
  const narrow = useNarrow();
  const layoutKey = `crm-base-${base.id}`;
  const [plain, setPlain] = useState<ViewConfig>(() => {
    try {
      return { ...EMPTY, columns: JSON.parse(localStorage.getItem(layoutKey) ?? '[]') };
    } catch {
      return EMPTY;
    }
  });
  const main: View = { id: 'all', name: tr('Все строки'), type: 'table', config: plain, shared: false };
  const view = views.find((v) => v.id === query.get('view')) ?? main;
  /** Правки вида, которые ещё не сохранены. */
  const [drafts, setDrafts] = useState<Record<string, ViewConfig>>({});
  const config = drafts[view.id] ?? view.config;
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** Список на телефоне: нажатия отмечают строки. */
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState<RowData | null>(null);
  const [labels, setLabels] = useState<Labels>({});
  const [dialog, setDialog] = useState<'view' | 'edit-view' | 'import' | 'trash' | 'phone' | null>(null);
  const rowId = query.get('row');

  const to = (patch: Record<string, string | null>, replace = false) => {
    const next = new URLSearchParams(query);
    for (const [k, v] of Object.entries(patch)) if (v === null) next.delete(k); else next.set(k, v);
    go(`/bases/${base.id}${next.size ? `?${next}` : ''}`, { replace });
  };
  const onConfig = (patch: Partial<ViewConfig>) => {
    const next = { ...config, ...patch };
    if (view.id === 'all' && patch.columns) {
      localStorage.setItem(layoutKey, JSON.stringify(patch.columns));
      setPlain((p) => ({ ...p, columns: patch.columns! }));
    }
    setDrafts((d) => ({ ...d, [view.id]: next }));
  };

  const filterFields = useMemo(() => [...base.fields, ...EXTRA_FIELDS], [base.fields]);
  const filter = config.filter ?? everything;
  const ready = useLater(cleanFilter(filter, filterFields), 300);
  const late = useLater(search.trim(), 250);
  const sortText = JSON.stringify(config.sort);
  const look = useMemo<Look>(() => ({ filter: ready.items.length ? ready : null, sort: JSON.parse(sortText), search: late }), [ready, sortText, late]);
  useEffect(() => setSelected(new Set()), [look, view.id]);
  const columns = useMemo(() => columnsOf(base, config.columns), [base, config.columns]);

  const saved = (c: ViewConfig): ViewConfig => ({ ...c, filter: cleanFilter(c.filter ?? everything, filterFields) });
  const norm = (c: ViewConfig) => JSON.stringify([c.filter?.items.length ? c.filter : null, c.sort, c.group ?? null, c.columns, c.boardField ?? null, c.dateField ?? null, c.calendar ?? null]);
  const dirty = view.id !== 'all' && !!drafts[view.id] && norm(saved(config)) !== norm(view.config);
  const mayChange = view.id !== 'all' && (!view.shared || base.sharesViews);
  const viewsUrl = `/bases/${base.id}/views`;
  const forget = (viewId: string) => setDrafts(({ [viewId]: _, ...rest }) => rest);
  const store = useSend(() => api.patch(`/views/${view.id}`, { config: saved(config) }), { refresh: [viewsUrl], done: tr('Вид сохранён'), onDone: () => forget(view.id) });
  const drop = useSend(() => api.del(`/views/${view.id}`), {
    refresh: [viewsUrl],
    onDone: () => {
      const { name, type, config: c, shared } = view;
      to({ view: null }, true);
      say(tr('Вид «{name}» удалён', { name }), () => void api.post(viewsUrl, { name, type, shared, config: c }).then(() => refresh(viewsUrl), (e: Error) => say(e.message)));
    },
  });

  const add = async (title: string): Promise<boolean> => {
    const f = titleField(base);
    const start: RowData = f && title && base.writable.includes(f.id) ? { [f.id]: title } : {};
    if (!title || !f || base.fields.some((x) => x.required && x.id !== f.id && base.writable.includes(x.id))) {
      setCreating(start);
      return !!title;
    }
    try {
      // Строка из одного названия создаётся без формы. Но если такая уже есть, форма открывается: там видно, на что она похожа.
      if (doubleFields(base.fields, base.doubles).some((x) => x.id === f.id) && (await api.post<{ rows: Similar[] }>(`/data/bases/${base.id}/similar`, { data: start })).rows.length) {
        setCreating(start);
        return true;
      }
      await api.post(`/bases/${base.id}/rows`, { data: start });
      await refresh(`/bases/${base.id}`);
      return true;
    } catch (e) {
      say(Object.values((e as ApiFail).fields ?? {})[0] ?? (e as Error).message);
      return false;
    }
  };
  const selectAll = async () => {
    const { ids } = await api.post<{ ids: string[] }>(`/bases/${base.id}/ids`, look);
    setSelected(new Set(ids));
    if (ids.length === 5000) say(tr('Выбраны первые 5 000 строк: больше за один раз изменить нельзя'));
  };
  const exportAs = async (format: 'xlsx' | 'csv') => {
    say(tr('Готовим файл…'));
    try {
      await downloadFile(`/bases/${base.id}/export`, { ...look, format, tz: timeZone, columns: columns.filter((c) => !c.hidden && !c.field.id.startsWith('@')).map((c) => c.field.id) });
      say(tr('Файл готов'));
    } catch (e) {
      say((e as Error).message);
    }
  };

  const open = (row: string) => to({ row });
  const sees = base.grant.view !== 'none';
  const clear = () => { setSelected(new Set()); setPicking(false); };
  /** Есть ли что делать с выбранными строками. */
  const mayPick = base.grant.edit !== 'none' || base.grant.remove !== 'none' || startable(directory.processes, base.id).length > 0;
  const lists = base.fields.filter((f) => f.type === 'list');
  const dates = base.fields.filter(isDate);
  const numeric = columns.filter((c) => !c.hidden && !c.closed && inTotals(c.field)).map((c) => c.field).slice(0, 6);
  const conditions = filter.items.length;

  return (
    <div className="base-page">
      <header className="base-head">
        <h1><Icon name={base.icon} size={22} /> {base.name}</h1>
        <div className="page-actions">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button type="button" className="icon-btn" aria-label={tr('Ещё действия')}><MoreHorizontal size={18} /></button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu" align="end" sideOffset={4}>
                {base.grant.import && <DropdownMenu.Item className="menu-item" onSelect={() => setDialog('import')}><Upload size={16} /> {tr('Загрузить из Excel или CSV')}</DropdownMenu.Item>}
                {base.grant.export && sees && <DropdownMenu.Item className="menu-item" onSelect={() => void exportAs('xlsx')}><Download size={16} /> {tr('Выгрузить в Excel')}</DropdownMenu.Item>}
                {base.grant.export && sees && <DropdownMenu.Item className="menu-item" onSelect={() => void exportAs('csv')}><Download size={16} /> {tr('Выгрузить в CSV')}</DropdownMenu.Item>}
                {sees && <DropdownMenu.Item className="menu-item" onSelect={() => go(`/bases/${base.id}/doubles`)}><CopyCheck size={16} /> {tr('Найти похожие строки')}</DropdownMenu.Item>}
                {base.grant.remove !== 'none' && sees && <DropdownMenu.Item className="menu-item" onSelect={() => setDialog('trash')}><Trash2 size={16} /> {tr('Корзина')}</DropdownMenu.Item>}
                {base.manages && <DropdownMenu.Item className="menu-item" onSelect={() => go(`/bases/${base.id}/settings`)}><Settings2 size={16} /> {tr('Настроить базу')}</DropdownMenu.Item>}
                {!base.manages && !base.grant.import && !sees && <p className="hint pad">{tr('Других действий у вашей роли нет')}</p>}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          {base.grant.create && <button type="button" className="btn primary" onClick={() => setCreating({})}><Plus size={16} /> {tr('Добавить строку')}</button>}
        </div>
      </header>

      {!sees ? (
        <Empty title={tr('Вы можете добавлять строки')} text={tr('Просмотр этой базы вашей роли не открыт.')} />
      ) : (
        <>
          <nav className="view-tabs" aria-label={tr('Виды')}>
            {[main, ...views].map((v) => {
              const I = TYPE_ICON[v.type];
              return (
                <button key={v.id} type="button" className="view-tab" aria-current={v.id === view.id || undefined} onClick={() => to({ view: v.id === 'all' ? null : v.id })}>
                  <I size={15} /> {v.name}
                  {v.id !== 'all' && !v.shared && <small>{tr('личный')}</small>}
                </button>
              );
            })}
            <IconButton label={tr('Новый вид')} onClick={() => setDialog('view')}><Plus size={16} /></IconButton>
          </nav>

          <div className="toolbar">
            <label className="search">
              <Search size={15} aria-hidden="true" />
              <input type="search" placeholder={tr('Найти')} aria-label={tr('Найти в базе')} value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            <Pop icon={<FilterIcon size={15} />} label={conditions ? tr('Фильтр: {conditions}', { conditions }) : tr('Фильтр')} on={conditions > 0}>
              <FilterEditor filter={filter} fields={filterFields} dyn={DYN} open={revealsAll(base.grant)} onChange={(f: Filter) => onConfig({ filter: f })} empty={tr('Показаны все строки')} />
            </Pop>
            {view.type !== 'calendar' && (
              <Pop icon={<ArrowUpDown size={15} />} label={config.sort.length ? tr('Порядок: {n}', { n: config.sort.length }) : tr('Порядок')} on={config.sort.length > 0}>
                <SortEditor sort={config.sort} fields={filterFields.filter((f) => canSort(base, f))} onChange={(sort) => onConfig({ sort })} />
              </Pop>
            )}
            {view.type === 'table' && !narrow && (
              <Pop icon={<Rows3 size={15} />} label={tr('Группы')} on={!!config.group}>
                <div className="filter">
                  <Picker label={tr('Группировать по')} placeholder={tr('Не группировать')} value={config.group ? [config.group] : []} options={filterFields.filter(canGroup).map((f) => ({ value: f.id, label: f.name }))} onChange={([v]) => onConfig({ group: v ?? null })} />
                  <p className="hint">{tr('Подходят списки, сотрудники, команды, валюта и поля «Да или нет».')}</p>
                </div>
              </Pop>
            )}
            {view.type === 'board' && lists.length > 1 && <div className="tool-pick"><Select label={tr('Колонки доски')} value={config.boardField ?? lists[0].id} options={lists.map((f) => ({ value: f.id, label: f.name }))} onChange={(boardField) => onConfig({ boardField })} /></div>}
            {view.type === 'calendar' && dates.length > 1 && <div className="tool-pick"><Select label={tr('Дата в календаре')} value={config.dateField ?? dates[0].id} options={dates.map((f) => ({ value: f.id, label: f.name }))} onChange={(dateField) => onConfig({ dateField })} /></div>}
            {view.type === 'calendar' && dates.length > 0 && <button type="button" className="btn small tool" title={tr('Показывать в календаре телефона')} aria-label={tr('Показывать в календаре телефона')} onClick={() => setDialog('phone')}><Smartphone size={15} /><span>{tr('В телефон')}</span></button>}
            {view.type !== 'calendar' && (
              <Pop icon={<Columns3 size={15} />} label={view.type === 'table' ? tr('Колонки') : tr('Поля карточки')}>
                <div className="column-list">
                  {columns.slice(1).map((c) => (
                    <Toggle key={c.field.id} on={!c.hidden} onChange={(on) => onConfig({ columns: columns.map((x) => ({ id: x.field.id, width: x.width, hidden: x === c ? !on : x.hidden })) })}>{c.field.name}</Toggle>
                  ))}
                </div>
              </Pop>
            )}
            {narrow && view.type === 'table' && !picking && mayPick && <button type="button" className="btn small tool-pick-rows" onClick={() => setPicking(true)}><ListChecks size={16} /> {tr('Выбрать')}</button>}
            <span className="grow" />
            {dirty && mayChange && <button type="button" className="btn small" disabled={store.isPending} onClick={() => store.mutate()}>{tr('Сохранить вид')}</button>}
            {dirty && <button type="button" className="link" onClick={() => forget(view.id)}>{tr('Сбросить')}</button>}
            {mayChange && (
              <>
                <IconButton label={tr('Название и тип вида')} onClick={() => setDialog('edit-view')}><Pencil size={15} /></IconButton>
                <IconButton label={tr('Удалить вид')} onClick={() => drop.mutate()}><Trash2 size={15} /></IconButton>
              </>
            )}
          </div>

          {selected.size > 0 && <BulkBar base={base} selected={selected} onClear={clear} />}
          {narrow && picking && !selected.size && (
            <div className="bulk" role="region" aria-label={tr('Действия над выбранными')}>
              <b>{tr('Отметьте строки')}</b>
              <button type="button" className="btn small" onClick={() => void selectAll()}>{tr('Выбрать все строки')}</button>
              <button type="button" className="link" onClick={clear}>{tr('Отмена')}</button>
            </div>
          )}

          {view.type === 'board' && lists.length ? (
            <Board base={base} look={look} columns={columns} field={lists.find((f) => f.id === config.boardField) ?? lists[0]} onOpen={open} onCreate={setCreating} />
          ) : view.type === 'calendar' && dates.length ? (
            <Calendar key={`${view.id}-${config.dateField}-${config.calendar}`} base={base} look={look} field={dates.find((f) => f.id === config.dateField) ?? dates[0]} start={config.calendar} keep={view.id} onOpen={open} onCreate={(start, names) => { setLabels(names); setCreating(start); }} />
          ) : narrow ? (
            <RowList base={base} look={look} columns={columns} onOpen={open} picked={picking ? selected : null} onPick={setSelected} />
          ) : (
            <Table base={base} look={look} config={config} columns={columns} onConfig={onConfig} onOpen={open} selected={selected} onSelect={setSelected} onSelectAll={() => void selectAll()} onAdd={add} />
          )}
          {view.type === 'table' && numeric.length > 0 && <Totals base={base} look={look} fields={numeric} />}
        </>
      )}

      {rowId && <RowCard key={rowId} id={rowId} base={base} onClose={() => to({ row: null })} />}
      {creating && <CreateRowDialog base={base} start={creating} labels={labels} onClose={() => setCreating(null)} />}
      {dialog === 'view' && <ViewDialog base={base} view={null} config={saved(config)} onClose={() => setDialog(null)} onSaved={(v) => { setDialog(null); forget(view.id); to({ view: v.id }); }} />}
      {dialog === 'edit-view' && <ViewDialog base={base} view={view} config={view.config} onClose={() => setDialog(null)} onSaved={() => setDialog(null)} />}
      {dialog === 'import' && <ImportDialog base={base} onClose={() => setDialog(null)} />}
      {dialog === 'phone' && <PhoneCalendar view={view.id} onClose={() => setDialog(null)} />}
      {dialog === 'trash' && <TrashDialog baseId={base.id} onClose={() => setDialog(null)} />}
      {base.fields.length === 0 && sees && <p className="hint pad">{tr('Полей, открытых вашей роли, в этой базе нет.')} <Link href="/bases">{tr('К списку баз')}</Link></p>}
    </div>
  );
}
