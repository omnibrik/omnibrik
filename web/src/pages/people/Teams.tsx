// Команды и отделы. Отдел это команда, в которую входят другие.
import { GripVertical, Plus, RotateCcw } from 'lucide-react';
import { useState, type DragEvent, type FormEvent } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { count } from '@crm/shared/plural';
import { isAdmin } from '@crm/shared/rights';
import { api, useGet, useSend } from '../../app/api';
import { useCan, useDirectory, useMe } from '../../app/session';
import { Dialog, Empty, Loading, PageHead, Picker } from '../../ui/kit';
import { say } from '../../ui/toast';
import { useChoices } from '../settings/Choices';
import { PEOPLE, PEOPLE_WORD, useTabs, useTeams, useUsers, type TeamRow } from './data';
import { SubNav } from './SubNav';

/** Команда со всеми вложенными. */
function inside(list: TeamRow[], id: string): Set<string> {
  const out = new Set([id]);
  for (const x of out) for (const t of list) if (t.parentId === x) out.add(t.id);
  return out;
}
function tree(list: TeamRow[]): { team: TeamRow; level: number }[] {
  const known = new Set(list.map((t) => t.id));
  const walk = (parent: string | null, level: number): { team: TeamRow; level: number }[] =>
    list.filter((t) => (parent ? t.parentId === parent : !t.parentId || !known.has(t.parentId))).flatMap((team) => [{ team, level }, ...walk(team.id, level + 1)]);
  return walk(null, 0);
}

