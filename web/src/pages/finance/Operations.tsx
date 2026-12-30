import { ArrowRight, ChevronLeft, ChevronRight, SlidersHorizontal } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { formatMoney } from '@crm/shared/money';
import { count } from '@crm/shared/plural';
import { LAST_DAY } from '@crm/shared/zone';
import { api, useGet, useSend } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { useDirectory } from '../../app/session';
import { Dialog, Empty, IconButton, Loading, Picker, Segmented, Select, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { addMonths, dayText, FIN, KIND, lastDay, localToday, query, rateText, thisMonth, useConvert, useRights, whenText, type Operation, type OperationsReply } from './data';
import { useCompany } from './company';
import { AmountInput, CurrencyPick, ExportLink, Head, Labeled, Note, Pick, Sum } from './parts';
import { rich } from '../../ui/rich';

type Kind = Operation['kind'];
const PAGE = 50;
/** Последний счёт в этом браузере: обычно вносят по одному и тому же. */
const LAST = 'crm-finance-account';

function PartnerPick({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const base = useDirectory().bases.find((b) => b.key === 'partners');
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const found = useGet<{ id: string; title: string }[]>(base ? `/bases/${base.id}/lookup?q=${encodeURIComponent(text)}` : null);
  if (!base) return null;
  const list = found.data ?? [];
  const options = [...(value && !list.some((r) => r.id === value) ? [{ value, label: name || '…' }] : []), ...list.map((r) => ({ value: r.id, label: r.title }))];
  return <Picker label={tr('Контрагент')} placeholder={tr('Не выбран')} value={value ? [value] : []} options={options} onSearch={setText} loading={found.isFetching} onChange={([v]) => { setName(list.find((r) => r.id === v)?.title ?? ''); onChange(v ?? null); }} />;
}

/** Быстрый ввод. После записи остаются дата, счёт и статья, курсор возвращается в сумму. */
function QuickEntry() {
  const d = useDirectory();
  const { many, company, name: companyName } = useCompany();
  const amountRef = useRef<HTMLDivElement>(null);
  const [kind, setKind] = useState<Kind>('expense');
  const [date, setDate] = useState(localToday());
  const [accountId, setAccount] = useState<string | null>(() => (d.account(localStorage.getItem(LAST)) ?? (d.accounts.length === 1 ? d.accounts[0] : null))?.id ?? null);
  const [toAccountId, setTo] = useState<string | null>(null);
  const [categories, setCategories] = useState<{ income: string | null; expense: string | null }>({ income: null, expense: null });
  const [amount, setAmount] = useState('');
  const [toAmount, setToAmount] = useState('');
  const [currency, setCurrency] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [more, setMore] = useState(false);
  const [extra, setExtra] = useState<{ teamId: string | null; projectId: string | null; partnerRowId: string | null }>({ teamId: null, projectId: null, partnerRowId: null });
  const [done, setDone] = useState<string[]>([]);
  const account = d.account(accountId);
  const target = kind === 'transfer' ? d.account(toAccountId) : undefined;
  const code = currency ?? account?.currency ?? null;
  const foreign = !!account && code !== account.currency;
  const across = !!target && !!account && target.currency !== account.currency;
  const preview = useConvert({ amount, from: code, to: across ? target!.currency : foreign ? account!.currency : null, date: date < localToday() ? date : null });
  const save = useSend(() => api.post<{ no: number; amount: number; unrated: boolean }>('/finance/operations', {
    kind, date, accountId, toAccountId: kind === 'transfer' ? toAccountId : null, amount, toAmount: across && toAmount ? toAmount : null, currency: code, categoryId: kind === 'transfer' ? null : categories[kind], comment, ...extra,
  }), {
    refresh: FIN,
    onDone: (r) => {
      setDone((x) => [r.unrated ? tr('№ {no}: {kind} {sum}, курса нет, в общий итог не вошла', { no: r.no, kind: KIND[kind].toLowerCase(), sum: formatMoney(r.amount, account!.currency) }) : tr('№ {no}: {kind} {sum}', { no: r.no, kind: KIND[kind].toLowerCase(), sum: formatMoney(r.amount, account!.currency) }), ...x].slice(0, 3));
      if (accountId) localStorage.setItem(LAST, accountId);
      setAmount('');
      setToAmount('');
      setComment('');
      amountRef.current?.querySelector('input')?.focus();
    },
  });
  // Набрали расход и не нажали «Записать»: в деньгах он не появится, об этом лучше спросить.
  useUnsaved(!!amount.trim() || !!comment.trim());
  const e = save.error?.fields ?? {};
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!save.isPending) save.mutate();
  };
  if (!d.accounts.length) return <Note tone="plain">{tr('Чтобы вносить операции, нужен хотя бы один счёт.')} <Link className="link" href="/finance/settings">{tr('Открыть настройки')}</Link></Note>;
  const all = d.accounts.map((a) => ({ id: a.id, name: a.name, companyId: a.companyId, hint: many ? `${a.currency}, ${companyName(a.companyId) ?? ''}` : a.currency }));
  // Перевод бывает и в другую свою компанию, а записывают операцию на счёт выбранной.
  const accounts = all.filter((a) => !company || a.companyId === company || a.id === accountId);
  return (
    <form className="quick" onSubmit={submit} aria-label={tr('Новая операция')}>
      <div className="quick-top">
        <Segmented label={tr('Вид операции')} value={kind} onChange={(k) => { setKind(k); save.reset(); }} options={[{ value: 'expense', label: tr('Расход') }, { value: 'income', label: tr('Доход') }, { value: 'transfer', label: tr('Перевод') }]} />
        <span className="hint quick-keys">{tr('Tab переходит дальше, Enter в сумме или комментарии записывает')}</span>
      </div>
      <div className="quick-grid">
        <Labeled name={tr('Дата')} error={e.date}><input className="input" type="date" aria-label={tr('Дата')} value={date} max={localToday()} onChange={(x) => setDate(x.target.value)} /></Labeled>
        <Labeled name={tr('Сумма')} error={e.amount} hint={foreign && preview.data ? tr('Это {sum}, курс {rate}', { sum: formatMoney(preview.data.amount, account!.currency), rate: rateText(preview.data.rate) }) : foreign && preview.error ? preview.error.message : undefined}>
          <div className="quick-sum" ref={amountRef}>
            <AmountInput value={amount} onChange={setAmount} code={null} invalid={!!e.amount} autoFocus />
            <CurrencyPick value={code} onChange={(c) => setCurrency(c === account?.currency ? null : c)} label={tr('Валюта суммы')} />
          </div>
        </Labeled>
        <Labeled name={kind === 'income' ? tr('На счёт') : tr('Со счёта')} error={e.accountId}><Pick label={tr('Счёт')} value={accountId} onChange={setAccount} options={accounts} placeholder={tr('Выберите счёт')} /></Labeled>
        {kind === 'transfer'
          ? <Labeled name={tr('На счёт')} error={e.toAccountId}><Pick label={tr('На какой счёт')} value={toAccountId} onChange={setTo} options={all.filter((a) => a.id !== accountId)} placeholder={tr('Выберите счёт')} /></Labeled>
          : <Labeled name={tr('Статья')} error={e.categoryId} hint={d.categories.some((c) => c.kind === kind) ? undefined : <>{tr('Статей пока нет.')} <Link className="link" href="/finance/settings">{tr('Создать')}</Link></>}><Pick label={tr('Статья')} value={categories[kind]} onChange={(v) => setCategories({ ...categories, [kind]: v })} options={d.categories.filter((c) => c.kind === kind)} placeholder={tr('Выберите статью')} /></Labeled>}
        {across && (
          <Labeled name={tr('Сколько пришло')} error={e.toAmount} hint={preview.data ? tr('По курсу {sum}. Впишите, сколько пришло на самом деле', { sum: formatMoney(preview.data.amount, target!.currency) }) : (preview.error?.message ?? tr('Пусто: посчитаем по курсу'))}>
            <AmountInput label={tr('Сколько пришло')} value={toAmount} onChange={setToAmount} code={target!.currency} invalid={!!e.toAmount} />
          </Labeled>
        )}
        <div className="quick-note" data-wide={(!across && !more) || undefined}><Labeled name={tr('Комментарий')} error={e.comment}><input className="input" aria-label={tr('Комментарий')} value={comment} maxLength={1000} onChange={(x) => setComment(x.target.value)} /></Labeled></div>
        {more && <Labeled name={tr('Команда')}><Pick label={tr('Команда')} value={extra.teamId} onChange={(teamId) => setExtra({ ...extra, teamId })} options={d.teams} /></Labeled>}
        {more && <Labeled name={tr('Проект')}><Pick label={tr('Проект')} value={extra.projectId} onChange={(projectId) => setExtra({ ...extra, projectId })} options={d.projects} /></Labeled>}
        {more && d.bases.some((b) => b.key === 'partners') && <Labeled name={tr('Контрагент')}><PartnerPick value={extra.partnerRowId} onChange={(partnerRowId) => setExtra({ ...extra, partnerRowId })} /></Labeled>}
      </div>
      <div className="quick-foot">
        <button className="btn primary" disabled={!amount.trim() || !accountId || save.isPending}>{tr('Записать')}</button>
        <button type="button" className="link" onClick={() => { if (more) setExtra({ teamId: null, projectId: null, partnerRowId: null }); setMore(!more); }}>{more ? tr('Убрать команду, проект и контрагента') : tr('Команда, проект, контрагент')}</button>
        <span className="hint" role="status">{done[0] && tr('Записана {done}', { done: done[0] })}</span>
      </div>
    </form>
  );
}

