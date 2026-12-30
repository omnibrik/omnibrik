// Мои задачи: что делать сейчас, что можно взять, что ждёт решения и что с моими заявками.
import { useInfiniteQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { DraftCard, RequestDetail, SavedDraft, TaskCard } from '@crm/shared/runtime';
import { api, refresh, useGet, useSend, type ApiFail } from '../../app/api';
import { useMe } from '../../app/session';
import { Dialog, Empty, Loading, PageHead, Pill, Segmented } from '../../ui/kit';
import { say } from '../../ui/toast';
import { placeQuery, type DraftPlace } from './draft';
import { Due, span, STATUS, useNow, when } from './parts';
import { StartDialog } from './StartDialog';

type Tab = 'mine' | 'free' | 'approvals' | 'requests';
const TABS: Tab[] = ['mine', 'free', 'approvals', 'requests'];

function groups(cards: TaskCard[], now: number): { name: string; late?: boolean; cards: TaskCard[] }[] {
  const midnight = new Date(now).setHours(24, 0, 0, 0);
  const of = (c: TaskCard) => (!c.dueAt ? 2 : new Date(c.dueAt).getTime() < now ? 0 : new Date(c.dueAt).getTime() < midnight ? 1 : 2);
  return [
    { name: tr('Просрочены'), late: true, cards: cards.filter((c) => of(c) === 0) },
    { name: tr('Сегодня'), cards: cards.filter((c) => of(c) === 1) },
    { name: tr('Позже'), cards: cards.filter((c) => of(c) === 2) },
  ].filter((g) => g.cards.length);
}

function Groups({ cards, now, before, after }: { cards: TaskCard[]; now: number; before?: (c: TaskCard) => ReactNode; after?: (c: TaskCard) => ReactNode }) {
  return groups(cards, now).map((g) => (
    <section key={g.name} className="tk-group">
      <h2 data-late={g.late}>{g.name} <span>{g.cards.length}</span></h2>
      <ul className="panel">
        {g.cards.map((c) => (
          <li key={c.id} className="tk-item">
            {before?.(c)}
            <Link href={`/tasks/${c.id}`}>
              <span className="tk-item-main">
                <b>{c.title}</b>
                <small>{tr('№ {requestNo}. {requestTitle}', { requestNo: c.requestNo, requestTitle: c.requestTitle })}{!c.requestTitle.includes(c.processName) && ` · ${c.processName}`}</small>
              </span>
              {c.blocked && <Pill color="orange">{tr('Не получается')}</Pill>}
              <Due at={c.dueAt} now={now} />
            </Link>
            {after?.(c)}
          </li>
        ))}
      </ul>
    </section>
  ));
}

/** На чём остановились, обычной фразой. */
function progress(c: DraftCard): string {
  const parts = [
    c.rowsTotal > 0 && tr('готово {rowsDone} из {n} {n|строки|строк|строк}', { rowsDone: c.rowsDone, n: c.rowsTotal }),
    c.total > 0 && c.filled > 0 && tr('заполнено {filled} из {n} {n|поля|полей|полей}', { filled: c.filled, n: c.total }),
    c.last && tr('остановились на «{last}»', { last: c.last }),
  ].filter(Boolean).join(', ');
  return parts ? parts.charAt(0).toUpperCase() + parts.slice(1) : tr('Только начали');
}
const SHOWN = 3;
function Continue({ now }: { now: number }) {
  const { data } = useGet<DraftCard[]>('/drafts');
  const [all, setAll] = useState(false);
  const [starting, setStarting] = useState<DraftCard | null>(null);
  const [, go] = useLocation();
  const drop = useSend(async (c: DraftCard) => {
    const place: DraftPlace = c.taskId ? { taskId: c.taskId } : { processId: c.processId, rowId: c.rowId };
    const { draft } = await api.get<{ draft: SavedDraft | null }>(`/drafts/one?${placeQuery(place)}`);
    await api.del(`/drafts?${placeQuery(place)}`);
    const back = draft && (() => void api.put('/drafts', { ...place, data: draft.data, comment: draft.comment, teamId: draft.teamId, last: draft.last }).then(() => refresh('/drafts'), (e: Error) => say(e.message)));
    say(c.taskId ? tr('Черновик убран, задача осталась в списке') : tr('Незаконченный запуск убран'), back || undefined);
  }, { refresh: ['/drafts'] });
  if (!data?.length) return null;
  const open = (c: DraftCard) => (c.taskId ? go(`/tasks/${c.taskId}`) : setStarting(c));
  return (
    <section className="tk-continue">
      <h2>{tr('Продолжить')}</h2>
      <ul className="panel">
        {(all ? data : data.slice(0, SHOWN)).map((c) => {
          const ago = now - new Date(c.at).getTime();
          return (
            <li key={c.taskId ?? `${c.processId}:${c.rowId}`} className="tk-item">
              <button type="button" className="tk-open" onClick={() => open(c)}>
                <span className="tk-item-main">
                  <b>{c.kind === 'start' ? tr('Запуск: {title}', { title: c.title }) : c.title}</b>
                  <small>{[c.about, progress(c)].filter(Boolean).join(' · ')}</small>
                </span>
                {c.blocked && <Pill color="orange">{tr('Не получается')}</Pill>}
                <time className="tk-due" dateTime={c.at}>{ago < 60_000 ? tr('Только что') : ago < 86_400_000 ? tr('{ago} назад', { ago: span(ago) }) : when(c.at)}</time>
              </button>
              <button type="button" className="icon-btn" title={tr('Убрать')} aria-label={tr('Убрать из «Продолжить»: {title}', { title: c.title })} disabled={drop.isPending} onClick={() => drop.mutate(c)}><X size={15} /></button>
            </li>
          );
        })}
      </ul>
      {data.length > SHOWN && !all && <button type="button" className="link" onClick={() => setAll(true)}>{tr('Показать все: {n}', { n: data.length })}</button>}
      {starting && <StartDialog processId={starting.processId} rowId={starting.rowId ?? undefined} open onOpenChange={() => setStarting(null)} />}
    </section>
  );
}

function Free({ cards, now }: { cards: TaskCard[]; now: number }) {
  const [, go] = useLocation();
  const take = useSend((id: string) => api.post(`/tasks/${id}/take`), { refresh: ['/tasks'], onDone: (_, id) => go(`/tasks/${id}`) });
  if (!cards.length) return <Empty title={tr('Свободных задач нет')} text={tr('Сюда попадают задачи вашей роли, которые ещё никто не взял. Кто первый возьмёт, тот и выполняет.')} />;
  return <Groups cards={cards} now={now} after={(c) => <button type="button" className="btn small" disabled={take.isPending} onClick={() => take.mutate(c.id)} aria-label={tr('Взять: {title}', { title: c.title })}>{tr('Взять')}</button>} />;
}

interface Decided {
  done: string[];
  failed: { id: string; message: string }[];
}
function Approvals({ cards, now }: { cards: TaskCard[]; now: number }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [refusing, setRefusing] = useState(false);
  const [comment, setComment] = useState('');
  const [failed, setFailed] = useState<{ card: TaskCard; message: string }[]>([]);
  // Пока человек выбирал, часть задач могли решить другие.
  const ids = cards.filter((c) => picked.has(c.id)).map((c) => c.id);
  const decide = useSend((v: { ok: boolean; ids: string[] }) => api.post<Decided>('/tasks/decide', { ids: v.ids, ok: v.ok, comment: v.ok ? '' : comment }), {
    onDone: (r, v) => {
      setFailed(r.failed.flatMap((f) => { const card = cards.find((c) => c.id === f.id); return card ? [{ card, message: f.message }] : []; }));
      setPicked(new Set());
      setRefusing(false);
      setComment('');
      say([v.ok ? tr('Подтверждено: {n}', { n: r.done.length }) : tr('Отказано: {n}', { n: r.done.length }), r.failed.length && tr('Не получилось: {n}', { n: r.failed.length })].filter(Boolean).join('. '));
    },
    refresh: ['/tasks', '/requests'],
  });
  const refuse = (e: FormEvent) => {
    e.preventDefault();
    if (comment.trim() && ids.length && !decide.isPending) decide.mutate({ ok: false, ids });
  };
  const toggle = (id: string) => setPicked((p) => { const next = new Set(p); if (!next.delete(id)) next.add(id); return next; });
  return (
    <>
      {failed.length > 0 && (
        <div className="tk-note" data-tone="late" role="alert">
          <b>{tr('Эти решения не приняты')}</b>
          <ul>{failed.map(({ card, message }) => <li key={card.id}><Link href={`/tasks/${card.id}`}>{tr('№ {requestNo}. {requestTitle}', { requestNo: card.requestNo, requestTitle: card.requestTitle })}</Link>: {message}</li>)}</ul>
          <button type="button" className="link" onClick={() => setFailed([])}>{tr('Скрыть')}</button>
        </div>
      )}
      {!cards.length ? (
        <Empty title={tr('Решений от вас не ждут')} text={tr('Когда в процессе понадобится ваше «да» или «нет», заявка появится здесь. Можно будет решить несколько сразу.')} />
      ) : (
        <>
          <label className="toggle tk-all">
            <input type="checkbox" checked={ids.length === cards.length} ref={(el) => { if (el) el.indeterminate = ids.length > 0 && ids.length < cards.length; }} onChange={(e) => setPicked(new Set(e.target.checked ? cards.map((c) => c.id) : []))} />
            <span>{tr('Выбрать все')}</span>
          </label>
          <Groups cards={cards} now={now} before={(c) => <label className="tk-check"><input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} aria-label={tr('Выбрать: № {requestNo}. {requestTitle}', { requestNo: c.requestNo, requestTitle: c.requestTitle })} /></label>} />
        </>
      )}
      {ids.length > 0 && (
        <div className="tk-bar" role="group" aria-label={tr('Решение по выбранным')}>
          <span>{tr('Выбрано: {n}', { n: ids.length })}</span>
          <button type="button" className="btn" disabled={decide.isPending} onClick={() => setRefusing(true)}>{tr('Отказать')}</button>
          <button type="button" className="btn primary" disabled={decide.isPending} onClick={() => decide.mutate({ ok: true, ids })}>{tr('Подтвердить⟨решение⟩')}</button>
        </div>
      )}
      <Dialog open={refusing} onOpenChange={setRefusing} title={tr('Отказать: {n} {n|заявка|заявки|заявок}', { n: ids.length })} about={tr('Причину увидят все, чьи заявки вы выбрали.')}>
        <form onSubmit={refuse} noValidate>
          <label className="input-field">
            <span>{tr('Почему отказываете')}<i className="must">*</i></span>
            <textarea className="input" rows={3} autoFocus value={comment} onChange={(e) => setComment(e.target.value)} />
          </label>
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setRefusing(false)}>{tr('Не отказывать')}</button>
            <button type="submit" className="btn danger" disabled={!comment.trim() || !ids.length || decide.isPending}>{tr('Отказать')}</button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

interface RequestCard {
  id: string;
  no: number;
  title: string;
  status: RequestDetail['status'];
  result: string | null;
  processName: string;
  starterId: string | null;
  createdAt: string;
  now: string;
  /** Исполнитель нажал «Не получается». */
  stuck: boolean;
}
interface RequestPage {
  total: number;
  items: RequestCard[];
}
const PAGE = 100;
const ENOUGH = 20;
function Requests() {
  const me = useMe();
  const [open, setOpen] = useState<'open' | 'all'>('open');
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);
  const url = `/requests?mine=1${open === 'open' ? '&status=open' : ''}${search ? `&search=${encodeURIComponent(search)}` : ''}&limit=${PAGE}`;
  const q = useInfiniteQuery<RequestPage, ApiFail, { pages: RequestPage[] }, string[], number>({
    queryKey: [url],
    queryFn: ({ pageParam }) => api.get(`${url}&offset=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (last, _, offset) => (offset + PAGE < last.total ? offset + PAGE : undefined),
  });
  // Сервер отдаёт и те заявки, где человек только работал. Здесь нужны запущенные им самим.
  const list = q.data?.pages.flatMap((p) => p.items).filter((r) => r.starterId === me.id) ?? [];
  const more = !!q.data && list.length < ENOUGH && q.data.pages.length < 5 && q.hasNextPage && !q.isFetching && !q.isError;
  const { fetchNextPage } = q;
  useEffect(() => { if (more) void fetchNextPage(); }, [more, fetchNextPage]);
  return (
    <>
      <div className="tk-filter">
        <Segmented label={tr('Какие заявки')} value={open} onChange={setOpen} options={[{ value: 'open', label: tr('В работе') }, { value: 'all', label: tr('Все') }]} />
        <label className="tk-search">
          <Search size={16} aria-hidden="true" />
          <input className="input" type="search" placeholder={tr('Номер или название')} aria-label={tr('Найти заявку')} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
      </div>
      {q.error ? <Empty title={tr('Заявки не загрузились')} text={q.error.message}><button type="button" className="btn" onClick={() => void q.refetch()}>{tr('Повторить')}</button></Empty> : null}
      {list.length > 0 && (
        <ul className="panel">
          {list.map((r) => (
            <li key={r.id} className="tk-item">
              <Link href={`/requests/${r.id}`}>
                <span className="tk-item-main">
                  <b>{tr('№ {no}. {title}', { no: r.no, title: r.title })}</b>
                  <small>{r.now ? tr('Сейчас: {now}', { now: r.now }) : (r.result ?? r.processName)} · {when(r.createdAt)}</small>
                </span>
                {r.stuck && <Pill color="orange">{tr('Не получается')}</Pill>}
                <Pill color={STATUS[r.status].color}>{STATUS[r.status].name}</Pill>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {q.isFetching && !list.length && <Loading />}
      {q.hasNextPage && !more && (list.length > 0 || !q.isFetching) && <button type="button" className="btn tk-more" disabled={q.isFetching} onClick={() => void fetchNextPage()}>{q.isFetching ? tr('Загружаем…') : tr('Показать более старые')}</button>}
      {q.data && !list.length && !q.isFetching && !q.hasNextPage && (
        search
          ? <Empty title={tr('Ничего не нашлось')} text={tr('Проверьте номер или попробуйте другое слово из названия.')} />
          : <Empty title={open === 'open' ? tr('Ваших заявок в работе нет') : tr('Вы ещё ничего не запускали')} text={tr('Запустите процесс в разделе «Процессы» или из карточки строки. Здесь будет видно, на каком шаге заявка и чем она закончилась.')} />
      )}
    </>
  );
}

export function TaskList() {
  const me = useMe();
  const now = useNow();
  const [, go] = useLocation();
  const asked = new URLSearchParams(useSearch()).get('tab') as Tab;
  const tab = TABS.includes(asked) ? asked : 'mine';
  const { data, error, refetch } = useGet<TaskCard[]>('/tasks');
  const tasks = data?.filter((c) => c.kind === 'task') ?? [];
  const mine = tasks.filter((c) => c.assigneeId === me.id);
  const free = tasks.filter((c) => !c.assigneeId);
  const approvals = data?.filter((c) => c.kind === 'approval') ?? [];
  const label = (name: string, n: number) => (n ? `${name} ${n}` : name);
  return (
    <div className="page tk-page">
      <PageHead title={tr('Мои задачи')} />
      <Continue now={now} />
      <div className="tk-tabs">
        <Segmented
          label={tr('Что показать')}
          value={tab}
          onChange={(t) => go(t === 'mine' ? '/tasks' : `/tasks?tab=${t}`, { replace: true })}
          options={[{ value: 'mine', label: label(tr('Мои'), mine.length) }, { value: 'free', label: label(tr('Свободные'), free.length) }, { value: 'approvals', label: label(tr('На подтверждении'), approvals.length) }, { value: 'requests', label: tr('Мои заявки') }]}
        />
      </div>
      {tab === 'requests' ? (
        <Requests />
      ) : error && !data ? (
        <Empty title={tr('Задачи не загрузились')} text={error.message}><button type="button" className="btn" onClick={() => void refetch()}>{tr('Повторить')}</button></Empty>
      ) : !data ? (
        <Loading />
      ) : tab === 'free' ? (
        <Free cards={free} now={now} />
      ) : tab === 'approvals' ? (
        <Approvals cards={approvals} now={now} />
      ) : mine.length ? (
        <Groups cards={mine} now={now} />
      ) : (
        <Empty title={tr('Всё сделано')} text={free.length ? tr('Своих задач сейчас нет, но есть свободные: их может взять любой, у кого ваша роль.') : tr('Новая задача появится здесь сама, когда до вас дойдёт заявка.')}>
          {free.length > 0 && <button type="button" className="btn" onClick={() => go('/tasks?tab=free', { replace: true })}>{tr('Посмотреть свободные')}</button>}
        </Empty>
      )}
    </div>
  );
}
