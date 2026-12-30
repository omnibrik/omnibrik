import { ArrowRight, Download, Plus, RefreshCw } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { parseNumber } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import { digitsOf, formatMoney, mainCurrency, toMajor } from '@crm/shared/money';
import { sumOf } from '@crm/shared/payroll';
import { count } from '@crm/shared/plural';
import { leadsFor } from '@crm/shared/rights';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { useChoices } from '../settings/Choices';
import { ConfirmButton, Dialog, Empty, Loading, Pill, Segmented } from '../../ui/kit';
import { capital, dayText, FIN, LINES, localToday, monthName, query, rateText, SHEET_KIND, sheetTitle, STATUS, thisMonth, useRights, whenText, type PayItem, type PersonSheet, type Sheet, type SheetGroup, type SheetKind } from './data';
import { payrollLink } from './Advances';
import { chooseCompany, useCompany } from './company';
import { AmountInput, CurrencyPick, ExportLink, Head, Labeled, MonthNav, Note, Pick, Sum } from './parts';
import { ADDABLE, Breakdown } from './payroll-parts';
import { rich } from '../../ui/rich';

function AddDialog({ month, userId, onClose }: { month: string; userId?: string; onClose: () => void }) {
  const d = useDirectory();
  const me = useMe();
  const prepare = useRights().has('payroll_prepare');
  const [who, setWho] = useState<string | null>(userId ?? null);
  const [kind, setKind] = useState<(typeof ADDABLE)[number]['value']>('bonus');
  const [currency, setCurrency] = useState<string | null>(mainCurrency());
  const [amount, setAmount] = useState('');
  const [percent, setPercent] = useState('');
  const [comment, setComment] = useState('');
  const [p, base] = [parseNumber(percent), parseNumber(amount)];
  const share = kind === 'percent' && p !== null && base !== null ? Number(((base * p) / 100).toFixed(digitsOf(currency))) : null;
  const add = useSend(() => api.post('/finance/accruals', { userId: who, kind, currency, month, amount: kind === 'percent' ? share : amount, comment: kind === 'percent' ? tr('{percent} % от {amount} {currency}{comment}', { percent: percent.trim(), amount: amount.trim(), currency: currency ?? '', comment: comment && `: ${comment}` }) : comment }), { refresh: FIN, done: tr('Начислено'), onDone: onClose });
  const e = add.error?.fields ?? {};
  // Себе начисляет тот, кому это разрешает правило компании.
  const self = useChoices().data?.values.bonusSelf ?? 'finance';
  const people = d.users.filter((u) => u.active && (prepare ? u.id !== me.id || self !== 'nobody' : (u.id !== me.id || self === 'lead') && leadsFor(me.access, u.teamId, 'bonus')));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Начисление за {month}', { month: monthName(month) })}>
      <form className="fin-dialog" onSubmit={(x: FormEvent) => { x.preventDefault(); add.mutate(); }}>
        <Segmented label={tr('Вид начисления')} value={kind} onChange={setKind} options={ADDABLE} />
        {!userId && <Labeled name={tr('Сотрудник')} error={e.userId}><Pick label={tr('Сотрудник')} value={who} onChange={setWho} options={people.map((u) => ({ id: u.id, name: u.name, hint: d.team(u.teamId)?.name }))} placeholder={tr('Выберите')} /></Labeled>}
        {kind === 'percent' && <Labeled name={tr('Процент')}><AmountInput label={tr('Процент')} value={percent} onChange={setPercent} code={null} /></Labeled>}
        <Labeled name={kind === 'percent' ? tr('От какой суммы') : tr('Сумма')} error={e.amount} hint={share !== null ? tr('Начислим {sum} {currency}', { sum: share.toLocaleString(locale(), { maximumFractionDigits: 8 }), currency: currency ?? '' }) : kind === 'penalty' ? tr('Уменьшит выплату на эту сумму') : undefined}>
          <div className="quick-sum"><AmountInput value={amount} onChange={setAmount} code={null} invalid={!!e.amount} /><CurrencyPick value={currency} onChange={setCurrency} /></div>
        </Labeled>
        <Labeled name={tr('За что')} error={e.comment} hint={tr('Сотрудник увидит это в расчётном листе')}><input className="input" aria-label={tr('За что')} value={comment} onChange={(x) => setComment(x.target.value)} /></Labeled>
        <div className="dialog-actions"><button className="btn primary" disabled={!who || !amount.trim() || (kind === 'percent' ? !share : !comment.trim()) || add.isPending}>{tr('Начислить')}</button></div>
      </form>
    </Dialog>
  );
}