function OperationCard({ op, main, onClose }: { op: Operation; main: string | null; onClose: () => void }) {
  const { operate } = useRights();
  const { many, name: companyName } = useCompany();
  const [reason, setReason] = useState('');
  const cancel = useSend(() => api.post(`/finance/operations/${op.id}/cancel`, { reason }), { refresh: FIN, onDone: () => { onClose(); say(tr('Операция № {no} отменена', { no: op.no })); } });
  const facts: [string, React.ReactNode][] = [
    [tr('Компания'), many && [op.companyId, op.kind === 'transfer' && op.toCompanyId !== op.companyId && op.toCompanyId].filter(Boolean).map((x) => companyName(x as string)).filter(Boolean).join(' → ')],
    [tr('Дата'), dayText(op.date)], [op.kind === 'income' ? tr('На счёт') : tr('Со счёта'), op.account], [tr('На счёт'), op.toAccount && (op.toAmount === null ? op.toAccount : rich('{account}, пришло {sum}', { sum: <Sum v={op.toAmount} c={op.toCurrency} /> }, { account: op.toAccount }))],
    [tr('Платили в другой валюте'), op.origAmount !== null && rich('{sum} по курсу {rate}', { sum: <Sum v={op.origAmount} c={op.origCurrency} /> }, { rate: rateText(op.rate ?? 0) })],
    [main ? tr('В {currency}', { currency: main }) : tr('В основной валюте'), op.currency !== main && (op.mainAmount === null ? tr('Не посчитано: в тот день не было курса') : <Sum v={op.mainAmount} c={main} />)],
    [tr('Статья'), op.category], [tr('Команда'), op.team], [tr('Проект'), op.project], [tr('Контрагент'), op.partner], [tr('Комментарий'), op.comment], [tr('Заявка'), op.requestId && <Link href={`/requests/${op.requestId}`}>{tr('№ {requestNo}', { requestNo: op.requestNo ?? '' })}</Link>],
    [tr('Внёс'), `${op.author ?? tr('Система')}, ${whenText(op.createdAt)}`], [tr('Отменена'), op.cancelledAt && `${op.cancelledBy ?? ''}, ${whenText(op.cancelledAt)}: ${op.cancelReason}`],
  ];
  return (
    <Dialog open side onOpenChange={(o) => !o && onClose()} title={tr('{kind} № {no}', { kind: KIND[op.kind], no: op.no })}>
      <p className="big-sum" data-off={!!op.cancelledAt || undefined}><Sum v={op.amount} c={op.currency} /></p>
      <dl className="facts-list">{facts.filter(([, v]) => v).map(([k, v], i) => <div key={i}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {operate && !op.cancelledAt && (op.closed ? <p className="hint">{tr('Месяц закрыт, поэтому отменить операцию нельзя.')}</p> : (
        <form className="card-block form" onSubmit={(e) => { e.preventDefault(); cancel.mutate(); }}>
          <h3>{tr('Отменить операцию')}</h3>
          <p className="hint">{tr('Проведённая операция не меняется. Отменённая останется в списке зачёркнутой, вместе с причиной.')}</p>
          <Labeled name={tr('Причина')} error={cancel.error?.fields.reason}><input className="input" aria-label={tr('Причина')} value={reason} onChange={(e) => setReason(e.target.value)} /></Labeled>
          <button className="btn danger" disabled={!reason.trim() || cancel.isPending}>{tr('Отменить операцию')}</button>
        </form>
      ))}
    </Dialog>
  );
}

const periods = () => {
  const m = thisMonth();
  const p = addMonths(m, -1);
  return { month: { from: `${m}-01`, to: lastDay(m) }, last: { from: `${p}-01`, to: lastDay(p) }, year: { from: `${m.slice(0, 4)}-01-01`, to: `${m.slice(0, 4)}-12-31` }, all: { from: '', to: '' } };
};
type PeriodKey = keyof ReturnType<typeof periods>;

export function Operations() {
  const d = useDirectory();
  const { operate } = useRights();
  const { company, many, name: companyName } = useCompany();
  const search = useSearch();
  const [, go] = useLocation();
  const f = Object.fromEntries(new URLSearchParams(search)) as Record<string, string | undefined>;
  const set = (patch: Record<string, string | null | undefined>) => go(`/finance/operations${query({ ...f, offset: undefined, ...patch })}`, { replace: true });
  const offset = Number(f.offset ?? 0);
  const [text, setText] = useState(f.text ?? '');
  const [open, setOpen] = useState<Operation | null>(null);
  const extra = ['teamId', 'projectId', 'partnerRowId', 'min', 'max', 'kind', 'unrated', 'cancelled'].filter((k) => f[k]).length;
  const [more, setMore] = useState(extra > 0);
  useEffect(() => {
    if (text === (f.text ?? '')) return;
    const timer = setTimeout(() => set({ text }), 300);
    return () => clearTimeout(timer);
  }, [text]);
  const filters = query({ ...f, offset: undefined, company });
  const { data, error, isPlaceholderData } = useGet<OperationsReply>(`/finance/operations${query({ ...f, company, limit: PAGE, offset })}`, { placeholderData: (old) => old });
  const all = periods();
  const period = (Object.keys(all) as PeriodKey[]).find((k) => all[k].from === (f.from ?? '') && all[k].to === (f.to ?? '')) ?? 'own';
  const fill = useSend(() => api.post<{ filled: number }>('/finance/operations/fill'), { refresh: FIN, onDone: (r) => say(r.filled ? tr('Посчитано: {n} {n|операция|операции|операций}', { n: r.filled }) : tr('На даты этих операций курса всё ещё нет')) });
  const none = { id: 'none', name: tr('Не указано') };
  const filtered = Object.keys(f).some((k) => k !== 'offset');
  return (
    <div className="page fin">
      <Head byCompany title={tr('Операции')} actions={<ExportLink url={`/finance/operations/export${filters}`} />} />
      {operate && <QuickEntry />}
      <div className="fin-filters">
        <Select<PeriodKey | 'own'> label={tr('Период')} value={period} onChange={(k) => k !== 'own' && set(all[k])} options={[{ value: 'all', label: tr('За всё время') }, { value: 'month', label: tr('Этот месяц') }, { value: 'last', label: tr('Прошлый месяц') }, { value: 'year', label: tr('Этот год') }, ...(period === 'own' ? [{ value: 'own' as const, label: `${f.from ? dayText(f.from) : '…'} – ${f.to ? dayText(f.to) : '…'}` }] : [])]} />
        <Pick label={tr('Счёт')} placeholder={tr('Все счета')} value={f.accountId} onChange={(accountId) => set({ accountId })} options={d.accounts.filter((a) => !company || a.companyId === company).map((a) => ({ id: a.id, name: a.name, hint: many ? companyName(a.companyId) : undefined }))} />
        <Pick label={tr('Статья')} placeholder={tr('Все статьи')} value={f.categoryId} onChange={(categoryId) => set({ categoryId })} options={[...d.categories, none]} />
        <input className="input" type="search" placeholder={tr('Номер, комментарий, контрагент')} aria-label={tr('Найти операцию')} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="button" className="btn" aria-expanded={more} onClick={() => setMore(!more)}><SlidersHorizontal size={16} /> {tr('Условия')}{extra > 0 && `: ${extra}`}</button>
      </div>
      {more && (
        <div className="fin-filters more">
          <Labeled name={tr('С даты')}><input className="input" type="date" max={LAST_DAY} aria-label={tr('С даты')} value={f.from ?? ''} onChange={(e) => set({ from: e.target.value })} /></Labeled>
          <Labeled name={tr('По дату')}><input className="input" type="date" max={LAST_DAY} aria-label={tr('По дату')} value={f.to ?? ''} onChange={(e) => set({ to: e.target.value })} /></Labeled>
          <Labeled name={tr('Вид')}><Pick label={tr('Вид')} placeholder={tr('Любой')} value={f.kind} onChange={(kind) => set({ kind })} options={Object.entries(KIND).map(([id, name]) => ({ id, name }))} /></Labeled>
          <Labeled name={tr('Команда')}><Pick label={tr('Команда')} placeholder={tr('Любая')} value={f.teamId} onChange={(teamId) => set({ teamId })} options={[...d.teams, none]} /></Labeled>
          <Labeled name={tr('Проект')}><Pick label={tr('Проект')} placeholder={tr('Любой')} value={f.projectId} onChange={(projectId) => set({ projectId })} options={[...d.projects, none]} /></Labeled>
          {d.bases.some((b) => b.key === 'partners') && <Labeled name={tr('Контрагент')}><PartnerPick value={f.partnerRowId ?? null} onChange={(partnerRowId) => set({ partnerRowId })} /></Labeled>}
          <Labeled name={tr('Сумма от')}><input className="input" type="number" min={0} aria-label={tr('Сумма от')} defaultValue={f.min} onBlur={(e) => set({ min: e.target.value })} /></Labeled>
          <Labeled name={tr('Сумма до')}><input className="input" type="number" min={0} aria-label={tr('Сумма до')} defaultValue={f.max} onBlur={(e) => set({ max: e.target.value })} /></Labeled>
          <div className="fin-toggles">
            <Toggle on={f.cancelled === '0'} onChange={(on) => set({ cancelled: on ? '0' : null })}>{tr('Без отменённых')}</Toggle>
            <Toggle on={f.unrated === '1'} onChange={(on) => set({ unrated: on ? '1' : null })}>{tr('Только без курса')}</Toggle>
          </div>
        </div>
      )}
      {error && <Empty title={tr('Операции не загрузились')} text={error.message} />}
      {!data && !error && <Loading />}
      {data && data.total === 0 && <Empty title={filtered ? tr('Ничего не нашлось') : tr('Операций пока нет')} text={filtered ? tr('Попробуйте убрать часть условий.') : tr('Внесите первую в форме выше: сумма, счёт, статья и Enter.')}>{filtered && <button type="button" className="btn" onClick={() => { setText(''); go('/finance/operations'); }}>{tr('Сбросить условия')}</button>}</Empty>}
      {data && data.total > 0 && (
        <div data-old={isPlaceholderData || undefined} className="fin-list">
          <div className="fin-totals">
            <span>{count(data.total, ['операция', 'операции', 'операций'])}</span>
            <span>{rich('Доходы {sum}', { sum: <Sum v={data.totals.income} c={data.main} strong /> })}</span>
            <span>{rich('Расходы {sum}', { sum: <Sum v={data.totals.expense} c={data.main} strong /> })}</span>
            {data.totals.byCurrency.some((x) => x.currency !== data.main) && <span className="hint">{tr('По валютам: {list}', { list: data.totals.byCurrency.map((x) => [x.income && `+${formatMoney(x.income, x.currency)}`, x.expense && `−${formatMoney(x.expense, x.currency)}`].filter(Boolean).join(' ')).join('; ') })}</span>}
          </div>
          {data.totals.missing > 0 && <Note>{tr('В итог не вошло: {n} {n|операция|операции|операций} без курса.', { n: data.totals.missing })} {operate && <button type="button" className="link" disabled={fill.isPending} onClick={() => fill.mutate()}>{tr('Посчитать, если курс уже есть')}</button>}</Note>}
          <div className="panel">
            {data.items.map((o) => (
              <button key={o.id} type="button" className="op-row" data-off={!!o.cancelledAt || undefined} onClick={() => setOpen(o)}>
                <span className="op-date"><b>{dayText(o.date)}</b><small>{tr('№ {no}', { no: o.no })}</small></span>
                <span className="op-what">
                  <b>{o.kind === 'transfer' ? <>{o.account} <ArrowRight size={13} aria-label={tr('на')} /> {o.toAccount}</> : (o.category ?? tr('Без статьи'))}</b>
                  <small>{[o.kind !== 'transfer' && o.account, many && !company && [companyName(o.companyId), o.toCompanyId !== o.companyId && companyName(o.toCompanyId)].filter(Boolean).join(' → '), o.partner, o.team, o.project, o.comment].filter(Boolean).join(' · ')}</small>
                  {o.cancelledAt && <small className="op-why">{tr('Отменена: {cancelReason}', { cancelReason: o.cancelReason ?? '' })}</small>}
                </span>
                <span className="op-sum" data-kind={o.kind}>
                  <span className="num-text">{o.kind === 'income' ? '+' : o.kind === 'expense' ? '−' : ''}{formatMoney(o.amount, o.currency)}</span>
                  <small>{o.kind === 'transfer' ? (o.toAmount !== null && o.toCurrency !== o.currency ? formatMoney(o.toAmount, o.toCurrency) : tr('Перевод')) : o.currency !== data.main ? (o.mainAmount === null ? tr('нет курса') : `≈ ${formatMoney(o.mainAmount, data.main)}`) : ''}</small>
                </span>
              </button>
            ))}
          </div>
          {data.total > PAGE && (
            <div className="pager">
              <IconButton label={tr('Новее')} disabled={!offset} onClick={() => set({ offset: String(Math.max(0, offset - PAGE)) })}><ChevronLeft size={18} /></IconButton>
              <span>{tr('{from}–{to} из {total}', { from: offset + 1, to: Math.min(offset + PAGE, data.total), total: data.total })}</span>
              <IconButton label={tr('Старее')} disabled={offset + PAGE >= data.total} onClick={() => set({ offset: String(offset + PAGE) })}><ChevronRight size={18} /></IconButton>
            </div>
          )}
        </div>
      )}
      {open && <OperationCard op={open} main={data?.main ?? null} onClose={() => setOpen(null)} />}
    </div>
  );
}
