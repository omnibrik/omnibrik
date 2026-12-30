// Общие части экранов задачи и заявки: сроки, копирование, список значений, история.
import { Copy } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { isCovered, isEmpty, kindOf, toHuman, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { currencyOf, digitsOf, toMajor } from '@crm/shared/money';
import type { RequestDetail } from '@crm/shared/runtime';
import type { DirectoryView } from '../../app/session';
import { useDirectory } from '../../app/session';
import { FieldValue, type Labels } from '../../ui/fields';
import { say } from '../../ui/toast';

// ——— Время ———

export function useNow(every = 30_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}
/** «3 ч 20 мин», «2 дня 5 ч». */
export function span(ms: number): string {
  const min = Math.floor(Math.abs(ms) / 60_000);
  if (min < 1) return tr('меньше минуты');
  if (min < 60) return tr('{min} мин', { min });
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? tr('{h} ч {m} мин', { h, m: min % 60 }) : tr('{h} ч', { h });
  const n = Math.floor(h / 24);
  return h < 72 && h % 24 ? tr('{n} {n|день|дня|дней} {h} ч', { n, h: h % 24 }) : tr('{n} {n|день|дня|дней}', { n });
}
export const when = (at: string): string => {
  const d = new Date(at);
  return d.toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
};

export function Due({ at, now }: { at: string | null; now: number }) {
  if (!at) return <span className="tk-due">{tr('Без срока')}</span>;
  const left = new Date(at).getTime() - now;
  const tone = left < 0 ? 'late' : left < 3_600_000 ? 'soon' : undefined;
  return (
    <time className="tk-due" data-tone={tone} dateTime={at} title={tr('Срок: {when}', { when: when(at) })}>
      {left >= 0 ? tr('Осталось {left}', { left: span(left) }) : left > -60_000 ? tr('Срок только что прошёл') : tr('Просрочено на {left}', { left: span(left) })}
    </time>
  );
}

// ——— Копирование ———

export async function copy(text: string, done = tr('Скопировано')): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Без https браузер не даёт доступа к буферу, остаётся старый способ.
    const back = document.activeElement as HTMLElement | null;
    const box = document.createElement('textarea');
    box.value = text;
    box.style.cssText = 'position:fixed;opacity:0';
    (back?.closest('[role=dialog]') ?? document.body).append(box);
    box.select();
    const ok = document.execCommand('copy');
    box.remove();
    back?.focus();
    if (!ok) return say(tr('Браузер не дал скопировать. Выделите текст и нажмите Ctrl+C'));
  }
  say(done);
}
const plainNumber = (n: number, digits = 12) => n.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: digits });
/** Значение в том виде, в каком его вставляют в другой сервис: числа без пробелов и знака валюты. */
export function copyText(field: FieldDef, value: Json | undefined, data: RowData, labels: Labels, d: DirectoryView): string {
  if (isEmpty(value)) return '';
  const type = kindOf(field);
  if (type === 'money' && typeof value === 'number') {
    const code = currencyOf(field, data);
    return plainNumber(toMajor(value, code), digitsOf(code));
  }
  if (type === 'number' && typeof value === 'number') return plainNumber(value);
  if (type === 'date') return new Date(`${String(value).slice(0, 10)}T00:00:00`).toLocaleDateString(locale());
  if (type === 'datetime') return new Date(String(value)).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' });
  if (type === 'bool') return value ? tr('Да') : tr('Нет');
  if (type === 'user') return d.user(String(value))?.name ?? '';
  if (type === 'team') return d.team(String(value))?.name ?? '';
  if (type === 'link') return (value as Json[]).map((id) => labels[String(id)] ?? '').filter(Boolean).join(', ');
  // Файл открывают, а не копируют; у справочников хранится внутренний номер.
  if (type === 'file' || field.pick) return '';
  return String(toHuman(field, value, data) ?? '');
}

/** Поля и значения. Каждое значение копируется одной кнопкой. */
export function DataList({ fields, data, labels = {} }: { fields: FieldDef[]; data: RowData; labels?: Labels }) {
  const d = useDirectory();
  return (
    <dl className="tk-data">
      {fields.filter((f) => !isEmpty(data[f.id])).map((f) => {
        // У скрытого свои кнопки: копия идёт через сервер и попадает в журнал.
        const text = isCovered(f) ? '' : copyText(f, data[f.id], data, labels, d);
        return (
          <div key={f.id}>
            <dt>{f.name}</dt>
            <dd>
              <span><FieldValue field={f} value={data[f.id]} labels={labels} data={data} /></span>
              {text && (
                <button type="button" className="icon-btn" aria-label={tr('Скопировать: {name}', { name: f.name })} title={tr('Скопировать')} onClick={() => void copy(text)}>
                  <Copy size={14} />
                </button>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export const Block = ({ title, children }: { title: ReactNode; children: ReactNode }) => (
  <section className="tk-block">
    <h2>{title}</h2>
    {children}
  </section>
);

// ——— Заявка ———

export const STATUS: Record<RequestDetail['status'], { name: string; color: string }> = {
  active: { name: tr('В работе'), color: 'blue' },
  done: { name: tr('Закончена'), color: 'green' },
  failed: { name: tr('Закрыта с отказом'), color: 'red' },
  cancelled: { name: tr('Отменена'), color: 'slate' },
  error: { name: tr('Остановлена ошибкой'), color: 'red' },
};

type Log = RequestDetail['log'];
/** Пересчёт валюты в момент сделки: сумма, результат и курс, который больше не меняется. */
export function Converts({ log }: { log: Log }) {
  const list = log.filter((l) => l.kind === 'convert').reverse();
  if (!list.length) return null;
  return (
    <Block title={tr('Пересчёт по курсу')}>
      <ul className="tk-converts">
        {list.map((l, i) => (
          <li key={i}>
            <b>{l.text}</b>
            <small>{tr('Курс зафиксирован {when}', { when: when(l.at) })}</small>
          </li>
        ))}
      </ul>
    </Block>
  );
}

const TONE: Record<string, string> = { done: 'green', approved: 'green', row_done: 'green', rejected: 'red', error: 'red', late: 'red', cancelled: 'red', return_to: 'gold', return: 'gold', stuck: 'orange' };
export function LogList({ log, short }: { log: Log; short?: number }) {
  const [all, setAll] = useState(!short);
  const list = [...log].reverse();
  return (
    <>
      <ol className="tk-log">
        {(all ? list : list.slice(0, short)).map((l, i) => (
          <li key={list.length - i}>
            <i className="dot" data-color={TONE[l.kind] ?? 'slate'} />
            <div>
              <p>{l.text.replace('?: ', '? ')}</p>
              {l.comment && <blockquote>{l.comment}</blockquote>}
              {l.output && <pre className="tk-output" aria-label={tr('Вывод кода')}>{l.output.join('\n')}</pre>}
              <small>{when(l.at)}{l.person && ` · ${l.person}`}</small>
            </div>
          </li>
        ))}
      </ol>
      {!all && list.length > short! && <button type="button" className="link" onClick={() => setAll(true)}>{tr('Показать всю историю')}</button>}
    </>
  );
}
