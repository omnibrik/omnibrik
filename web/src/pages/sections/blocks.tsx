// Блоки страницы раздела: как показать, как настроить и с чего начать. Новый блок добавляется здесь и в server/src/modules/views/blocks.ts.
import {
  Calculator, CalendarDays, ChartColumn, ChartLine, Clock, FilePlus2, Hash, Inbox, Kanban, ListChecks, ListOrdered, Megaphone, Play, Puzzle, Rows3, SquareStack, Table2, Target, Text, Workflow, type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ComponentType, type FormEvent } from 'react';
import { Link } from 'wouter';
import { asksFrom, calendarModes, calendarName, startForm } from '@crm/shared/agenda';
import type { CalculatorItem } from '@crm/shared/calculator';
import { cleanFilter, isComputed, kindOf, type RowData } from '@crm/shared/fields';
import { locale, mark, tr } from '@crm/shared/i18n';
import type { ReportConfig, ReportItem } from '@crm/shared/report';
import { by, commonSamples, count, period, report } from '@crm/shared/report-samples';
import type { BaseBlock, Block, BlockKind, BlockWidth, CalculatorBlock, DutyBlock, FormBlock, InboxBlock, ModuleBlock, NewsBlock, ReportBlock, RequestsBlock, StartBlock, TasksBlock, TextBlock } from '@crm/shared/section';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory, useMe, type DirectoryView } from '../../app/session';
import { FilterEditor } from '../../ui/FilterEditor';
import { FieldsForm, type Labels } from '../../ui/fields';
import { PickFrom, toSend, useInitial } from '../../ui/picks';
import { Chips, Field, Loading, NumberField, Picker, Pill, Segmented, Select, Toggle } from '../../ui/kit';
import { DutyList } from '../shifts/Duty';
import { say } from '../../ui/toast';
import { CreateRowDialog } from '../bases/BasePage';
import { useNarrow } from '../../ui/media';
import '../bases/bases.css';
import { Board } from '../bases/Board';
import { Calendar, planHint } from '../bases/Calendar';
import { columnsOf, EXTRA_FIELDS, titleField, useBase, type Row, type ViewConfig } from '../bases/data';
import { RowCard } from '../bases/RowCard';
import { RowList } from '../bases/RowList';
import { Table } from '../bases/Table';
import { CalculatorBlock as CalculatorView } from '../calculators/View';
import '../calculators/calculators.css';
import { NewsList } from '../company/HomeNews';
import { Preview } from '../reports/Builder';
import { blockPlace, readySamples, savedPlace, useReport, type Range } from '../reports/data';
import { Drill } from '../reports/Drill';
import { Editor, fit, useSource } from '../reports/Editor';
import { ReportBody, type Pick } from '../reports/Result';
import '../reports/reports.css';
import { ModuleButtons, ModulePage, useSpots } from '../settings/plugins/Spots';
import { Markdown } from '../talk/Markdown';
import { STATUS, useNow, when } from '../tasks/parts';
import { TaskCards, type Card } from '../tasks/Cards';
import { StartDialog } from '../tasks/StartDialog';
import '../tasks/tasks.css';

interface ViewProps<B> {
  block: B;
  section: string;
  /** Страницу сейчас собирают: блок ещё не сохранён. */
  draft?: boolean;
}
interface EditProps<B> {
  block: B;
  onChange: (b: B) => void;
}
export interface BlockType<B extends Block = any> {
  kind: BlockKind;
  name: string;
  icon: LucideIcon;
  /** Название, если человек не написал своё. */
  title: (b: B, d: DirectoryView) => string;
  /** Куда ведёт заголовок. */
  link?: (b: B) => string | null;
  /** Чего не хватает, чтобы блок заработал. */
  missing?: (b: B) => string | null;
  View: ComponentType<ViewProps<B>>;
  Settings?: ComponentType<EditProps<B>>;
}
const types = new Map<string, BlockType>();
export const registerBlock = <B extends Block>(t: BlockType<B>): void => void types.set(t.kind, t as BlockType);
export const blockType = (kind: string): BlockType | undefined => types.get(kind);

/** Число и дата обновления: блоки на стене обновляются сами. */
const EVERY = 180_000;

// ——— База ———