function PersonDialog({ sheet, item, onClose }: { sheet: Sheet; item: PayItem; onClose: () => void }) {
  const d = useDirectory();
  const [adding, setAdding] = useState(false);
  const { data, error } = useGet<PersonSheet>(`/finance/payrolls/${sheet.payroll!.id}/people/${item.userId}`);
  const remove = useSend((id: string) => api.del(`/finance/accruals/${id}`), { refresh: FIN, done: tr('Начисление убрано') });
  const pay = useSend((currency: string) => api.put(`/finance/payrolls/${sheet.payroll!.id}/people/${item.userId}`, { currency }), { refresh: FIN, done: tr('Валюта выплаты изменена') });
  const current = data?.item ?? item;
  const advance = sheet.kind === 'advance';
  const shown = current.total === null ? '' : toMajor(current.total, current.currency).toLocaleString(locale(), { maximumFractionDigits: 8, useGrouping: false });
  const [sum, setSum] = useState<string | null>(null);
  const fix = useSend((amount: string | null) => api.put(`/finance/payrolls/${sheet.payroll!.id}/people/${item.userId}`, { amount }), { refresh: FIN, done: tr('Сумма изменена'), onDone: () => setSum(null) });
  return (
    <Dialog open side onOpenChange={(o) => !o && onClose()} title={d.user(item.userId)?.name ?? tr('Сотрудник')} about={`${capital(monthName(sheet.month))}${item.teamId ? `, ${d.team(item.teamId)?.name ?? ''}` : ''}`}>
      {error && <p className="form-error">{error.message}</p>}
      {!data && !error && <Loading />}
      {data && <Breakdown item={current} accruals={data.accruals} paid={sheet.payroll?.status === 'paid'} onRemove={(a) => remove.mutate(a.id)} />}
      {advance && sheet.can.build && data && (
        <form className="card-block form" onSubmit={(e) => { e.preventDefault(); fix.mutate(sum); }}>
          <Labeled name={tr('Сумма аванса')} error={fix.error?.fields.amount} hint={current.manual ? <>{tr('Сумма исправлена вручную.')} <button type="button" className="link" onClick={() => fix.mutate(null)}>{tr('Вернуть по правилу')}</button></> : tr('Посчитана по правилу компании. Можно поставить свою')}><AmountInput label={tr('Сумма аванса')} value={sum ?? shown} onChange={setSum} code={current.currency} invalid={!!fix.error?.fields.amount} /></Labeled>
          {sum !== null && sum !== shown && <button className="btn primary" disabled={!sum.trim() || fix.isPending}>{tr('Сохранить')}</button>}
        </form>
      )}
      {data && !current.lines.length && <p className="hint">{tr('Начислений пока нет.')}</p>}
      {sheet.can.build && <Labeled name={tr('Валюта выплаты')} hint={tr('Остальное пересчитывается в неё по курсу на день утверждения. Запомним на следующие месяцы')}><CurrencyPick value={current.currency} onChange={(c) => c !== current.currency && pay.mutate(c)} label={tr('Валюта выплаты')} /></Labeled>}
      {sheet.can.add && <button type="button" className="btn" onClick={() => setAdding(true)}><Plus size={16} /> {tr('Премия, штраф или процент')}</button>}
      {sheet.view === 'all' && current.total !== null && <a className="btn as-link" href={`/api/finance/payrolls/${sheet.payroll!.id}/people/${item.userId}/slip`} download><Download size={16} /> {tr('Скачать листок')}</a>}
      {adding && <AddDialog month={sheet.month} userId={item.userId} onClose={() => setAdding(false)} />}
    </Dialog>
  );
}

