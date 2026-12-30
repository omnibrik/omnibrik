// Застрявшие заявки: почему стоят и что с этим можно сделать, не уходя со страницы.
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowRightLeft, BellRing, MessageSquare, RotateCw, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { WHY, WHY_IDS, type StuckItem, type StuckPage, type WatchProcesses, type WatchTask, type Why } from '@crm/shared/watch';
import { api, useGet, type ApiFail } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Avatar, Empty, IconButton, Loading, Picker } from '../../ui/kit';
import { span, useNow, when } from '../tasks/parts';
import { Draft, Pass, Remind, remindedNow, remindJob, remindLabel, retryJob, useAct, useNotMe, Write, type Letter, type Target } from './acts';

const PAGE = 50;
const FILTERS = ['process', 'team', 'user', 'why'] as const;

const target = (x: StuckItem, t: WatchTask): Target => ({ id: t.id, title: t.title, requestId: x.requestId, no: x.no, userId: t.userId });
/** Что можно сделать с этой заявкой прямо сейчас. */
function useOptions(every: number) {
  const notMe = useNotMe();
  const now = useNow();
  return (x: StuckItem) => {
    const inside = x.tasks.filter((t) => !t.external);
    return {
      remind: x.can.remind ? inside.filter((t) => notMe(t.userId) && !remindedNow(t.remindedAt, now, every)).map((t) => target(x, t)) : [],
      pass: x.can.pass ? inside.map((t) => target(x, t)) : [],
      write: [...new Set(inside.flatMap((t) => (t.userId && notMe(t.userId) ? [t.userId] : [])))],
      retry: x.can.retry,
    };
  };
}

function Holder({ t, now }: { t: WatchTask; now: number }) {
  const d = useDirectory();
  const [draft, setDraft] = useState(false);
  const name = t.external ?? d.user(t.userId)?.name;
  return (
    <li>
      <span className="person">{name ? <><Avatar name={name} photo={d.user(t.userId)?.photo} />{name}</> : tr('Никто не взял')}</span>
      {t.external && <small>{tr('работает по ссылке')}</small>}
      {t.pass && <small>{tr('просит передать другому')}</small>}
      {t.draftAt && <small>{tr('черновик менялся {ago} назад', { ago: span(now - new Date(t.draftAt).getTime()) })}{t.draftOpen && <button type="button" className="link" onClick={() => setDraft(true)}>{tr('Прочитать')}</button>}</small>}
      {draft && <Draft task={t} name={name ?? ''} onClose={() => setDraft(false)} />}
      {t.remindedAt && <small>{tr('напоминали {ago} назад', { ago: span(now - new Date(t.remindedAt).getTime()) })}</small>}
    </li>
  );
}

function Item({ x, every, picked, onPick, onAct }: { x: StuckItem; every: number; picked: boolean; onPick: (on: boolean) => void; onAct: (kind: 'remind' | 'pass' | 'write' | 'retry') => void }) {
  const d = useDirectory();
  const now = useNow();
  const can = useOptions(every)(x);
  const told = x.can.remind && !can.remind.length && x.tasks.some((t) => remindedNow(t.remindedAt, now, every));
  return (
    <li className="wt-item" data-picked={picked || undefined}>
      <label className="wt-check"><input type="checkbox" checked={picked} onChange={(e) => onPick(e.target.checked)} aria-label={tr('Выбрать заявку № {no}', { no: x.no })} /></label>
      <div className="wt-item-main">
        <Link href={`/requests/${x.requestId}`} className="wt-title">{tr('№ {no}, {title}', { no: x.no, title: x.title || tr('без названия') })}</Link>
        <p className="wt-why" data-why={x.why}>{x.text}</p>
        {x.more.map((text) => <p key={text} className="hint">{text}</p>)}
        <p className="wt-where"><span>{d.process(x.processId)?.name}</span>{x.teamId && <span>{d.team(x.teamId)?.name}</span>}<span title={when(x.since)}>{tr('на шаге с {time}', { time: when(x.since) })}</span></p>
      </div>
      <ul className="wt-holders">{x.tasks.map((t) => <Holder key={t.id} t={t} now={now} />)}</ul>
      <div className="wt-acts">
        {can.retry && <button type="button" className="btn small" onClick={() => onAct('retry')}><RotateCw size={14} aria-hidden="true" /> {tr('Повторить шаг')}</button>}
        {(told || can.remind.length > 0) && <IconButton label={remindLabel(told, every)} disabled={!can.remind.length} onClick={() => onAct('remind')}><BellRing size={17} /></IconButton>}
        {can.write.length > 0 && <IconButton label={tr('Написать исполнителю')} onClick={() => onAct('write')}><MessageSquare size={17} /></IconButton>}
        {can.pass.length > 0 && <IconButton label={tr('Передать другому')} onClick={() => onAct('pass')}><ArrowRightLeft size={17} /></IconButton>}
      </div>
    </li>
  );
}