const DYN = () => [{ ref: 'me', label: tr('Тот, кто смотрит') }, { ref: 'my.team', label: tr('Его команда') }, { ref: 'today', label: tr('Сегодня') }];
function BaseView({ block: b, section, draft }: ViewProps<BaseBlock>) {
  const base = useBase(b.baseId!);
  const found = useDirectory().process(b.processId);
  const process = found?.grant.start ? found : undefined;
  const phone = useNarrow();
  const [config, setConfig] = useState<ViewConfig>({ sort: [], columns: [] });
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState<RowData | null>(null);
  const [labels, setLabels] = useState<Labels>({});
  const filterText = JSON.stringify(b.filter);
  const info = base.data;
  const look = useMemo(() => { const f = info && cleanFilter(JSON.parse(filterText), [...info.fields, ...EXTRA_FIELDS]); return { filter: f?.items.length ? f : null, sort: config.sort, search: '' }; }, [filterText, info, config.sort]);
  const columns = useMemo(() => {
    if (!info) return [];
    const wanted = b.columns.length ? b.columns : info.fields.slice(0, b.width === 'full' ? 7 : 4).map((f) => f.id);
    return columnsOf(info, config.columns.length ? config.columns : [...wanted.map((id) => ({ id })), ...[...info.fields, ...EXTRA_FIELDS].filter((f) => !wanted.includes(f.id)).map((f) => ({ id: f.id, hidden: true }))]);
  }, [info, b.columns, b.width, config.columns]);
  if (base.error) return <p className="hint">{base.error.message}</p>;
  if (!info) return <Loading />;
  const lists = info.fields.filter((f) => f.type === 'list');
  const dates = info.fields.filter((f) => f.type === 'date' || f.type === 'datetime');
  const lane = lists.find((f) => f.id === b.field) ?? lists[0];
  const date = dates.find((f) => f.id === b.field) ?? dates[0];
  const add = async (title: string) => { const f = titleField(info); setCreating(f && title ? { [f.id]: title } : {}); return true; };
  return (
    <div className="sb-base" data-view={b.view}>
      {b.view === 'board' && lane ? <Board base={info} look={look} columns={columns} field={lane} onOpen={setOpen} onCreate={setCreating} />
        : b.view === 'calendar' && date ? (
          <Calendar key={`${date.id}-${b.calendar}`} base={info} look={look} field={date} start={b.calendar} keep={draft ? undefined : `${section}-${b.id}`} at={`day.${b.id}`} adds={!!process} columns={b.columns} small={b.width === 'third'} onOpen={setOpen} onCreate={(start, names) => { setLabels(names); setCreating(start); }} />
        )
          : phone || b.width !== 'full' ? <RowList base={info} look={look} columns={columns} onOpen={setOpen} kept />
            : <Table base={info} look={look} config={config} columns={columns} onConfig={(p) => setConfig((c) => ({ ...c, ...p }))} onOpen={setOpen} selected={NOTHING} onSelect={() => {}} onSelectAll={() => {}} onAdd={add} kept />}
      {open && <RowCard key={open} id={open} base={info} onClose={() => setOpen(null)} />}
      {creating && (process && b.view === 'calendar' && date ? <StartDialog processId={process.id} first={{ data: startForm(process.form, info.id, date, creating), labels }} stay open onOpenChange={() => setCreating(null)} />
        : <CreateRowDialog base={info} start={creating} labels={labels} onClose={() => setCreating(null)} />)}
    </div>
  );
}
const NOTHING = new Set<string>();
function BasePick({ value, onChange, create }: { value: string | null; onChange: (id: string | null) => void; create?: boolean }) {
  const d = useDirectory();
  const list = d.bases.filter((b) => (create ? b.grant.create : b.grant.view !== 'none'));
  return <Picker label={tr('База')} placeholder={tr('Выберите базу')} value={value ? [value] : []} options={list.map((b) => ({ value: b.id, label: b.name }))} onChange={([id]) => onChange(id ?? null)} />;
}
function BaseSettings({ block: b, onChange }: EditProps<BaseBlock>) {
  const d = useDirectory();
  const fields = d.base(b.baseId)?.fields ?? [];
  const of = (view: BaseBlock['view']) => fields.filter((f) => (view === 'board' ? f.type === 'list' : f.type === 'date' || f.type === 'datetime'));
  const setView = (view: BaseBlock['view']) => onChange({ ...b, view, field: view === 'table' ? null : (of(view).find((f) => f.id === b.field)?.id ?? of(view)[0]?.id ?? null) });
  return (
    <>
      <Field q={tr('Какая база')}><BasePick value={b.baseId} onChange={(baseId) => onChange({ ...b, baseId, field: d.base(baseId)?.fields.find((f) => (b.view === 'board' ? f.type === 'list' : f.type === 'date' || f.type === 'datetime'))?.id ?? null, columns: [], filter: { match: 'all', items: [] }, calendar: undefined, processId: undefined })} /></Field>
      {b.baseId && (
        <>
          <Field q={tr('Как показать')}>
            <Segmented label={tr('Вид⟨показа⟩')} value={b.view} onChange={setView} options={[{ value: 'table', label: tr('Таблица') }, { value: 'board', label: tr('Доска') }, { value: 'calendar', label: tr('Календарь') }]} />
            {b.view !== 'table' && (of(b.view).length ? <Select label={b.view === 'board' ? tr('Колонки доски') : tr('Дата')} value={b.field} options={of(b.view).map((f) => ({ value: f.id, label: f.name }))} onChange={(field) => onChange({ ...b, field, calendar: undefined })} /> : <p className="form-error">{b.view === 'board' ? tr('Для доски нужно поле «Список»') : tr('Для календаря нужно поле с датой')}</p>)}
          </Field>
          {b.view === 'calendar' && b.field && <CalendarSettings block={b} onChange={onChange} />}
          {b.view !== 'calendar' && <Field q={tr('Какие поля показать')} hint={tr('Если ничего не выбрать, показываются первые поля базы')}><Chips options={fields.map((f) => ({ value: f.id, label: f.name }))} value={b.columns} onChange={(columns) => onChange({ ...b, columns })} /></Field>}
          <Field q={tr('Какие строки показать')}><FilterEditor filter={b.filter} fields={[...fields, ...EXTRA_FIELDS]} dyn={DYN()} empty={tr('Все строки, которые открыты смотрящему')} onChange={(filter) => onChange({ ...b, filter })} /></Field>
        </>
      )}
    </>
  );
}
/** Каким открыть календарь и что открывает свободное место. */
function CalendarSettings({ block: b, onChange }: EditProps<BaseBlock>) {
  const d = useDirectory();
  const fields = d.base(b.baseId)?.fields ?? [];
  const date = fields.find((f) => f.id === b.field);
  const modes = date ? calendarModes(kindOf(date), fields.some((f) => f.id === date.stay?.until)) : [];
  // Тип поля сменили уже после настройки: прежний вид ему не подходит, и сервер его не сохранил бы.
  const stale = !!b.calendar && !!date && !modes.includes(b.calendar);
  useEffect(() => { if (stale) onChange({ ...b, calendar: null }); });
  if (!date) return null;
  const list = d.processes.filter((p) => p.published && !p.isBlock && p.startKind === 'button');
  const fits = (p: (typeof list)[number]) => !!asksFrom(p.form, b.baseId!, date.id);
  const picked = list.find((p) => p.id === b.processId);
  return (
    <>
      {modes.length > 1 && (
        <Field q={tr('Каким открывать')} hint={modes.includes('plan') ? planHint() : tr('Каждый может переключить вид сам, и браузер это запомнит')}>
          <Segmented label={tr('Каким открывать')} value={b.calendar && !stale ? b.calendar : 'month'} onChange={(calendar) => onChange({ ...b, calendar })} options={modes.map((m) => ({ value: m, label: calendarName(m) }))} />
        </Field>
      )}
      <Field q={tr('Что открывает свободное место')} hint={tr('Можно начать процесс: время или дни и к кому запись в его форме уже заполнены. Кому процесс закрыт, получит форму новой строки')}>
        <Picker label={tr('Процесс')} placeholder={tr('Форма новой строки')} value={b.processId ? [b.processId] : []} onChange={([id]) => onChange({ ...b, processId: id ?? null })}
          options={list.toSorted((x, y) => Number(fits(y)) - Number(fits(x))).map((p) => ({ value: p.id, label: p.name, ...(fits(p) ? {} : { hint: tr('Без этого поля') }) }))} />
        {picked && !fits(picked) && <small className="hint">{tr('В форме «{process}» нет поля, которое берёт свободное время или дни из поля «{field}»: заполнять их придётся вручную', { process: picked.name, field: date.name })}</small>}
      </Field>
    </>
  );
}
registerBlock<BaseBlock>({
  kind: 'base', name: mark('Строки базы'), icon: Table2, title: (b, d) => d.base(b.baseId)?.name ?? tr('Строки базы'), link: (b) => b.baseId && `/bases/${b.baseId}`, missing: (b) => (b.baseId ? null : tr('Выберите базу')), View: BaseView, Settings: BaseSettings,
});

