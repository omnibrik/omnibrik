// Статистика человека за период: сейчас, раньше и в среднем по команде. Числа считает сервер теми же правилами, что отчёты и «Мотивация».
import { ArrowDown, ArrowUp } from 'lucide-react';
import { keepPreviousData } from '@tanstack/react-query';
import { useState } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import { rangeText } from '@crm/shared/report';
import { STAT_IDS, STATS, TEAM_FROM, type StatId, type StatsReply } from '@crm/shared/worktime';
import { useGet } from '../../app/api';
import { Loading } from '../../ui/kit';
import type { Range } from '../reports/data';
import { PeriodPicker } from '../reports/Period';
import '../reports/reports.css';
import { periodQuery, stat, STAT_PERIODS } from './data';

/** Насколько изменилось. Доли сравниваем разницей в пунктах, остальное в процентах. */
export function Change({ id, now, was }: { id: StatId; now: number | null; was: number | null }) {
  if (now === null || was === null || now === was) return null;
  const share = STATS[id].kind === 'share';
  if (!share && !was) return null;
  const by = Math.abs(share ? now - was : ((now - was) / was) * 100);
  const n = by.toLocaleString(locale(), { maximumFractionDigits: by < 10 ? 1 : 0 });
  const text = share ? tr('{n} п. п.', { n }) : `${n}%`;
  const up = now > was;
  const I = up ? ArrowUp : ArrowDown;
  return (
    <span className="rp-delta" data-tone={STATS[id].good === null ? undefined : up === (STATS[id].good === 'up') ? 'good' : 'bad'} title={tr('Было {value}', { value: stat(id, was) })}>
      <I size={13} aria-hidden="true" /><span aria-hidden="true">{text}</span><span className="sr">{up ? tr('больше на {n}', { n: text }) : tr('меньше на {n}', { n: text })}</span>
    </span>
  );
}
export const timedStats = (timed: boolean) => STAT_IDS.filter((id) => timed || (id !== 'minutes' && id !== 'active'));

export function StatsBlock({ id }: { id: string }) {
  const [period, setPeriod] = useState<Range>({ kind: 'month' });
  const { data: r, error, isPlaceholderData } = useGet<StatsReply>(`/time/people/${id}/stats?${periodQuery(period)}`, { placeholderData: keepPreviousData });
  // О том, что время человека закрыто, уже сказано над часами: выбирать период незачем.
  if (error?.status === 403) return null;
  return (
    <section className="me-part">
      <div className="me-tools"><h2>{tr('Статистика')}</h2><PeriodPicker value={period} onChange={setPeriod} kinds={STAT_PERIODS} /></div>
      {error ? <p className="form-error">{error.message}</p> : !r ? <Loading /> : (
        <div data-old={isPlaceholderData || undefined}>
          <div className="panel">
            <table className="me-stats">
              <thead><tr><th>{tr('Показатель')}</th><th>{tr('Сейчас')}</th><th>{tr('Раньше')}</th>{r.team && <th>{tr('В среднем по команде')}</th>}</tr></thead>
              <tbody>
                {timedStats(r.timed).map((k) => (
                  <tr key={k}>
                    <th scope="row">{tr(STATS[k].name)}<small>{tr(STATS[k].about)}</small></th>
                    <td data-label={tr('Сейчас')}><b>{stat(k, r.now[k])}</b> <Change id={k} now={r.now[k]} was={r.prev[k]} /></td>
                    <td data-label={tr('Раньше')}>{stat(k, r.prev[k])}</td>
                    {r.team && <td data-label={tr('По команде')}>{stat(k, STATS[k].kind === 'count' && r.team[k] !== null ? Math.round(r.team[k] * 10) / 10 : r.team[k])}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="hint me-under">{tr('Сейчас: {now}. Раньше: {prev}.', { now: rangeText(r.range), prev: rangeText(r.prevRange) })} {!r.team && tr('Среднее по команде видно, когда в ней не меньше {n} человек: иначе по нему можно узнать чужие цифры.', { n: TEAM_FROM })}</p>
        </div>
      )}
    </section>
  );
}
