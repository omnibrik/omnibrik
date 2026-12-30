// Пары валют с курсом, изменением за сутки и маленьким графиком. Наверху «Курсов» это избранное сотрудника, а в своём разделе меню тот же блок показывает выбранные пары.
import { ArrowRight, Plus, TriangleAlert, X } from 'lucide-react';
import { useState } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import { mainCurrency } from '@crm/shared/money';
import { api, useGet, useSend } from '../../app/api';
import { Dialog, IconButton } from '../../ui/kit';
import { ageText, query, rateText } from './data';
import { CurrencyPick } from './parts';
import './finance.css';

export interface CurrencyPair { from: string; to: string }
interface PairRow extends CurrencyPair { rate: number | null; hours: number | null; old: boolean; day: number | null; points: { at: string; rate: number }[] }

function Spark({ points }: { points: PairRow['points'] }) {
  if (points.length < 2) return <span className="spark" />;
  const [first, end] = [Date.parse(points[0].at), Date.now()];
  const values = points.map((p) => p.rate);
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const y = (r: number) => (high === low ? 14 : 26 - ((r - low) / (high - low)) * 24);
  const x = (at: string) => ((Date.parse(at) - first) / Math.max(1, end - first)) * 100;
  // Курс действует до следующего, поэтому линия ступенчатая.
  const line = points.map((p, i) => `${i ? `H${x(p.at).toFixed(1)}V` : `M0 `}${y(p.rate).toFixed(1)}`).join('');
  return <svg className="spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true"><path d={`${line}H100`} /></svg>;
}

function AddPair({ list, onSave, onClose }: { list: CurrencyPair[]; onSave: (list: CurrencyPair[]) => void; onClose: () => void }) {
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(mainCurrency());
  const same = !!from && from === to;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Избранная пара')}>
      <form className="fin-dialog" onSubmit={(e) => { e.preventDefault(); onSave([...list, { from: from!, to: to! }]); onClose(); }}>
        <div className="pair"><CurrencyPick label={tr('Из какой валюты')} value={from} onChange={setFrom} /><ArrowRight size={16} aria-hidden="true" /><CurrencyPick label={tr('В какую валюту')} value={to} onChange={setTo} /></div>
        {same && <p className="form-error">{tr('Выберите две разные валюты')}</p>}
        <div className="dialog-actions"><button className="btn primary" disabled={!from || !to || same}>{tr('Добавить')}</button></div>
      </form>
    </Dialog>
  );
}

/** pairs: какие пары показать. Без них: избранные того, кто смотрит, и их можно менять. */
export function RatePairs({ pairs, onOpen }: { pairs?: CurrencyPair[]; onOpen?: (pair: CurrencyPair) => void }) {
  const url = `/finance/pairs${query({ list: pairs?.map((p) => `${p.from}-${p.to}`).join(',') })}`;
  const { data, error } = useGet<{ pairs: PairRow[] }>(pairs && !pairs.length ? null : url, { refetchInterval: 60_000 });
  const [adding, setAdding] = useState(false);
  const save = useSend((list: CurrencyPair[]) => api.put('/finance/pairs', { pairs: list }), { refresh: ['/finance/pairs'] });
  if (error) return <p className="hint">{error.message}</p>;
  // Место под пары занято сразу, иначе таблица курсов уезжала бы вниз прямо из-под мыши.
  if (!data) return <div className="rate-pairs" data-wait aria-hidden="true" />;
  const plain = data.pairs.map(({ from, to }) => ({ from, to }));
  return (
    <div className="rate-pairs">
      {data.pairs.map((p) => {
        const body = (
          <>
            <span className="pair-name">{p.from} <ArrowRight size={12} aria-hidden="true" /> {p.to}</span>
            <b className="num-text">{p.rate === null ? tr('Нет курса') : rateText(p.rate)}</b>
            {/* Курс не хорош и не плох: рост для одного это падение для другого, поэтому без цвета. */}
            <small className="num-text">{p.day === null ? '' : tr('{sign}{n}% за сутки', { sign: p.day > 0 ? '+' : p.day < 0 ? '−' : '', n: Math.abs(p.day * 100).toLocaleString(locale(), { maximumFractionDigits: 2 }) })}</small>
            <Spark points={p.points} />
            <small data-stale={p.old || undefined}>{p.old && <TriangleAlert size={12} aria-hidden="true" />} {p.hours === null ? '' : ageText(p.hours)}</small>
          </>
        );
        return (
          <div key={`${p.from}-${p.to}`} className="panel pair-card">
            {onOpen ? <button type="button" className="pair-body" aria-label={tr('График {from} к {to}', { from: p.from, to: p.to })} onClick={() => onOpen(p)}>{body}</button> : <div className="pair-body">{body}</div>}
            {!pairs && <IconButton label={tr('Убрать пару {from} к {to}', { from: p.from, to: p.to })} onClick={() => save.mutate(plain.filter((x) => x.from !== p.from || x.to !== p.to))}><X size={14} /></IconButton>}
          </div>
        );
      })}
      {!pairs && data.pairs.length < 20 && <button type="button" className="pair-add" onClick={() => setAdding(true)}><Plus size={16} /> {data.pairs.length ? tr('Пара') : tr('Избранная пара: её курс будет всегда перед глазами')}</button>}
      {adding && <AddPair list={plain} onSave={(list) => save.mutate(list)} onClose={() => setAdding(false)} />}
    </div>
  );
}