// ——— Отчёт ———

function ReportView({ block: b, section, draft }: ViewProps<ReportBlock>) {
  const [pick, setPick] = useState<Pick | null>(null);
  const place = useMemo(() => (draft && b.reportId ? savedPlace(b.reportId) : blockPlace(section, b.id)), [draft, b.reportId, section, b.id]);
  const info = useSource(draft && !b.reportId ? b.config : null);
  const own = !!draft && !b.reportId;
  const q = useReport(own ? null : place, undefined, EVERY);
  if (own) return b.config && <Preview config={b.config} info={info.data} small />;
  return (
    <>
      <ReportBody q={q} onPick={setPick} small />
      {pick && <Drill place={place} pick={pick} period={undefined as Range | undefined} onClose={() => setPick(null)} />}
    </>
  );
}
function ReportSettings({ block: b, onChange }: EditProps<ReportBlock>) {
  const { data } = useGet<ReportItem[]>('/reports');
  const info = useSource(b.reportId ? null : b.config);
  const [seen, setSeen] = useState(info.data);
  const list = (data ?? []).filter((r) => !r.archived);
  if (info.data && info.data !== seen) {
    setSeen(info.data);
    if (seen && b.config && (seen.source !== info.data.source || seen.of !== info.data.of)) queueMicrotask(() => onChange({ ...b, config: fit(b.config!, info.data!) }));
  }
  return (
    <>
      <Field q={tr('Что показать')}>
        <Segmented label={tr('Откуда отчёт')} value={b.reportId ? 'saved' : 'own'} onChange={(v) => onChange(v === 'own' ? { ...b, reportId: null, config: b.config ?? report('requests', null, {}) } : { ...b, reportId: list[0]?.id ?? null })} options={[{ value: 'own', label: tr('Настроить здесь') }, ...(list.length ? [{ value: 'saved' as const, label: tr('Готовый отчёт') }] : [])]} />
        {b.reportId && (
          <>
            <Picker required label={tr('Отчёт')} value={[b.reportId]} options={list.map((r) => ({ value: r.id, label: r.name, hint: r.source }))} onChange={([id]) => id && onChange({ ...b, reportId: id })} />
            <small className="hint">{tr('Блок увидят только роли, которым открыт сам отчёт.')} <Link className="link" href={`/reports/${b.reportId}`}>{tr('Открыть отчёт')}</Link></small>
          </>
        )}
      </Field>
      {!b.reportId && b.config && <Editor config={b.config} info={info.error ? undefined : info.data} onChange={(config) => onChange({ ...b, config })} />}
    </>
  );
}
registerBlock<ReportBlock>({
  kind: 'report', name: mark('Числа и графики'), icon: ChartColumn, title: (b) => (b.config ? (b.config.view === 'number' ? b.config.measures[0]?.name : '') : '') || tr('Отчёт'), link: (b) => (b.reportId ? `/reports/${b.reportId}` : null),
  missing: (b) => (b.reportId || b.config || b.view ? null : tr('Настройте отчёт')), View: ReportView, Settings: ReportSettings,
});

