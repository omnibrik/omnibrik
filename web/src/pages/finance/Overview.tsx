import { tr } from '@crm/shared/i18n';
import { ArrowRight, Check } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { count } from '@crm/shared/plural';
import { api, useGet, useSend } from '../../app/api';
import { Empty, Loading, Pill, Radios } from '../../ui/kit';
import { payrollLink } from './Advances';
import { useCompany } from './company';
import { AccountDialog, MainCurrencyPick } from './Settings';
import { ACCOUNT_KIND, BOOKS, capital, monthName, query, sheetTitle, STATUS, useAccounts, useRights, lastDay, type BudgetItem, type Overview, type RatesReply } from './data';
import { Head, Stat, Sum } from './parts';
import { rich } from '../../ui/rich';

/** Первые шаги: валюта, откуда курсы, счёт. */
function Setup({ data }: { data: Overview }) {
  const rates = useGet<RatesReply>('/finance/rates').data;
  const accounts = useAccounts().data;
  const [currency, setCurrency] = useState<string | null>(null);
  const [source, setSource] = useState('frankfurter');
  const [dialog, setDialog] = useState(false);
  const main = rates?.sets.find((s) => s.key === 'main');
  const choose = useSend(async () => {
    // Источник раньше валюты: иначе первые курсы придут не оттуда, откуда выбрали. Пустой список источников значит, что курсы вводит человек.
    if (main) await api.patch(`/finance/rate-sets/${main.id}`, { sources: source === 'manual' ? [] : source === 'ecb' ? ['ecb', 'frankfurter'] : [source] });
    await api.put('/finance/main', { currency });
  }, { refresh: BOOKS });
  if (!data.setup.mayChange) return <Empty title={tr('Учёт ещё не настроен')} text={tr('Основную валюту и счета выбирает сотрудник с правом «Менять счета, статьи и бюджет».')} />;
  const first = accounts?.find((a) => !a.archived);
  return (
    <div className="setup">
      <section className="panel setup-step" data-done={!data.setup.currency || undefined}>
        <span className="setup-no">{data.setup.currency ? 1 : <Check size={16} />}</span>
        <div>
          <h2>{data.setup.currency ? tr('Выберите основную валюту') : tr('Основная валюта: {main}', { main: data.main ?? '' })}</h2>
          {data.setup.currency ? (
            <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); choose.mutate(); }}>
              <p className="hint">{tr('В ней считаются общие итоги, бюджет и отчёты. Счета и оплаты могут быть в любых валютах. Сменить её можно только до первой операции.')}</p>
              <MainCurrencyPick value={currency} onChange={setCurrency} placeholder={tr('Название, страна или код')} />
              <h3>{tr('Откуда брать курсы')}</h3>
              <Radios label={tr('Откуда брать курсы')} value={source} onChange={setSource} options={[
                { value: 'frankfurter', label: tr('Среднее по центробанкам мира'), hint: tr('Почти все валюты мира, криптовалюты и металлы. Обновляется раз в час') },
                { value: 'ecb', label: tr('Европейский центральный банк'), hint: tr('Официальный курс к евро. Валюты, которых у него нет, по среднему центробанков. Свой банк или биржу подключите позже в «Курсах»') },
                { value: 'manual', label: tr('Введу сам') },
              ]} />
              <button className="btn primary" disabled={!currency || choose.isPending}>{tr('Выбрать валюту')}</button>
            </form>
          ) : null}
        </div>
      </section>
      <section className="panel setup-step">
        <span className="setup-no">2</span>
        <div>
          <h2>{first ? tr('Настройте первый счёт') : tr('Создайте первый счёт')}</h2>
          <p className="hint">{tr('Карта, касса или кошелёк. Укажите, сколько денег на нём сейчас: от этой суммы пойдёт учёт.')}</p>
          <button type="button" className={`btn ${data.setup.currency ? '' : 'primary'}`} disabled={data.setup.currency} onClick={() => setDialog(true)}>{first ? tr('Открыть счёт «{name}»', { name: first.name }) : tr('Создать счёт')}</button>
          {!data.setup.currency && data.setup.mayChange && <p><Link className="link" href="/finance/settings">{tr('Все счета и статьи')} <ArrowRight size={14} /></Link></p>}
        </div>
      </section>
      {dialog && <AccountDialog account={first ?? null} onClose={() => setDialog(false)} />}
    </div>
  );
}

export function PlanRow({ item, currency, month }: { item: BudgetItem; currency: string | null; month: string }) {
  const share = item.plan ? item.fact / item.plan : item.fact ? 1 : 0;
  const over = item.kind === 'expense' && share > 1;
  return (
    <Link className="plan-row" href={`/finance/operations${query({ from: `${month}-01`, to: lastDay(month), categoryId: item.id })}`}>
      <span className="plan-name">{item.name}</span>
      <span className="plan-sum"><Sum v={item.fact} c={currency} /> <small>{rich('из {sum}', { sum: <Sum v={item.plan} c={currency} /> })}</small></span>
      <span className="meter" data-over={over || undefined} role="img" aria-label={tr('{round} % плана', { round: Math.round(share * 100) })}><i style={{ width: `${Math.min(100, share * 100)}%` }} /></span>
      <small className="plan-share" data-over={over || undefined}>{over ? tr('больше плана на {round} %', { round: Math.round((share - 1) * 100) }) : tr('{round} % плана', { round: Math.round(share * 100) })}</small>
    </Link>
  );
}

