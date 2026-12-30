// Удержания с сотрудника и взносы, которые компания платит сверху.
import { Archive, ArrowDown, ArrowUp, Pencil, Plus, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import { formatMoney, mainCurrency, toMajor } from '@crm/shared/money';
import { DEDUCTION_BASES, type DeductionBase } from '@crm/shared/payroll';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, IconButton, Pill, Segmented, Select } from '../../ui/kit';
import { say } from '../../ui/toast';
import { useCompany } from './company';
import { addMonths, capital, FIN, monthName, thisMonth, useRights } from './data';
import { AmountInput, CurrencyPick, Labeled, Note, Pick } from './parts';

interface Deduction {
  id: string; name: string; kind: 'withhold' | 'contribution'; percent: number | null; amount: number | null; currency: string | null; base: DeductionBase; monthLimit: number | null; totalLimit: number | null;
  scope: 'all' | 'role' | 'user'; roleId: string | null; role: string | null; userId: string | null; person: string | null; companyId: string | null; categoryId: string | null; from: string | null; to: string | null; taken: number; archived: boolean;
}
const typed = (v: number | null, c: string | null) => (v === null ? '' : toMajor(v, c).toLocaleString(locale(), { maximumFractionDigits: 8, useGrouping: false }));
const months = (first: string, last: number) => Array.from({ length: last }, (_, i) => addMonths(thisMonth(), i - 12)).map((m) => ({ id: m, name: capital(monthName(m)) })).concat(first && !Array.from({ length: last }, (_, i) => addMonths(thisMonth(), i - 12)).includes(first) ? [{ id: first, name: capital(monthName(first)) }] : []);

