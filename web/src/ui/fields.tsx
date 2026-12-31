// Ввод и показ значения любого типа. Используется в базах, задачах, формах запуска, финансах и условиях.
import { Camera, ExternalLink, FileText, X } from 'lucide-react';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { picks } from '@crm/shared/choose';
import { searchCurrencies } from '@crm/shared/currencies';
import { fieldStates, hrefOf, isComputed, isCovered, kindOf, parseValue, toHuman, type FieldDef, type FieldStates, type Json, type RowData } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { currencyLabel, currencyList, currencyOf, digitsOf, formatMoney, toMajor } from '@crm/shared/money';
import { api, useSend } from '../app/api';
import type { Directory } from '@crm/shared/directory';
import { LAST_DAY } from '@crm/shared/zone';
import { useDirectory } from '../app/session';
import { Avatar, Chips, Picker, Pill, Select, Toggle, type Option } from './kit';
import { TOUCH, useMedia } from './media';
import { OuterPick } from './outer';
import { useFitting, usePickRows } from './picks';
import { CoveredField, CoveredInput, CoverText } from './secret';
import { SlotInput, SlotsFrom } from './slot';
import { StayInput } from './stay';
import { say } from './toast';

/** Ответы сервера со строками содержат labels: id связанной строки или файла → название. */
export type Labels = Record<string, string>;

export interface InputProps {
  field: FieldDef;
  /** Сохранённое значение или то, что сейчас набирают. Числа и деньги во время ввода остаются строкой, их разберёт сервер. */
  value: Json | undefined;
  onChange: (value: Json) => void;
  labels?: Labels;
  invalid?: boolean;
  /** Куда загружать файлы. У людей без входа в CRM свой адрес. */
  uploadUrl?: string;
  autoFocus?: boolean;
  /** Соседние значения: из них берётся валюта суммы. */
  data?: RowData;
  /** Форма настоящая, и строку, которой ещё нет в базе, можно завести прямо из неё. */
  addRows?: boolean;
  /** Для «Брони по дням»: поле с последним днём и правка обоих сразу. Нет: это просто дата. */
  until?: FieldDef;
  onData?: (patch: RowData) => void;
}

const pad = (n: number) => String(n).padStart(2, '0');
const localTime = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const plainMoney = (minor: number, code: string | null) => toMajor(minor, code).toLocaleString(locale(), { maximumFractionDigits: digitsOf(code) });

function MoneyInput({ field, value, onChange, data, invalid, autoFocus }: InputProps) {
  const code = currencyOf(field, data);
  return (
    <span className="money-input">
      <input
        className="input"
        inputMode="decimal"
        aria-label={field.name}
        aria-invalid={invalid || undefined}
        autoFocus={autoFocus}
        value={typeof value === 'number' ? plainMoney(value, code) : value === undefined || value === null ? '' : String(value)}
        onChange={(e) => onChange(e.target.value)}
      />
      {code && <span>{currencyLabel(code)}</span>}
    </span>
  );
}

/** Валюты для Picker: сначала те, что в ходу. */
export const currencyOptions = (list: { code: string; name: string }[] = currencyList()): Option[] => list.map((c) => ({ value: c.code, label: c.code, hint: c.name === c.code ? undefined : c.name }));
/** Поиск по коду, названию и стране на любом языке системы: «фунт», «Британия», GBP. */
export const matchCurrencies = (options: Option[], text: string): Option[] => searchCurrencies(options.map((o) => ({ ...o, code: o.value, name: o.hint ?? null })), text);
export function CurrencyInput({ field, value, onChange }: Pick<InputProps, 'field' | 'value' | 'onChange'>) {
  return <Picker label={field.name} value={value ? [String(value)] : []} options={currencyOptions()} match={matchCurrencies} onChange={([v]) => onChange(v ?? null)} />;
}

function UserInput({ field, value, onChange }: InputProps) {
  const d = useDirectory();
  const fits = useFitting(field);
  // Кто уже стоит, тот остаётся в списке, даже если теперь не подходит: само поле его принимает, пока не поменяли.
  const options = d.users.filter((u) => (u.active && fits(u)) || u.id === value).map((u) => ({ value: u.id, label: u.name, hint: d.team(u.teamId)?.name }));
  return (
    <>
      <Picker label={field.name} value={value ? [String(value)] : []} options={options} onChange={([v]) => onChange(v ?? null)} />
      {!options.length && <small className="hint">{tr('Сейчас нет ни одного подходящего сотрудника')}</small>}
    </>
  );
}
function TeamInput({ field, value, onChange }: InputProps) {
  const d = useDirectory();
  return <Picker label={field.name} value={value ? [String(value)] : []} options={d.teams.map((t) => ({ value: t.id, label: t.name }))} onChange={([v]) => onChange(v ?? null)} />;
}

