// Настройки отчёта. Ими пользуются страница отчёта и блок раздела.
import { ArrowDown, ArrowUp, ChartColumn, ChartLine, ChevronDown, Filter as FilterIcon, Grid3x3, Hash, ListOrdered, Plus, Rows3, SquareStack, Table2, Trash2, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isGroup, type FieldDef, type Filter } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { isCurrency, mainCurrency } from '@crm/shared/money';
import {
  FNS, everythingIn, groupable, isDateField, isPersonField, kindOf, needsField, STEPS, summable, VIEWS,
  type DateStep, type Fn, type Measure, type ReportConfig, type ReportGroup, type ReportView, type SourceField, type SourceInfo, type SourceItem,
} from '@crm/shared/report';
import { useGet } from '../../app/api';
import { useDirectory } from '../../app/session';
import { FilterEditor } from '../../ui/FilterEditor';
import { Chips, Field, IconButton, Loading, NumberField, Picker, Select, Toggle } from '../../ui/kit';
import { Goals } from './Goals';
import { PeriodPicker } from './Period';

const ICONS: Record<ReportView, LucideIcon> = { number: Hash, table: Table2, bars: ChartColumn, line: ChartLine, shares: SquareStack, rating: ListOrdered, pivot: Grid3x3, funnel: Rows3 };
const DYN = () => [{ ref: 'me', label: tr('Тот, кто смотрит') }, { ref: 'my.team', label: tr('Его команда') }, { ref: 'today', label: tr('Сегодня') }];
const newId = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

const mapFilter = (f: Filter, ok: (id: string) => boolean): Filter => ({ ...f, items: f.items.flatMap((x): Filter['items'] => (isGroup(x) ? [mapFilter(x, ok)].filter((g) => g.items.length) : !x.field || ok(x.field) ? [x] : [])) });
/** При смене источника остаётся всё, что к нему подходит. */
export function fit(c: ReportConfig, info: SourceInfo): ReportConfig {
  const has = (id: string | null) => !!id && info.fields.some((f) => f.id === id);
  const groups = c.groups.filter((g) => has(g.field));
  const measures = c.measures.filter((m) => !needsField(m.fn) || has(m.field)).map((m) => (m.filter ? { ...m, filter: mapFilter(m.filter, has) } : m));
  // У другого процесса свои шаги: если от прежних этапов почти ничего не осталось, воронка собирается заново.
  const known = info.stages.find((s) => s.field === c.funnel?.field)?.list;
  const stages = c.funnel?.stages.filter((id) => known?.some((x) => x.id === id)) ?? [];
  const funnel = stages.length > 1 ? { ...c.funnel!, stages } : null;
  return withView({ ...c, groups, measures: measures.length ? measures : [{ id: 'm1', name: tr('Количество'), fn: 'count', field: null }], filter: mapFilter(c.filter, has), period: { ...c.period, field: has(c.period.field) ? c.period.field : null }, funnel }, c.view, info);
}
/** Вид, для которого не хватает группировки, сразу получает подходящую: пустого графика человек не видит. */
export function withView(c: ReportConfig, view: ReportView, info: SourceInfo): ReportConfig {
  const next = { ...c, view };
  const field = (g?: ReportGroup) => info.fields.find((f) => f.id === g?.field);
  if (view === 'number') return { ...next, groups: [] };
  if (view === 'funnel') {
    if (next.funnel) return next;
    const s = info.stages[0];
    return s ? { ...next, funnel: { field: s.field, stages: s.list.map((x) => x.id) } } : next;
  }
  if (view === 'line' && !(field(c.groups[0]) && isDateField(field(c.groups[0])!))) next.groups = [{ field: c.period.field ?? info.dateField, step: 'day' }, ...c.groups.filter((g) => !isDateField(field(g)!)).slice(0, 1)];
  if (view === 'rating' && !(field(c.groups[0]) && isPersonField(field(c.groups[0])!))) {
    const person = info.fields.find(isPersonField);
    if (person) next.groups = [{ field: person.id }];
  }
  if (view === 'rating') next.groups = next.groups.slice(0, 1);
  // Дни месяца долями целого не бывают: после линии доли раскладываются по значениям.
  if (view === 'shares') next.groups = next.groups.filter((g) => !isDateField(field(g)!)).slice(0, 1);
  if (!next.groups.length && view !== 'table') {
    const first = info.fields.find((f) => groupable(f) && !isDateField(f) && kindOf(f) === 'list') ?? info.fields.find((f) => groupable(f) && !isDateField(f));
    if (first) next.groups = [{ field: first.id }];
  }
  if (view === 'pivot' && next.groups.length < 2) {
    const other = info.fields.find((f) => groupable(f) && !isDateField(f) && f.id !== next.groups[0]?.field);
    if (other) next.groups = [...next.groups, { field: other.id }];
  }
  return next;
}
const options = (list: FieldDef[]) => list.map((f) => ({ value: f.id, label: f.name }));

