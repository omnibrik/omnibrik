// Расчёт калькулятора на экране: формулы считаются сразу в браузере, строки с кодом считает сервер.
import { Copy } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { calculateNow, hasCode, lineField, type CalcResult, type CalculatorDef } from '@crm/shared/calculator';
import { exprRefs } from '@crm/shared/expr';
import { isEmpty, parseValue, type Json, type RowData } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { findRate, type RateBook } from '@crm/shared/money';
import { api, useGet } from '../../app/api';
import { useDirectory } from '../../app/session';
import { FieldValue } from '../../ui/fields';
import { copy, copyText } from '../tasks/parts';
import './calculators.css';

export interface Answer extends CalcResult {
  /** Вывод кода и время работы приходят только тем, кто собирает калькуляторы. */
  log?: string[];
  ms?: number;
}
export interface Calculated {
  answer: Answer | null;
  /** Обязательные поля, которые ещё не заполнены. */
  missing: string[];
  /** Что не так с набранным: { id поля: причина }. */
  wrong: Record<string, string>;
  busy: boolean;
  failed: string;
}

/** Набранное в виде для хранения. Валюты читаются первыми: от них зависит точность сумм. */
export function readInput(def: CalculatorDef, data: RowData): { clean: RowData; wrong: Record<string, string>; missing: string[] } {
  const clean: RowData = {};
  const wrong: Record<string, string> = {};
  for (const f of [...def.fields].sort((a, b) => Number(b.type === 'currency') - Number(a.type === 'currency'))) {
    const r = parseValue(f, data[f.id], { ...data, ...clean });
    if (!r.ok) wrong[f.id] = r.error;
    else if (!isEmpty(r.value)) clean[f.id] = r.value!;
  }
  return { clean, wrong, missing: def.fields.filter((f) => f.required && !(f.id in wrong) && isEmpty(clean[f.id])).map((f) => f.name) };
}

const PAUSE = 300;
/** remote: кто считает строки с кодом. Пока человек печатает, сервер не беспокоим. */
export function useCalculated(def: CalculatorDef, data: RowData, remote: ((clean: RowData) => Promise<Answer>) | null): Calculated {
  const rates = useGet<RateBook>('/rates');
  const { clean, wrong, missing } = useMemo(() => readInput(def, data), [def, data]);
  const coded = hasCode(def);
  const ready = !missing.length && !Object.keys(wrong).length;
  const key = JSON.stringify([def, clean]);
  const local = useMemo(() => {
    const book = rates.data;
    if (coded || !ready || (!book && !rates.error)) return null;
    return calculateNow(def, clean, { rate: (from, to, set) => (from === to ? 1 : book ? findRate(book, from, to, set) : null) });
    // Описание и данные целиком входят в key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, coded, ready, rates.data, rates.error]);
  const [reply, setReply] = useState<{ key: string; answer: Answer | null; failed: string } | null>(null);
  useEffect(() => {
    if (!coded || !ready || !remote) return;
    let stale = false;
    const timer = setTimeout(() => {
      remote(clean).then(
        (answer) => !stale && setReply({ key, answer, failed: '' }),
        (e: Error) => !stale && setReply({ key, answer: null, failed: e.message }),
      );
    }, PAUSE);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, coded, ready, !remote]);
  if (!coded) return { answer: local, missing, wrong, busy: ready && !local, failed: '' };
  const fresh = reply?.key === key;
  // Прошлый ответ остаётся на экране, пока считается новый: числа не мигают.
  return { answer: ready ? (reply?.answer ?? null) : null, missing, wrong, busy: ready && !!remote && !fresh, failed: fresh ? reply.failed : '' };
}

/** На экране курсу хватает четырёх знаков. Копируется точное значение. */
const short = (v: Json | undefined) => (typeof v === 'number' ? v.toLocaleString(locale(), { maximumFractionDigits: Math.abs(v) >= 1 ? 4 : 8 }) : String(v));

/** Строки расчёта: главное крупно, остальное списком. all: показать и промежуточные. */
export function Results({ def, state, all }: { def: CalculatorDef; state: Calculated; all?: boolean }) {
  const d = useDirectory();
  const { answer, missing, busy, failed, wrong } = state;
  const lines = def.lines.filter((l) => all || l.show !== 'hidden');
  const near = answer?.values ?? {};
  const broken = new Set(lines.filter((l) => answer?.errors[l.id]).map((l) => l.id));
  const line = (l: CalculatorDef['lines'][number]) => {
    const field = lineField(l);
    // Причина пишется один раз, у строки, где всё началось. Остальные просто остаются без значения.
    const follows = (l.code ? l.code.inputs.map((x) => x.ref) : exprRefs(l.expr)).some((ref) => broken.has(ref));
    const error = follows ? undefined : answer?.errors[l.id];
    const text = answer && !error ? copyText(field, near[l.id], near, {}, d) : '';
    return (
      <div key={l.id} data-hidden={l.show === 'hidden' || undefined}>
        <dt>{l.name || tr('Без названия')}{l.show === 'hidden' && <small>{tr('не показывается')}</small>}</dt>
        <dd>
          {error ? <span className="calc-error">{error}</span> : <span className="calc-value">{!answer || isEmpty(near[l.id]) ? '—' : l.type === 'number' ? short(near[l.id]) : <FieldValue field={field} value={near[l.id]} data={near} />}</span>}
          {text && <button type="button" className="icon-btn" aria-label={tr('Скопировать: {name}', { name: l.name })} title={tr('Скопировать')} onClick={() => void copy(text)}><Copy size={14} /></button>}
        </dd>
        {l.hint && <dd className="hint">{l.hint}</dd>}
      </div>
    );
  };
  const big = lines.filter((l) => l.show === 'big');
  const rest = lines.filter((l) => l.show !== 'big');
  const note = failed || (Object.keys(wrong).length ? tr('Исправьте отмеченные поля') : missing.length ? tr('Заполните: {list}', { list: missing.join(', ') }) : busy && !answer ? tr('Считаем…') : '');
  return (
    <div className="calc-results" aria-live="polite" aria-busy={busy || undefined}>
      {big.length > 0 && <dl className="calc-big">{big.map(line)}</dl>}
      {rest.length > 0 && <dl className="calc-rest">{rest.map(line)}</dl>}
      {note && <p className={failed ? 'calc-error' : 'hint'}>{note}</p>}
    </div>
  );
}
/** Результат сохранённого калькулятора. version: прошлая версия, на которой держится процесс. */
export function CalculatorResults({ def, data, id, version }: { def: CalculatorDef; data: RowData; id: string; version?: number }) {
  const state = useCalculated(def, data, (clean) => api.post<Answer>(`/calculators/${id}/run`, { data: clean, ...(version ? { version } : {}) }));
  return <Results def={def} state={state} />;
}