function PayDialog({ sheet, onClose }: { sheet: Sheet; onClose: () => void }) {
  const d = useDirectory();
  const own = d.accounts.filter((a) => !a.companyId || a.companyId === sheet.companyId);
  const [accountId, setAccount] = useState<string | null>(own.length === 1 ? own[0].id : null);
  const contributions = sheet.people.reduce((s, i) => s + sumOf(i.slip?.contributions ?? []), 0);
  const [date, setDate] = useState(localToday());
  const pay = useSend(() => api.post(`/finance/payrolls/${sheet.payroll!.id}/pay`, { accountId, date }), { refresh: FIN, done: tr('Выплата записана'), onDone: onClose });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Записать выплату')} about={tr('Система проведёт один расход по статье «Зарплата» и сообщит каждому сотруднику его сумму. Деньги людям она сама не отправляет.')}>
      <form className="fin-dialog" onSubmit={(e) => { e.preventDefault(); pay.mutate(); }}>
        {sheet.total === 0 && <p>{tr('Всё заработанное ушло на вычет аванса и удержания, поэтому расхода не будет. Ведомость просто закроется.')}</p>}
        {contributions > 0 && <p className="hint">{tr('Взносы компании система запишет отдельными расходами с того же счёта.')}</p>}
        <p className="big-sum"><Sum v={sheet.total} c={sheet.currency} /></p>
        <Labeled name={tr('Со счёта')} error={pay.error?.fields.accountId}><Pick label={tr('Счёт')} value={accountId} onChange={setAccount} options={own.map((a) => ({ id: a.id, name: a.name, hint: a.currency }))} placeholder={tr('Выберите счёт')} /></Labeled>
        <Labeled name={tr('Дата')} error={pay.error?.fields.date}><input className="input" type="date" aria-label={tr('Дата')} value={date} max={localToday()} onChange={(e) => setDate(e.target.value)} /></Labeled>
        <div className="dialog-actions"><button className="btn primary" disabled={!accountId || pay.isPending}>{tr('Записать выплату')}</button></div>
      </form>
    </Dialog>
  );
}

const STEPS = ['draft', 'review', 'approved', 'paid'] as const;
/** Где ведомость сейчас, что дальше и кто это делает. */
function NextStep({ sheet, onPay }: { sheet: Sheet; onPay: () => void }) {
  const p = sheet.payroll!;
  const mayReturn = (useChoices().data?.values.payrollReturn ?? 'no') !== 'no';
  const [back, setBack] = useState<string | null>(null);
  const go = (path: string, done: string, body?: object) => ({ path, done, body });
  const act = useSend((x: ReturnType<typeof go>) => api.post(`/finance/payrolls/${p.id}/${x.path}`, x.body), { refresh: FIN, onDone: () => setBack(null) });
  const text: Record<typeof p.status, ReactNode> = {
    draft: sheet.can.review ? tr('Проверьте суммы и отправьте ведомость на проверку руководителям команд и финдиректору.') : tr('Финансист готовит ведомость.'),
    review: sheet.can.approve ? tr('Проверьте суммы. После утверждения они больше не изменятся.') : (sheet.why ?? (sheet.view === 'team' && sheet.kind === 'salary' ? tr('Проверьте премии и штрафы своей команды. Потом ведомость утвердит финдиректор.') : tr('Ждёт решения того, кто утверждает выплату зарплат.'))),
    approved: sheet.can.pay ? tr('Суммы и курсы зафиксированы. Отправьте деньги и запишите выплату.') : (sheet.why ?? tr('Утверждена, ждёт выплаты.')),
    paid: tr('Выплачена {when}.', { when: p.paidAt ? whenText(p.paidAt) : '' }),
  };
  const at = STEPS.indexOf(p.status);
  return (
    <section className="panel next">
      <ol className="steps">{STEPS.map((s, i) => <li key={s} data-state={i < at || p.status === 'paid' ? 'done' : i === at ? 'now' : undefined} aria-current={i === at ? 'step' : undefined}>{STATUS[s].name}</li>)}</ol>
      <div className="next-body">
        <div>
          <p>{text[p.status]}</p>
          {p.approvedBy && <small className="hint">{tr('Утверждающий: {approvedBy}, {when}', { approvedBy: p.approvedBy, when: whenText(p.approvedAt!) })}</small>}
          {p.requestId && <small className="hint">{rich('Ведёт <a>процесс выплаты</a>', { a: (text) => <Link href={`/requests/${p.requestId}`}>{text}</Link> })}</small>}
        </div>
        <div className="page-actions">
          {sheet.can.back && <button type="button" className="btn" onClick={() => setBack('')}>{tr('Вернуть⟨на доработку⟩')}</button>}
          {sheet.can.review && <button type="button" className="btn primary" disabled={act.isPending || !sheet.people.length} onClick={() => act.mutate(go('review', ''))}>{tr('Отправить на проверку')}</button>}
          {sheet.can.approve && <ConfirmButton className="btn primary" disabled={act.isPending || sheet.gaps.length > 0} title={sheet.total === null ? tr('Утвердить ведомость?') : tr('Утвердить {sum}?', { sum: formatMoney(sheet.total, sheet.currency) })} text={mayReturn ? tr('Суммы и курсы зафиксируются. Пока деньги не выплачены, ведомость можно вернуть на доработку.') : tr('Суммы и курсы зафиксируются. Изменить ведомость после этого нельзя.')} confirm={tr('Утвердить')} onConfirm={() => act.mutate(go('approve', '', { rev: p.rev }))}>{tr('Утвердить')}</ConfirmButton>}
          {sheet.can.pay && <button type="button" className="btn primary" onClick={onPay}>{tr('Записать выплату')}</button>}
        </div>
      </div>
      {back !== null && (
        <Dialog open onOpenChange={(o) => !o && setBack(null)} title={tr('Вернуть на доработку')}>
          <form className="fin-dialog" onSubmit={(e) => { e.preventDefault(); act.mutate(go('back', '', { comment: back })); }}>
            {p.status === 'approved' && <p className="hint">{tr('Утверждение снимется. Вычтенные авансы и удержания отменятся, суммы посчитаются заново по нынешним курсам. Расчётный лист сотрудники увидят, когда ведомость утвердят снова.')}</p>}
            <Labeled name={tr('Что поправить')} error={act.error?.fields.comment}><textarea className="input" rows={3} aria-label={tr('Что поправить')} value={back} onChange={(e) => setBack(e.target.value)} /></Labeled>
            <div className="dialog-actions"><button className="btn primary" disabled={!back.trim() || act.isPending}>{tr('Вернуть⟨на доработку⟩')}</button></div>
          </form>
        </Dialog>
      )}
    </section>
  );
}