// ——— Калькулятор ———

registerBlock<CalculatorBlock>({
  kind: 'calculator', name: mark('Калькулятор'), icon: Calculator, title: () => tr('Калькулятор'), missing: (b) => (b.calculatorId ? null : tr('Выберите калькулятор')),
  View: ({ block }) => <CalculatorView id={block.calculatorId!} />,
  Settings({ block, onChange }) {
    const { data } = useGet<CalculatorItem[]>('/calculators');
    return <Field q={tr('Какой калькулятор')}><Picker label={tr('Калькулятор')} value={block.calculatorId ? [block.calculatorId] : []} options={(data ?? []).map((c) => ({ value: c.id, label: c.name }))} onChange={([id]) => onChange({ ...block, calculatorId: id ?? null })} /></Field>;
  },
});

// ——— Задачи, запуск, заявки ———

registerBlock<TasksBlock>({
  kind: 'tasks', name: mark('Мои задачи'), icon: ListChecks, title: () => tr('Мои задачи'), link: () => '/tasks',
  View() {
    const me = useMe();
    const now = useNow();
    const { data, error } = useGet<Card[]>('/tasks');
    if (error) return <p className="hint">{error.message}</p>;
    if (!data) return <Loading />;
    const mine = data.filter((c) => c.kind === 'approval' || c.assigneeId === me.id);
    if (!mine.length) return <p className="hint sb-none">{tr('Задач сейчас нет')}</p>;
    return <><TaskCards list={mine.slice(0, 8)} now={now} />{mine.length > 8 && <Link className="link" href="/tasks">{tr('Все задачи: {n}', { n: mine.length })}</Link>}</>;
  },
});

