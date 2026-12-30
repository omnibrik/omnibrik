// Блок на карточке сотрудника: сколько отработал с начала недели.
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { addDays, startOf } from '@crm/shared/report';
import { can, leadsFor } from '@crm/shared/rights';
import { minutesText, type WorkReply } from '@crm/shared/worktime';
import { useGet } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';

export function TimeBlock({ userId }: { userId: string }) {
  const { access } = useMe();
  const user = useDirectory().user(userId);
  const mine = !!user && !user.agent && (can(access, 'time') || leadsFor(access, user.teamId, 'time') || leadsFor(access, user.teamId, 'hours'));
  const from = startOf(new Date().toLocaleDateString('en-CA'), 'week');
  const { data } = useGet<WorkReply>(mine ? `/time/people/${userId}?from=${from}&to=${addDays(from, 6)}` : null);
  if (!data || (!data.tracked.activity && !data.tracked.shifts && !data.totals.minutes)) return null;
  return (
    <section className="card-block">
      <h3>{tr('Рабочее время')}</h3>
      <p>{tr('С начала недели: {time}', { time: minutesText(data.totals.minutes) })}</p>
      <Link href={`/me/team/${userId}`} className="btn as-link">{tr('Часы и статистика')}</Link>
    </section>
  );
}