function DeductionDialog({ row, personal, onClose }: { row: Deduction | null; personal: boolean; onClose: () => void }) {
  const d = useDirectory();
  const { many, list } = useCompany();
  const [v, setV] = useState({
    name: row?.name ?? '', kind: row?.kind ?? ('withhold' as Deduction['kind']), how: (row ? row.percent === null : personal) ? 'amount' : 'percent', percent: row?.percent?.toLocaleString(locale(), { maximumFractionDigits: 4 }) ?? '', amount: typed(row?.amount ?? null, row?.currency ?? null),
    currency: row?.currency ?? mainCurrency(), base: row?.base ?? ('accrued' as DeductionBase), monthLimit: typed(row?.monthLimit ?? null, row?.currency ?? null), totalLimit: typed(row?.totalLimit ?? null, row?.currency ?? null),
    scope: row?.scope ?? (personal ? 'user' : 'all'), roleId: row?.roleId ?? null, userId: row?.userId ?? null, companyId: row?.companyId ?? null, categoryId: row?.categoryId ?? null, from: row?.from ?? null, to: row?.to ?? null,
  });
  const set = (patch: Partial<typeof v>) => setV({ ...v, ...patch });
  const own = v.kind === 'contribution';
  const body = {
    name: v.name, kind: v.kind, percent: v.how === 'percent' ? v.percent : null, amount: v.how === 'amount' ? v.amount : null, currency: v.currency, base: v.base, monthLimit: v.monthLimit.trim() || null, totalLimit: v.totalLimit.trim() || null,
    scope: v.scope, roleId: v.roleId, userId: v.userId, companyId: v.companyId, categoryId: own ? v.categoryId : null, from: v.from, to: v.to,
  };
  const save = useSend(() => (row ? api.patch(`/finance/deductions/${row.id}`, body) : api.post('/finance/deductions', body)), { refresh: FIN, done: tr('Сохранено'), onDone: onClose });
  const e = save.error?.fields ?? {};
  const bases = (Object.keys(DEDUCTION_BASES) as DeductionBase[]).filter((b) => !own || b !== 'rest');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={row ? tr('Удержание') : personal ? tr('Удержание с сотрудника') : tr('Новое удержание или взнос')}>
      <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        {!personal && <Segmented label={tr('Вид')} value={v.kind} onChange={(kind) => set({ kind, base: kind === 'contribution' && v.base === 'rest' ? 'accrued' : v.base })} options={[{ value: 'withhold', label: tr('Удержать с сотрудника') }, { value: 'contribution', label: tr('Платит компания') }]} />}
        {own && <p className="hint">{tr('Взнос идёт расходом компании вместе с выплатой зарплаты. На сумму к выплате он не влияет.')}</p>}
        <Labeled name={tr('Название')} error={e.name} hint={tr('Сотрудник увидит его в расчётном листке')}><input className="input" aria-label={tr('Название')} autoFocus={!row} placeholder={personal ? tr('Например, ноутбук в рассрочку') : undefined} value={v.name} onChange={(x) => set({ name: x.target.value })} /></Labeled>
        {personal && !row && <Labeled name={tr('Сотрудник')} error={e.userId}><Pick label={tr('Сотрудник')} value={v.userId} onChange={(userId) => set({ userId })} options={d.users.filter((u) => u.active).map((u) => ({ id: u.id, name: u.name, hint: d.team(u.teamId)?.name }))} placeholder={tr('Выберите')} /></Labeled>}
        <Labeled name={tr('Сколько')} error={e.percent ?? e.amount}>
          <Segmented label={tr('Сколько')} value={v.how} onChange={(how) => set({ how })} options={[{ value: 'percent', label: tr('Процент') }, { value: 'amount', label: tr('Сумма') }]} />
          {v.how === 'percent' ? (
            <div className="pair-fields" data-narrow><AmountInput label={tr('Процент')} value={v.percent} onChange={(percent) => set({ percent })} code="%" invalid={!!e.percent} /><Select label={tr('С чего считать')} value={v.base} onChange={(base) => set({ base })} options={bases.map((b) => ({ value: b, label: tr(DEDUCTION_BASES[b]) }))} /></div>
          ) : <div className="quick-sum"><AmountInput label={tr('Сумма за месяц')} value={v.amount} onChange={(amount) => set({ amount })} code={null} invalid={!!e.amount} /><CurrencyPick value={v.currency} onChange={(currency) => set({ currency })} /></div>}
        </Labeled>
        {!personal && <Labeled name={own ? tr('За кого') : tr('С кого')} error={e.roleId}>
          <Segmented label={tr('С кого')} value={v.scope as 'all' | 'role'} onChange={(scope) => set({ scope })} options={[{ value: 'all', label: tr('Все сотрудники') }, { value: 'role', label: tr('Одна роль') }]} />
          {v.scope === 'role' && <Pick label={tr('Роль')} value={v.roleId} onChange={(roleId) => set({ roleId })} options={d.roles} placeholder={tr('Выберите роль')} />}
        </Labeled>}
        <details className="more-fields" open={!!(row && (row.monthLimit || row.totalLimit || row.from || row.to || row.companyId || row.categoryId)) || personal || undefined}>
          <summary>{tr('Пределы, срок и остальное')}</summary>
          <div className="form">
            <div className="pair-fields">
              <Labeled name={tr('Не больше за месяц')} error={e.monthLimit}><AmountInput label={tr('Не больше за месяц')} value={v.monthLimit} onChange={(monthLimit) => set({ monthLimit })} code={v.currency} /></Labeled>
              <Labeled name={tr('Не больше за всё время')} error={e.totalLimit} hint={personal ? tr('Весь долг: потом удержание остановится само') : tr('С одного человека')}><AmountInput label={tr('Не больше за всё время')} value={v.totalLimit} onChange={(totalLimit) => set({ totalLimit })} code={v.currency} /></Labeled>
            </div>
            {v.how === 'percent' && (v.monthLimit || v.totalLimit) && <Labeled name={tr('Валюта пределов')} error={e.currency}><CurrencyPick value={v.currency} onChange={(currency) => set({ currency })} /></Labeled>}
            <div className="pair-fields">
              <Labeled name={tr('С месяца')} error={e.from}><Pick label={tr('С месяца')} value={v.from} onChange={(from) => set({ from })} options={months(v.from ?? '', 26)} placeholder={tr('Сразу')} /></Labeled>
              <Labeled name={tr('По месяц включительно')} error={e.to}><Pick label={tr('По месяц включительно')} value={v.to} onChange={(to) => set({ to })} options={months(v.to ?? '', 74)} placeholder={tr('Бессрочно')} /></Labeled>
            </div>
            {many && <Labeled name={tr('Компания')} error={e.companyId}><Pick label={tr('Компания')} value={v.companyId} onChange={(companyId) => set({ companyId })} options={list} placeholder={tr('Все компании')} /></Labeled>}
            {own && <Labeled name={tr('Статья расхода')} error={e.categoryId}><Pick label={tr('Статья расхода')} value={v.categoryId} onChange={(categoryId) => set({ categoryId })} options={d.categories.filter((c) => c.kind === 'expense')} placeholder={tr('Зарплата')} /></Labeled>}
          </div>
        </details>
        {!personal && <p className="hint">{tr('Готовых ставок налогов в системе нет: их задаёте вы. Правильность расчёта должен проверить бухгалтер.')}</p>}
        <div className="dialog-actions"><button className="btn primary" disabled={!v.name.trim() || !(v.how === 'percent' ? v.percent : v.amount).trim() || (v.scope === 'role' && !v.roleId) || (v.scope === 'user' && !v.userId) || save.isPending}>{tr('Сохранить')}</button></div>
      </form>
    </Dialog>
  );
}

