// Схема компании: отделы, команды внутри них, руководитель и люди.
import type { ReactNode } from 'react';
import { Link } from 'wouter';
import type { Colleague } from '@crm/shared/company';
import { locale, tr } from '@crm/shared/i18n';
import { useDirectory } from '../../app/session';
import { Avatar, Empty, Loading } from '../../ui/kit';
import { usePeople } from './data';

function Person({ p, lead }: { p: Colleague; lead?: boolean }) {
  return <Link href={`/company/people/${p.id}`} className="co-person" data-lead={lead || undefined}><Avatar name={p.name} photo={p.photo} /><span>{p.name}{lead && <small>{tr('Руководитель')}</small>}</span></Link>;
}
export function Structure() {
  const d = useDirectory();
  const { data, error } = usePeople();
  if (error && !data) return <Empty title={tr('Схема не загрузилась')} text={error.message} />;
  if (!data) return <Loading />;
  const teams = [...d.teams].sort((a, b) => a.name.localeCompare(b.name, locale(), { numeric: true }));
  const known = new Set(teams.map((t) => t.id));
  // Пустая команда без вложенных ничего на схеме не объясняет: такие названы одной строкой внизу.
  const bare = new Set(teams.filter((t) => !data.some((p) => p.teamId === t.id || p.id === t.leadId) && !teams.some((x) => x.parentId === t.id)).map((t) => t.id));
  const node = (id: string, depth: number): ReactNode => {
    const t = d.team(id)!;
    const lead = data.find((p) => p.id === t.leadId);
    const people = data.filter((p) => p.teamId === id && p.id !== t.leadId);
    const inside = depth < 30 ? teams.filter((x) => x.parentId === id && !bare.has(x.id)) : [];
    return (
      <li key={id}>
        <section className="panel co-team">
          <h3>{t.name} <small>{tr('{n} {n|человек|человека|человек}', { n: data.filter((p) => p.teamId === id).length + (lead && lead.teamId !== id ? 1 : 0) })}</small></h3>
          {(lead || people.length > 0) ? <div>{lead && <Person p={lead} lead />}{people.map((p) => <Person key={p.id} p={p} />)}</div> : <p className="hint">{inside.length ? tr('Люди в командах ниже') : tr('Пока никого')}</p>}
        </section>
        {inside.length > 0 && <ul>{inside.map((x) => node(x.id, depth + 1))}</ul>}
      </li>
    );
  };
  const tops = teams.filter((t) => (!t.parentId || !known.has(t.parentId)) && !bare.has(t.id));
  const free = data.filter((p) => !p.teamId && !d.teams.some((t) => t.leadId === p.id));
  if (!teams.length && !free.length) return <Empty title={tr('Схемы пока нет')} text={tr('Она появится, когда в разделе «Сотрудники» заведут отделы и команды.')} />;
  return <ul className="co-scheme">{tops.map((t) => node(t.id, 0))}{free.length > 0 && <li><section className="panel co-team"><h3>{tr('Без команды')} <small>{tr('{n} {n|человек|человека|человек}', { n: free.length })}</small></h3><div>{free.map((p) => <Person key={p.id} p={p} />)}</div></section></li>}{bare.size > 0 && <li className="hint">{tr('Пока без людей: {list}', { list: teams.filter((t) => bare.has(t.id)).map((t) => t.name).join(', ') })}</li>}</ul>;
}
