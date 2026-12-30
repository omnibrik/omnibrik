// «Кто есть кто»: карточки коллег, своя карточка и ближайшие дни рождения.
import { Cake, MessageCircle, Search } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import type { Colleague, MyCard } from '@crm/shared/company';
import type { FieldType } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { safeLink } from '@crm/shared/talk';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Avatar, Dialog, Empty, Loading, Picker, Pill, Toggle } from '../../ui/kit';

import { birthdayText, daysTo, dayText, usePeople, useWriteTo } from './data';

const shiftText = (p: Colleague) => (p.shift?.until ? tr('На смене до {time}', { time: p.shift.until }) : tr('На смене'));
const awayText = (p: Colleague) => (p.away?.until ? tr('В отпуске по {date}', { date: dayText(p.away.until) }) : tr('В отпуске'));
/** Телефон и почта открывают звонок и письмо, остальное просто текст. */
function Contact({ type, text }: { type: FieldType; text: string }) {
  const href = type === 'phone' ? `tel:${text.replace(/[^\d+]/g, '')}` : type === 'email' ? `mailto:${text}` : type === 'url' ? text : null;
  const safe = href && safeLink(href);
  return safe ? <a href={safe} {...(type === 'url' ? { target: '_blank', rel: 'noopener noreferrer nofollow' } : {})}>{text}</a> : <>{text}</>;
}

function Roles({ ids }: { ids: string[] }) {
  const d = useDirectory();
  return <span className="pills">{ids.map((id) => d.role(id)).filter((r) => !!r).map((r) => <Pill key={r.id} color={r.color}>{r.name}</Pill>)}</span>;
}

function Card({ p, onClose }: { p: Colleague; onClose: () => void }) {
  const d = useDirectory();
  const me = useMe();
  const write = useWriteTo();
  const person = (id: string) => <Link href={`/company/people/${id}`}>{d.user(id)?.name}</Link>;
  return (
    <Dialog open side onOpenChange={(o) => !o && onClose()} title={p.name}>
      <div className="co-card">
        <Avatar name={p.name} photo={p.photo} />
        <div><Roles ids={p.roleIds} />{p.away && <p className="co-away">{awayText(p)}</p>}{p.shift && <p className="co-on">{shiftText(p)}</p>}</div>
      </div>
      <dl className="facts-list">
        {p.teamId && <div><dt>{tr('Команда')}</dt><dd>{d.team(p.teamId)?.name}</dd></div>}
        {p.leadId && <div><dt>{tr('Руководитель')}</dt><dd>{person(p.leadId)}</dd></div>}
        {p.away?.substituteId && <div><dt>{tr('Кто сейчас заменяет')}</dt><dd>{person(p.away.substituteId)}</dd></div>}
        {p.contacts.map((c) => <div key={c.field.id}><dt>{c.field.name}</dt><dd><Contact type={c.field.type} text={c.text} /></dd></div>)}
        {p.birthday && <div><dt>{tr('День рождения')}</dt><dd>{birthdayText(p.birthday)}</dd></div>}
      </dl>
      {p.id !== me.id && <button type="button" className="btn primary fit" disabled={write.isPending} onClick={() => write.mutate(p.id)}><MessageCircle size={16} /> {tr('Написать')}</button>}
    </Dialog>
  );
}

function Mine({ onClose }: { onClose: () => void }) {
  const { data, error } = useGet<MyCard>('/company/me');
  const save = useSend((b: { field: string; shown: boolean }) => api.put('/company/me', b), { refresh: ['/company/me', '/company/people'] });
  const own = data?.contacts.filter((c) => c.mode === 'own') ?? [];
  const all = data?.contacts.filter((c) => c.mode === 'all') ?? [];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Что коллеги видят обо мне')} about={tr('Имя, фото, роль, команду и руководителя видят все. Остальное ниже.')}>
      {error && <p className="hint">{error.message}</p>}
      {!data && !error && <Loading />}
      {data && !own.length && !all.length && !data.birthday && <p className="hint">{tr('Больше ничего: контакты не заполнены или скрыты администратором.')}</p>}
      {own.map((c) => <Toggle key={c.field.id} on={c.shown} onChange={(shown) => save.mutate({ field: c.field.id, shown })}>{tr('Показывать «{name}»: {value}', { name: c.field.name, value: c.text })}</Toggle>)}
      {data?.birthday && <Toggle on={data.birthday.shown} onChange={(shown) => save.mutate({ field: 'birthday', shown })}>{tr('Показывать день рождения: {date}, без года', { date: birthdayText(data.birthday.date) })}</Toggle>}
      {all.length > 0 && <p className="hint">{tr('Видно всем по решению администратора: {list}.', { list: all.map((c) => tr('«{name}» ({text})', { name: c.field.name, text: c.text })).join(', ') })}</p>}
      <div className="dialog-actions"><Link href="/me" className="btn">{tr('Изменить фото и профиль')}</Link></div>
    </Dialog>
  );
}