export function OverviewPage() {
  const { company, many, name: companyName } = useCompany();
  const { data, error } = useGet<Overview>(`/finance/overview${query({ company })}`);
  const r = useRights();
  if (error) return <Empty title={tr('Сводка не загрузилась')} text={error.message} />;
  if (!data) return <Loading />;
  const { waiting: w } = data;
  const name = capital(monthName(data.month));
  const range = { from: `${data.month}-01`, to: lastDay(data.month) };
  const todo = [
    ...w.payrolls.map((p) => ({ key: p.id, href: payrollLink(p.month, p.kind, many ? p.companyId : null), text: `${sheetTitle(p.kind, p.month)}${many && !company ? `, ${companyName(p.companyId) ?? ''}` : ''}`, side: <Pill color={STATUS[p.status].color}>{STATUS[p.status].name}</Pill>, note: p.mine ? { draft: tr('Проверьте и отправьте на проверку'), review: tr('Ждёт вашего решения'), approved: tr('Можно выплачивать'), paid: '' }[p.status] : null })),
    ...(w.doubts ? [{ key: 'doubts', href: '/finance/rates', text: tr('Проверьте {n} {n|курс|курса|курсов}', { n: w.doubts }), side: null, note: tr('Поставщик прислал скачок больше чем в 3 раза') }] : []),
    ...(w.rateErrors ? [{ key: 'errors', href: '/finance/rates', text: tr('Курсы не обновляются'), side: null, note: tr('Действуют прежние, причина в разделе «Курсы»') }] : []),
    ...(w.unrated ? [{ key: 'unrated', href: '/finance/operations?unrated=1', text: count(w.unrated, ['операция без курса', 'операции без курса', 'операций без курса']), side: null, note: tr('В общие итоги не вошли') }] : []),
  ];
  const starting = data.setup.currency || data.setup.account || (!data.setup.started && data.accounts?.every((a) => a.balance === 0));
  return (
    <div className="page fin">
      <Head byCompany title={tr('Финансы')} about={data.setup.currency ? undefined : tr('{name}, итоги в {main}', { name, main: data.main ?? '' })} actions={r.operate && !data.setup.currency && <Link className="btn primary as-link" href="/finance/operations">{tr('Внести операции')}</Link>} />
      {starting && <Setup data={data} />}
      {!data.setup.currency && (
        <>
          {data.total && data.flow && (
            <div className="stats">
              <Stat name={tr('Всего денег')} note={data.total.missing ? tr('Без {n} {n|счёта|счетов|счетов}, где нет курса', { n: data.total.missing }) : tr('По сегодняшнему курсу')}><Sum v={data.total.main} c={data.main} /></Stat>
              <Stat name={tr('Доходы за месяц')}><Link href={`/finance/operations${query({ ...range, kind: 'income' })}`}><Sum v={data.flow.income} c={data.main} /></Link></Stat>
              <Stat name={tr('Расходы за месяц')}><Link href={`/finance/operations${query({ ...range, kind: 'expense' })}`}><Sum v={data.flow.expense} c={data.main} /></Link></Stat>
              <Stat name={tr('Разница')} note={data.flow.missing ? tr('Не вошло операций без курса: {missing}', { missing: data.flow.missing }) : undefined}><Sum v={data.flow.income - data.flow.expense} c={data.main} sign /></Stat>
            </div>
          )}
          <div className="fin-columns">
            <div>
              <h2>{tr('Ждёт решения')}</h2>
              <div className="panel">
                {!todo.length && <p className="hint fin-pad">{tr('Сейчас ничего не ждёт.')}</p>}
                {todo.map((x) => (
                  <Link key={x.key} href={x.href} className="plain-row">
                    <span><b>{x.text}</b>{x.note && <small>{x.note}</small>}</span>
                    {x.side}
                    <ArrowRight size={16} aria-hidden="true" />
                  </Link>
                ))}
              </div>
              {data.budget && (
                <>
                  <h2>{tr('План и факт')}</h2>
                  <div className="panel">
                    {data.budget.length ? data.budget.map((b) => <PlanRow key={b.id} item={b} currency={data.main} month={data.month} />) : (
                      <p className="hint fin-pad">{tr('Плана на {month} пока нет.', { month: monthName(data.month) })} {r.settings && <Link className="link" href="/finance/budget">{tr('Заполнить бюджет')}</Link>}</p>
                    )}
                  </div>
                </>
              )}
            </div>
            {data.accounts && (
              <div>
                <h2>{tr('Остатки')}</h2>
                <div className="panel">
                  {data.accounts.map((a) => (
                    <Link key={a.id} href={`/finance/operations?accountId=${a.id}`} className="plain-row">
                      <span><b>{a.name}</b><small>{[ACCOUNT_KIND[a.kind], many && !company && companyName(a.companyId), a.archived && tr('в архиве')].filter(Boolean).join(', ')}</small></span>
                      <span className="right"><Sum v={a.balance} c={a.currency} strong />{a.currency !== data.main && <small>{a.main === null ? tr('нет курса') : <>≈ <Sum v={a.main} c={data.main} /></>}</small>}</span>
                    </Link>
                  ))}
                  {!data.accounts.length && <p className="hint fin-pad">{tr('Счетов пока нет.')}</p>}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