/** Все компании сразу: у каждой своя ведомость, а итог общий, в основной валюте. */
function Group({ group, month }: { group: SheetGroup; month: string }) {
  const { name } = useCompany();
  const missing = group.sheets.filter((s) => !s.payroll && s.can.build);
  const build = useSend(() => api.post<{ ids: string[] }>('/finance/payrolls', { month, kind: group.kind }), { refresh: FIN, done: tr('Собрано') });
  return (
    <>
      {group.gaps.length > 0 && <Note tone="danger">{tr('Нет курса {list}. Без него сумму не посчитать и ведомость не утвердить.', { list: group.gaps.join(', ') })} <Link className="link" href="/finance/rates">{tr('Добавить курс')}</Link></Note>}
      <div className="panel sheet-list">
        {group.sheets.map((s) => (
          <button key={s.companyId} type="button" className="plain-row company-sheet" onClick={() => chooseCompany(s.companyId)}>
            <span><b>{name(s.companyId) ?? tr('Компания в архиве')}</b><small>{s.payroll ? count(s.people.length, ['человек', 'человека', 'человек']) : tr('Ведомость ещё не собрана')}</small></span>
            {s.payroll && s.view !== 'team' && <Sum v={s.total} c={s.currency} />}
            {s.payroll && <Pill color={STATUS[s.payroll.status].color}>{STATUS[s.payroll.status].name}</Pill>}
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        ))}
      </div>
      {missing.length > 0 && month <= thisMonth() && group.currency && <p className="group-build"><button type="button" className="btn primary" disabled={build.isPending} onClick={() => build.mutate()}>{missing.length < group.sheets.length ? tr('Собрать недостающие') : tr('Собрать ведомости')}</button><span className="hint">{tr('Соберутся ведомости компаний, где есть кому платить.')}</span></p>}
      {group.total !== null && <p className="pay-total"><span>{tr('Всего по компаниям')}</span><Sum v={group.total} c={group.currency} strong /></p>}
    </>
  );
}

