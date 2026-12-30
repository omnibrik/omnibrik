import { ArrowLeftRight, Plus, RefreshCw, RotateCcw, Search, Settings2, TriangleAlert } from 'lucide-react';
import { useRef, useState } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Link } from 'wouter';
import { searchCurrencies } from '@crm/shared/currencies';
import { decimalText, parseNumber } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { formatMoney, SHORT_LIST } from '@crm/shared/money';
import { api, useGet, useSend } from '../../app/api';
import { Chips, Dialog, Empty, IconButton, Loading, Radios, Segmented, Select, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { ageText, BOOKS, dayText, localToday, query, rateText, useConvert, whenText, type RateCell, type RateSetRow, type RatesReply } from './data';
import { AddCurrencies } from './Currencies';
import { AmountInput, CurrencyPick, Head, Labeled, Note } from './parts';
import { RatePairs, type CurrencyPair } from './RatePairs';
import { Sources } from './Sources';
import { rich } from '../../ui/rich';

const EVERY = [{ value: '10', label: tr('Каждые 10 минут') }, { value: '30', label: tr('Каждые полчаса') }, { value: '60', label: tr('Раз в час') }, { value: '360', label: tr('Раз в 6 часов') }, { value: '1440', label: tr('Раз в день') }];

function SetDialog({ set, data, onClose }: { set: RateSetRow | null; data: RatesReply; onClose: () => void }) {
  const live = data.sets.filter((s) => !s.archived);
  const [name, setName] = useState(set?.name ?? '');
  const [mode, setMode] = useState<'manual' | 'auto' | 'parent'>(set?.parentId ? 'parent' : set?.sources.length ? 'auto' : set ? 'manual' : 'parent');
  const [sources, setSources] = useState<string[]>(set?.sources ?? []);
  const [every, setEvery] = useState(String(set?.everyMinutes ?? 60));
  const [parentId, setParent] = useState<string | null>(set?.parentId ?? live.find((s) => s.key === 'main')?.id ?? null);
  const [markup, setMarkup] = useState(decimalText(set?.markup ?? 1));
  const k = parseNumber(markup);
  const body = { name, parentId: mode === 'parent' ? parentId : null, sources: mode === 'auto' ? sources : [], everyMinutes: Number(every), markup: mode === 'parent' ? (k ?? 0) : 0 };
  const save = useSend(() => (set ? api.patch(`/finance/rate-sets/${set.id}`, body) : api.post('/finance/rate-sets', body)), { refresh: BOOKS, done: set ? tr('Сохранено') : tr('Набор создан'), onDone: onClose });
  const restore = useSend((id: string) => api.post(`/finance/rate-sets/${id}/restore`), { refresh: BOOKS });
  const archive = useSend((id: string) => api.post(`/finance/rate-sets/${id}/archive`), { refresh: BOOKS, onDone: (_, id) => { onClose(); say(tr('Набор в архиве'), () => restore.mutate(id)); } });
  const e = save.error?.fields ?? {};
  const names = sources.map((s) => data.providers.find((p) => p.id === s)?.name);
  const parent = live.find((s) => s.id === parentId);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={set ? tr('Набор «{name}»', { name: set.name }) : tr('Новый набор курсов')}>
      <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <Labeled name={tr('Название')} error={e.name}><input className="input" aria-label={tr('Название')} autoFocus={!set} value={name} onChange={(x) => setName(x.target.value)} /></Labeled>
        <Radios label={tr('Откуда берётся курс')} value={mode} onChange={setMode} options={[
          { value: 'auto', label: tr('Обновляется сам'), hint: tr('Курс присылает поставщик по расписанию') }, { value: 'parent', label: tr('Считается от другого набора'), hint: tr('Например, продажа дороже основного на 2 %') }, { value: 'manual', label: tr('Вводим вручную') },
        ]} extra={{
          auto: <>
            <Chips options={data.providers.map((p) => ({ value: p.id, label: p.name }))} value={sources} onChange={(next) => setSources([...sources.filter((s) => next.includes(s)), ...next.filter((s) => !sources.includes(s))])} />
            {names.length > 1 && <p className="hint">{tr('Сначала {names}. Чего у него нет, берём дальше: {list}.', { names: names[0] ?? '', list: names.slice(1).join(', ') })}</p>}
            {sources.map((s) => data.providers.find((p) => p.id === s)).map((p) => p && <p key={p.id} className="hint">{p.about}{p.site && <>. <a href={p.site} target="_blank" rel="noopener noreferrer" className="src">{tr('Источник')}</a></>}</p>)}
            {sources.some((s) => data.providers.find((p) => p.id === s)?.own) && <p className="hint">{tr('У своих источников срок задан в них самих, остальные обновляются так:')}</p>}
            <Select label={tr('Как часто обновлять')} value={every} onChange={setEvery} options={EVERY.some((x) => x.value === every) ? EVERY : [...EVERY, { value: every, label: tr('Каждые {every} минут', { every }) }]} />
          </>,
          parent: <>
            <Select label={tr('От какого набора')} value={parentId} onChange={setParent} options={live.filter((s) => s.id !== set?.id).map((s) => ({ value: s.id, label: s.name }))} />
            <Labeled name={tr('Наценка, %')} error={e.markup} hint={parent && k !== null ? tr('Если «{name}» 100, здесь будет {rate}. Скидка пишется с минусом', { name: parent.name, rate: rateText(100 + k) }) : undefined}><input className="input" inputMode="decimal" aria-label={tr('Наценка в процентах')} value={markup} onChange={(x) => setMarkup(x.target.value)} /></Labeled>
          </>,
        }} />
        <div className="dialog-actions spread">
          {set && set.key !== 'main' && <button type="button" className="btn" disabled={archive.isPending} onClick={() => archive.mutate(set.id)}>{tr('В архив')}</button>}
          <button className="btn primary" disabled={!name.trim() || (mode === 'auto' && !sources.length) || (mode === 'parent' && (!parentId || k === null)) || save.isPending}>{set ? tr('Сохранить') : tr('Создать набор')}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** Ячейка с курсом. Нажатие превращает её в поле ввода. */
function Cell({ cell, set, code, main, flip, may }: { cell: RateCell | null; set: RateSetRow; code: string; main: string; flip: boolean; may: boolean }) {
  const show = (r: number) => (flip ? 1 / r : r);
  const [text, setText] = useState<string | null>(null);
  const [ask, setAsk] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const save = useSend((sure: boolean) => {
    const n = parseNumber(text ?? '');
    return api.put('/finance/rates', { setId: set.id, code, rate: n && flip ? 1 / n : (n ?? text), sure });
  }, { refresh: BOOKS, onDone: () => { setText(null); setAsk(null); button.current?.focus(); } });
  const reset = useSend(() => api.post('/finance/rates/reset', { setId: set.id, code }), { refresh: BOOKS, done: tr('Снова считается с наценкой') });
  const [one, other] = flip ? [main, code] : [code, main];
  const submit = () => {
    if (text === null) return;
    if (!text.trim() || (cell && rateText(show(cell.rate)) === text.trim())) return setText(null);
    save.mutate(false, { onError: (e) => e.code === 'jump' && setAsk(e.message) });
  };
  if (text !== null) {
    return (
      <td className="rate-cell">
        <span className="rate-edit">
          <input className="input" inputMode="decimal" autoFocus aria-label={tr('1 {one} в {other}, {name}', { one, other, name: set.name })} aria-invalid={save.isError || undefined} value={text} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)}
            onBlur={() => !ask && submit()} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } if (e.key === 'Escape') setText(null); }} />
          <small>1 {one} = … {other}</small>
        </span>
        <Dialog open={!!ask} onOpenChange={(o) => { if (!o) { setAsk(null); setText(null); } }} title={tr('Проверьте курс')} about={ask ?? undefined}>
          <p>{tr('Было 1 {one} = {rate} {other}, станет {text} {other}.', { one, rate: cell ? rateText(show(cell.rate)) : '…', other, text })}</p>
          <div className="dialog-actions"><button type="button" className="btn" onClick={() => { setAsk(null); setText(null); }}>{tr('Отмена')}</button><button type="button" className="btn primary" disabled={save.isPending} onClick={() => save.mutate(true)}>{tr('Всё верно, записать')}</button></div>
        </Dialog>
      </td>
    );
  }
  const from = cell && (cell.source ?? (cell.author ? tr('Вручную, {author}', { author: cell.author }) : tr('Вручную')));
  const date = cell && (cell.hours !== null && cell.hours >= 24 ? ageText(cell.hours) : cell.asOf ? dayText(cell.asOf) : cell.checkedAt ? whenText(cell.checkedAt) : '');
  const value = <><b className="num-text">{cell ? rateText(show(cell.rate)) : tr('Нет курса')}</b>{cell && <small data-stale={cell.stale || undefined}>{cell.stale && <TriangleAlert size={12} aria-hidden="true" />} {cell.stale ? tr('Устарел: {date}', { date: date ?? '' }) : date}</small>}{cell && <small>{set.parentId && !cell.own ? tr('По наценке') : cell.peg ? tr('{rate} от {base}', { rate: cell.peg.rate, base: cell.peg.base }) : from}</small>}</>;
  // Доля считается сама: её меняют в настройках валюты.
  return (
    <td className="rate-cell">
      {may && !(cell?.peg && !set.parentId) ? <button ref={button} type="button" className="rate-btn" aria-label={tr('Изменить курс {code}, {name}', { code, name: set.name })} onClick={() => setText(cell ? rateText(show(cell.rate)) : '')}>{value}</button> : <span className="rate-btn">{value}</span>}
      {may && set.parentId && cell?.own && <IconButton label={tr('Убрать свой курс и считать с наценкой')} onClick={() => reset.mutate()}><RotateCcw size={14} /></IconButton>}
    </td>
  );
}

