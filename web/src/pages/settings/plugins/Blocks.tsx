// Страница модуля из готовых блоков: рисует её сама CRM, поэтому она выглядит как остальная система и работает на телефоне.
import { useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import type { FieldDef, Json, RowData } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import type { PageBlock, PageButton } from '@crm/shared/plugin';
import { FieldInput } from '../../../ui/fields';
import { ConfirmButton } from '../../../ui/kit';
import { Markdown } from '../../talk/Markdown';
import { readNumber } from './SettingsForm';

/** Нажали кнопку или отправили форму: какую функцию вызвать и с чем. */
export type Act = (run: string, data: Json) => void;
interface Doing { act: Act; busy: boolean }

function Buttons({ items, act, busy, small }: Doing & { items: PageButton[]; small?: boolean }) {
  return items.map((b, i) => {
    const cls = `btn${b.main ? ' primary' : ''}${small ? ' small' : ''}`;
    const press = () => act(b.run, b.data ?? null);
    return b.confirm ? <ConfirmButton key={i} className={cls} disabled={busy} title={b.label} text={b.confirm} confirm={b.label} onConfirm={press}>{b.label}</ConfirmButton>
      : <button key={i} type="button" className={cls} disabled={busy} onClick={press}>{b.label}</button>;
  });
}

const show = (v: Json | undefined, type?: string): string => {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'boolean') return v ? tr('Да') : tr('Нет');
  if (type === 'date') {
    const s = String(v);
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00` : s);
    return Number.isNaN(d.getTime()) ? s : s.length > 10 ? d.toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' }) : d.toLocaleDateString(locale());
  }
  return typeof v === 'number' ? v.toLocaleString(locale(), { maximumFractionDigits: 10 }) : String(v);
};

function Table({ b, ...doing }: Doing & { b: Extract<PageBlock, { kind: 'table' }> }) {
  if (!b.rows.length) return <p className="hint">{b.empty ?? tr('Пока пусто')}</p>;
  const acts = b.rows.some((r) => r.buttons?.length);
  return (
    <div className="mp-wrap">
      <table className="mp-table">
        <thead><tr>{b.columns.map((c) => <th key={c.id} data-type={c.type}>{c.name}</th>)}{acts && <th aria-label={tr('Действия')} />}</tr></thead>
        <tbody>
          {b.rows.map((r, i) => (
            <tr key={i} data-tone={r.tone}>
              {b.columns.map((c, n) => <td key={c.id} data-type={c.type} data-name={c.name}>{n === 0 && r.link ? <Link href={r.link}>{show(r.cells[c.id], c.type) || tr('Открыть')}</Link> : show(r.cells[c.id], c.type)}</td>)}
              {acts && <td className="mp-acts">{r.buttons && <Buttons small items={r.buttons} {...doing} />}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Form({ b, act, busy }: Doing & { b: Extract<PageBlock, { kind: 'form' }> }) {
  const [values, setValues] = useState<RowData>((b.values ?? {}) as RowData);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const wrong: Record<string, string> = {};
    const ready: Record<string, Json> = {};
    for (const f of b.fields) {
      const v = f.type === 'number' || f.type === 'money' ? readNumber(values[f.id]) : (values[f.id] ?? null);
      if (f.required && (v === null || v === '' || (Array.isArray(v) && !v.length))) wrong[f.id] = tr('Заполните это поле');
      else if ((f.type === 'number' || f.type === 'money') && typeof v === 'string') wrong[f.id] = tr('Нужно число');
      ready[f.id] = v;
    }
    setErrors(wrong);
    if (!Object.keys(wrong).length) act(b.run, { ...(b.data && typeof b.data === 'object' && !Array.isArray(b.data) ? b.data : {}), ...ready });
  };
  return (
    <form className="form mp-form" noValidate onSubmit={submit}>
      {b.fields.map((f) => {
        const field: FieldDef = { ...f, options: f.options?.map((o) => ({ ...o, color: '' })) };
        return (
          <div key={f.id} className="input-field">
            <span>{f.name}{f.required && <i className="must" title={tr('Обязательно')}>*</i>}</span>
            <FieldInput field={field} value={values[f.id]} invalid={!!errors[f.id]} onChange={(v) => setValues((old) => ({ ...old, [f.id]: v }))} />
            {errors[f.id] ? <small className="form-error" role="alert">{errors[f.id]}</small> : f.hint && f.type !== 'bool' && <small className="hint">{f.hint}</small>}
          </div>
        );
      })}
      <div className="row"><button className="btn primary" disabled={busy}>{b.button}</button></div>
    </form>
  );
}

export function Blocks({ blocks, ...doing }: Doing & { blocks: PageBlock[] }) {
  return (
    <div className="mp-blocks" aria-busy={doing.busy}>
      {blocks.map((b, i) => (
        <section key={`${i}${b.kind}`}>
          {'title' in b && b.title && <h3>{b.title}</h3>}
          {b.kind === 'text' ? <div className="sb-text"><Markdown text={b.text} /></div>
            : b.kind === 'numbers' ? <dl className="mp-numbers">{b.items.map((x, n) => <div key={n} data-tone={x.tone}><dt>{x.label}</dt><dd>{typeof x.value === 'number' ? show(x.value) : x.value}</dd>{x.hint && <small>{x.hint}</small>}</div>)}</dl>
              : b.kind === 'table' ? <Table b={b} {...doing} />
                : b.kind === 'form' ? <Form b={b} {...doing} />
                  : <div className="row wrap"><Buttons items={b.items} {...doing} /></div>}
        </section>
      ))}
    </div>
  );
}