export function PayrollMonth({ month }: { month: string }) {
  const [, navigate] = useLocation();
  const search = new URLSearchParams(useSearch());
  const kind: SheetKind = search.get('kind') === 'advance' ? 'advance' : 'salary';
  const { company, many } = useCompany();
  const from = search.get('company');
  // Ссылка из уведомления ведёт к ведомости определённой компании.
  useEffect(() => {
    if (!from) return;
    chooseCompany(from);
    navigate(payrollLink(month, kind), { replace: true });
  }, [from]);
  const { data, error } = useGet<Sheet | SheetGroup>(from ? null : `/finance/payrolls/${month}${query({ kind, company })}`);
  if (error) return <Empty title={tr('Ведомость не открылась')} text={error.message} />;
  if (!data) return <Loading />;
  const nav = (
    <>
      {(data.advance || kind === 'advance') && <Segmented label={tr('Вид ведомости')} value={kind} onChange={(k) => navigate(payrollLink(month, k))} options={(Object.keys(SHEET_KIND) as SheetKind[]).map((k) => ({ value: k, label: tr(SHEET_KIND[k]) }))} />}
      <MonthNav value={month} onChange={(m) => navigate(payrollLink(m, kind))} />
    </>
  );
  if (data.sheets) {
    return (
      <div className="page fin">
        <Head byCompany title={sheetTitle(kind, month)} actions={<>{nav}{data.view === 'all' && data.sheets.some((s) => s.payroll) && <ExportLink url={`/finance/payrolls/${month}/export${query({ kind })}`} />}</>} />
        <Group group={data} month={month} />
      </div>
    );
  }
  return <OneSheet key={`${data.companyId}${kind}`} s={data} month={month} nav={nav} company={many ? data.companyId : null} />;
}