registerBlock<StartBlock>({
  kind: 'start', name: mark('Кнопка запуска процесса'), icon: Play, title: () => tr('Начать'), missing: (b) => (b.processIds.length ? null : tr('Выберите процессы')),
  View({ block }) {
    const d = useDirectory();
    const [open, setOpen] = useState<string | null>(null);
    return (
      <div className="sb-starts">
        {block.processIds.map((id) => { const p = d.process(id); return p && <button key={id} type="button" className="btn" onClick={() => setOpen(id)}><Play size={14} /> {p.name}</button>; })}
        {open && <StartDialog processId={open} open onOpenChange={() => setOpen(null)} />}
      </div>
    );
  },
  Settings({ block, onChange }) {
    const list = useDirectory().processes.filter((p) => p.published && !p.isBlock && p.startKind === 'button');
    return <Field q={tr('Какие процессы запускать')} hint={tr('Кнопку видит только тот, кому разрешён запуск. Процессы, которые начинаются сами, здесь не показаны')}><Picker multiple label={tr('Процессы')} value={block.processIds} options={list.map((p) => ({ value: p.id, label: p.name }))} onChange={(processIds) => onChange({ ...block, processIds: processIds.slice(0, 12) })} /></Field>;
  },
});

interface RequestCard { id: string; no: number; title: string; status: keyof typeof STATUS; now: string; processName: string; createdAt: string; result: string | null }
export function RequestCards({ list }: { list: RequestCard[] }) {
  return <ul className="sb-list">{list.map((r) => <li key={r.id}><Link href={`/requests/${r.id}`}><span><b>{tr('№ {no}.', { no: r.no })} {r.title || r.processName}</b><small>{r.now || r.result || r.processName} · {when(r.createdAt)}</small></span><Pill color={STATUS[r.status].color}>{STATUS[r.status].name}</Pill></Link></li>)}</ul>;
}
registerBlock<RequestsBlock>({
  kind: 'requests', name: mark('Список заявок'), icon: Workflow, title: (b, d) => (b.processId ? (d.process(b.processId)?.name ?? tr('Заявки')) : tr('Заявки')), link: (b) => `/requests${b.processId ? `?process=${b.processId}` : ''}`,
  View({ block: b }) {
    const { data, error } = useGet<{ total: number; items: RequestCard[] }>(`/requests?limit=8${b.processId ? `&processId=${b.processId}` : ''}${b.show === 'open' ? '&status=open' : ''}${b.mine ? '&mine=1' : ''}`);
    if (error) return <p className="hint">{error.message}</p>;
    if (!data) return <Loading />;
    return data.items.length ? <><RequestCards list={data.items} />{data.total > data.items.length && <Link className="link" href={`/requests${b.processId ? `?process=${b.processId}` : ''}`}>{tr('Все заявки: {n}', { n: data.total })}</Link>}</> : <p className="hint sb-none">{b.show === 'open' ? tr('Заявок в работе нет') : tr('Заявок пока нет')}</p>;
  },
  Settings({ block: b, onChange }) {
    const list = useDirectory().processes.filter((p) => p.published && !p.isBlock);
    return (
      <Field q={tr('Какие заявки')}>
        <Picker label={tr('Процесс')} placeholder={tr('Все процессы')} value={b.processId ? [b.processId] : []} options={list.map((p) => ({ value: p.id, label: p.name }))} onChange={([id]) => onChange({ ...b, processId: id ?? null })} />
        <Segmented label={tr('Состояние')} value={b.show} onChange={(show) => onChange({ ...b, show })} options={[{ value: 'open', label: tr('В работе') }, { value: 'all', label: tr('Все') }]} />
        <Toggle on={b.mine} onChange={(mine) => onChange({ ...b, mine })}>{tr('Только те, где человек участвует')}</Toggle>
      </Field>
    );
  },
});

