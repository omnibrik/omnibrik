// «Обязательно прочитать»: кому и к какому сроку, и кто уже прочитал.
import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import type { KbArticle, KbMust, KbReaders } from '@crm/shared/knowledge';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Avatar, Dialog, Field, IconButton, Loading, NumberField, Picker } from '../../ui/kit';
import { dayText } from './data';

const keyOf = (m: KbMust) => (m.roleId ? `r:${m.roleId}` : m.userId ? `u:${m.userId}` : 'all');
const ofKey = (key: string): Pick<KbMust, 'roleId' | 'userId'> => ({ roleId: key.startsWith('r:') ? key.slice(2) : null, userId: key.startsWith('u:') ? key.slice(2) : null });

function Musts({ id, list }: { id: string; list: KbMust[] }) {
  const d = useDirectory();
  const [rows, setRows] = useState(list);
  const people = d.users.filter((u) => u.active && !u.agent);
  const options = [{ value: 'all', label: tr('Вся компания') }, ...d.roles.map((r) => ({ value: `r:${r.id}`, label: r.name, color: r.color, hint: tr('Роль') })), ...people.map((u) => ({ value: `u:${u.id}`, label: u.name, hint: d.team(u.teamId)?.name ?? tr('Сотрудник') }))];
  const [adding, setAdding] = useState(false);
  const save = useSend(() => api.put(`/knowledge/articles/${id}/musts`, { musts: rows }), { refresh: ['/knowledge'], done: tr('Сохранено') });
  const changed = JSON.stringify(rows) !== JSON.stringify(list);
  const taken = new Set(rows.map(keyOf));
  return (
    <Field q={tr('Кому обязательно прочитать')} hint={tr('Новый сотрудник с такой ролью получит статью сам. Срок считается со дня, когда статья досталась человеку.')}>
      {rows.map((m, i) => (
        <div key={keyOf(m)} className="kb-must">
          <Picker required label={tr('Кому')} value={[keyOf(m)]} options={options.filter((o) => o.value === keyOf(m) || !taken.has(o.value))} onChange={([k]) => setRows(rows.map((x, j) => (j === i ? { ...x, ...ofKey(k) } : x)))} />
          <label><span>{tr('дней')}</span><NumberField label={tr('Сколько дней на чтение')} max={365} value={m.days} onChange={(days) => setRows(rows.map((x, j) => (j === i ? { ...x, days } : x)))} /></label>
          <IconButton label={tr('Убрать')} onClick={() => setRows(rows.filter((_, j) => j !== i))}><X size={16} /></IconButton>
        </div>
      ))}
      {adding ? <Picker label={tr('Кому')} placeholder={tr('Роль, сотрудник или вся компания')} value={[]} options={options.filter((o) => !taken.has(o.value))} onChange={([k]) => { if (k) setRows([...rows, { ...ofKey(k), days: 7 }]); setAdding(false); }} />
        : <button type="button" className="add" onClick={() => setAdding(true)}><Plus size={15} /> {rows.length ? tr('Ещё кому-то') : tr('Назначить')}</button>}
      {changed && <div className="row"><button type="button" className="btn primary" disabled={save.isPending} onClick={() => save.mutate()}>{tr('Сохранить')}</button><button type="button" className="btn" onClick={() => setRows(list)}>{tr('Отмена')}</button></div>}
    </Field>
  );
}

const ORDER = ['late', 'waiting', 'closed', 'read'] as const;
export function Readers({ a, onClose }: { a: KbArticle; onClose: () => void }) {
  const d = useDirectory();
  const { data, error } = useGet<KbReaders>(`/knowledge/articles/${a.id}/readers`);
  const list = [...(data?.people ?? [])].sort((x, y) => ORDER.indexOf(x.state) - ORDER.indexOf(y.state));
  const read = list.filter((p) => p.state === 'read').length;
  const text = (p: KbReaders['people'][number]) => {
    if (p.state === 'read') return tr('Прочитано {date}', { date: dayText(p.readAt!) });
    if (p.state === 'closed') return tr('Раздел закрыт, статью не видит');
    if (!p.dueOn) return tr('Ещё не получил');
    return p.state === 'late' ? tr('Срок прошёл {date}', { date: dayText(p.dueOn) }) : tr('Срок до {date}', { date: dayText(p.dueOn) });
  };
  return (
    <Dialog open side onOpenChange={(o) => !o && onClose()} title={tr('Обязательное чтение')}>
      {error && <p className="hint">{error.message}</p>}
      {!data && !error && <Loading />}
      {data && <Musts key={JSON.stringify(data.musts)} id={a.id} list={data.musts} />}
      {data && a.version === null && data.musts.length > 0 && <p className="hint">{tr('Статья ещё не опубликована. Люди получат её сразу после публикации.')}</p>}
      {list.length > 0 && a.version !== null && (
        <section className="kb-readers">
          <h3>{tr('Прочитали {n} из {all}', { n: read, all: list.length })}</h3>
          <ul>{list.map((p) => <li key={p.userId}><Avatar name={d.user(p.userId)?.name ?? '?'} photo={d.user(p.userId)?.photo} /><span>{d.user(p.userId)?.name}</span><small data-state={p.state}>{text(p)}</small></li>)}</ul>
        </section>
      )}
    </Dialog>
  );
}