type Window = { kind: 'remind' | 'pass'; list: Target[] } | { kind: 'write'; list: Letter[] };

export function Requests() {
  const d = useDirectory();
  const [, go] = useLocation();
  const query = new URLSearchParams(useSearch());
  const asked = (key: (typeof FILTERS)[number]) => query.get(key);
  const why = WHY_IDS.find((k) => k === asked('why')) ?? null;
  const set = (key: (typeof FILTERS)[number], value: string | null) => {
    const next = new URLSearchParams(query);
    if (value) next.set(key, value);
    else next.delete(key);
    setPicked([]);
    go(`/watch/requests${next.size ? `?${next}` : ''}`, { replace: true });
  };
  const filter = new URLSearchParams(FILTERS.flatMap((k) => (asked(k) && (k !== 'why' || why) ? [[k, asked(k)!]] : [])));
  const url = `/watch/requests?limit=${PAGE}${filter.size ? `&${filter}` : ''}`;
  const q = useInfiniteQuery<StuckPage, ApiFail, { pages: StuckPage[] }, string[], number>({
    queryKey: [url], queryFn: ({ pageParam }) => api.get(`${url}&offset=${pageParam}`), initialPageParam: 0, getNextPageParam: (last, _, offset) => (offset + PAGE < last.total ? offset + PAGE : undefined),
  });
  const processes = useGet<WatchProcesses>('/watch/processes');
  const [picked, setPicked] = useState<string[]>([]);
  const [open, setOpen] = useState<Window | null>(null);
  const { busy, act, report } = useAct(() => { setOpen(null); setPicked([]); });
  const every = q.data?.pages[0].remind ?? 60;
  const options = useOptions(every);

  const counts = q.data?.pages[0].counts;
  const list = [...new Map((q.data?.pages ?? []).flatMap((p) => p.items).map((x) => [x.key, x])).values()];
  // Пока человек выбирал, заявка могла сдвинуться: тогда её в выборе больше нет.
  const chosen = list.filter((x) => picked.includes(x.key));
  const all = chosen.map((x) => ({ x, can: options(x) }));
  const group = {
    remind: all.flatMap((a) => a.can.remind), pass: all.flatMap((a) => a.can.pass), retry: all.filter((a) => a.can.retry).map((a) => a.x),
    write: all.filter((a) => a.can.write.length).map((a): Letter => ({ requestId: a.x.requestId, no: a.x.no, title: a.x.title, userIds: a.can.write })),
  };
  const start = (kind: 'remind' | 'pass' | 'write' | 'retry', x?: StuckItem) => {
    const can = x && options(x);
    if (kind === 'retry') return act(retryJob(x ? [x] : [...new Map(group.retry.map((r) => [r.requestId, r])).values()]));
    if (kind === 'write') return setOpen({ kind, list: x ? [{ requestId: x.requestId, no: x.no, title: x.title, userIds: can!.write }] : group.write });
    // Одно напоминание уходит сразу: спрашивать о нём дольше, чем отправить.
    if (kind === 'remind' && x) return act(remindJob(can!.remind));
    setOpen({ kind, list: can ? can[kind] : group[kind] });
  };

  const known = processes.data?.items ?? [];
  const filtered = filter.size > 0;
  return (
    <>
      <div className="wt-filters">
        <Picker label={tr('Процесс')} placeholder={tr('Все процессы')} value={asked('process') ? [asked('process')!] : []} options={known.map((p) => ({ value: p.id, label: p.name }))} onChange={([id]) => set('process', id ?? null)} />
        {d.teams.length > 1 && <Picker label={tr('Команда')} placeholder={tr('Все команды')} value={asked('team') ? [asked('team')!] : []} options={d.teams.map((t) => ({ value: t.id, label: t.name }))} onChange={([id]) => set('team', id ?? null)} />}
        <Picker label={tr('Исполнитель')} placeholder={tr('Все исполнители')} value={asked('user') ? [asked('user')!] : []} options={d.users.filter((u) => u.active || u.id === asked('user')).map((u) => ({ value: u.id, label: u.name }))} onChange={([id]) => set('user', id ?? null)} />
      </div>
      {counts && WHY_IDS.some((k) => counts[k] > 0) && (
        <div className="chips wt-whys" role="group" aria-label={tr('Почему стоит')}>
          <button type="button" className="chip" aria-pressed={!why} onClick={() => set('why', null)}>{tr('Все причины')}</button>
          {WHY_IDS.filter((k) => counts[k] > 0 || k === why).map((k: Why) => <button key={k} type="button" className="chip" aria-pressed={why === k} onClick={() => set('why', why === k ? null : k)}>{tr(WHY[k])} <span>{counts[k]}</span></button>)}
        </div>
      )}
      {q.error && !q.data ? <Empty title={tr('Заявки не загрузились')} text={q.error.message} /> : !q.data ? <Loading /> : !list.length ? (
        filtered
          ? <Empty title={tr('Здесь ничего не застряло')} text={tr('По выбранным условиям заявок, которые стоят, нет.')}><button type="button" className="btn" onClick={() => go('/watch/requests', { replace: true })}>{tr('Показать все')}</button></Empty>
          : <Empty title={tr('Ничего не застряло')} text={tr('Заявки идут как обычно. Как только какая-то остановится, она появится здесь, а вам придёт уведомление.')} />
      ) : (
        <>
          <div className="wt-over">
            <label><input type="checkbox" checked={chosen.length === list.length} onChange={(e) => setPicked(e.target.checked ? list.map((x) => x.key) : [])} />{tr('Выбрать все на экране')}</label>
            <span className="hint">{tr('Показано {n} из {total}', { n: list.length, total: q.data.pages.at(-1)!.total })}</span>
          </div>
          <ul className="panel wt-list">
            {list.map((x) => <Item key={x.key} x={x} every={every} picked={picked.includes(x.key)} onPick={(on) => setPicked((p) => (on ? [...p, x.key] : p.filter((k) => k !== x.key)))} onAct={(kind) => start(kind, x)} />)}
          </ul>
          {q.hasNextPage && <button type="button" className="btn wt-more" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? tr('Загружаем…') : tr('Показать ещё')}</button>}
        </>
      )}
      {chosen.length > 0 && (
        <div className="wt-bar" role="group" aria-label={tr('Действия с выбранными')}>
          <span>{tr('Выбрано: {n}', { n: chosen.length })}</span>
          <button type="button" className="btn small" disabled={busy || !group.remind.length} onClick={() => start('remind')}><BellRing size={14} aria-hidden="true" /> {tr('Напомнить')}</button>
          <button type="button" className="btn small" disabled={busy || !group.write.length} onClick={() => start('write')}><MessageSquare size={14} aria-hidden="true" /> {tr('Написать')}</button>
          <button type="button" className="btn small" disabled={busy || !group.pass.length} onClick={() => start('pass')}><ArrowRightLeft size={14} aria-hidden="true" /> {tr('Передать')}</button>
          {group.retry.length > 0 && <button type="button" className="btn small" disabled={busy} onClick={() => start('retry')}><RotateCw size={14} aria-hidden="true" /> {tr('Повторить шаг')}</button>}
          <IconButton label={tr('Снять выбор')} side="top" onClick={() => setPicked([])}><X size={16} /></IconButton>
        </div>
      )}
      {open?.kind === 'remind' && <Remind list={open.list} busy={busy} act={act} onClose={() => setOpen(null)} />}
      {open?.kind === 'pass' && <Pass list={open.list} busy={busy} act={act} onClose={() => setOpen(null)} />}
      {open?.kind === 'write' && <Write list={open.list} busy={busy} act={act} onClose={() => setOpen(null)} />}
      {report}
    </>
  );
}