/** Список справочника для поля с pick. */
function usePick(pick: NonNullable<FieldDef['pick']>): { id: string; name: string; color?: string }[] {
  const d = useDirectory();
  return { role: d.roles, account: d.accounts, category: d.categories, project: d.projects, rateSet: d.rateSets, kind: d.kinds, base: d.bases, process: d.processes, company: d.companies ?? [], grade: (d.grades ?? []).map((g) => ({ ...g, name: `${g.line}: ${g.name}` })), chat: d.telegramGroups ?? [] }[pick];
}
function PickInput({ field, value, onChange }: InputProps) {
  const options = usePick(field.pick!).map((x) => ({ value: x.id, label: x.name, color: x.color }));
  return <Picker label={field.name} value={value ? [String(value)] : []} options={options} onChange={([v]) => onChange(v ?? null)} />;
}
const PickName = ({ field, id }: { field: FieldDef; id: string }) => <>{usePick(field.pick!).find((x) => x.id === id)?.name ?? tr('Уже удалено')}</>;

/** Поле с названием, если строку можно создать из одного названия: права есть, а других обязательных полей нет. */
function titleToAdd(base: Directory['bases'][number] | undefined): FieldDef | undefined {
  const title = base?.fields.find((f) => f.id === base.titleField);
  if (!title || !base!.grant.create || !['text', 'phone', 'email'].includes(title.type) || title.pick || [...base!.grant.hidden, ...base!.grant.readonly].includes(title.id)) return undefined;
  return base!.fields.some((f) => f.required && !f.initial && f.id !== title.id && !isComputed(f)) ? undefined : title;
}
function LinkInput({ field, value, onChange, labels, addRows, data, invalid }: InputProps) {
  const [text, setText] = useState('');
  const base = useDirectory().base(field.linkBaseId);
  // Новая строка под условие поля могла бы не подойти, поэтому там её заводят в самой базе.
  const title = addRows && !picks(field) ? titleToAdd(base) : undefined;
  const ids = Array.isArray(value) ? value.map(String) : [];
  const add = useSend((name: string) => api.post<{ row: { id: string } }>(`/bases/${field.linkBaseId}/rows`, { data: { [title!.id]: name } }), {
    refresh: [`/bases/${field.linkBaseId}`],
    onDone: ({ row }, name) => { known.current[row.id] = name; onChange([...ids, row.id]); say(tr('Новая строка в базе «{base}»: {name}', { base: base!.name, name })); },
  });
  const { rows: list, why, loading, status, again } = usePickRows(field, text, data);
  const known = useRef<Labels>({});
  Object.assign(known.current, labels, Object.fromEntries(list.map((r) => [r.id, r.title])));
  // Сервер не принял строку: её только что заняли, и список устарел.
  const latest = useRef(again);
  latest.current = again;
  useEffect(() => { if (invalid) latest.current(); }, [invalid]);
  const options = [...ids.filter((id) => !list.some((r) => r.id === id)).map((id) => ({ value: id, label: known.current[id] ?? '…' })), ...list.map((r) => ({ value: r.id, label: r.title }))];
  if (status === 403) return <p className="hint">{tr('У вас нет доступа к этой базе, поэтому выбрать строку нельзя. Попросите администратора открыть её вашей роли.')}</p>;
  return (
    <>
      <Picker multiple label={field.name} value={ids} options={options} onSearch={setText} onAdd={title && (add.mutate as (name: string) => void)} loading={loading} onChange={onChange} />
      {why && !list.length && !loading && <small className="hint">{why}</small>}
    </>
  );
}

