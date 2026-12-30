// Кто над чем работает и где остановился. Что видно о человеке, кроме его задач, выбирает администратор.
import { ArrowRightLeft, BellRing, MessageSquare } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { PersonTask, WatchPeople, WatchPerson, WatchSettings } from '@crm/shared/watch';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Avatar, Empty, IconButton, Loading, Pill, Segmented } from '../../ui/kit';
import { span, useNow, when } from '../tasks/parts';
import { Draft, Pass, remindedNow, remindJob, remindLabel, useAct, useNotMe, type Target } from './acts';

/** Сколько задач видно сразу: сначала срочные, остальные по нажатию. */
const FIRST = 3;
type Show = 'all' | 'idle' | 'late';
const troubled = (t: PersonTask) => t.late || !!t.blocked;
const FITS: Record<Show, (p: WatchPerson) => boolean> = { all: () => true, idle: (p) => !p.open && !p.hidden && !p.away, late: (p) => p.tasks.some(troubled) };
const target = (p: WatchPerson, t: PersonTask): Target => ({ id: t.id, title: t.title, requestId: t.requestId, no: t.no, userId: p.id });

function Task({ p, t, now, every, busy, onRemind, onPass }: { p: WatchPerson; t: PersonTask; now: number; every: number; busy: boolean; onRemind: () => void; onPass: () => void }) {
  const d = useDirectory();
  const notMe = useNotMe();
  const left = t.dueAt ? new Date(t.dueAt).getTime() - now : null;
  const told = remindedNow(t.remindedAt, now, every);
  const [draft, setDraft] = useState(false);
  return (
    <li>
      <div>
        <Link href={`/requests/${t.requestId}`} className="wt-title">{t.title}</Link>
        <p className="wt-where"><span>{tr('№ {no}, {title}', { no: t.no, title: t.requestTitle || tr('без названия') })}</span><span>{d.process(t.processId)?.name}</span></p>
        {t.blocked && <p className="wt-why" data-why="blocked">{t.blocked.pass ? tr('Не получается, просит передать другому: {note}', { note: t.blocked.note }) : tr('Не получается: {note}', { note: t.blocked.note })}</p>}
        <p className="wt-where">
          <span title={when(t.since)}>{tr('у исполнителя {time}', { time: span(now - new Date(t.since).getTime()) })}</span>
          {left !== null && <span data-late={left < 0 || undefined} title={when(t.dueAt!)}>{left < 0 ? tr('просрочено на {time}', { time: span(left) }) : tr('осталось {time}', { time: span(left) })}</span>}
          {t.rowsTotal > 0 && <span>{tr('готово {done} из {total} {total|строки|строк|строк}', { done: t.rowsDone, total: t.rowsTotal })}</span>}
          {t.draftAt && <span title={when(t.draftAt)}>{tr('черновик менялся {ago} назад', { ago: span(now - new Date(t.draftAt).getTime()) })}</span>}
          {t.draftOpen && <button type="button" className="link" onClick={() => setDraft(true)}>{tr('Прочитать черновик')}</button>}
        </p>
      </div>
      {draft && <Draft task={t} name={p.name} onClose={() => setDraft(false)} />}
      <span className="wt-acts">
        {notMe(p.id) && t.can.remind && <IconButton label={remindLabel(told, every)} disabled={busy || told} onClick={onRemind}><BellRing size={17} /></IconButton>}
        {t.can.pass && <IconButton label={tr('Передать другому')} disabled={busy} onClick={onPass}><ArrowRightLeft size={17} /></IconButton>}
      </span>
    </li>
  );
}

