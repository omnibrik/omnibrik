// Схемы оплаты: сами схемы живут в настройках финансов, а кому какая назначена, видно в разделе «Зарплата».
import { Archive, Pencil, Plus, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import { formatMoney, mainCurrency, toMajor } from '@crm/shared/money';
import { LAST_DAY } from '@crm/shared/zone';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { ConfirmButton, Dialog, IconButton, Segmented, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { dayText, FIN, localToday, useRights, type PayScheme, type PayTerm } from './data';
import { AmountInput, CurrencyPick, Labeled, Pick } from './parts';

export const useSchemes = () => useGet<{ hours: boolean; levels: boolean; schemes: PayScheme[] }>('/finance/pay-schemes').data;
type Kind = 'monthly' | 'hourly' | 'both';
const kindOf = (s: { monthly: boolean; hourly: boolean }): Kind => (s.monthly && s.hourly ? 'both' : s.hourly ? 'hourly' : 'monthly');
const kindName = (k: Kind) => ({ monthly: tr('Оклад'), hourly: tr('За час'), both: tr('Оклад и часы') })[k];
const typed = (minor: number | null, currency: string | null) => (minor === null ? '' : toMajor(minor, currency).toLocaleString(locale(), { maximumFractionDigits: 8, useGrouping: false }));

function SchemeDialog({ scheme, hours, onClose }: { scheme: PayScheme | null; hours: boolean; onClose: () => void }) {
  const [name, setName] = useState(scheme?.name ?? '');
  const [kind, setKind] = useState<Kind>(scheme ? kindOf(scheme) : hours ? 'hourly' : 'monthly');
  const [rate, setRate] = useState(typed(scheme?.rate ?? null, scheme?.currency ?? null));
  const [currency, setCurrency] = useState(scheme?.currency ?? mainCurrency());
  const body = { name, monthly: kind !== 'hourly', hourly: kind !== 'monthly', rate: kind === 'monthly' ? null : rate.trim() || null, currency };
  const save = useSend(() => (scheme ? api.patch(`/finance/pay-schemes/${scheme.id}`, body) : api.post('/finance/pay-schemes', body)), { refresh: FIN, done: tr('Сохранено'), onDone: onClose });
  const e = save.error?.fields ?? {};
  const kinds: Kind[] = hours || kind !== 'monthly' ? ['hourly', 'both', 'monthly'] : ['monthly'];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={scheme ? tr('Схема оплаты') : tr('Новая схема оплаты')}>
      <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <Labeled name={tr('Название')} error={e.name}><input className="input" aria-label={tr('Название')} autoFocus={!scheme} value={name} onChange={(x) => setName(x.target.value)} /></Labeled>
        <Labeled name={tr('За что платим')} error={e.monthly} hint={kind === 'hourly' ? tr('Ставка часа умножается на одобренные часы за месяц') : kind === 'both' ? tr('Оклад из карточки сотрудника и сверху одобренные часы') : tr('Оклад из карточки сотрудника')}>
          <Segmented label={tr('За что платим')} value={kind} onChange={setKind} options={kinds.map((value) => ({ value, label: kindName(value) }))} />
        </Labeled>
        {kind !== 'monthly' && <Labeled name={tr('Ставка за час')} error={e.rate ?? e.currency} hint={tr('Подставится, когда вы назначите схему. У каждого сотрудника её можно изменить')}><div className="quick-sum"><AmountInput label={tr('Ставка за час')} value={rate} onChange={setRate} code={null} invalid={!!e.rate} /><CurrencyPick value={currency} onChange={setCurrency} /></div></Labeled>}
        <div className="dialog-actions"><button className="btn primary" disabled={!name.trim() || save.isPending}>{scheme ? tr('Сохранить') : tr('Создать схему')}</button></div>
      </form>
    </Dialog>
  );
}

/** В настройках финансов. Пока учёта времени нет, выбирать не из чего: всем платят оклад. */
export function PaySchemes() {
  const data = useSchemes();
  const [edit, setEdit] = useState<PayScheme | 'new' | null>(null);
  const act = useSend(({ id, to }: { id: string; to: 'archive' | 'restore' }) => api.post(`/finance/pay-schemes/${id}/${to}`), { refresh: FIN, onDone: (_, x) => (x.to === 'archive' ? say(tr('Схема в архиве'), () => act.mutate({ id: x.id, to: 'restore' })) : undefined) });
  if (!data || (!data.hours && !data.schemes.length)) return null;
  return (
    <section className="fin-section">
      <div className="team-head"><h2>{tr('Схемы оплаты')}</h2><button type="button" className="btn small" onClick={() => setEdit('new')}><Plus size={15} /> {tr('Создать схему')}</button></div>
      <p className="hint">{data.hours ? tr('Без схемы человек получает оклад из карточки. Назначают схемы в разделе «Зарплата».') : tr('Учёт времени не подключён, поэтому оплата за час не считается.')}</p>
      {data.schemes.length > 0 && <div className="panel">
        {data.schemes.map((s) => (
          <div key={s.id} className="plain-row" data-off={s.archived || undefined}>
            <span><b>{s.name}</b><small>{kindName(kindOf(s))}{s.rate !== null && `, ${tr('{sum} за час', { sum: formatMoney(s.rate, s.currency) })}`}. {s.people ? tr('Назначена: {n} {n|человек|человека|человек}', { n: s.people }) : tr('Пока никому не назначена')}</small></span>
            <span className="row-tools">
              {s.archived ? <IconButton label={tr('Вернуть: {name}', { name: s.name })} onClick={() => act.mutate({ id: s.id, to: 'restore' })}><RotateCcw size={16} /></IconButton> : <>
                <IconButton label={tr('Изменить: {name}', { name: s.name })} onClick={() => setEdit(s)}><Pencil size={16} /></IconButton>
                <IconButton label={tr('В архив: {name}', { name: s.name })} onClick={() => act.mutate({ id: s.id, to: 'archive' })}><Archive size={16} /></IconButton>
              </>}
            </span>
          </div>
        ))}
      </div>}
      {edit && <SchemeDialog scheme={edit === 'new' ? null : edit} hours={data.hours} onClose={() => setEdit(null)} />}
    </section>
  );
}

function TermDialog({ schemes, levels, onClose }: { schemes: PayScheme[]; levels: boolean; onClose: () => void }) {
  const d = useDirectory();
  const [userId, setUser] = useState<string | null>(null);
  const [schemeId, setScheme] = useState<string | null>(schemes.length === 1 ? schemes[0].id : null);
  const [from, setFrom] = useState(localToday());
  const [rate, setRate] = useState<string | null>(null);
  const [currency, setCurrency] = useState<string | null>(null);
  const [byLevel, setByLevel] = useState(false);
  const s = schemes.find((x) => x.id === schemeId);
  const shown = rate ?? typed(s?.rate ?? null, s?.currency ?? null);
  const own = currency ?? s?.currency ?? mainCurrency();
  const save = useSend(() => api.post('/finance/pay-terms', { userId, schemeId, from, ...(s?.hourly ? (byLevel ? { byLevel } : { rate: shown, currency: own }) : {}) }), { refresh: FIN, done: tr('Схема назначена'), onDone: onClose });
  const e = save.error?.fields ?? {};
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Назначить схему оплаты')}>
      <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <Labeled name={tr('Сотрудник')} error={e.userId}><Pick label={tr('Сотрудник')} value={userId} onChange={setUser} options={d.users.filter((u) => u.active).map((u) => ({ id: u.id, name: u.name, hint: d.team(u.teamId)?.name }))} placeholder={tr('Выберите')} /></Labeled>
        <Labeled name={tr('Схема⟨оплаты⟩')} error={e.schemeId}><Pick label={tr('Схема⟨оплаты⟩')} value={schemeId} onChange={(x) => { setScheme(x); setRate(null); setCurrency(null); }} options={schemes.map((x) => ({ id: x.id, name: x.name, hint: kindName(kindOf(x)) }))} placeholder={tr('Выберите')} /></Labeled>
        {s?.hourly && <Labeled name={tr('Ставка за час')} error={e.rate ?? e.currency}>
          {!byLevel && <div className="quick-sum"><AmountInput label={tr('Ставка за час')} value={shown} onChange={setRate} code={null} invalid={!!e.rate} /><CurrencyPick value={own} onChange={setCurrency} /></div>}
          {levels && <Toggle on={byLevel} onChange={setByLevel}>{tr('По уровню сотрудника: вырастет уровень, сменится и ставка')}</Toggle>}
        </Labeled>}
        <Labeled name={tr('С какого дня')} error={e.from} hint={tr('Можно с середины месяца: дни до этой даты посчитаются по-прежнему')}><input className="input" type="date" max={LAST_DAY} aria-label={tr('С какого дня')} value={from} onChange={(x) => setFrom(x.target.value)} /></Labeled>
        <div className="dialog-actions"><button className="btn primary" disabled={!userId || !s || !from || (s.hourly && !byLevel && !shown.trim()) || save.isPending}>{tr('Назначить')}</button></div>
      </form>
    </Dialog>
  );
}