function OneSheet({ s, month, nav, company }: { s: Sheet; month: string; nav: ReactNode; company: string | null }) {
  const d = useDirectory();
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [paying, setPaying] = useState(false);
  const advance = s.kind === 'advance';
  const build = useSend(() => (s.payroll ? api.post(`/finance/payrolls/${s.payroll.id}/rebuild`) : api.post('/finance/payrolls', { month, kind: s.kind, company: s.companyId })), { refresh: FIN, done: s.payroll ? tr('Ведомость пересобрана') : tr('Ведомость собрана') });
  const p = s.payroll;
  const groups = new Map<string, PayItem[]>();
  for (const i of s.people) groups.set(i.teamId ?? '', [...(groups.get(i.teamId ?? '') ?? []), i]);
  const teams = [...groups].sort(([a], [b]) => (d.team(a)?.name ?? '\uffff').localeCompare(d.team(b)?.name ?? '\uffff', locale(), { numeric: true }));
  const teamTotal = (list: PayItem[]) => (list.some((i) => i.main === null) ? null : list.reduce((x, i) => x + i.main!, 0));
  const parts = (i: PayItem) => [
    ...i.lines.map((l) => (l.kind === 'advance' ? (i.manual ? tr('Сумму исправил человек') : tr('По правилу компании')) : `${LINES[l.kind]} ${formatMoney(l.amount, l.currency)}`)),
    i.slip?.withheld.length && tr('удержано {sum}', { sum: formatMoney(sumOf(i.slip.withheld), i.currency) }), i.slip?.advances.length && tr('уже выплачено {sum}', { sum: formatMoney(sumOf(i.slip.advances), i.currency) }),
  ].filter(Boolean).join(' · ');
  const person = open ? s.people.find((i) => i.userId === open) : undefined;
  return (
    <div className="page fin">
      <Head byCompany title={<span className="role-title">{sheetTitle(s.kind, month)} {p && <Pill color={STATUS[p.status].color}>{STATUS[p.status].name}</Pill>}</span>} actions={<>
        {nav}
        {s.can.add && <button type="button" className="btn" onClick={() => setAdding(true)}><Plus size={16} /> {tr('Добавить начисление')}</button>}
        {p && s.can.build && <button type="button" className="btn" disabled={build.isPending} onClick={() => build.mutate()}><RefreshCw size={16} /> {tr('Пересобрать')}</button>}
        {p && s.view === 'all' && <ExportLink url={`/finance/payrolls/${month}/export${query({ kind: s.kind, company })}`} />}
      </>} />
      {!p && (
        <Empty title={tr('Ведомость ещё не собрана')} text={advance ? tr('Аванс за {month} посчитается по правилу компании. Кто в первой половине месяца не работал, его не получит.', { month: monthName(month) }) : s.can.build ? tr('Система возьмёт ставки из карточек сотрудников и начисления за {month}. До утверждения ведомость можно пересобирать.', { month: monthName(month) }) : s.view === 'team' ? tr('Премии и штрафы можно внести заранее: они попадут в ведомость, когда её соберут.') : tr('Её готовит сотрудник с правом «Готовить зарплатную ведомость».')}>
          {s.can.build && month <= thisMonth() && <button type="button" className="btn primary" disabled={build.isPending || !s.currency} onClick={() => build.mutate()}>{tr('Собрать ведомость')}</button>}
          {!s.currency && <Link className="link" href="/finance">{tr('Сначала выберите основную валюту')}</Link>}
        </Empty>
      )}
      {p && <NextStep sheet={s} onPay={() => setPaying(true)} />}
      {p && s.gaps.length > 0 && <Note tone="danger">{tr('Нет курса {list}. Без него сумму не посчитать и ведомость не утвердить.', { list: s.gaps.join(', ') })} <Link className="link" href="/finance/rates">{tr('Добавить курс')}</Link></Note>}
      {p && s.free > 0 && s.can.build && <Note>{tr('Появились новые начисления: {free}. В ведомость они войдут, когда вы её пересоберёте.', { free: s.free })} <button type="button" className="link" disabled={build.isPending} onClick={() => build.mutate()}>{tr('Пересобрать')}</button></Note>}
      {p?.warnings.map((w) => <Note key={w}>{w}</Note>)}
      {p && s.view === 'total' && <Note tone="plain">{tr('Суммы отдельных людей видят только те, кто готовит или утверждает ведомость. Итог:')} <Sum v={s.total} c={s.currency} strong /></Note>}
      {p && s.view !== 'total' && !s.people.length && <Empty title={tr('В ведомости никого нет')} text={s.view === 'team' ? tr('За этот месяц у вашей команды нет ни ставок, ни начислений.') : tr('Укажите ставку и вход в CRM в карточках базы «Сотрудники» и пересоберите ведомость.')} />}
      {teams.map(([id, list]) => (
        <section key={id} className="fin-section">
          <h2 className="team-head"><span>{id ? (d.team(id)?.name ?? tr('Команда в архиве')) : tr('Без команды')} <small className="hint">{count(list.length, ['человек', 'человека', 'человек'])}</small></span>{s.view === 'all' && <Sum v={teamTotal(list)} c={s.currency} />}</h2>
          <div className="panel">
            {list.map((i) => (
              <button key={i.userId} type="button" className="pay-row" onClick={() => setOpen(i.userId)}>
                <span><b>{d.user(i.userId)?.name ?? tr('Сотрудник')}</b><small>{[parts(i) || tr('Начислений нет'), i.days !== null && i.days !== i.daysTotal && tr('отработано {days} из {total} дней', { days: i.days, total: i.daysTotal ?? '' })].filter(Boolean).join(' · ')}</small></span>
                {s.view === 'all' && <span className="right"><Sum v={i.total} c={i.currency} strong />{i.currency !== s.currency && i.main !== null && <small>≈ {formatMoney(i.main, s.currency)}</small>}</span>}
              </button>
            ))}
          </div>
        </section>
      ))}
      {s.settled.length > 0 && (
        <section className="fin-section">
          <h2>{tr('Рассчитаны при увольнении')}</h2>
          <p className="hint">{tr('Уже выплачено отдельно, в сумму ведомости не входит.')}</p>
          <div className="panel">
            {s.settled.map((x) => (
              <Link key={x.userId + x.lastDay} href={`/requests/${x.request.id}`} className="plain-row">
                <span><b>{d.user(x.userId)?.name ?? tr('Сотрудник')}</b><small>{tr('Расчёт по {day}, заявка № {no}', { day: dayText(x.lastDay), no: String(x.request.no) })}</small></span>
                <Sum v={x.amount} c={x.currency} />
                <ArrowRight size={16} aria-hidden="true" />
              </Link>
            ))}
          </div>
        </section>
      )}
      {p && s.view === 'all' && s.people.length > 0 && <p className="pay-total"><span>{tr('Всего к выплате')}</span><Sum v={s.total} c={s.currency} strong /></p>}
      {p?.rates && Object.keys(p.rates.prices).length > 0 && <p className="hint">{tr('Курсы зафиксированы {at}: {list}.', { at: dayText(p.rates.at), list: Object.entries(p.rates.prices).map(([c, r]) => (r < 0.1 ? `1 ${p.rates!.main} = ${rateText(1 / r)} ${c}` : `1 ${c} = ${rateText(r)} ${p.rates!.main}`)).join(', ') })}</p>}
      {person && <PersonDialog sheet={s} item={person} onClose={() => setOpen(null)} />}
      {adding && <AddDialog month={month} onClose={() => setAdding(false)} />}
      {paying && <PayDialog sheet={s} onClose={() => setPaying(false)} />}
    </div>
  );
}