function TeamDialog({ team, list, onClose }: { team: TeamRow | null; list: TeamRow[]; onClose: () => void }) {
  const d = useDirectory();
  const me = useMe();
  // Правило компании «Кто назначает руководителя команды?».
  const rules = useChoices().data?.values;
  const names = rules?.teamLeads !== 'admin' || isAdmin(me.access);
  const [name, setName] = useState(team?.name ?? '');
  const [leadId, setLead] = useState(team?.leadId ?? null);
  const [parentId, setParent] = useState(team?.parentId ?? null);
  // Кого вошедший может переводить: те же правила, что в карточке сотрудника.
  const staff = (useUsers().data?.users ?? []).filter((u) => u.status !== 'dismissed');
  const moves = useCan('users');
  const mine = staff.filter((u) => team && u.teamId === team.id);
  const may = (u: (typeof staff)[number]) => u.mayChange && (u.id !== me.id || isAdmin(me.access) || rules?.teamSelf === 'self');
  const now = mine.filter(may).map((u) => u.id);
  const [picked, setPicked] = useState<string[] | null>(null);
  const chosen = picked ?? now;
  const fixed = mine.filter((u) => !may(u));
  const change = { add: chosen.filter((x) => !now.includes(x)), remove: now.filter((x) => !chosen.includes(x)) };
  const nested = team ? inside(list, team.id) : new Set<string>();
  // Свои люди сверху: обычно руководитель один из них.
  const people = d.users.filter((u) => u.active).sort((a, b) => Number(b.teamId === team?.id) - Number(a.teamId === team?.id));
  const save = useSend(() => (team ? api.patch(`/teams/${team.id}`, { name, leadId, parentId, ...change }) : api.post('/teams', { name, parentId, add: chosen })), { refresh: PEOPLE, done: team ? tr('Сохранено') : tr('Команда создана'), onDone: onClose });
  const restore = useSend((id: string) => api.post(`/teams/${id}/restore`), { refresh: PEOPLE });
  const archive = useSend((id: string) => api.post(`/teams/${id}/archive`), { refresh: PEOPLE, onDone: (_, id) => { onClose(); say(tr('Команда в архиве'), () => restore.mutate(id)); } });
  const error = (k: string) => save.error?.fields[k] && <small className="form-error" role="alert">{save.error.fields[k]}</small>;
  // Пока команда где-то выбрана, в архив её не убрать: там осталось бы пустое место.
  const places = useGet<{ places: string[] }>(team ? `/teams/${team.id}/places` : null, { staleTime: 0 }).data?.places ?? [];
  const busy = team && (nested.size > 1 ? tr('В архив отдел можно убрать, когда из него перенесут вложенные команды.') : team.people > 0 ? tr('В архив команду можно убрать, когда в ней никого не останется.') : null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={team ? team.name : tr('Новая команда')}>
      <form onSubmit={submit}>
        <label className="input-field"><span>{tr('Название')}</span><input className="input" autoFocus={!team} value={name} onChange={(e) => setName(e.target.value)} />{error('name')}</label>
        <div className="input-field">
          <span>{tr('Входит в отдел')}</span>
          <Picker label={tr('Входит в отдел')} placeholder={tr('Сама по себе')} value={parentId ? [parentId] : []} onChange={([v]) => setParent(v ?? null)} options={list.filter((t) => !nested.has(t.id)).map((t) => ({ value: t.id, label: t.name }))} />
          {error('parentId') || <small className="hint">{tr('Отделом становится любая команда, в которую входят другие.')}</small>}
        </div>
        {team && (
          <div className="input-field">
            <span>{nested.size > 1 ? tr('Руководитель') : tr('Руководитель команды')}</span>
            {!names ? <span>{d.user(leadId)?.name ?? tr('Не назначен')}<small className="hint">{tr('Руководителя команды назначает администратор')}</small></span> : <Picker label={tr('Руководитель команды')} placeholder={tr('Не назначен')} value={leadId ? [leadId] : []} onChange={([v]) => setLead(v ?? null)} options={people.map((u) => ({ value: u.id, label: u.name, hint: u.teamId === team.id ? tr('Из этой команды') : (d.team(u.teamId)?.name ?? tr('Без команды')) }))} />}
            {error('leadId') || <small className="hint">{nested.size > 1 ? tr('Видит работу команды и всех вложенных, получает её просроченные задачи.') : tr('Видит работу команды, получает её просроченные задачи.')}</small>}
          </div>
        )}
        {moves && staff.length > 0 && (
          <div className="input-field">
            <span>{tr('Люди команды')}</span>
            <Picker multiple label={tr('Люди команды')} placeholder={tr('Выберите людей')} value={chosen} onChange={setPicked}
              options={staff.filter(may).sort((a, b) => Number(now.includes(b.id)) - Number(now.includes(a.id))).map((u) => ({ value: u.id, label: u.name, hint: now.includes(u.id) ? tr('Из этой команды') : (d.team(u.teamId)?.name ?? tr('Без команды')) }))} />
            <small className="hint">{fixed.length ? tr('Ещё в команде: {list}. Их переводит администратор.', { list: fixed.map((u) => u.name).join(', ') }) : tr('Человек состоит в одной команде: выбранный перейдёт сюда из прежней.')}</small>
          </div>
        )}
        <div className="dialog-actions spread">
          {team && <button type="button" className="btn" disabled={archive.isPending || !!busy || places.length > 0} onClick={() => archive.mutate(team.id)}>{tr('В архив')}</button>}
          <button className="btn primary" disabled={!name.trim() || save.isPending}>{team ? tr('Сохранить') : tr('Создать команду')}</button>
        </div>
        {busy && <p className="hint">{busy} {team.people > 0 && <Link className="link" href={`/people?team=${team.id}`}>{tr('Показать людей')}</Link>}</p>}
        {places.length > 0 && (
          <div className="team-places">
            <p className="hint">{tr('Команда выбрана в других настройках. Чтобы убрать её в архив, сначала выберите там другую:')}</p>
            <ul className="facts">{places.map((x) => <li key={x}>{x}</li>)}</ul>
          </div>
        )}
      </form>
    </Dialog>
  );
}