/** В разделе «Зарплата»: кому, с какого дня и по какой ставке. */
export function PayTerms() {
  const { has } = useRights();
  const prepare = has('payroll_prepare');
  const { schemes = [], levels = false } = useSchemes() ?? {};
  const { data } = useGet<PayTerm[]>('/finance/pay-terms');
  const [adding, setAdding] = useState(false);
  const remove = useSend((id: string) => api.del(`/finance/pay-terms/${id}`), { refresh: FIN, done: tr('Убрано') });
  if (!data || !schemes.length) return null;
  const today = localToday();
  const live = schemes.filter((s) => !s.archived);
  // Список идёт от новых дат к старым: действует первая, которая уже наступила.
  const now = new Set(data.filter((t) => t.from <= today && data.find((x) => x.userId === t.userId && x.from <= today) === t).map((t) => t.id));
  return (
    <section className="fin-section">
      <div className="team-head"><h2>{tr('Кому как платим')}</h2>{prepare && live.length > 0 && <button type="button" className="btn small" onClick={() => setAdding(true)}><Plus size={15} /> {tr('Назначить')}</button>}</div>
      <p className="hint">{tr('Остальные получают оклад из карточки сотрудника.')}</p>
      {data.length > 0 && <div className="panel">
        {data.map((t) => (
          <div key={t.id} className="plain-row" data-off={(t.from <= today && !now.has(t.id)) || undefined}>
            <span><b>{t.name}</b><small>{t.scheme}, {t.from > today ? tr('начнёт действовать {day}', { day: dayText(t.from) }) : now.has(t.id) ? tr('с {day}', { day: dayText(t.from) }) : tr('с {day}, уже сменилась', { day: dayText(t.from) })}</small></span>
            {t.rate !== null ? <span className="num-text">{tr('{sum} за час', { sum: formatMoney(t.rate, t.currency) })}</span> : t.hourly && <span className="hint">{tr('ставка по уровню')}</span>}
            {prepare && <ConfirmButton className="icon-btn" title={tr('Убрать схему «{scheme}» у {name}?', { scheme: t.scheme, name: t.name })} text={tr('Дни с {day} посчитаются по предыдущей схеме, а если её не было, по окладу.', { day: dayText(t.from) })} confirm={tr('Убрать')} onConfirm={() => remove.mutate(t.id)}><X size={16} aria-label={tr('Убрать')} /></ConfirmButton>}
          </div>
        ))}
      </div>}
      {adding && <TermDialog schemes={live} levels={levels} onClose={() => setAdding(false)} />}
    </section>
  );
}