export function FileInput({ field, value, onChange, labels, uploadUrl = '/files' }: InputProps) {
  const [names, setNames] = useState<Labels>({});
  const [busy, setBusy] = useState(false);
  const touch = useMedia(TOUCH);
  const ids = Array.isArray(value) ? value.map(String) : [];
  const upload = async (files: FileList) => {
    setBusy(true);
    try {
      const added: string[] = [];
      for (const file of files) {
        const form = new FormData();
        form.append('file', file);
        const saved = await api.post<{ id: string; name: string }>(uploadUrl, form);
        added.push(saved.id);
        setNames((n) => ({ ...n, [saved.id]: saved.name }));
      }
      onChange([...ids, ...added]);
    } catch (e) {
      say((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div className="files">
      {ids.map((id) => (
        <span key={id} className="file">
          <FileText size={15} />
          <span>{names[id] ?? labels?.[id] ?? tr('Файл')}</span>
          <button type="button" aria-label={tr('Убрать файл')} onClick={() => onChange(ids.filter((x) => x !== id))}>
            <X size={13} />
          </button>
        </span>
      ))}
      <label className="btn small">
        {busy ? tr('Загружаем…') : tr('Добавить файл')}
        <input type="file" multiple hidden disabled={busy} aria-label={field.name} onChange={(e) => { if (e.target.files?.length) void upload(e.target.files); e.target.value = ''; }} />
      </label>
      {touch && !busy && (
        <label className="btn small">
          <Camera size={17} aria-hidden="true" /> {tr('Снять фото')}
          <input type="file" accept="image/*" capture="environment" hidden aria-label={tr('Снять фото: {name}', { name: field.name })} onChange={(e) => { if (e.target.files?.length) void upload(e.target.files); e.target.value = ''; }} />
        </label>
      )}
    </div>
  );
}

export function FieldInput(props: InputProps) {
  const { field, value, onChange, invalid, autoFocus } = props;
  const common = { className: 'input', 'aria-label': field.name, 'aria-invalid': invalid || undefined, autoFocus };
  const text = value === undefined || value === null ? '' : String(value);
  if (isCovered(field)) return <CoveredInput field={field} value={value} onChange={onChange} invalid={invalid} autoFocus={autoFocus} plain={(v, put) => <FieldInput {...props} field={{ ...field, shut: undefined, mask: undefined }} value={v} onChange={put} />} />;
  switch (field.type) {
    case 'long':
      return <textarea {...common} rows={3} value={text} onChange={(e) => onChange(e.target.value)} />;
    case 'number':
      return <input {...common} inputMode="decimal" value={typeof value === 'number' ? value.toLocaleString(locale(), { maximumFractionDigits: 10 }) : text} onChange={(e) => onChange(e.target.value)} />;
    case 'money':
      return <MoneyInput {...props} />;
    case 'currency':
      return <CurrencyInput {...props} />;
    case 'date': {
      const plain = <input {...common} type="date" max={LAST_DAY} value={text} onChange={(e) => onChange(e.target.value || null)} />;
      const { until, onData } = props;
      if (!field.stay || !until || !onData) return plain;
      const pair = [field, until].map((f) => <label key={f.id} className="input-field"><span>{f.name}</span><input className="input" type="date" max={LAST_DAY} aria-invalid={invalid || undefined} value={String(props.data?.[f.id] ?? '')} onChange={(e) => onData({ [f.id]: e.target.value || null })} /></label>);
      return <StayInput {...props} until={until} onData={onData} plain={<div className="slot-pair">{pair}</div>} />;
    }
    case 'datetime': {
      const plain = <input {...common} type="datetime-local" max={`${LAST_DAY}T23:59`} value={text && localTime(text)} onChange={(e) => onChange(e.target.value ? new Date(e.target.value).toISOString() : null)} />;
      return field.slot ? <SlotInput {...props} plain={plain} /> : plain;
    }
    case 'bool':
      // Согласие дают отметкой: другого ответа у него нет.
      if (field.onlyYes) return <Toggle on={value === true} onChange={(on) => onChange(on || null)}>{(!field.required && field.hint) || tr('Да')}</Toggle>;
      // Обязательный вопрос ждёт ответа: выключенный переключатель не отличить от «Нет».
      if (field.required) return (
        <div className="chips" role="group" aria-label={field.name}>
          {[true, false].map((v) => <button key={String(v)} type="button" className="chip" aria-pressed={value === v} onClick={() => onChange(v)}>{v ? tr('Да') : tr('Нет')}</button>)}
        </div>
      );
      return <Toggle on={value === true} onChange={onChange}>{field.hint ?? tr('Да')}</Toggle>;
    case 'list': {
      const options = (field.options ?? []).map((o) => ({ value: o.id, label: o.label, color: o.color }));
      if (options.length > 8 || !field.required) return <Picker label={field.name} value={text ? [text] : []} options={options} onChange={([v]) => onChange(v ?? null)} />;
      return <Select label={field.name} value={text || null} options={options} onChange={onChange} />;
    }
    case 'multi':
      return <Chips options={(field.options ?? []).map((o) => ({ value: o.id, label: o.label, color: o.color }))} value={Array.isArray(value) ? value.map(String) : []} onChange={onChange} />;
    case 'user':
      return <UserInput {...props} />;
    case 'team':
      return <TeamInput {...props} />;
    case 'link':
      // Наружу база не названа: строки отдаёт сама страница.
      return field.outside && !field.linkBaseId ? <OuterPick {...props} /> : <LinkInput {...props} />;
    case 'file':
      return <FileInput {...props} />;
    case 'formula':
    case 'rollup':
    case 'lookup':
      return <FieldValue field={field} value={value} labels={props.labels} data={props.data} />;
    default: {
      if (field.pick) return <PickInput {...props} />;
      const type = { phone: 'tel', email: 'email', url: 'url' }[field.type as 'phone'] ?? 'text';
      return <input {...common} type={type} value={text} onChange={(e) => onChange(e.target.value)} />;
    }
  }
}

function UserName({ id }: { id: string }) {
  const user = useDirectory().user(id);
  const name = user?.name ?? tr('Неизвестно');
  return (
    <span className="person">
      <Avatar name={name} photo={user?.photo} /> {name}
    </span>
  );
}
const TeamName = ({ id }: { id: string }) => <>{useDirectory().team(id)?.name ?? tr('Команда удалена')}</>;
export const Money = ({ minor, currency }: { minor: number; currency: string | null }) => <span className="num-text">{formatMoney(minor, currency)}</span>;

/** Нажатие на само значение открывает ссылку в новой вкладке, а всё вокруг работает как раньше: в таблице выбирается ячейка. cell: по таблице ходят стрелками, поэтому Tab на каждой ссылке не останавливается. */
function Lead({ href, cell, children }: { href: string; cell?: boolean; children: ReactNode }) {
  return <a className="lead" href={href} title={href} tabIndex={cell ? -1 : undefined} target="_blank" rel="noopener noreferrer" draggable={false} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>{children}</a>;
}
/** Кнопка рядом с полем, которое сейчас заполняют: само значение там нажать нельзя. */
export const LeadButton = ({ href, className = 'lead-btn', label = tr('Открыть') }: { href: string; className?: string; label?: string }) => (
  <a className={className} href={href} title={href} aria-label={label} target="_blank" rel="noopener noreferrer">{className === 'lead-btn' && label} <ExternalLink size={13} aria-hidden="true" /></a>
);

/**
 * plain убирает ссылки: для списков, где вся строка это кнопка. data: соседние значения, из них берутся валюта и ссылка.
 * leads: для ячеек таблицы. Телефон и файл там просто текст, а ссылка нажимается.
 */
export function FieldValue({ leads, ...x }: ValueProps & { leads?: boolean }): ReactNode {
  const href = leads || !x.plain ? hrefOf(x.field, x.value, x.data) : null;
  if (!href) return <Shown {...x} />;
  // Своя ссылка в карточке короче: без https.
  return <Lead href={href} cell={leads}>{kindOf(x.field) === 'url' && !x.plain ? href.replace(/^https?:\/\//i, '') : <Shown {...x} plain />}</Lead>;
}
interface ValueProps { field: FieldDef; value: Json | undefined; labels?: Labels; plain?: boolean; data?: RowData }
function Shown({ field, value, labels, plain, data }: ValueProps): ReactNode {
  if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) return null;
  if (isCovered(field)) return plain ? <CoverText field={field} value={value} /> : <CoveredField field={field} value={value} />;
  const type = kindOf(field);
  const s = String(value);
  const option = (id: Json) => field.options?.find((o) => o.id === id);
  switch (type) {
    case 'money':
      return typeof value === 'number' ? <Money minor={value} currency={currencyOf(field, data)} /> : s;
    case 'number':
      return <span className="num-text">{typeof value === 'number' ? value.toLocaleString(locale(), { maximumFractionDigits: 10 }) : s}</span>;
    case 'date':
      return new Date(`${s.slice(0, 10)}T00:00:00`).toLocaleDateString(locale());
    case 'datetime':
      return new Date(s).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' });
    case 'bool':
      return value ? tr('Да') : tr('Нет');
    case 'list':
      return option(value) ? <Pill color={option(value)!.color}>{option(value)!.label}</Pill> : s;
    case 'multi':
      return (
        <span className="pills">
          {(value as Json[]).map((id) => (
            <Pill key={String(id)} color={option(id)?.color}>{option(id)?.label ?? String(id)}</Pill>
          ))}
        </span>
      );
    case 'user':
      return <UserName id={s} />;
    case 'team':
      return <TeamName id={s} />;
    case 'phone':
      return plain ? s : <a href={`tel:${s}`}>{s}</a>;
    case 'email':
      return plain ? s : <a href={`mailto:${s}`}>{s}</a>;
    case 'file':
      return (
        <span className="pills">
          {(value as Json[]).map((id) => (plain ? <span key={String(id)}>{labels?.[String(id)] ?? tr('Файл')}</span> : <a key={String(id)} href={`/api/files/${id}`} target="_blank" rel="noopener noreferrer">{labels?.[String(id)] ?? tr('Файл')}</a>))}
        </span>
      );
    case 'link':
      return (value as Json[]).map((id) => labels?.[String(id)] ?? '…').join(', ');
    default:
      return field.pick ? <PickName field={field} id={s} /> : String(toHuman(field, value));
  }
}

/** Что сейчас показывать и требовать. Недописанные число и сумма читаются так же, как их прочтёт сервер. */
export function formStates(fields: FieldDef[], values: RowData): FieldStates {
  if (!fields.some((f) => f.showWhen || f.requiredWhen)) return fieldStates(fields, values);
  const ready = { ...values };
  for (const f of fields) {
    const r = isComputed(f) ? null : parseValue(f, values[f.id], values);
    if (r?.ok) ready[f.id] = r.value ?? null;
  }
  return fieldStates(fields, ready);
}

/** Форма из описания полей: одинаковая для строки базы, запуска процесса и задачи. Поля по условию появляются и исчезают сами. */
export function FieldsForm({
  fields,
  values,
  onChange,
  errors = {},
  labels,
  uploadUrl,
  readonly = [],
  closed = {},
  addRows,
}: {
  fields: FieldDef[];
  values: RowData;
  onChange: (values: RowData) => void;
  errors?: Record<string, string>;
  labels?: Labels;
  uploadUrl?: string;
  /** id полей только для чтения. */
  readonly?: string[];
  /** id полей, значения которых человеку закрыты, и объяснение. Вместо значения стоит прочерк. */
  closed?: Record<string, string>;
  /** Можно заводить строки связанных баз. В примерах формы и пробном запуске нельзя: там ничего не сохраняется. */
  addRows?: boolean;
}) {
  const change = (f: FieldDef, v: Json) => {
    const next = { ...values, [f.id]: v };
    // Сменили валюту: сумму, которую ещё не правили, переводим в набранный вид, чтобы 1500,50 осталось 1500,50.
    if (f.type === 'currency') {
      for (const m of fields) {
        const old = values[m.id];
        if (m.type === 'money' && m.currencyField === f.id && typeof old === 'number') next[m.id] = plainMoney(old, currencyOf(m, values));
      }
    }
    onChange(next);
  };
  const states = formStates(fields, values);
  const from = useContext(SlotsFrom);
  const shown = fields.filter((f) => !states.hidden.has(f.id));
  const still = (f: FieldDef) => isComputed(f) || readonly.includes(f.id);
  // Два поля брони заполняет один календарь: последний день отдельно не показываем.
  const until = new Map(from ? shown.flatMap((f) => { const end = f.type === 'date' && f.stay && !still(f) ? shown.find((x) => x.id === f.stay!.until && !still(x)) : undefined; return end ? [[f.id, end] as const] : []; }) : []);
  const ends = new Set([...until.values()].map((f) => f.id));
  return (
    <div className="form">
      {shown.filter((f) => !ends.has(f.id)).map((own) => {
        // Без имени поле бывает только в примере, пока его собирают.
        const f = own.name.trim() ? own : { ...own, name: tr('Без названия') };
        const locked = isComputed(f) || readonly.includes(f.id);
        const end = until.get(f.id);
        const must = (states.required.has(f.id) || (!!end && states.required.has(end.id))) && !locked;
        const wrong = errors[f.id] ?? (end && errors[end.id]);
        const href = hrefOf(f, values[f.id], values);
        return (
          <div key={f.id} className="input-field" data-field={f.id}>
            <span>
              {f.name}{end && ` — ${end.name}`}
              {must && <i className="must" title={tr('Обязательное поле')}>*</i>}
              {!locked && href && <LeadButton href={href} />}
            </span>
            {locked ? (
              <div className="locked">{closed[f.id] ? '—' : <FieldValue field={f} value={values[f.id]} labels={labels} data={values} />}</div>
            ) : (
              <FieldInput field={must && !f.required && f.type === 'bool' ? { ...f, required: true } : f} value={values[f.id]} labels={labels} uploadUrl={uploadUrl} invalid={!!wrong} data={values} addRows={addRows} until={end} onData={end && ((patch) => onChange({ ...values, ...patch }))} onChange={(v) => change(f, v)} />
            )}
            {wrong ? <small className="form-error" role="alert">{wrong}</small> : closed[f.id] ? <small className="hint">{closed[f.id]}</small> : f.hint && (f.type !== 'bool' || must) ? <small className="hint">{f.hint}</small> : null}
          </div>
        );
      })}
    </div>
  );
}