function History({ data, pair, onPair }: { data: RatesReply; pair: CurrencyPair; onPair: (pair: CurrencyPair) => void }) {
  const live = data.sets.filter((s) => !s.archived);
  const [setId, setSet] = useState(live.find((s) => s.key === 'main')?.id ?? live[0].id);
  const [days, setDays] = useState('30');
  const from = new Date(Date.now() - Number(days) * 86_400_000).toISOString().slice(0, 10);
  const { data: h, isPlaceholderData } = useGet<{ points: { at: string; rate: number; source: string | null; author: string | null }[] }>(pair.from === pair.to ? null : `/finance/rates/history${query({ setId, base: pair.from, quote: pair.to, from, to: localToday() })}`, { placeholderData: (old) => old });
  const flip = (h?.points.at(-1)?.rate ?? 1) < 0.1;
  const [one, other] = flip ? [pair.to, pair.from] : [pair.from, pair.to];
  const list = (h?.points ?? []).map((p) => ({ ...p, t: Date.parse(p.at), rate: flip ? 1 / p.rate : p.rate }));
  // Курс действует до следующего, поэтому линия ступенчатая и доходит до сегодня.
  const line = list.length ? [...list, { ...list.at(-1)!, t: Date.now() }] : [];
  return (
    <section className="fin-section" id="history">
      <h2>{tr('Как менялся курс')}</h2>
      <div className="fin-filters rates-flow">
        <div className="pair"><CurrencyPick label={tr('Из какой валюты')} value={pair.from} onChange={(from) => onPair({ ...pair, from })} /><IconButton label={tr('Поменять местами')} onClick={() => onPair({ from: pair.to, to: pair.from })}><ArrowLeftRight size={17} /></IconButton><CurrencyPick label={tr('В какую валюту')} value={pair.to} onChange={(to) => onPair({ ...pair, to })} /></div>
        <Select label={tr('Набор')} value={setId} onChange={setSet} options={live.map((s) => ({ value: s.id, label: s.name }))} />
        <Segmented label={tr('Период')} value={days} onChange={setDays} options={[{ value: '30', label: tr('30 дней') }, { value: '90', label: tr('90 дней') }, { value: '365', label: tr('Год') }]} />
      </div>
      {pair.from === pair.to ? <p className="hint">{tr('Выберите две разные валюты')}</p> : h && !list.length && <p className="hint">{tr('За это время курса {from} к {to} не было.', { from: pair.from, to: pair.to })}</p>}
      {list.length > 0 && (
        <div className="rate-history" data-old={isPlaceholderData || undefined}>
          <div className="panel chart" aria-hidden="true">
            <p className="hint">{tr('1 {one} в {other}', { one, other })}</p>
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={line} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--line)" />
                <XAxis dataKey="t" type="number" scale="time" domain={[Date.parse(from), Date.now()]} tickFormatter={(t) => new Date(t).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })} tickLine={false} axisLine={false} tick={{ fill: 'var(--ink-2)', fontSize: 12.5 }} minTickGap={40} allowDataOverflow />
                <YAxis domain={['auto', 'auto']} tickFormatter={(v) => Number(v).toLocaleString(locale(), { maximumSignificantDigits: 5 })} tickLine={false} axisLine={false} width={64} tick={{ fill: 'var(--ink-2)', fontSize: 12.5 }} />
                <Tooltip cursor={{ stroke: 'var(--line-2)' }} content={({ active, payload }) => (active && payload?.length ? <div className="chart-tip"><p><b className="num-text">{rateText(Number(payload[0].value))}</b> {other}</p><p>{whenText(new Date(payload[0].payload.t).toISOString())}</p></div> : null)} />
                <Line dataKey="rate" type="stepAfter" stroke="var(--chart-in)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" dot={list.length < 12 ? { r: 4, fill: 'var(--chart-in)', stroke: 'var(--surface)', strokeWidth: 2 } : false} activeDot={{ r: 5, stroke: 'var(--surface)', strokeWidth: 2 }} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="table-wrap history-table">
            <table className="fin-table"><thead><tr><th>{tr('Когда')}</th><th className="r">1 {one}</th><th>{tr('Откуда')}</th></tr></thead>
              <tbody>{[...list].reverse().slice(0, 100).map((p) => <tr key={p.at}><td>{whenText(p.at)}</td><td className="r num-text">{rateText(p.rate)}</td><td>{p.source ?? p.author ?? tr('Вручную')}</td></tr>)}</tbody></table>
          </div>
        </div>
      )}
    </section>
  );
}