function Person({ p, now, every, shows, busy, onRemind, onPass }: { p: WatchPerson; now: number; every: number; shows: WatchSettings['shows']; busy: boolean; onRemind: (t: PersonTask) => void; onPass: (list: PersonTask[]) => void }) {
  const d = useDirectory();
  const notMe = useNotMe();
  const [, go] = useLocation();
  const [wide, setWide] = useState(false);
  const chat = useSend(() => api.post<{ id: string }>('/chats/direct', { userId: p.id }), { onDone: ({ id }) => go(`/company/chats/${id}`) });
  const passable = p.tasks.filter((t) => t.can.pass);
  const shown = wide ? p.tasks : p.tasks.slice(0, FIRST);
  const user = d.user(p.id);
  const ago = (at: string) => span(now - new Date(at).getTime());
  return (
    <li className="wt-person">
      <header>
        <Avatar name={p.name} photo={user?.photo} />
        <div className="wt-who">
          <h3>{p.name}</h3>
          {p.away && <Pill>{tr('Отсутствует')}</Pill>}
          {p.time?.shift && <Pill color={p.time.shift === 'work' ? 'green' : 'gold'}>{p.time.shift === 'work' ? tr('На смене') : tr('На перерыве')}</Pill>}
          <p className="wt-where">
            {shows.last && <span title={p.lastAt ? when(p.lastAt) : undefined}>{p.lastAt ? tr('последнее дело {ago} назад', { ago: ago(p.lastAt) }) : tr('за неделю дел не было')}</span>}
            {p.time?.seenAt && <span title={when(p.time.seenAt)}>{tr('за компьютером {ago} назад', { ago: ago(p.time.seenAt) })}</span>}
          </p>
        </div>
        <dl className="wt-nums">
          {shows.done && <div><dt>{tr('Сегодня')}</dt><dd>{p.today}</dd></div>}
          {shows.done && <div><dt>{tr('За неделю')}</dt><dd>{p.week}</dd></div>}
          <div><dt>{tr('В работе')}</dt><dd>{p.open + p.hidden}</dd></div>
        </dl>
        <span className="wt-acts">
          {notMe(p.id) && !user?.agent && <IconButton label={tr('Написать лично: {name}', { name: p.name })} disabled={chat.isPending} onClick={() => chat.mutate()}><MessageSquare size={17} /></IconButton>}
          {passable.length > 1 && <button type="button" className="btn small" disabled={busy} onClick={() => onPass(passable)}>{tr('Передать задачи')}</button>}
        </span>
      </header>
      {shown.length > 0 && <ul className="wt-tasks">{shown.map((t) => <Task key={t.id} p={p} t={t} now={now} every={every} busy={busy} onRemind={() => onRemind(t)} onPass={() => onPass([t])} />)}</ul>}
      {p.tasks.length > FIRST && <button type="button" className="link wt-all" aria-expanded={wide} onClick={() => setWide(!wide)}>{wide ? tr('Свернуть') : tr('Ещё {n} {n|задача|задачи|задач}', { n: p.open - FIRST })}</button>}
      {wide && p.open > p.tasks.length && <p className="hint wt-note">{tr('Показаны {n} самых срочных из {total}.', { n: p.tasks.length, total: p.open })}</p>}
      {!p.open && !p.hidden && <p className="hint wt-note">{tr('Задач нет')}</p>}
      {p.hidden > 0 && <p className="hint wt-note">{tr('Ещё {n} {n|задача|задачи|задач} в заявках, которые вам не открыты', { n: p.hidden })}</p>}
    </li>
  );
}

export function People() {
  const d = useDirectory();
  const now = useNow();
  const { data, error } = useGet<WatchPeople>('/watch/people', { refetchInterval: 60_000 });
  const [show, setShow] = useState<Show>('all');
  const [passing, setPassing] = useState<Target[] | null>(null);
  const { busy, act, report } = useAct(() => setPassing(null));
  if (error && !data) return <Empty title={error.status === 403 ? tr('Эта вкладка вам не открыта') : tr('Люди не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  if (!data.people.length) return <Empty title={tr('Пока никого нет')} text={tr('Здесь будут люди вашей команды и те, кто работает в процессах, за которыми вы следите.')} />;
  const count = (k: Show) => data.people.filter(FITS[k]).length;
  const people = data.people.filter(FITS[show]);
  const groups = [...d.teams.map((t) => ({ id: t.id, name: t.name })), { id: null, name: tr('Без команды') }]
    .map((g) => ({ ...g, people: people.filter((p) => (d.team(p.teamId) ? p.teamId : null) === g.id) })).filter((g) => g.people.length);
  return (
    <>
      <div className="wt-filters wt-show">
        <Segmented label={tr('Кого показать')} value={show} onChange={setShow} options={[
          { value: 'all', label: tr('Все: {n}', { n: count('all') }) }, { value: 'late', label: tr('Нужна помощь: {n}', { n: count('late') }) }, { value: 'idle', label: tr('Без задач: {n}', { n: count('idle') }) },
        ]} />
      </div>
      {!groups.length && <Empty title={show === 'idle' ? tr('Задачи есть у всех') : tr('Ни у кого ничего не просрочено')} />}
      {groups.map((g) => (
        <section key={g.id ?? 'none'} className="wt-team">
          <h2>{g.name}</h2>
          <ul className="panel">{g.people.map((p) => <Person key={p.id} p={p} now={now} every={data.remind} shows={data.shows} busy={busy} onRemind={(t) => act(remindJob([target(p, t)]))} onPass={(list) => setPassing(list.map((t) => target(p, t)))} />)}</ul>
        </section>
      ))}
      {passing && <Pass list={passing} busy={busy} act={act} onClose={() => setPassing(null)} />}
      {report}
    </>
  );
}
