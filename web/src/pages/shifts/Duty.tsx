// Блок «Кто на смене» для страницы раздела.
import './shifts.css';
import { Link } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import { reachOf } from '@crm/shared/rights';
import type { OnShiftNow } from '@crm/shared/shifts';
import { useGet } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Avatar, Loading } from '../../ui/kit';

const untilText = (iso: string, timezone: string) => new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', timeZone: timezone });

export function DutyList({ scope }: { scope: 'all' | 'team' }) {
  const d = useDirectory();
  const { access } = useMe();
  // Смены начинаются и кончаются сами, без чьей-то правки, поэтому список перечитывается раз в минуту.
  const { data, error } = useGet<OnShiftNow>('/shifts/now', { refetchInterval: 60_000 });
  if (error) return <p className="hint">{error.message}</p>;
  if (!data) return <Loading />;
  const reach = reachOf(access);
  const list = data.people.filter((p) => scope === 'all' || (p.teamId && reach.includes(p.teamId)));
  if (!list.length) return <p className="hint sb-none">{tr('Сейчас на смене никого нет')}</p>;
  return (
    <ul className="sb-list sh-duty">
      {list.map((p) => (
        <li key={p.id}><Link href={`/company/people/${p.id}`}><Avatar name={p.name} photo={p.photo} /><span><b>{p.name}</b><small>{p.roleIds.map((r) => d.role(r)?.name).filter(Boolean).join(', ')}</small></span><small>{p.resting ? tr('перерыв') : p.until ? tr('до {time}', { time: untilText(p.until, data.timezone) }) : ''}</small></Link></li>
      ))}
    </ul>
  );
}