export function Teams() {
  const d = useDirectory();
  const tabs = useTabs();
  const manages = useCan('teams');
  const { data, error } = useTeams();
  const [open, setOpen] = useState<TeamRow | 'new' | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const restore = useSend((id: string) => api.post(`/teams/${id}/restore`), { refresh: PEOPLE, done: tr('Команда возвращена') });
  const move = useSend(({ id, parentId }: { id: string; parentId: string | null }) => api.patch(`/teams/${id}`, { parentId }), { refresh: PEOPLE });
  if (error) return <Empty title={tr('Команды не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const [live, archived] = [data.filter((t) => !t.archivedAt), data.filter((t) => t.archivedAt)];
  const dragged = live.find((t) => t.id === drag);
  const own = drag ? inside(live, drag) : new Set<string>();
  const drop = (to: TeamRow | null) => {
    const from = dragged;
    setDrag(null);
    setOver(null);
    if (!from || from.parentId === (to?.id ?? null)) return;
    const back = { id: from.id, parentId: from.parentId };
    move.mutate({ id: from.id, parentId: to?.id ?? null }, { onSuccess: () => say(to ? tr('«{name}» теперь входит в «{name2}»', { name: from.name, name2: to.name }) : tr('«{name}» теперь сама по себе', { name: from.name }), () => move.mutate(back)) });
  };
  /** Бросить можно на любую команду, кроме самой себя и вложенных в неё. */
  const target = (key: string, to: TeamRow | null) => ({
    onDragOver: (e: DragEvent) => {
      if (!drag || (to && own.has(to.id))) return;
      e.preventDefault();
      setOver(key);
    },
    onDragLeave: () => setOver((x) => (x === key ? null : x)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      if (!to || !own.has(to.id)) drop(to);
    },
  });
  const row = (t: TeamRow) => {
    const all = inside(live, t.id);
    const people = live.filter((x) => all.has(x.id)).reduce((n, x) => n + x.people, 0);
    return (
      <>
        <span>
          <b>{t.name}</b>
          <small>{t.leadId ? `${all.size > 1 ? tr('Руководитель') : tr('Руководитель команды')} ${d.user(t.leadId)?.name ?? '…'}` : people ? tr('Руководитель команды не назначен') : tr('Пока пусто')}</small>
        </span>
        <span className="hint">{count(people, PEOPLE_WORD)}</span>
      </>
    );
  };
  return (
    <div className="page">
      <PageHead title={tr('Команды')} about={tr('Права роли можно ограничить строками и заявками своей команды')} actions={manages && <button type="button" className="btn primary" onClick={() => setOpen('new')}><Plus size={16} /> {tr('Создать команду')}</button>} />
      <SubNav label={tr('Сотрудники')} tabs={tabs} />
      {live.length ? (
        <>
          {manages && <p className="hint drag-hint">{tr('Чтобы собрать отдел, перетащите одну команду на другую или откройте команду и выберите отдел.')}</p>}
          <div className="panel">
            {tree(live).map(({ team: t, level }) => (manages ? (
              <button key={t.id} type="button" className="plain-row team-row" style={{ paddingLeft: 14 + level * 26 }} data-over={over === t.id || undefined} data-dragged={own.has(t.id) || undefined}
                draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', t.name); e.dataTransfer.effectAllowed = 'move'; setDrag(t.id); }} onDragEnd={() => { setDrag(null); setOver(null); }} {...target(t.id, t)} onClick={() => setOpen(t)}>
                <GripVertical size={15} className="grip" aria-hidden="true" />{row(t)}
              </button>
            ) : <Link key={t.id} className="plain-row" style={{ paddingLeft: 18 + level * 26 }} href={`/people?team=${t.id}`}>{row(t)}</Link>))}
          </div>
          {dragged?.parentId && <div className="drop-top" data-over={over === 'top' || undefined} {...target('top', null)}>{tr('Перетащите сюда, чтобы вынести из отдела')}</div>}
        </>
      ) : <Empty title={tr('Команд пока нет')} text={manages ? tr('Создайте первую и переведите в неё людей.') : undefined} />}
      {archived.length > 0 && (
        <section className="people-section">
          <h2>{tr('Архив')}</h2>
          <div className="panel">
            {archived.map((t) => <div key={t.id} className="plain-row"><span><b>{t.name}</b></span>{manages && <button type="button" className="btn small" onClick={() => restore.mutate(t.id)}><RotateCcw size={14} /> {tr('Вернуть')}</button>}</div>)}
          </div>
        </section>
      )}
      {open && <TeamDialog key={open === 'new' ? 'new' : open.id} team={open === 'new' ? null : open} list={live} onClose={() => setOpen(null)} />}
    </div>
  );
}