function Calculator({ data }: { data: RatesReply }) {
  const live = data.sets.filter((s) => !s.archived);
  const [amount, setAmount] = useState('100');
  const [from, setFrom] = useState(data.currencies[0] ?? data.main!);
  const [to, setTo] = useState(data.main!);
  const [set, setSet] = useState(live.find((s) => s.key === 'main')?.id ?? null);
  const r = useConvert({ amount, from, to, set });
  return (
    <section className="panel calc">
      <h2>{tr('Калькулятор обмена')}</h2>
      <div className="calc-row">
        <Labeled name={tr('Отдаём')}><div className="quick-sum"><AmountInput value={amount} onChange={setAmount} code={null} label={tr('Сколько отдаём')} /><CurrencyPick value={from} onChange={setFrom} label={tr('Из какой валюты')} /></div></Labeled>
        <IconButton label={tr('Поменять местами')} onClick={() => { setFrom(to); setTo(from); }}><ArrowLeftRight size={17} /></IconButton>
        <Labeled name={tr('Получаем')}><CurrencyPick value={to} onChange={setTo} label={tr('В какую валюту')} /></Labeled>
        <Labeled name={tr('По набору')}><Select label={tr('Набор курсов')} value={set} onChange={setSet} options={live.map((s) => ({ value: s.id, label: s.name }))} /></Labeled>
      </div>
      <p className="calc-result" role="status">{r.error ? <span className="hint">{r.error.message}</span> : r.data && amount.trim() ? <><b className="num-text">{formatMoney(r.data.amount, to)}</b><span className="hint">1 {from} = {rateText(r.data.rate)} {to}</span></> : <span className="hint">{tr('Введите сумму')}</span>}</p>
    </section>
  );
}

