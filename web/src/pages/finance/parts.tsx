import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import type { ReactNode } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import { currencyLabel, currencyList, formatMoney, toMajor } from '@crm/shared/money';
import { currencyOptions, matchCurrencies } from '../../ui/fields';
import { IconButton, PageHead, Picker, Select } from '../../ui/kit';
import { SubNav } from '../people/SubNav';
import { CompanyPick } from './company';
import { addMonths, capital, monthName, thisMonth, useTabs } from './data';

/** byCompany: на странице есть смысл выбрать одну из своих компаний. */
export function Head({ title, about, actions, byCompany }: { title: ReactNode; about?: ReactNode; actions?: ReactNode; byCompany?: boolean }) {
  const tabs = useTabs();
  return (
    <>
      <PageHead title={title} about={about} actions={actions} />
      <SubNav label={tr('Финансы')} tabs={tabs} />
      {byCompany && <CompanyPick />}
    </>
  );
}

/** Сумма. sign показывает плюс у прихода. */
export const Sum = ({ v, c, sign, strong }: { v: number | null | undefined; c: string | null | undefined; sign?: boolean; strong?: boolean }) =>
  v === null || v === undefined ? <span className="hint">{tr('нет курса')}</span> : <span className="num-text sum" data-strong={strong || undefined}>{sign && v > 0 ? '+' : ''}{formatMoney(v, c)}</span>;

/** Для широких таблиц: без копеек и знака валюты, она названа в заголовке. Точные суммы есть в операциях и в Excel. */
export const Round = ({ v, c, sign }: { v: number; c: string | null; sign?: boolean }) => {
  const n = toMajor(v, c);
  return <span className="num-text sum">{sign && v > 0 ? '+' : ''}{n.toLocaleString(locale(), { maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 })}</span>;
};

/** Коротко для осей: 1,2 млн. */
export const compact = (minor: number, code: string | null) => toMajor(minor, code).toLocaleString(locale(), { notation: 'compact', maximumFractionDigits: 1 });

export function MonthNav({ value, onChange, future = 0 }: { value: string; onChange: (m: string) => void; future?: number }) {
  const max = addMonths(thisMonth(), future);
  const list = Array.from({ length: 36 + future }, (_, i) => addMonths(max, -i));
  if (!list.includes(value)) list.push(value);
  return (
    <div className="month-nav">
      <IconButton label={tr('Прошлый месяц')} onClick={() => onChange(addMonths(value, -1))}><ChevronLeft size={18} /></IconButton>
      <Select label={tr('Месяц')} value={value} onChange={onChange} options={list.map((m) => ({ value: m, label: capital(monthName(m)) }))} />
      <IconButton label={tr('Следующий месяц')} disabled={value >= max} onClick={() => onChange(addMonths(value, 1))}><ChevronRight size={18} /></IconButton>
    </div>
  );
}

export const ExportLink = ({ url }: { url: string }) => (
  <a className="btn as-link" href={`/api${url}`} download><Download size={16} /> Excel</a>
);

/** Сначала валюты, которые в ходу. Остальные находятся по названию, стране и коду. not: эту не предлагать. */
export function CurrencyPick({ value, onChange, label = tr('Валюта'), not }: { value: string | null; onChange: (code: string) => void; label?: string; not?: string }) {
  return <Picker required label={label} placeholder={tr('Валюта')} value={value ? [value] : []} onChange={([v]) => v && onChange(v)} options={currencyOptions(currencyList().filter((c) => c.code !== not))} match={matchCurrencies} />;
}

/** Выбор из списка с пустым значением. */
export function Pick({ label, value, onChange, options, placeholder = tr('Не выбрано') }: { label: string; value: string | null | undefined; onChange: (v: string | null) => void; options: { id: string; name: string; hint?: string }[]; placeholder?: string }) {
  return <Picker label={label} placeholder={placeholder} value={value ? [value] : []} onChange={([v]) => onChange(v ?? null)} options={options.map((o) => ({ value: o.id, label: o.name, hint: o.hint }))} />;
}

export function Labeled({ name, error, hint, children, must }: { name: string; error?: string; hint?: ReactNode; children: ReactNode; must?: boolean }) {
  return (
    <div className="input-field">
      <span>{name}{must && <i className="must" title={tr('Обязательное поле')}>*</i>}</span>
      {children}
      {error ? <small className="form-error" role="alert">{error}</small> : hint ? <small className="hint">{hint}</small> : null}
    </div>
  );
}

export function AmountInput({ value, onChange, code, label = tr('Сумма'), invalid, id, autoFocus }: { value: string; onChange: (v: string) => void; code: string | null; label?: string; invalid?: boolean; id?: string; autoFocus?: boolean }) {
  return (
    <span className="money-input">
      <input id={id} className="input" inputMode="decimal" autoComplete="off" autoFocus={autoFocus} aria-label={label} aria-invalid={invalid || undefined} value={value} onChange={(e) => onChange(e.target.value)} />
      {code && <span>{currencyLabel(code)}</span>}
    </span>
  );
}

export function Stat({ name, children, note }: { name: string; children: ReactNode; note?: ReactNode }) {
  return (
    <div className="stat">
      <span>{name}</span>
      <b>{children}</b>
      {note && <small>{note}</small>}
    </div>
  );
}
export const Note = ({ tone = 'warn', children }: { tone?: 'warn' | 'danger' | 'plain'; children: ReactNode }) => <div className="fin-note" data-tone={tone}>{children}</div>;
