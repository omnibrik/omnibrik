// Отпуск и заместитель: форма, свой отпуск для личного кабинета и отпуска команды у руководителя.
import { useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import { LAST_DAY } from '@crm/shared/zone';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Loading, Picker } from '../../ui/kit';
import './people.css';
import { dayText, isAway, PEOPLE } from './data';

export interface AwayInfo {
  id: string;
  awayFrom: string | null;
  awayUntil: string | null;
  substituteId: string | null;
  /** Отпуска после ближайшего. */
  awayLater: { from: string; until: string; substituteId: string | null }[];
}
export function awayText(u: Pick<AwayInfo, 'awayFrom' | 'awayUntil'>): string | null {
  if (!u.awayFrom || !u.awayUntil) return null;
  if (isAway(u)) return tr('В отпуске по {awayUntil}', { awayUntil: dayText(u.awayUntil) });
  return new Date(`${u.awayUntil}T23:59:59`) < new Date() ? null : tr('Отпуск с {awayFrom} по {awayUntil}', { awayFrom: dayText(u.awayFrom), awayUntil: dayText(u.awayUntil) });
}

/** quiet: форма внутри карточки, где главная кнопка другая. */
export function AwayForm({ user, onDone, quiet }: { user: AwayInfo; onDone?: () => void; quiet?: boolean }) {
  const d = useDirectory();
  const past = !awayText(user);
  const [from, setFrom] = useState((!past && user.awayFrom) || '');
  const [until, setUntil] = useState((!past && user.awayUntil) || '');
  const [second, setSecond] = useState(user.substituteId);
  /** Ближайший отпуск уже указан, а человек вписывает следующий. */
  const [adding, setAdding] = useState(false);
  const save = useSend((body: { how?: 'add' | 'cancel'; from: string | null; until: string | null; substituteId: string | null }) => api.put(`/users/${user.id}/away`, body), { refresh: PEOPLE, done: tr('Сохранено'), onDone });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate({ ...(adding ? { how: 'add' as const } : {}), from: from || null, until: until || null, substituteId: second });
  };
  const next = () => { setAdding(true); setFrom(''); setUntil(''); };
  const error = (k: string) => save.error?.fields[k] && <small className="form-error" role="alert">{save.error.fields[k]}</small>;
  return (
    <form className="form" onSubmit={submit}>
      <div className="pair">
        <label className="input-field"><span>{tr('Первый день отпуска')}</span><input type="date" max={LAST_DAY} className="input" value={from} onChange={(e) => setFrom(e.target.value)} />{error('from')}</label>
        <label className="input-field"><span>{tr('Последний день')}</span><input type="date" max={LAST_DAY} className="input" value={until} min={from || undefined} onChange={(e) => setUntil(e.target.value)} aria-invalid={!!save.error?.fields.until || undefined} />{error('until')}</label>
      </div>
      <div className="input-field">
        <span>{tr('Заместитель')}</span>
        <Picker label={tr('Заместитель')} placeholder={tr('Не выбран')} value={second ? [second] : []} onChange={([v]) => setSecond(v ?? null)}
          options={d.users.filter((u) => u.active && u.id !== user.id).map((u) => ({ value: u.id, label: u.name, hint: d.team(u.teamId)?.name }))} />
        {error('substituteId') || <small className="hint">{tr('Пока человек в отпуске, его задачи получает заместитель. Без него они переходят руководителю команды.')}</small>}
      </div>
      <div className="row">
        <button className={quiet ? 'btn' : 'btn primary'} disabled={save.isPending || (!!until && !from) || (adding && !from)}>{quiet ? tr('Сохранить отпуск') : tr('Сохранить')}</button>
        {!past && user.awayFrom && !adding && <button type="button" className="btn" disabled={save.isPending} onClick={() => { setFrom(''); setUntil(''); save.mutate({ from: null, until: null, substituteId: second }); }}>{tr('Отменить отпуск')}</button>}
        {!past && (adding ? <button type="button" className="link" onClick={() => { setAdding(false); setFrom(user.awayFrom ?? ''); setUntil(user.awayUntil ?? ''); }}>{tr('Назад к ближайшему')}</button> : <button type="button" className="link" onClick={next}>{tr('Указать ещё один отпуск')}</button>)}
      </div>
      {user.awayLater.length > 0 && (
        <div className="input-field">
          <span>{tr('Следующие отпуска')}</span>
          <ul className="away-later">
            {user.awayLater.map((x) => (
              <li key={x.from}>
                <span>{tr('с {date} по {date2}', { date: dayText(x.from), date2: dayText(x.until) })}{x.substituteId && <small className="hint"> {tr('Замещает {name}', { name: d.user(x.substituteId)?.name ?? '…' })}</small>}</span>
                <button type="button" className="link" disabled={save.isPending} onClick={() => save.mutate({ how: 'cancel', from: x.from, until: x.until, substituteId: null })}>{tr('Отменить')}</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </form>
  );
}

/** mine: null, если администратор скрыл отпуск в личном кабинете. */
export const useAway = () => useGet<{ mine: AwayInfo | null; team: (AwayInfo & { name: string })[] }>('/away');

/** Свой отпуск и заместитель. Сам загружает данные: можно вставить на любую страницу. */
export function MyAway() {
  const { data, error } = useAway();
  if (error) return <p className="hint">{error.message}</p>;
  if (!data) return <Loading />;
  return data.mine && <AwayForm key={JSON.stringify(data.mine)} user={data.mine} />;
}

/** Отпуска людей, у которых вошедший руководитель команды или отдела. */
export function TeamAway() {
  const d = useDirectory();
  const { data } = useAway();
  const [editing, setEditing] = useState<string | null>(null);
  if (!data) return <Loading />;
  if (!data.team.length) return <p className="hint">{tr('В вашей команде пока никого нет.')}</p>;
  const one = data.team.find((x) => x.id === editing);
  return (
    <section className="people-section">
      <h2>{tr('Отпуска вашей команды')}</h2>
      <div className="panel">
        {data.team.map((x) => (
          <button key={x.id} type="button" className="plain-row" onClick={() => setEditing(x.id)}>
            <span><b>{x.name}</b><small>{awayText(x) ?? tr('Отпуск не указан')}{x.awayLater.length > 0 && `. ${tr('Следующих: {n}', { n: x.awayLater.length })}`}</small></span>
            <span className="hint">{x.substituteId && tr('Замещает {name}', { name: d.user(x.substituteId)?.name ?? '…' })}</span>
          </button>
        ))}
      </div>
      <Dialog open={!!one} onOpenChange={() => setEditing(null)} title={tr('Отпуск: {name}', { name: one?.name ?? '' })}>
        {one && <AwayForm user={one} onDone={() => setEditing(null)} />}
      </Dialog>
    </section>
  );
}
