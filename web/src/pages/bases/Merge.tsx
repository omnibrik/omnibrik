// Объединение похожих строк: значения рядом, выбор главной строки и того, что останется в каждом поле.
import { Combine, Search } from 'lucide-react';
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { isComputed, isCovered, isEmpty, type FieldDef, type Json } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { doubleFields, JOIN_TYPES } from '@crm/shared/match';
import { currencyOf } from '@crm/shared/money';
import { api, refresh, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { FieldValue, type Labels } from '../../ui/fields';
import { Dialog, Empty, Loading, Picker } from '../../ui/kit';
import { say } from '../../ui/toast';
import type { BaseInfo, Row } from './data';

export interface Double extends Row {
  title: string;
  /** Можно ли этому человеку менять и удалять строку. */
  can: boolean;
}
interface Card { title: string; row: Row; labels: Labels; can: { edit: boolean; remove: boolean } }
const OWNER = '@owner';
const BOTH = 'both';

/** Возвращает всё, что ушло к главной: последнее объединение отменяется первым. */
const undo = (baseId: string, others: string[]) => async () => {
  try {
    for (const id of [...others].reverse()) await api.post(`/rows/${id}/restore`);
    say(tr('Строки снова отдельно'));
  } catch (e) {
    say((e as Error).message);
  }
  await refresh(`/bases/${baseId}`, '/rows', `/data/bases/${baseId}`);
};

/** Одинаковы ли значения до последнего знака: у одного телефона в двух записях человек выбирает, какая останется. Закрытое точками сравнить нельзя, поэтому ответ «нет». */
const same = (f: FieldDef, rows: Row[]) => !isCovered(f) && new Set(rows.map(({ data }) => (JOIN_TYPES.includes(f.type) ? JSON.stringify([...((data[f.id] as Json[] | null) ?? [])].sort()) : JSON.stringify([data[f.id] ?? null, f.type === 'money' ? currencyOf(f, data) : null])))).size === 1;

export function MergeDialog({ base, rows, labels, onClose, onDone }: { base: BaseInfo; rows: Double[]; labels: Labels; onClose: () => void; onDone: (mainId: string) => void }) {
  const d = useDirectory();
  const free = rows.filter((r) => r.can);
  const [mainId, setMain] = useState(free[0]?.id ?? '');
  /** Что выбрал сам человек: поле → строка или «сложить всё». */
  const [picks, setPicks] = useState<Record<string, string>>({});
  const main = free.find((r) => r.id === mainId);
  // Главная стоит первой: остальные вливаются в неё по порядку.
  const list = main ? [main, ...free.filter((r) => r !== main)] : [];
  // Валюта всегда берётся из той же строки, что и сумма, отдельно её не выбирают.
  const coins = new Set(base.fields.map((f) => f.currencyField));
  const fields = base.fields.filter((f) => !isComputed(f) && !coins.has(f.id) && list.some((r) => !isEmpty(r.data[f.id])));
  const pickOf = (f: FieldDef): string => {
    if (picks[f.id]) return picks[f.id];
    const filled = list.filter((r) => !isEmpty(r.data[f.id]));
    return JOIN_TYPES.includes(f.type) && filled.length > 1 ? BOTH : (filled[0]?.id ?? mainId);
  };
  const owner = picks[OWNER] ?? mainId;
  const merge = useSend(async () => {
    const done: string[] = [];
    let left = '';
    let version = main!.version;
    try {
      for (const other of list.slice(1)) {
        const take: Record<string, 'main' | 'other' | 'both'> = {};
        for (const f of fields) {
          if (!base.writable.includes(f.id)) continue;
          const pick = pickOf(f);
          take[f.id] = pick === BOTH ? 'both' : pick === other.id ? 'other' : 'main';
        }
        const r = await api.post<{ row: Row }>(`/rows/${main!.id}/merge`, { other: other.id, take, owner: owner === other.id ? 'other' : 'main', version, otherVersion: other.version });
        version = r.row.version;
        done.push(other.id);
      }
    } catch (e) {
      // Часть строк уже объединилась: окно с прежними версиями повторить это не сможет, поэтому говорим, что вышло, и закрываемся.
      if (!done.length) throw e;
      left = (e as Error).message;
    } finally {
      await refresh(`/bases/${base.id}`, '/rows', `/data/bases/${base.id}`);
    }
    return { done, left };
  }, {
    onDone: ({ done, left }) => {
      const n = done.length + 1;
      say(left ? tr('Объединено строк: {n}. Остальные остались отдельно: {message}', { n, message: left }) : tr('Объединено строк: {n}', { n }), () => void undo(base.id, done)());
      onDone(mainId);
    },
  });
  const cell = (key: string, r: Double, content: ReactNode, on: boolean, may: boolean) => (
    <button key={r.id} type="button" className="merge-cell" role="radio" aria-checked={on} disabled={!may} onClick={() => setPicks((p) => ({ ...p, [key]: r.id }))}>
      {content ?? <span className="hint">{tr('пусто')}</span>}
    </button>
  );
  return (
    <Dialog open wide onOpenChange={onClose} title={tr('Объединить строки')} about={tr('Нажмите на значения, которые нужно оставить. Связи, заявки, обсуждение, файлы и история соберутся в главной строке, остальные уйдут в корзину на 30 дней. Оттуда объединение можно вернуть.')}>
      {list.length < 2 ? (
        <Empty title={tr('Эти строки объединить нельзя')} text={tr('Нужно право менять и удалять хотя бы две из них.')} />
      ) : (
        <>
          <div className="merge" style={{ '--rows': list.length } as CSSProperties}>
            <div className="merge-row merge-heads" role="radiogroup" aria-label={tr('Главная строка')}>
              <b>{tr('Главная строка')}</b>
              {list.map((r) => (
                <button key={r.id} type="button" className="merge-cell" role="radio" aria-checked={r === main} onClick={() => setMain(r.id)}>
                  <b>{r.title}</b>
                  <small>{tr('№ {no}, создана {date}', { no: r.no, date: new Date(r.createdAt).toLocaleDateString(locale()) })}</small>
                </button>
              ))}
            </div>
            {fields.map((f) => {
              const may = base.writable.includes(f.id);
              const pick = pickOf(f);
              const joins = JOIN_TYPES.includes(f.type);
              const one = same(f, list);
              return (
                <div key={f.id} className="merge-row" role="radiogroup" aria-label={f.name} data-same={one || undefined}>
                  <span>
                    {f.name}
                    {!may && <small>{tr('останется из главной')}</small>}
                    {joins && may && !one && <button type="button" className="link" aria-pressed={pick === BOTH} onClick={() => setPicks((p) => ({ ...p, [f.id]: BOTH }))}>{pick === BOTH ? tr('сложатся все') : tr('сложить все')}</button>}
                  </span>
                  {list.map((r) => cell(f.id, r, isEmpty(r.data[f.id]) ? null : <FieldValue plain field={f} value={r.data[f.id]} labels={labels} data={r.data} />, pick === BOTH ? !isEmpty(r.data[f.id]) : pick === r.id, may && !one))}
                </div>
              );
            })}
            {new Set(list.map((r) => `${r.ownerId} ${r.teamId}`)).size > 1 && (
              <div className="merge-row" role="radiogroup" aria-label={tr('Ответственный')}>
                <span>{tr('Ответственный')}</span>
                {list.map((r) => cell(OWNER, r, r.ownerId ? (d.user(r.ownerId)?.name ?? '…') : null, owner === r.id, true))}
              </div>
            )}
          </div>
          {free.length < rows.length && <p className="hint">{tr('Не показано строк, которые вам нельзя менять или удалять: {n}.', { n: rows.length - free.length })}</p>}
          {merge.error && <p className="form-error" role="alert">{Object.values(merge.error.fields)[0] ?? merge.error.message}</p>}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
            <button type="button" className="btn primary" disabled={merge.isPending} onClick={() => merge.mutate()}><Combine size={15} /> {merge.isPending ? tr('Объединяем…') : tr('Объединить {n} {n|строку|строки|строк}', { n: list.length })}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}

/** То же окно для строк, у которых известны только id: выбраны в таблице или найдены из карточки. */
export function MergeById({ base, ids, onClose, onDone }: { base: BaseInfo; ids: string[]; onClose: () => void; onDone: (mainId: string) => void }) {
  const [found, setFound] = useState<{ rows: Double[]; labels: Labels } | null>(null);
  const [error, setError] = useState('');
  const key = ids.join();
  useEffect(() => {
    let on = true;
    void Promise.all(key.split(',').map((id) => api.get<Card>(`/rows/${id}`))).then(
      (cards) => on && setFound({ rows: cards.map((c) => ({ ...c.row, title: c.title, can: c.can.edit && c.can.remove })), labels: Object.assign({}, ...cards.map((c) => c.labels)) }),
      (e: Error) => on && setError(e.message),
    );
    return () => { on = false; };
  }, [key]);
  if (found) return <MergeDialog base={base} rows={found.rows} labels={found.labels} onClose={onClose} onDone={onDone} />;
  return <Dialog open onOpenChange={onClose} title={tr('Объединить строки')}>{error ? <Empty title={tr('Строки не загрузились')} text={error} /> : <Loading />}</Dialog>;
}

export interface Similar { id: string; no: number; title: string; by: string[] }
/** Чем похожа: «совпадает телефон и почта». */
export const similarText = (x: Similar) => tr('№ {no}, совпадает: {fields}', { no: x.no, fields: x.by.map((n) => n.toLowerCase()).join(', ') });

/** Похожие строки по значениям, которые сейчас стоят в форме. Запрос уходит, только когда меняются поля, по которым идёт поиск. */
export function useSimilar(base: BaseInfo, values: Row['data'], except?: string): Similar[] {
  const typed = useMemo(() => {
    const own = doubleFields(base.fields, base.doubles).filter((f) => !isEmpty(values[f.id]));
    return own.length ? JSON.stringify(Object.fromEntries(own.map((f) => [f.id, values[f.id]]))) : '';
  }, [base, values]);
  const [found, setFound] = useState<{ typed: string; rows: Similar[] }>({ typed: '', rows: [] });
  useEffect(() => {
    if (!typed) return;
    let on = true;
    // Это подсказка: не нашлась или не открыта, значит, её просто нет.
    const timer = setTimeout(() => void api.post<{ rows: Similar[] }>(`/data/bases/${base.id}/similar`, { data: JSON.parse(typed), except: except ?? null }).then((r) => on && setFound({ typed, rows: r.rows }), () => {}), 350);
    return () => { on = false; clearTimeout(timer); };
  }, [typed, base.id, except]);
  return typed ? found.rows : [];
}

/** Из карточки: с какой строкой объединить эту. Сначала похожие, потом поиск по всей базе. */
export function MergeWith({ base, row, onClose, onDone }: { base: BaseInfo; row: Row; onClose: () => void; onDone: (mainId: string) => void }) {
  const [other, setOther] = useState<string | null>(null);
  const [text, setText] = useState('');
  const similar = useSimilar(base, row.data, row.id);
  const found = useGet<{ id: string; title: string }[]>(`/bases/${base.id}/lookup?q=${encodeURIComponent(text)}`);
  if (other) return <MergeById base={base} ids={[row.id, other]} onClose={onClose} onDone={onDone} />;
  return (
    <Dialog open onOpenChange={onClose} title={tr('С какой строкой объединить?')}>
      {similar.length > 0 && (
        <div className="input-field">
          <span>{tr('Похожие строки')}</span>
          <div className="panel">
            {similar.map((x) => <button key={x.id} type="button" className="similar-item" onClick={() => setOther(x.id)}><b>{x.title}</b><small>{similarText(x)}</small></button>)}
          </div>
        </div>
      )}
      <div className="input-field">
        <span><Search size={14} aria-hidden="true" /> {similar.length ? tr('Или найдите другую') : tr('Найдите её в базе')}</span>
        <Picker label={tr('Другая строка')} placeholder={tr('Название строки')} value={[]} options={(found.data ?? []).filter((r) => r.id !== row.id).map((r) => ({ value: r.id, label: r.title }))} onSearch={setText} loading={found.isFetching} onChange={([v]) => v && setOther(v)} />
      </div>
    </Dialog>
  );
}
