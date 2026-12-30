// «Моя работа»: смена, часы, статистика, рост и начисления.
import { ArrowRight } from 'lucide-react';
import { Link } from 'wouter';
import type { BlockId } from '@crm/shared/cabinet';
import { locale, tr } from '@crm/shared/i18n';
import { formatMoney } from '@crm/shared/money';
import type { Growth } from '@crm/shared/motivation';
import { ACTIVE_FOR, LATE_MARKS } from '@crm/shared/worktime';
import { useGet } from '../../app/api';
import { useAskedDay } from '../../app/day';
import type { Mine } from '../finance/data';
import { Level } from '../motivation/parts';
import { useTimeNow } from './data';
import { Hours } from './Hours';
import { ShiftCard } from './Shift';
import { WORK_BLOCKS } from './slots';
import { StatsBlock } from './Stats';

/** Что записывается, а что нет. Стоит рядом с часами всегда, а не только в первый день. */
function About({ activity, shifts }: { activity: boolean; shifts: boolean }) {
  return (
    <details className="me-about">
      <summary>{tr('Что записывается о моей работе')}</summary>
      <ul>
        {shifts && <li>{tr('Начало, перерывы и конец смены: их вы отмечаете кнопкой. В табель идёт время смены.')}</li>}
        {activity && <li>{tr('Номера минут, когда страница открыта на экране и вы не дольше {n} минут назад двигали мышью, печатали или нажимали. Открытая и забытая вкладка не считается.', { n: ACTIVE_FOR })}</li>}
        {activity && <li>{tr('Если связь пропала, минуты сохранятся в браузере и уйдут, когда она вернётся в течение {n} минут.', { n: LATE_MARKS })}</li>}
        <li>{tr('Не записывается: что вы печатаете, что на экране, какие страницы открываете и чем заняты вне системы.')}</li>
        <li>{tr('Ваш руководитель, администратор и сотрудники с правом «Видеть учёт времени всех сотрудников» видят те же цифры, что и вы.')}</li>
      </ul>
    </details>
  );
}

function GrowthCard() {
  const { data: g } = useGet<Growth>('/motivation/me');
  if (!g?.lines.length) return null;
  return (
    <Link href="/motivation" className="panel me-card">
      <span><b>{tr('Мой рост')}</b><span className="pills">{g.lines.map((l) => <Level key={l.id} grade={l.grade} />)}</span></span>
      <ArrowRight size={17} aria-hidden="true" />
    </Link>
  );
}
function PayCard() {
  const { data } = useGet<Mine>('/finance/mine');
  if (!data || !(data.open.length || data.slips.length || data.debts.length)) return null;
  const sums = new Map<string, number>();
  for (const a of data.open) sums.set(a.currency, (sums.get(a.currency) ?? 0) + a.amount);
  const open = [...sums].map(([c, v]) => formatMoney(v, c)).join(' + ');
  const last = data.slips[0];
  return (
    <Link href="/finance/mine" className="panel me-card">
      <span><b>{tr('Мои начисления')}</b><small>{open ? tr('Ещё не утверждено: {sum}', { sum: open }) : last?.item.total != null ? tr('Последний листок: {month}, {sum}', { month: new Date(`${last.month}-01T00:00:00`).toLocaleDateString(locale(), { month: 'long' }), sum: formatMoney(last.item.total, last.item.currency) }) : tr('Расчётные листы и авансы')}</small></span>
      <ArrowRight size={17} aria-hidden="true" />
    </Link>
  );
}

export function Work({ shown }: { shown: (id: BlockId) => boolean }) {
  const { data: now } = useTimeNow();
  const day = useAskedDay();
  const tracked = !!now && (now.activity || now.shifts);
  return (
    <>
      {shown('work') && <ShiftCard />}
      {(shown('growth') || shown('pay')) && <div className="me-cards">{shown('growth') && <GrowthCard />}{shown('pay') && <PayCard />}</div>}
      {shown('work') && WORK_BLOCKS.map((B, i) => <B key={i} />)}
      {shown('work') && now && (
        <>
          {tracked && <About activity={now.activity} shifts={now.shifts} />}
          {!tracked && <p className="hint me-off">{tr('Учёт рабочего времени за вами не ведётся.')}</p>}
          {(tracked || day) && <Hours key={day} id="me" start={day} />}
          <StatsBlock id="me" />
        </>
      )}
    </>
  );
}
