// Валюты: каталог всего мира, своя валюта и доля от другой.
import { Archive, Check, Pencil, Plus, RotateCcw, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { catalogItem, catalogName, currencyCatalog, currencyCountries, CURRENCY_GROUPS, searchCurrencies } from '@crm/shared/currencies';
import { locale, tr } from '@crm/shared/i18n';
import { mainCurrency, SHORT_LIST } from '@crm/shared/money';
import { api, useGet, useSend } from '../../app/api';
import { Dialog, IconButton, Loading, Radios, Select } from '../../ui/kit';
import { say } from '../../ui/toast';
import { BOOKS, type CurrencyRow } from './data';
import { CurrencyPick, Labeled } from './parts';

export function AddCurrencies({ onClose }: { onClose: () => void }) {
  const { data } = useGet<CurrencyRow[]>('/finance/currencies');
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [own, setOwn] = useState(false);
  const free = useMemo(() => {
    const have = new Set((data ?? []).filter((c) => !c.archived).map((c) => c.code));
    return currencyCatalog().filter((c) => !have.has(c.code));
  }, [data]);
  const add = useSend(() => api.post<{ added: string[] }>('/finance/currencies', { codes: [...picked] }), {
    refresh: BOOKS, onDone: (r) => { say(tr('Добавлено: {n} {n|валюта|валюты|валют}. Курсы появятся через несколько секунд', { n: r.added.length })); onClose(); },
  });
  if (own) return <CurrencyDialog row={null} onClose={onClose} />;
  const groups = [...CURRENCY_GROUPS.map((g) => ({ id: g.id, name: tr(g.name), codes: free.filter((c) => (g.kind ? c.kind === g.kind : g.codes.includes(c.code))).map((c) => c.code) })), { id: 'all', name: tr('Все сразу'), codes: free.map((c) => c.code) }].filter((g) => g.codes.length);
  const toggle = (codes: string[], on: boolean) => setPicked((s) => { const n = new Set(s); for (const c of codes) if (on) n.add(c); else n.delete(c); return n; });
  const shown = searchCurrencies(free, text);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Добавить валюты')} about={tr('Курсы к основной валюте придут сами и будут обновляться по расписанию.')}>
      {!data ? <Loading /> : (
        <form className="fin-dialog" onSubmit={(e) => { e.preventDefault(); if (picked.size) add.mutate(); }}>
          <label className="search-box"><Search size={16} aria-hidden="true" /><input className="input" type="search" autoFocus placeholder={tr('Название, страна или код')} aria-label={tr('Найти валюту')} value={text} onChange={(e) => setText(e.target.value)} /></label>
          {!text && (
            <div className="chips">
              {groups.map((g) => {
                const on = g.codes.every((c) => picked.has(c));
                return <button key={g.id} type="button" className="chip" aria-pressed={on} onClick={() => toggle(g.codes, !on)}>{g.name}<small>{g.codes.length}</small></button>;
              })}
            </div>
          )}
          <div className="currency-list" role="group" aria-label={tr('Валюты')}>
            {shown.map((c) => {
              const on = picked.has(c.code);
              const where = currencyCountries(c.code);
              return (
                <label key={c.code} className="currency-row" data-on={on || undefined}>
                  <input type="checkbox" checked={on} onChange={() => toggle([c.code], !on)} />
                  <b>{c.code}</b>
                  <span>{catalogName(c.code)}{where.length > 0 && <small>{where.slice(0, 4).join(', ')}{where.length > 4 && ` ${tr('и ещё {n}', { n: where.length - 4 })}`}</small>}</span>
                  {on && <Check size={15} aria-hidden="true" />}
                </label>
              );
            })}
            {!shown.length && <p className="hint fin-pad">{free.length ? tr('Такой валюты в каталоге нет.') : tr('Все валюты каталога уже включены.')} <button type="button" className="link" onClick={() => setOwn(true)}>{tr('Завести свою')}</button></p>}
          </div>
          <div className="dialog-actions spread">
            <button type="button" className="btn" onClick={() => setOwn(true)}>{tr('Своя валюта')}</button>
            <button className="btn primary" disabled={!picked.size || add.isPending}>{picked.size ? tr('Добавить {n} {n|валюту|валюты|валют}', { n: picked.size }) : tr('Добавить')}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** Своя валюта или правка включённой. */
export function CurrencyDialog({ row, onClose }: { row: CurrencyRow | null; onClose: () => void }) {
  const [v, set] = useState({ code: row?.code ?? '', name: row?.own ? row.name : '', symbol: row?.symbol ?? '', digits: String(row?.digits ?? 2) });
  const [mode, setMode] = useState<'rate' | 'peg'>(row ? (row.peg ? 'peg' : 'rate') : mainCurrency() ? 'peg' : 'rate');
  const [peg, setPeg] = useState({ base: row?.peg?.base ?? mainCurrency(), rate: row?.peg ? row.peg.rate.toLocaleString(locale(), { maximumFractionDigits: 12, useGrouping: false }) : '' });
  const facts = useGet<{ used: string | null; sums: boolean }>(row ? `/finance/currencies/${row.code}` : null).data;
  const known = !!catalogItem(v.code);
  const save = useSend(() => {
    const body = { name: v.name.trim() || null, symbol: v.symbol, ...(facts?.sums ? {} : { digits: Number(v.digits) }), ...(row?.main ? {} : { peg: mode === 'peg' ? peg : null }) };
    return row ? api.patch(`/finance/currencies/${row.code}`, body) : api.post('/finance/currencies', { ...body, code: v.code });
  }, { refresh: BOOKS, done: row ? tr('Сохранено') : tr('Валюта добавлена'), onDone: onClose });
  const e = save.error?.fields ?? {};
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={row ? tr('Валюта {code}', { code: row.code }) : tr('Своя валюта')} about={row ? undefined : tr('Например, баллы сотрудников или внутренняя монета. В ней можно платить, начислять и вести счёт.')}>
      <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        {!row && <Labeled name={tr('Код')} error={e.code} hint={tr('Латинские буквы и цифры, например BALL')}><input className="input" aria-label={tr('Код')} autoFocus value={v.code} onChange={(x) => set({ ...v, code: x.target.value.toUpperCase() })} /></Labeled>}
        <Labeled name={tr('Название')} error={e.name} hint={known ? tr('Пусто: «{name}» на языке каждого сотрудника', { name: catalogName(v.code) }) : undefined}><input className="input" aria-label={tr('Название')} value={v.name} onChange={(x) => set({ ...v, name: x.target.value })} /></Labeled>
        <div className="pair-fields">
          <Labeled name={tr('Знак')} error={e.symbol} hint={tr('Стоит после суммы. Пусто: будет код')}><input className="input" aria-label={tr('Знак')} value={v.symbol} onChange={(x) => set({ ...v, symbol: x.target.value })} /></Labeled>
          <Labeled name={tr('Знаков после запятой')} error={e.digits} hint={facts?.sums ? tr('Суммы уже есть, поэтому точность не меняется') : undefined}>
            {facts?.sums ? <span className="locked">{row!.digits}</span> : <Select label={tr('Знаков после запятой')} value={v.digits} onChange={(digits) => set({ ...v, digits })} options={Array.from({ length: 9 }, (_, i) => ({ value: String(i), label: String(i) }))} />}
          </Labeled>
        </div>
        {!row?.main && (
          <Radios label={tr('Откуда курс')} value={mode} onChange={setMode} options={[{ value: 'peg', label: tr('Доля от другой валюты'), hint: tr('Курс считается сам: сто баллов это всегда один доллар') }, { value: 'rate', label: tr('Из источника или вручную'), hint: tr('Как у остальных валют: в «Курсах»') }]} extra={{
            peg: <Labeled name={tr('Сколько стоит 1 {code}', { code: v.code || '…' })} error={e.peg ?? e.rate}><div className="quick-sum"><input className="input" inputMode="decimal" aria-label={tr('Сколько стоит единица')} placeholder="0,01" value={peg.rate} onChange={(x) => setPeg({ ...peg, rate: x.target.value })} /><CurrencyPick value={peg.base} onChange={(base) => setPeg({ ...peg, base })} not={row?.code} /></div></Labeled>,
          }} />
        )}
        <div className="dialog-actions"><button className="btn primary" disabled={(!row && (!v.code.trim() || (!known && !v.name.trim()))) || (row?.custom && !v.name.trim()) || (mode === 'peg' && !row?.main && (!peg.rate.trim() || !peg.base)) || save.isPending}>{row ? tr('Сохранить') : tr('Добавить валюту')}</button></div>
      </form>
    </Dialog>
  );
}

export function CurrencySection({ archived }: { archived: boolean }) {
  const { data } = useGet<CurrencyRow[]>('/finance/currencies');
  const [edit, setEdit] = useState<CurrencyRow | 'add' | null>(null);
  const [text, setText] = useState('');
  const [all, setAll] = useState(false);
  const act = useSend(({ code, to }: { code: string; to: 'archive' | 'restore' }) => api.post(`/finance/currencies/${code}/${to}`), { refresh: BOOKS, onDone: (_, x) => (x.to === 'archive' ? say(tr('Валюта {code} убрана', { code: x.code }), () => act.mutate({ code: x.code, to: 'restore' })) : say(tr('Валюта {code} возвращена', { code: x.code }))) });
  if (!data) return null;
  const live = data.filter((c) => archived || !c.archived);
  const long = live.length > SHORT_LIST;
  const found = text ? searchCurrencies(live, text) : live;
  const shown = long && !all && !text ? live.filter((c) => c.used || c.main || c.custom) : found;
  const about = (c: CurrencyRow) => [c.name, tr('{n} {n|знак|знака|знаков} после запятой', { n: c.digits }), c.main && tr('основная'), c.peg && tr('1 {code} = {rate} {base}', { code: c.code, rate: c.peg.rate, base: c.peg.base })].filter(Boolean).join(', ');
  return (
    <section className="fin-section">
      <div className="team-head"><h2>{tr('Валюты')}{long && <small className="hint"> {live.length}</small>}</h2><button type="button" className="btn small" onClick={() => setEdit('add')}><Plus size={15} /> {tr('Добавить валюты')}</button></div>
      {long && <label className="search-box"><Search size={16} aria-hidden="true" /><input className="input" type="search" placeholder={tr('Название, страна или код')} aria-label={tr('Найти валюту')} value={text} onChange={(e) => setText(e.target.value)} /></label>}
      <div className="panel">
        {shown.map((c) => (
          <div key={c.code} className="plain-row" data-off={c.archived || undefined}>
            <span><b>{c.code}</b><small>{about(c)}</small></span>
            <span className="row-tools">
              {c.archived ? <IconButton label={tr('Вернуть: {name}', { name: c.code })} onClick={() => act.mutate({ code: c.code, to: 'restore' })}><RotateCcw size={16} /></IconButton> : <>
                <IconButton label={tr('Изменить: {name}', { name: c.code })} onClick={() => setEdit(c)}><Pencil size={16} /></IconButton>
                {!c.main && <IconButton label={tr('Убрать: {name}', { name: c.code })} onClick={() => act.mutate({ code: c.code, to: 'archive' })}><Archive size={16} /></IconButton>}
              </>}
            </span>
          </div>
        ))}
        {!shown.length && <p className="hint fin-pad">{tr('Ничего не нашлось')}</p>}
        {long && !text && !all && shown.length < live.length && <button type="button" className="plain-row more-row" onClick={() => setAll(true)}>{tr('Показать ещё {n}, которыми пока не пользуются', { n: live.length - shown.length })}</button>}
      </div>
      {edit === 'add' && <AddCurrencies onClose={() => setEdit(null)} />}
      {edit && edit !== 'add' && <CurrencyDialog row={edit} onClose={() => setEdit(null)} />}
    </section>
  );
}
