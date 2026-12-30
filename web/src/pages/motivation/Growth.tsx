// «Мой рост» и та же картина чужими глазами: уровень, расстояние до следующего, комиссии, ставки, калькулятор.
import { ArrowRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import { formatMoney, toMinor } from '@crm/shared/money';
import { earn, forecast, GROWTH_PERIODS, METRICS, progressText, type Growth, type GrowthLine, type RateInfo } from '@crm/shared/motivation';
import { useGet } from '../../app/api';
import { Empty, Loading } from '../../ui/kit';
import { capital, dayText, monthName } from '../finance/data';
import { AmountInput, Labeled, MonthNav, Note, Stat, Sum } from '../finance/parts';
import { afterDays, dayOf, num, typed, useRights } from './data';
import { Bar, Head, Level } from './parts';

function Line({ line, main, own }: { line: GrowthLine; main: string | null; own: boolean }) {
  const { next, proposal, refusal } = line;
  const at = line.levels.findIndex((g) => g.id === line.grade.id);
  return (
    <section className="panel mot-line">
      <div className="mot-line-head">
        <div><small className="hint">{line.name}</small><h2><Level grade={line.grade} /></h2></div>
        <span className="hint">{tr('с {day}', { day: dayOf(line.since) })}</span>
      </div>
      {line.levels.length > 1 && (
        <ol className="mot-steps" aria-label={tr('Уровни')}>
          {line.levels.map((g, i) => <li key={g.id} data-state={i < at ? 'done' : i === at ? 'now' : undefined} aria-current={i === at ? 'step' : undefined}>{g.name}</li>)}
        </ol>
      )}
      {line.grade.about && <p className="hint">{line.grade.about}</p>}
      {proposal && <Note tone="plain">{own ? tr('Повышение до уровня «{name}» предложено {day}. Решение принимает руководитель.', { name: proposal.to, day: dayOf(proposal.at) }) : tr('Повышение до уровня «{name}» предложено {day} и ждёт решения.', { name: proposal.to, day: dayOf(proposal.at) })}</Note>}
      {refusal && <Note>{tr('Уровень «{name}» пока не одобрен: {reason}. Снова предложим после {day}.', { name: refusal.to, reason: refusal.reason, day: dayOf(refusal.again) })}</Note>}
      {next ? (
        <div className="mot-next">
          <h3>{tr('До уровня «{name}»', { name: next.grade.name })}</h3>
          <p className="hint">{tr(GROWTH_PERIODS[next.period])}{next.items.length > 1 && `, ${next.match === 'all' ? tr('нужны все условия') : tr('хватит любого условия')}`}</p>
          {next.items.map((p, i) => <Bar key={i} item={p} label={tr(METRICS[p.metric].name)} text={progressText(p, main)} />)}
          {next.ready && !proposal && !refusal && <Note tone="plain">{tr('Все условия выполнены, система скоро предложит повышение.')}</Note>}
        </div>
      ) : <p className="hint">{at === line.levels.length - 1 ? tr('Это старший уровень в линейке.') : tr('Условия следующего уровня пока не заданы.')}</p>}
    </section>
  );
}

const total = (rates: RateInfo[], next: boolean, count: number, sum: number): { sum: number; unknown: number } => {
  let out = 0;
  let unknown = 0;
  for (const r of rates.filter((x) => x.who !== 'lead')) {
    const one = earn(r, next, count, sum);
    if (one === null) unknown++;
    else out += one;
  }
  return { sum: out, unknown };
};
function Calculator({ g }: { g: Growth }) {
  const [count, setCount] = useState(typed(g.pace.count || null));
  const [sum, setSum] = useState(typed(g.pace.sum ? Math.round(g.pace.sum) : null));
  const rates = g.rates ?? [];
  const pace = { count: num(count), sum: num(sum) };
  const [now, later] = [total(rates, false, pace.count, pace.sum), total(rates, true, pace.count, pace.sum)];
  const next = g.lines.filter((l) => l.next);
  const money = (n: number) => formatMoney(toMinor(n, g.main), g.main);
  const empty = !pace.count && !pace.sum;
  return (
    <section className="fin-section">
      <h2>{tr('Сколько получу, если…')}</h2>
      <div className="panel mot-calc">
        <div className="pair-fields">
          <Labeled name={tr('Закрою процессов за месяц')} hint={tr('За последние 30 дней: {n}', { n: g.pace.count })}><input className="input" inputMode="numeric" aria-label={tr('Закрою процессов за месяц')} value={count} onChange={(e) => setCount(e.target.value)} /></Labeled>
          <Labeled name={tr('На общую сумму')} hint={tr('За последние 30 дней: {sum}', { sum: money(Math.round(g.pace.sum)) })}><AmountInput label={tr('На общую сумму')} value={sum} onChange={setSum} code={g.main} /></Labeled>
        </div>
        {rates.length > 0 && (
          <dl className="mot-result" aria-live="polite">
            <div><dt>{tr('На нынешнем уровне')}</dt><dd>{money(now.sum)}</dd></div>
            {rates.some((r) => r.next !== null) && <div><dt>{tr('На следующем уровне')}</dt><dd>{money(later.sum)}</dd></div>}
          </dl>
        )}
        {rates.length > 0 && <p className="hint">{rates[0].sample ? tr('Прогноз по вашим последним заявкам ({n}): учтено, какая их часть подходит под правила и с кем вы делите комиссию.', { n: rates[0].sample }) : tr('Закрытых заявок у вас ещё не было, поэтому считается, что под правила подойдёт каждая.')}</p>}
        {rates.some((r) => r.who === 'lead') && <p className="hint">{tr('Комиссия за заявки команды сюда не входит.')}</p>}
        {now.unknown > 0 && <p className="hint">{tr('Часть правил заранее не посчитать: у формулы ещё нет заявок или у валюты нет курса.')}</p>}
        {next.map((l) => {
          const f = forecast(l.next!.match, l.next!.period, l.next!.items, pace, g.today);
          const name = l.next!.grade.name;
          return (
            <p key={l.id} className="mot-when">
              {f.days === 0 ? tr('Условия уровня «{name}» уже выполнены.', { name }) : f.days !== null ? tr('При таком темпе уровень «{name}» через {n} {n|день|дня|дней}, {day}.', { name, n: f.days, day: afterDays(g.today, f.days) })
                : empty ? tr('Укажите свой темп, и здесь появится, когда вы дойдёте до уровня «{name}».', { name }) : tr('При таком темпе до уровня «{name}» не дойти: {list}.', { name, list: f.blocked.map((p) => tr(METRICS[p.metric].name).toLowerCase()).join(', ') })}
            </p>
          );
        })}
      </div>
    </section>
  );
}

/** Комиссии за месяц. */
function Commissions({ g }: { g: Growth }) {
  if (!g.commissions.length) return <div className="panel"><p className="hint pad">{tr('За {month} комиссий нет.', { month: monthName(g.month) })}</p></div>;
  return (
    <div className="panel">
      {g.commissions.map((c) => (
        <div key={c.id} className="plain-row mot-paid" data-off={!!c.reversed || undefined}>
          <span>
            <b>{c.title ? <Link href={`/requests/${c.requestId}`}>{tr('№ {no}. {title}', { no: String(c.no), title: c.title })}</Link> : tr('№ {no}. {title}', { no: String(c.no), title: c.process })}</b>
            <small>{[dayText(c.day), c.rule, c.how].filter(Boolean).join(' · ')}</small>
            {c.reversed && <small className="over">{tr('Отменена: {reason}', { reason: c.reversed.reason })}</small>}
            {c.problem && <small className="over">{tr('Не посчитана: {reason}', { reason: c.problem })}</small>}
          </span>
          {!c.problem && <Sum v={c.amount} c={c.currency} />}
        </div>
      ))}
    </div>
  );
}

/** own: страница самого человека, с калькулятором. Иначе это панель для руководителя. */
export function GrowthView({ g, month, setMonth, own }: { g: Growth; month: string | null; setMonth: (m: string) => void; own: boolean }) {
  const { hours } = g;
  const sum = g.total !== null ? <Sum v={g.total} c={g.main} strong /> : g.totals.map((x) => formatMoney(x.amount, x.currency)).join(' + ') || <Sum v={0} c={g.main} strong />;
  return (
    <>
      {g.lines.length > 0 && <div className="mot-lines">{g.lines.map((l) => <Line key={l.id} line={l} main={g.main} own={own} />)}</div>}
      <section className="fin-section">
        <div className="team-head"><h2>{own ? tr('Заработано') : g.moneyHidden ? tr('Как работает') : tr('Комиссии')}</h2><MonthNav value={month ?? g.month} onChange={setMonth} /></div>
        <div className="stats mot-stats" data-n={1 + (g.moneyHidden ? 0 : 1) + (hours ? 1 : 0)}>
          {!g.moneyHidden && <Stat name={tr('Комиссии за заявки')} note={capital(monthName(g.month))}>{sum}</Stat>}
          {hours && <Stat name={tr('По часам')} note={hours.waiting > 0 ? tr('{n} ч ещё ждут одобрения', { n: hours.waiting.toLocaleString(locale()) }) : tr('{n} ч, {price} за час', { n: hours.hours.toLocaleString(locale()), price: formatMoney(hours.items.at(-1)!.price, hours.items.at(-1)!.currency) })}><Sum v={hours.main} c={g.main} strong /></Stat>}
          <Stat name={tr('Темп за 30 дней')} note={g.pace.sum > 0 ? tr('на {sum}', { sum: formatMoney(toMinor(Math.round(g.pace.sum), g.main), g.main) }) : undefined}>{tr('{n} {n|процесс|процесса|процессов}', { n: g.pace.count })}</Stat>
        </div>
        {g.moneyHidden ? <p className="hint">{tr('Суммы комиссий ваша роль не открывает.')}</p> : <Commissions g={g} />}
      </section>
      {!!g.rates?.length && (
        <section className="fin-section">
          <h2>{own ? tr('Мои ставки') : tr('Ставки')}</h2>
          <div className="panel">
            {g.rates.map((r) => <div key={r.ruleId} className="plain-row"><span><b>{r.name}</b><small>{r.text}</small></span></div>)}
          </div>
        </section>
      )}
      {own && (!!g.rates?.length || g.lines.some((l) => l.next)) && <Calculator g={g} />}
      {g.history.length > 0 && (
        <section className="fin-section">
          <h2>{tr('История уровней')}</h2>
          <ul className="panel mot-history">
            {g.history.map((h) => (
              <li key={h.id}>
                <span className="hint">{dayOf(h.since)}</span>
                <span>{h.grade ? <Level grade={h.grade} /> : tr('Убран из линейки')} <span className="hint">{h.line}</span>
                  <small>{[h.how === 'role' ? tr('Вместе с ролью') : h.how === 'process' ? tr('Повышение одобрил(а) {name}', { name: h.by ?? tr('система') }) : tr('Назначил(а) {name}', { name: h.by ?? tr('система') }), h.reason].filter(Boolean).join('. ')}</small>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function MinePage() {
  const { manage } = useRights();
  const [month, setMonth] = useState<string | null>(null);
  const { data: g, error } = useGet<Growth>(`/motivation/me${month ? `?month=${month}` : ''}`, { placeholderData: (old) => old });
  if (error && !g) return <Empty title={tr('Страница не загрузилась')} text={error.message} />;
  if (!g) return <Loading />;
  const blank = !g.lines.length && !g.rates?.length && !g.commissions.length && !g.hours && !g.history.length && !month;
  return (
    <div className="page fin mot">
      <Head title={tr('Мой рост')} about={tr('Уровень, ставки и комиссии. Это видите вы и те, кто настраивает мотивацию. Что из этого открыто вашему руководителю, задано в его роли.')} />
      {blank ? (
        <Empty title={tr('Уровней и комиссий для вас пока нет')} text={manage ? tr('Начните с линейки уровней, потом добавьте правила комиссий и условия повышения.') : tr('Когда их настроят, здесь появятся ваш уровень, условия следующего и заработок за каждую заявку.')}>
          {manage && <Link href="/motivation/levels" className="btn primary as-link">{tr('Настроить уровни')} <ArrowRight size={16} /></Link>}
        </Empty>
      ) : <GrowthView g={g} month={month} setMonth={setMonth} own />}
    </div>
  );
}