// ——— Форма ———

registerBlock<FormBlock>({
  kind: 'form', name: mark('Форма новой строки'), icon: FilePlus2, title: (b, d) => d.base(b.baseId)?.name ?? tr('Новая строка'), missing: (b) => (b.baseId ? null : tr('Выберите базу')),
  View({ block: b }) {
    const base = useBase(b.baseId!);
    const first = useInitial(base.data?.fields.filter((f) => base.data!.writable.includes(f.id)) ?? []);
    const [typed, setValues] = useState<RowData>({});
    const values = { ...first, ...typed };
    const send = useSend(() => api.post<{ row: Row; labels: Labels }>(`/bases/${b.baseId}/rows`, { data: toSend(values, first) }), { refresh: [`/bases/${b.baseId}`, '/data'], onDone: ({ row }) => { setValues({}); say(tr('Строка № {no} добавлена', { no: String(row.no) })); } });
    if (base.error) return <p className="hint">{base.error.message}</p>;
    if (!base.data) return <Loading />;
    const { writable, fields: all } = base.data;
    const fields = (b.fields.length ? b.fields.flatMap((id) => all.find((f) => f.id === id) ?? []) : all).filter((f) => writable.includes(f.id));
    if (!fields.length) return <p className="hint">{tr('В этой базе нет полей, которые вы можете заполнить')}</p>;
    return (
      <form className="sb-form" noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); if (!send.isPending) send.mutate(); }}>
        <ModuleButtons of={b.baseId!} subject={{ kind: 'form', id: null, baseId: b.baseId }} values={values} onSet={(set) => setValues((old) => ({ ...old, ...set }))} />
        <PickFrom value={{ url: `/bases/${b.baseId}/pick` }}><FieldsForm fields={fields} values={values} errors={send.error?.fields} onChange={setValues} /></PickFrom>
        <button type="submit" className="btn" disabled={send.isPending || !Object.values(values).some((v) => v !== null && v !== '')}>{send.isPending ? tr('Добавляем…') : tr('Добавить')}</button>
      </form>
    );
  },
  Settings({ block: b, onChange }) {
    const fields = (useDirectory().base(b.baseId)?.fields ?? []).filter((f) => !isComputed(f));
    return (
      <>
        <Field q={tr('В какую базу добавлять')}><BasePick create value={b.baseId} onChange={(baseId) => onChange({ ...b, baseId, fields: [] })} /></Field>
        {b.baseId && <Field q={tr('Какие поля спросить')} hint={tr('Если ничего не выбрать, форма спросит все поля, которые человек может заполнить')}><Chips options={fields.map((f) => ({ value: f.id, label: f.required ? `${f.name} *` : f.name }))} value={b.fields} onChange={(next) => onChange({ ...b, fields: next })} /></Field>}
      </>
    );
  },
});

// ——— Диалоги и текст ———