function GroupRow({ group, fields, label, onChange, only }: { group: ReportGroup | undefined; fields: SourceField[]; label: string; onChange: (g: ReportGroup | null) => void; only?: (f: SourceField) => boolean }) {
  const list = fields.filter((f) => groupable(f) && (!only || only(f)));
  const field = fields.find((f) => f.id === group?.field);
  return (
    <div className="rp-pair">
      <Picker label={label} placeholder={tr('Не группировать')} value={group ? [group.field] : []} options={options(list)} onChange={([id]) => { const f = list.find((x) => x.id === id); onChange(f ? { field: f.id, ...(isDateField(f) ? { step: group?.step ?? 'month' } : {}) } : null); }} />
      {field && isDateField(field) && <Select label={tr('Шаг')} value={group!.step ?? 'month'} options={(Object.keys(STEPS) as DateStep[]).map((s) => ({ value: s, label: tr(STEPS[s]) }))} onChange={(step) => onChange({ ...group!, step })} />}
    </div>
  );
}

function MeasureRow({ m, first, last, fields, onChange, onMove, onRemove }: { m: Measure; first: boolean; last: boolean; fields: SourceField[]; onChange: (m: Measure) => void; onMove: (by: -1 | 1) => void; onRemove?: () => void }) {
  const [open, setOpen] = useState(false);
  const sums = fields.filter(summable);
  const rules = m.filter?.items.length ?? 0;
  const setFn = (fn: Fn) => {
    // Складывать чаще нужно деньги. Номер строки тоже число, но его сумма никому не нужна.
    const usual = sums.find((f) => kindOf(f) === 'money') ?? sums.find((f) => f.id !== '@no') ?? sums[0];
    const field = needsField(fn) ? (m.field ?? usual?.id ?? null) : null;
    // Название, которое человек не менял, следует за показателем.
    const auto = m.name === tr(FNS[m.fn]) || !m.name || fields.some((f) => f.name === m.name);
    onChange({ ...m, fn, field, name: auto ? (needsField(fn) ? (fields.find((f) => f.id === field)?.name ?? tr(FNS[fn])) : tr(FNS[fn])) : m.name });
  };
  return (
    <li className="rp-measure">
      <div className="rp-measure-head">
        <input className="input" aria-label={tr('Название показателя')} placeholder={tr('Название')} value={m.name} onChange={(e) => onChange({ ...m, name: e.target.value })} />
        <IconButton label={tr('Выше')} disabled={first} onClick={() => onMove(-1)}><ArrowUp size={15} /></IconButton>
        <IconButton label={tr('Ниже')} disabled={last} onClick={() => onMove(1)}><ArrowDown size={15} /></IconButton>
        <IconButton label={tr('Убрать показатель')} disabled={!onRemove} onClick={onRemove}><Trash2 size={15} /></IconButton>
      </div>
      <div className="rp-pair">
        <Select label={tr('Что считать')} value={m.fn} options={(Object.keys(FNS) as Fn[]).filter((f) => !needsField(f) || sums.length).map((f) => ({ value: f, label: tr(FNS[f]) }))} onChange={setFn} />
        {needsField(m.fn) && <Picker required label={tr('По какому полю')} value={m.field ? [m.field] : []} options={options(sums)} onChange={([id]) => { const old = fields.find((f) => f.id === m.field)?.name; onChange({ ...m, field: id ?? null, name: !m.name || m.name === old || m.name === tr(FNS[m.fn]) ? (fields.find((f) => f.id === id)?.name ?? m.name) : m.name }); }} />}
      </div>
      <button type="button" className="add" aria-expanded={open} onClick={() => setOpen(!open)}><FilterIcon size={14} /> {rules ? tr('Условие: {n}', { n: rules }) : tr('Считать не всё, а по условию')} <ChevronDown size={14} /></button>
      {open && (
        <div className="rp-inside">
          <FilterEditor filter={m.filter ?? everythingIn()} fields={fields} dyn={DYN()} empty={tr('Считаются все записи')} onChange={(filter) => onChange({ ...m, filter: filter.items.length ? filter : null })} />
          <Toggle on={m.good === 'down'} onChange={(on) => onChange({ ...m, good: on ? 'down' : 'up' })}>{tr('Чем меньше, тем лучше')}</Toggle>
        </div>
      )}
    </li>
  );
}