/** Когда курс считается старым и что тогда делать. */
function OldRates({ rules }: { rules: RatesReply['rules'] }) {
  const [hours, setHours] = useState(String(rules.maxAgeHours ?? 24));
  const save = useSend((next: RatesReply['rules']) => api.put('/finance/rate-rules', next), { refresh: BOOKS, done: tr('Сохранено') });
  const own = rules.maxAgeHours !== null;
  return (
    <section className="fin-section">
      <h2>{tr('Когда курс считается старым')}</h2>
      <p className="hint">{tr('О старом курсе валюты, которой вы пользуетесь, система сама напишет финансистам.')}</p>
      <div className="final-pay form">
        <Radios label={tr('Когда курс считается старым')} value={own ? 'own' : 'usual'} onChange={(v) => save.mutate({ ...rules, maxAgeHours: v === 'own' ? Number(hours) || 24 : null })} options={[
          { value: 'usual', label: tr('Как обычно'), hint: tr('Через двое суток, если его присылает источник, и через неделю, если вводят вручную') }, { value: 'own', label: tr('Задать самим') },
        ]} extra={{
          own: <Labeled name={tr('Через сколько часов')} error={save.error?.fields.maxAgeHours}><input className="input short" inputMode="numeric" aria-label={tr('Через сколько часов')} value={hours} onChange={(e) => setHours(e.target.value.replace(/\D/g, '').slice(0, 4))} onBlur={() => Number(hours) && Number(hours) !== rules.maxAgeHours && save.mutate({ ...rules, maxAgeHours: Number(hours) })} /></Labeled>,
        }} />
        <Toggle on={rules.block} onChange={(block) => save.mutate({ ...rules, block })}>{tr('Не проводить операции по старому курсу')}</Toggle>
      </div>
    </section>
  );
}