registerBlock<InboxBlock>({
  kind: 'inbox', name: mark('Диалоги с клиентами'), icon: Inbox, title: () => tr('Ждут ответа'), link: () => '/inbox',
  View() {
    const { data, error } = useGet<{ items: { id: string; name: string; no: number; lastText: string; waitingSince: string | null }[]; waiting: number }>('/inbox?tab=waiting');
    if (error) return <p className="hint">{error.message}</p>;
    if (!data) return <Loading />;
    return data.items.length ? (
      <><ul className="sb-list">{data.items.slice(0, 7).map((x) => <li key={x.id}><Link href={`/inbox/${x.id}`}><span><b>{x.name || tr('№ {no}', { no: x.no })}</b><small>{x.lastText}</small></span>{x.waitingSince && <time className="tk-due">{new Date(x.waitingSince).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</time>}</Link></li>)}</ul>
        {data.waiting > 7 && <Link className="link" href="/inbox">{tr('Все: {n}', { n: data.waiting })}</Link>}</>
    ) : <p className="hint sb-none">{tr('Все клиенты получили ответ')}</p>;
  },
});
registerBlock<ModuleBlock>({
  kind: 'module', name: mark('Страница модуля'), icon: Puzzle, title: (b) => b.view?.name ?? '', missing: (b) => (b.panel ? null : tr('Выберите страницу модуля')),
  View({ block: b, section }) {
    // В готовом разделе вид приходит с самим блоком, а пока его собирают, из списка страниц.
    const spot = useSpots()?.panels.find((p) => p.module === b.module && p.id === b.panel && p.place === 'section');
    const view = b.view ?? spot;
    return view ? <ModulePage module={b.module} panel={b.panel} kind={view.kind} name={view.name} height={view.height} subject={{ kind: 'section', id: section }} /> : <p className="hint">{tr('Модуль выключен или этой страницы в нём больше нет')}</p>;
  },
  Settings({ block: b, onChange }) {
    const list = useSpots()?.panels.filter((p) => p.place === 'section') ?? [];
    return (
      <Field q={tr('Какая страница')} hint={list.length ? tr('Её видит каждый, кому открыт этот раздел') : tr('У стоящих модулей нет страниц для раздела')}>
        <Select label={tr('Страница модуля')} value={b.panel ? `${b.module}:${b.panel}` : null} options={list.map((p) => ({ value: `${p.module}:${p.id}`, label: `${p.name} · ${p.moduleName}` }))} onChange={(v) => onChange({ ...b, module: v.slice(0, v.indexOf(':')), panel: v.slice(v.indexOf(':') + 1), view: undefined })} />
      </Field>
    );
  },
});
registerBlock<NewsBlock>({
  kind: 'news', name: mark('Объявления'), icon: Megaphone, title: () => tr('Объявления'), link: () => '/company', View: ({ block }) => <NewsList limit={block.limit} />,
  Settings: ({ block, onChange }) => <Field q={tr('Сколько показать')} hint={tr('Каждый видит объявления, адресованные ему')}><NumberField label={tr('Сколько показать')} max={10} value={block.limit} onChange={(limit) => onChange({ ...block, limit })} /></Field>,
});
registerBlock<DutyBlock>({
  kind: 'duty', name: mark('Кто на смене'), icon: Clock, title: () => tr('Сейчас на смене'), link: () => '/shifts', View: ({ block }) => <DutyList scope={block.scope} />,
  Settings: ({ block, onChange }) => <Field q={tr('Кого показать')} hint={tr('Кому видно, кто на смене, решают правила графика')}><Segmented label={tr('Кого показать')} value={block.scope} onChange={(scope) => onChange({ ...block, scope })} options={[{ value: 'all', label: tr('Всех') }, { value: 'team', label: tr('Команду того, кто смотрит') }]} /></Field>,
});
registerBlock<TextBlock>({
  kind: 'text', name: mark('Текст'), icon: Text, title: () => '', missing: (b) => (b.text.trim() ? null : tr('Напишите текст')), View: ({ block }) => <div className="sb-text"><Markdown text={block.text} /></div>,
  Settings: ({ block, onChange }) => <Field q={tr('Текст')} hint={tr('**жирный**, - список, # заголовок, [подпись](https://адрес)')}><textarea className="input" rows={8} aria-label={tr('Текст')} value={block.text} onChange={(e) => onChange({ ...block, text: e.target.value })} /></Field>,
});

// ——— С чего начать ———

export interface Preset {
  id: string;
  name: string;
  about: string;
  icon: LucideIcon;
  make: () => Block;
}
const newId = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const chart = (width: BlockWidth, title: string, config: ReportConfig): Block => ({ id: newId(), kind: 'report', width, title, reportId: null, config });
/** pages: есть ли у модулей страницы для раздела. */
export function presets(d: DirectoryView, pages = false): Preset[] {
  const sample = (id: string) => commonSamples(tr).find((s) => s.id === id)!;
  const requests = (more: Partial<ReportConfig>) => report('requests', null, more);
  const common = { width: 'half' as const, title: '' };
  const filter = { match: 'all' as const, items: [] };
  const funnel = readySamples(d).find((s) => s.id === 'funnel');
  return [
    { id: 'number', name: tr('Число'), about: tr('Один показатель крупно'), icon: Hash, make: () => chart('third', '', requests({ view: 'number', compare: 'prev', measures: [count('n', tr('Новые заявки'))] })) },
    { id: 'goal', name: tr('Число с целью'), about: tr('Сколько сделано и сколько осталось'), icon: Target, make: () => chart('third', '', requests({ view: 'number', period: period('month', 'finished'), measures: [count('n', tr('Закрыто за месяц'))], goal: { measure: 'n', per: 'month', plan: [{ key: '*', from: `${new Date().toISOString().slice(0, 7)}-01`, value: 100 }] } })) },
    { id: 'line', name: tr('График по дням'), about: tr('Как менялось со временем'), icon: ChartLine, make: () => chart('half', sample('compare').name, sample('compare').config) },
    { id: 'bars', name: tr('Столбцы'), about: tr('Сравнить группы между собой'), icon: ChartColumn, make: () => chart('half', tr('Заявки по процессам'), requests({ view: 'bars', groups: [by('process')], measures: [count('n', tr('Заявок'))] })) },
    { id: 'shares', name: tr('Доли'), about: tr('Из чего сложилось целое'), icon: SquareStack, make: () => chart('half', tr('Чем закончились заявки'), requests({ view: 'shares', groups: [by('status')], measures: [count('n', tr('Заявок'))] })) },
    { id: 'rating', name: tr('Сравнение людей и команд'), about: tr('Место, динамика и цель'), icon: ListOrdered, make: () => chart('half', sample('people').name, sample('people').config) },
    ...(funnel ? [{ id: 'funnel', name: tr('Воронка'), about: tr('Сколько дошло до каждого этапа'), icon: Rows3, make: () => chart('half', funnel.name, funnel.config) }] : []),
    { id: 'table', name: tr('Таблица базы'), about: tr('Строки с фильтром, можно править'), icon: Table2, make: () => ({ id: newId(), kind: 'base', width: 'full', title: '', baseId: null, view: 'table', field: null, columns: [], filter }) },
    { id: 'board', name: tr('Доска'), about: tr('Карточки по колонкам списка'), icon: Kanban, make: () => ({ id: newId(), kind: 'base', width: 'full', title: '', baseId: null, view: 'board', field: null, columns: [], filter }) },
    { id: 'calendar', name: tr('Календарь'), about: tr('Строки базы по датам'), icon: CalendarDays, make: () => ({ id: newId(), kind: 'base', width: 'full', title: '', baseId: null, view: 'calendar', field: null, columns: [], filter }) },
    { id: 'form', name: tr('Форма'), about: tr('Добавить строку в базу'), icon: FilePlus2, make: () => ({ ...common, id: newId(), kind: 'form', baseId: null, fields: [] }) },
    { id: 'start', name: tr('Кнопка запуска'), about: tr('Запустить процесс отсюда'), icon: Play, make: () => ({ id: newId(), kind: 'start', width: 'third', title: '', processIds: [] }) },
    { id: 'requests', name: tr('Список заявок'), about: tr('Заявки процесса и где они сейчас'), icon: Workflow, make: () => ({ ...common, id: newId(), kind: 'requests', processId: null, show: 'open', mine: false }) },
    { id: 'tasks', name: tr('Мои задачи'), about: tr('У каждого свои'), icon: ListChecks, make: () => ({ ...common, id: newId(), kind: 'tasks' }) },
    { id: 'inbox', name: tr('Диалоги с клиентами'), about: tr('Кто ждёт ответа'), icon: Inbox, make: () => ({ ...common, id: newId(), kind: 'inbox' }) },
    { id: 'duty', name: tr('Кто на смене'), about: tr('Кто работает прямо сейчас'), icon: Clock, make: () => ({ ...common, id: newId(), kind: 'duty', scope: 'all' }) },
    { id: 'news', name: tr('Объявления'), about: tr('Новости компании, каждому свои'), icon: Megaphone, make: () => ({ ...common, id: newId(), kind: 'news', limit: 3 }) },
    { id: 'calculator', name: tr('Калькулятор'), about: tr('Готовый расчёт на странице'), icon: Calculator, make: () => ({ ...common, id: newId(), kind: 'calculator', calculatorId: null }) },
    ...(pages ? [{ id: 'module', name: tr('Страница модуля'), about: tr('То, что показывает установленный модуль'), icon: Puzzle, make: (): Block => ({ id: newId(), kind: 'module', width: 'full', title: '', module: '', panel: '' }) }] : []),
    { id: 'text', name: tr('Текст'), about: tr('Пояснение, правила, ссылки'), icon: Text, make: () => ({ ...common, id: newId(), kind: 'text', text: '' }) },
  ];
}