const SOON = 30;
export function People({ id }: { id?: string }) {
  const d = useDirectory();
  const [, go] = useLocation();
  const { data, error } = usePeople();
  const [text, setText] = useState('');
  const [team, setTeam] = useState<string | null>(null);
  const [mine, setMine] = useState(false);
  if (error && !data) return <Empty title={tr('Список не загрузился')} text={error.message} />;
  if (!data) return <Loading />;
  const low = text.trim().toLowerCase();
  const inside = (teamId: string | null): boolean => { for (let t = d.team(teamId), n = 0; t && n < 50; t = d.team(t.parentId), n++) if (t.id === team) return true; return false; };
  const list = data.filter((p) => (!team || inside(p.teamId)) && (!low || [p.name, d.team(p.teamId)?.name, ...p.roleIds.map((r) => d.role(r)?.name), ...p.contacts.map((c) => c.text)].some((x) => x?.toLowerCase().includes(low))));
  const soon = data.flatMap((p) => (p.birthday ? [{ p, days: daysTo(p.birthday) }] : [])).filter((x) => x.days <= SOON).sort((a, b) => a.days - b.days).slice(0, 6);
  const open = data.find((p) => p.id === id);
  return (
    <>
      <div className="co-bar co-filters">
        <label className="inbox-search"><Search size={16} /><input className="input" type="search" aria-label={tr('Найти коллегу')} placeholder={tr('Имя, роль, команда')} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <Picker label={tr('Команда')} placeholder={tr('Все команды')} value={team ? [team] : []} options={d.teams.map((t) => ({ value: t.id, label: t.name }))} onChange={([x]) => setTeam(x ?? null)} />
        <button type="button" className="btn" onClick={() => setMine(true)}>{tr('Моя карточка')}</button>
      </div>
      {soon.length > 0 && !low && !team && <section className="co-soon"><h2><Cake size={16} aria-hidden="true" /> {tr('Дни рождения')}</h2><ul>{soon.map(({ p, days }) => <li key={p.id}><Link href={`/company/people/${p.id}`}>{p.name}</Link> <small>{days === 0 ? tr('сегодня') : days === 1 ? tr('завтра') : birthdayText(p.birthday!)}</small></li>)}</ul></section>}
      {list.length ? (
        <ul className="panel co-staff">
          {list.map((p) => (
            <li key={p.id}>
              <Link href={`/company/people/${p.id}`}>
                <Avatar name={p.name} photo={p.photo} />
                <span><b>{p.name}</b><small>{d.team(p.teamId)?.name ?? tr('Без команды')}</small></span>
                <Roles ids={p.roleIds} />
                <span className="co-state">{p.away ? awayText(p) : p.shift && <span className="co-on">{shiftText(p)}</span>}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : <Empty title={tr('Никого не нашлось')} text={tr('Попробуйте другое имя или уберите команду.')} />}
      {open && <Card p={open} onClose={() => go('/company/people')} />}
      {id && !open && <Dialog open onOpenChange={() => go('/company/people')} title={tr('Такого коллеги нет')} about={tr('Возможно, этот человек больше не работает в компании.')}><div className="dialog-actions"><button type="button" className="btn" onClick={() => go('/company/people')}>{tr('Понятно')}</button></div></Dialog>}
      {mine && <Mine onClose={() => setMine(false)} />}
    </>
  );
}