export function Rates() {
  const [every, setEvery] = useState(false);
  const { data, error } = useGet<RatesReply>(`/finance/rates${every ? '?all=1' : ''}`, { placeholderData: (old) => old });
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<CurrencyPair | null>(null);
  const [edit, setEdit] = useState<RateSetRow | 'new' | null>(null);
  const [flips, setFlips] = useState<Record<string, boolean>>({});
  const update = useSend((id: string) => api.post<{ changed: string[]; doubts: string[]; unknown: string[]; error: string | null }>(`/finance/rate-sets/${id}/update`), {
    refresh: BOOKS,
    onDone: (r) => say(r.error ? tr('Обновились не все курсы, причина выше таблицы') : r.doubts.length ? tr('Есть курсы, которые нужно проверить') : r.changed.length ? tr('Обновлено: {n} {n|курс|курса|курсов}', { n: r.changed.length }) : tr('Курсы свежие, изменений нет')),
  });
  const decide = useSend(({ d, accept }: { d: RatesReply['doubts'][number]; accept: boolean }) => api.post('/finance/rates/doubt', { setId: d.setId, code: d.code, rate: d.rate, accept }), { refresh: BOOKS, done: tr('Готово') });
  if (error) return <Empty title={tr('Курсы не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  if (!data.main) return <div className="page fin"><Head title={tr('Курсы')} /><Empty title={tr('Сначала выберите основную валюту')} text={tr('Курс показывает, сколько основной валюты стоит единица другой.')}><Link className="btn as-link" href="/finance">{tr('Выбрать')}</Link></Empty></div>;
  const live = data.sets.filter((s) => !s.archived);
  const auto = live.filter((s) => s.sources.length);
  const setName = (id: string) => live.find((s) => s.id === id)?.name ?? '';
  const provider = (id: string) => data.providers.find((p) => p.id === id);
  const flipOf = (code: string) => flips[code] ?? live.some((s) => (data.cells[s.id]?.[code]?.rate ?? 1) < 0.1);
  const known = data.currencies.find((c) => live.some((s) => data.cells[s.id]?.[c]));
  const shown = searchCurrencies(data.currencies.map((code) => ({ code })), text).map((c) => c.code);
  const pair = picked ?? (known ? { from: known, to: data.main } : null);
  return (
    <div className="page fin">
      <Head title={tr('Курсы')} about={auto.length ? rich('Источники: {list}. Курсы справочные', { list: [...new Set(auto.flatMap((s) => s.sources))].map((id, i) => <span key={id}>{i > 0 && ', '}{provider(id)?.site ? <a href={provider(id)!.site!} target="_blank" rel="noopener noreferrer">{provider(id)!.name}</a> : provider(id)?.name}</span>) }) : tr('Курсы вводятся вручную. Чтобы они обновлялись сами, откройте настройку набора')} actions={data.mayChange && <>
        <button type="button" className="btn" onClick={() => setAdding(true)}><Plus size={16} /> {tr('Добавить валюты')}</button>
        <button type="button" className="btn" onClick={() => setEdit('new')}><Plus size={16} /> {tr('Создать набор')}</button>
        {auto.length > 0 && <button type="button" className="btn primary" disabled={update.isPending} onClick={() => auto.forEach((s) => update.mutate(s.id))}><RefreshCw size={16} /> {update.isPending ? tr('Обновляем…') : tr('Обновить сейчас')}</button>}
      </>} />
      {live.filter((s) => s.error).map((s) => <Note key={s.id} tone="danger">{tr('«{name}» не обновился полностью: {error}. Действуют прежние курсы, система попробует ещё раз {when}.', { name: s.name, error: s.error ?? '', when: s.nextAt ? whenText(s.nextAt) : tr('позже') })}</Note>)}
      {data.doubts.map((d) => (
        <Note key={d.setId + d.code}>
          <span>{tr('{source} прислал для {code} курс {rate} {main}, а сейчас в наборе «{setId}» {rate2}. Это слишком резкий скачок, поэтому он ждёт проверки.', { source: d.source, code: d.code, rate: rateText(d.rate), main: data.main ?? '', setId: setName(d.setId), rate2: rateText(d.oldRate) })}</span>
          {data.mayRate && <span className="note-actions"><button type="button" className="btn small" disabled={decide.isPending} onClick={() => decide.mutate({ d, accept: false })}>{tr('Оставить прежний')}</button><button type="button" className="btn small" disabled={decide.isPending} onClick={() => decide.mutate({ d, accept: true })}>{tr('Принять новый')}</button></span>}
        </Note>
      ))}
      <RatePairs onOpen={(p) => { setPicked({ from: p.from, to: p.to }); document.getElementById('history')?.scrollIntoView({ behavior: 'smooth' }); }} />
      {data.currencies.length > SHORT_LIST && <label className="search-box"><Search size={16} aria-hidden="true" /><input className="input" type="search" placeholder={tr('Название, страна или код')} aria-label={tr('Найти валюту')} value={text} onChange={(e) => setText(e.target.value)} /></label>}
      <div className="table-wrap rates-wrap" data-long={data.currencies.length > SHORT_LIST || undefined}>
        <table className="fin-table rates-table">
          <thead><tr><th>{tr('Валюта')}</th>{live.map((s) => (
            <th key={s.id}><span className="set-head"><span>{s.name}<small>{s.parentId ? tr('от «{name}» {percent} %', { name: setName(s.parentId), percent: `${s.markup >= 0 ? '+' : '−'}${Math.abs(s.markup).toLocaleString(locale())}` }) : s.sources.length ? (s.updatedAt ? tr('Обновлён {when}', { when: whenText(s.updatedAt) }) : tr('Ждёт обновления')) : tr('Вручную')}</small></span>{data.mayChange && <IconButton label={tr('Настроить набор «{name}»', { name: s.name })} onClick={() => setEdit(s)}><Settings2 size={16} /></IconButton>}</span></th>
          ))}</tr></thead>
          <tbody>{shown.map((code) => {
            const flip = flipOf(code);
            return (
              <tr key={code}>
                <th scope="row"><span className="rate-code"><span><b>{code}</b><small>{tr('1 {main} в {code}', { main: (flip ? data.main : code) ?? '', code: (flip ? code : data.main) ?? '' })}</small></span><IconButton label={tr('Показать наоборот: 1 {code}', { code: (flip ? code : data.main) ?? '' })} onClick={() => setFlips({ ...flips, [code]: !flip })}><ArrowLeftRight size={15} /></IconButton></span></th>
                {live.map((s) => <Cell key={`${s.id}${flip}`} cell={data.cells[s.id]?.[code] ?? null} set={s} code={code} main={data.main!} flip={flip} may={data.mayRate} />)}
              </tr>
            );
          })}</tbody>
        </table>
        {!shown.length && <p className="hint fin-pad">{text ? tr('Ничего не нашлось') : tr('Кроме основной, валют пока нет. Добавьте их кнопкой «Добавить валюты».')}</p>}
      </div>
      {data.hidden > 0 && <p className="rates-more"><button type="button" className="link" onClick={() => setEvery(true)}>{tr('Показать ещё {n} {n|валюту|валюты|валют}, которыми пока не пользуются', { n: data.hidden })}</button></p>}
      {every && <p className="rates-more"><button type="button" className="link" onClick={() => { setEvery(false); setText(''); }}>{tr('Оставить только те, что в ходу')}</button></p>}
      {data.mayChange && <Sources />}
      <Calculator data={data} />
      {pair && <History data={data} pair={pair} onPair={setPicked} />}
      {data.mayChange && <OldRates key={String(data.rules.maxAgeHours)} rules={data.rules} />}
      {adding && <AddCurrencies onClose={() => setAdding(false)} />}
      {edit && <SetDialog set={edit === 'new' ? null : edit} data={data} onClose={() => setEdit(null)} />}
    </div>
  );
}