export function useSource(c: ReportConfig | null) {
  return useGet<SourceInfo>(c && (c.source !== 'base' || c.of) ? `/reports/source?source=${c.source}${c.of ? `&of=${encodeURIComponent(c.of)}` : ''}` : null, { staleTime: 60_000 });
}

export function Editor({ config: c, info, onChange }: { config: ReportConfig; info: SourceInfo | undefined; onChange: (c: ReportConfig) => void }) {
  const d = useDirectory();
  const sources = useGet<SourceItem[]>('/reports/sources');
  const set = (patch: Partial<ReportConfig>) => onChange({ ...c, ...patch });
  // Готовая воронка приходит без этапов: они известны, только когда загружен источник.
  useEffect(() => {
    if (c.view === 'funnel' && !c.funnel && info?.stages.length) onChange(withView(c, 'funnel', info));
  }, [c, info, onChange]);
  const key = `${c.source}:${c.of ?? ''}`;
  const source = (
    <Field q={tr('Откуда данные')}>
      <Picker required label={tr('Источник')} value={[key]} options={(sources.data ?? []).map((s) => ({ value: `${s.source}:${s.of ?? ''}`, label: s.name, hint: s.group }))}
        onChange={([v]) => { if (!v) return; const [name, of] = v.split(':'); onChange({ ...c, source: name, of: of || null }); }} />
    </Field>
  );
  if (!info) return <div className="rp-editor">{source}{c.source === 'base' && !c.of ? <p className="hint">{tr('Выберите базу или процесс')}</p> : <Loading />}</div>;
  const { fields } = info;
  const dates = fields.filter(isDateField);
  const stage = info.stages.find((s) => s.field === c.funnel?.field) ?? null;
  const money = c.measures.some((m) => { const f = fields.find((x) => x.id === m.field); return f && kindOf(f) === 'money'; });
  const groups = c.view !== 'number' && c.view !== 'funnel';
  const setGroup = (i: number) => (g: ReportGroup | null) => set({ groups: i === 0 ? (g ? [g, ...c.groups.slice(1).filter((x) => x.field !== g.field)] : c.groups.slice(1)) : [c.groups[0], ...(g ? [g] : [])].filter(Boolean) });
  const firstOnly = c.view === 'line' ? isDateField : c.view === 'rating' ? isPersonField : undefined;
  const move = (i: number, by: -1 | 1) => { const list = [...c.measures]; [list[i], list[i + by]] = [list[i + by], list[i]]; set({ measures: list }); };
  const available = (v: ReportView) => (v === 'funnel' ? info.stages.length > 0 : v === 'rating' ? fields.some(isPersonField) : true);
  const codes = d.currencies.filter((x) => isCurrency(x.code)).map((x) => ({ value: x.code, label: tr('Всё в {code}', { code: x.code }) }));
  return (
    <div className="rp-editor">
      {source}
      <Field q={tr('Как показать')}>
        <div className="rp-views" role="radiogroup" aria-label={tr('Как показать')}>
          {(Object.keys(VIEWS) as ReportView[]).filter(available).map((v) => { const I = ICONS[v]; return <button key={v} type="button" role="radio" aria-checked={c.view === v} title={tr(VIEWS[v].about)} onClick={() => onChange(withView(c, v, info))}><I size={18} aria-hidden="true" /> {tr(VIEWS[v].name)}</button>; })}
        </div>
      </Field>
      <Field q={tr('За какое время')}>
        <PeriodPicker value={c.period} onChange={(p) => set({ period: { ...p, field: c.period.field } })} />
        {dates.length > 1 && c.period.kind !== 'all' && <Select label={tr('По какой дате')} value={c.period.field ?? info.dateField} options={dates.map((f) => ({ value: f.id, label: tr('По дате: {name}', { name: f.name }) }))} onChange={(id) => set({ period: { ...c.period, field: id === info.dateField ? null : id } })} />}
        {c.period.kind !== 'all' && c.view !== 'funnel' && c.view !== 'pivot' && c.groups.length < 2 && (
          <Select label={tr('Сравнение')} value={c.compare} options={[{ value: 'none', label: tr('Не сравнивать') }, { value: 'prev', label: tr('Сравнить с прошлым периодом') }, { value: 'year', label: tr('Сравнить с прошлым годом') }]} onChange={(compare) => set({ compare })} />
        )}
      </Field>
      {groups && (
        <Field q={c.view === 'rating' ? tr('Кого сравнивать') : c.view === 'pivot' ? tr('Строки и колонки') : tr('По чему разложить')}>
          <GroupRow label={tr('Первая группа')} group={c.groups[0]} fields={fields} only={firstOnly} onChange={setGroup(0)} />
          {c.view !== 'rating' && c.view !== 'shares' && c.groups[0] && <GroupRow label={tr('Вторая группа')} group={c.groups[1]} fields={fields.filter((f) => f.id !== c.groups[0].field)} onChange={setGroup(1)} />}
          {c.view !== 'line' && c.groups[0] && !c.groups[0].step && (
            <div className="rp-pair">
              <Select label={tr('Порядок')} value={c.sort} options={[{ value: 'value', label: tr('Сначала лучшие') }, { value: 'name', label: tr('По названию') }]} onChange={(sort) => set({ sort })} />
              {c.view !== 'rating' && <label className="row"><span>{tr('Показать')}</span><NumberField label={tr('Сколько групп показать')} value={c.limit} min={1} max={500} onChange={(limit) => set({ limit })} /></label>}
            </div>
          )}
        </Field>
      )}
      {c.view === 'funnel' && (
        <Field q={tr('Этапы')} hint={tr('Уберите этапы, которые считать не нужно')}>
          {info.stages.length > 1 && <Select label={tr('Поле с этапами')} value={c.funnel?.field ?? null} options={info.stages.map((s) => ({ value: s.field, label: s.name }))} onChange={(field) => set({ funnel: { field, stages: info.stages.find((s) => s.field === field)!.list.map((x) => x.id) } })} />}
          {stage && <Chips options={stage.list.map((x) => ({ value: x.id, label: x.label }))} value={c.funnel!.stages} onChange={(stages) => set({ funnel: { field: stage.field, stages } })} />}
        </Field>
      )}
      {c.view !== 'funnel' && (
        <Field q={tr('Показатели')} hint={c.measures.length > 1 ? tr('По первому строится график и порядок') : undefined}>
          <ul className="rp-measures">
            {c.measures.map((m, i) => <MeasureRow key={m.id} m={m} first={!i} last={i === c.measures.length - 1} fields={fields} onChange={(next) => set({ measures: c.measures.map((x) => (x.id === m.id ? next : x)) })} onMove={(by) => move(i, by)} onRemove={c.measures.length > 1 ? () => set({ measures: c.measures.filter((x) => x.id !== m.id), goal: c.goal?.measure === m.id ? null : c.goal }) : undefined} />)}
          </ul>
          {c.measures.length < 12 && <button type="button" className="add" onClick={() => set({ measures: [...c.measures, { id: newId(), name: tr('Количество'), fn: 'count', field: null }] })}><Plus size={15} /> {tr('Показатель')}</button>}
        </Field>
      )}
      {(c.view === 'number' || c.view === 'rating') && c.period.kind !== 'all' && <Field q={tr('Цель')}><Goals key={`${c.goal?.per}:${c.goal?.measure}:${c.groups[0]?.field}`} config={c} fields={fields} onChange={(goal) => set({ goal })} /></Field>}
      <Field q={tr('Какие записи считать')}>
        <FilterEditor filter={c.filter} fields={fields} dyn={DYN()} empty={tr('Считаются все записи, которые открыты смотрящему')} onChange={(filter) => set({ filter })} />
      </Field>
      {money && (
        <Field q={tr('Разные валюты')}>
          <Select label={tr('Валюта')} value={c.currency ?? '*'} options={[{ value: '*', label: tr('Каждая отдельно') }, { value: 'main', label: mainCurrency() ? tr('Всё в основной, {code}', { code: mainCurrency()! }) : tr('Всё в основной') }, ...codes.filter((x) => x.value !== mainCurrency())]} onChange={(v) => set({ currency: v === '*' ? null : v })} />
          {c.currency && d.rateSets.length > 1 && <Select label={tr('Набор курсов')} value={c.rateSetId ?? 'main'} options={[{ value: 'main', label: tr('Курс: основной набор') }, ...d.rateSets.filter((s) => s.key !== 'main').map((s) => ({ value: s.id, label: tr('Курс: {name}', { name: s.name }) }))]} onChange={(v) => set({ rateSetId: v === 'main' ? null : v })} />}
          <small className="hint">{c.source === 'operations' && (c.currency === 'main' || c.currency === mainCurrency()) && !c.rateSetId ? tr('Операции уже пересчитаны по курсу на свой день') : tr('Пересчёт идёт по текущему курсу')}</small>
        </Field>
      )}
    </div>
  );
}