/** personal: удержания с отдельных людей, их ведёт тот, кто готовит зарплату. Без него: общие правила в настройках. */
export function Deductions({ personal = false, archived = false }: { personal?: boolean; archived?: boolean }) {
  const { has } = useRights();
  const { many, company, name } = useCompany();
  const { data } = useGet<Deduction[]>('/finance/deductions');
  const [edit, setEdit] = useState<Deduction | 'new' | null>(null);
  const may = has(personal ? 'payroll_prepare' : 'finance_settings');
  const act = useSend(({ id, to }: { id: string; to: 'archive' | 'restore' }) => api.post(`/finance/deductions/${id}/${to}`), { refresh: FIN, onDone: (_, x) => (x.to === 'archive' ? say(tr('Больше не удерживаем'), () => act.mutate({ id: x.id, to: 'restore' })) : undefined) });
  const order = useSend((ids: string[]) => api.put('/finance/deductions/order', { ids }), { refresh: ['/finance/deductions', '/finance/payrolls'] });
  if (!data) return null;
  const mine = data.filter((x) => (x.scope === 'user') === personal);
  const list = mine.filter((x) => archived || !x.archived);
  if (personal && !list.length && !may) return null;
  const move = (i: number, by: number) => {
    const ids = mine.filter((x) => !x.archived).map((x) => x.id);
    [ids[i], ids[i + by]] = [ids[i + by], ids[i]];
    // Личные стоят на своих местах: меняем порядок только общих.
    order.mutate(data.filter((x) => !x.archived).map((x) => ((x.scope === 'user') === personal ? ids.shift()! : x.id)));
  };
  const about = (x: Deduction) => [
    x.percent !== null ? `${x.percent.toLocaleString(locale(), { maximumFractionDigits: 4 })}% ${tr(DEDUCTION_BASES[x.base]).toLowerCase()}` : tr('{sum} в месяц', { sum: formatMoney(x.amount!, x.currency) }),
    x.scope === 'role' && tr('роль «{name}»', { name: x.role ?? '' }), x.monthLimit !== null && tr('не больше {sum} в месяц', { sum: formatMoney(x.monthLimit, x.currency) }),
    x.totalLimit !== null && (personal ? tr('удержано {taken} из {sum}', { taken: formatMoney(x.taken, x.currency), sum: formatMoney(x.totalLimit, x.currency) }) : tr('всего не больше {sum}', { sum: formatMoney(x.totalLimit, x.currency) })),
    x.from && x.from > thisMonth() && tr('с {month}', { month: monthName(x.from) }), x.to && tr('по {month}', { month: monthName(x.to) }), many && !company && x.companyId && name(x.companyId),
  ].filter(Boolean).join(' · ');
  const live = list.filter((x) => !x.archived);
  return (
    <section className="fin-section">
      <div className="team-head"><h2>{personal ? tr('Удержания с сотрудников') : tr('Удержания и взносы')}</h2>{may && <button type="button" className="btn small" onClick={() => setEdit('new')}><Plus size={15} /> {tr('Добавить удержание')}</button>}</div>
      <p className="hint">{personal ? tr('Долг, рассрочка или другое удержание с одного человека.') : tr('Налоги, взносы и другие постоянные удержания. Считаются по порядку, сверху вниз.')}</p>
      {!personal && live.length > 0 && <Note tone="plain">{tr('Ставки задала ваша компания. Правильность расчёта должен проверить бухгалтер.')}</Note>}
      {list.length > 0 && <div className="panel rule-list">
        {list.map((x) => {
          const i = live.indexOf(x);
          return (
            <div key={x.id} className="plain-row" data-off={x.archived || undefined}>
              <span><b>{personal ? `${x.person}: ${x.name}` : x.name}</b><small>{about(x)}</small></span>
              {x.kind === 'contribution' && <Pill color="blue">{tr('Платит компания')}</Pill>}
              {may && <span className="row-tools">
                {x.archived ? <IconButton label={tr('Вернуть: {name}', { name: x.name })} onClick={() => act.mutate({ id: x.id, to: 'restore' })}><RotateCcw size={16} /></IconButton> : <>
                  {!personal && live.length > 1 && <><IconButton label={tr('Выше: {name}', { name: x.name })} disabled={!i || order.isPending} onClick={() => move(i, -1)}><ArrowUp size={16} /></IconButton><IconButton label={tr('Ниже: {name}', { name: x.name })} disabled={i === live.length - 1 || order.isPending} onClick={() => move(i, 1)}><ArrowDown size={16} /></IconButton></>}
                  <IconButton label={tr('Изменить: {name}', { name: x.name })} onClick={() => setEdit(x)}><Pencil size={16} /></IconButton>
                  <IconButton label={tr('Убрать: {name}', { name: x.name })} onClick={() => act.mutate({ id: x.id, to: 'archive' })}><Archive size={16} /></IconButton>
                </>}
              </span>}
            </div>
          );
        })}
      </div>}
      {edit && <DeductionDialog row={edit === 'new' ? null : edit} personal={personal} onClose={() => setEdit(null)} />}
    </section>
  );
}
