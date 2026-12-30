// Что можно сделать, не звоня людям: напомнить, передать, написать, повторить шаг. Одно и то же для вкладок «Заявки» и «Люди».
import { useState, type FormEvent, type ReactNode } from 'react';
import { tr } from '@crm/shared/i18n';
import type { RemindReply, WatchDraft } from '@crm/shared/watch';
import { api, ApiFail, useGet, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Dialog, Loading, Picker } from '../../ui/kit';
import { say } from '../../ui/toast';
import { DataList, when } from '../tasks/parts';

export interface Failure {
  /** О какой заявке речь. */
  name: string;
  message: string;
}
export interface Outcome {
  done: number;
  failed: Failure[];
}
export interface Job {
  run: () => Promise<Outcome>;
  /** Что сказать, когда получилось. */
  said: (done: number) => string;
}
/** Задача, с которой что-то делают. */
export interface Target {
  id: string;
  title: string;
  requestId: string;
  no: number;
  /** null: никто не взял. */
  userId: string | null;
}
export const nameOf = (t: { no: number; title: string }): string => tr('№ {no}, «{title}»', { no: t.no, title: t.title });

/** По очереди, а не разом: одна неудача не отменяет остальные, и сервер не получает сотню запросов сразу. */
export async function inTurn<T>(list: T[], name: (x: T) => string, send: (x: T) => Promise<unknown>): Promise<Outcome> {
  const out: Outcome = { done: 0, failed: [] };
  for (const x of list) {
    try {
      await send(x);
      out.done++;
    } catch (e) {
      // Без связи дальше идти бессмысленно: не удастся ничего.
      if (!(e instanceof ApiFail) || e.status === 0) throw e;
      out.failed.push({ name: name(x), message: [e.message, ...Object.values(e.fields)].join('. ') });
    }
  }
  return out;
}

/** Действие над одной или несколькими заявками. Что не вышло, остаётся на экране списком, а не мелькает внизу. */
export function useAct(after?: () => void): { busy: boolean; act: (job: Job) => void; report: ReactNode } {
  const [bad, setBad] = useState<Outcome | null>(null);
  const send = useSend((job: Job) => job.run(), {
    refresh: ['/watch', '/requests', '/tasks', '/talk'],
    onDone: (r, job) => {
      if (!r.failed.length) say(job.said(r.done));
      else if (!r.done && r.failed.length === 1) return say(r.failed[0].message);
      else setBad(r);
      after?.();
    },
  });
  const report = bad && (
    <Dialog open onOpenChange={(o) => !o && setBad(null)} title={tr('Получилось не всё')} about={tr('Готово: {done}. Не вышло: {n}.', { done: bad.done, n: bad.failed.length })}>
      <ul className="wt-failed">{bad.failed.map((f, i) => <li key={i}><b>{f.name}</b><span>{f.message}</span></li>)}</ul>
      <div className="dialog-actions"><button type="button" className="btn primary" onClick={() => setBad(null)}>{tr('Понятно')}</button></div>
    </Dialog>
  );
  return { busy: send.isPending, act: (job) => { if (!send.isPending) send.mutate(job); }, report };
}

// ——— Сами действия ———

export const remindJob = (list: Target[], note = ''): Job => ({
  run: async () => {
    const r = await api.post<RemindReply>('/watch/remind', { tasks: list.map((t) => t.id), note });
    return { done: r.done.length, failed: r.failed.map((f) => ({ name: nameOf(list.find((t) => t.id === f.id)!), message: f.message })) };
  },
  said: (n) => (n === 1 ? tr('Напоминание отправлено') : tr('Напоминания отправлены: {n}', { n })),
});
export const retryJob = (list: { requestId: string; no: number; title: string }[]): Job => ({
  run: () => inTurn(list, (r) => nameOf(r), (r) => api.post(`/requests/${r.requestId}/retry`)),
  said: (n) => (n === 1 ? tr('Шаг запущен ещё раз') : tr('Шаги запущены ещё раз: {n}', { n })),
});

interface ActProps {
  busy: boolean;
  act: (job: Job) => void;
  onClose: () => void;
}

export function Remind({ list, busy, act, onClose }: ActProps & { list: Target[] }) {
  const [note, setNote] = useState('');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Напомнить о {n} {n|задаче|задачах|задачах}', { n: list.length })} about={tr('Каждый исполнитель получит уведомление по своей задаче. Если задачу никто не взял, его получат все, кто может её взять.')}>
      <form className="wt-form" onSubmit={(e) => { e.preventDefault(); act(remindJob(list, note.trim())); }}>
        <label className="input-field">
          <span>{tr('Что добавить')}</span>
          <textarea className="input" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          <small className="hint">{tr('Необязательно')}</small>
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>{tr('Не напоминать')}</button>
          <button type="submit" className="btn primary" disabled={busy}>{tr('Напомнить')}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** Передать задачи другому. Если их несколько, лишние можно снять прямо здесь. */
export function Pass({ list, busy, act, onClose }: ActProps & { list: Target[] }) {
  const d = useDirectory();
  const [userId, setUserId] = useState<string | null>(null);
  const [skip, setSkip] = useState<string[]>([]);
  const chosen = list.filter((t) => !skip.includes(t.id));
  const holders = new Set(chosen.map((t) => t.userId));
  // Тому, у кого все эти задачи и так лежат, передавать нечего.
  const only = holders.size === 1 ? [...holders][0] : null;
  const options = d.users.filter((u) => u.active && u.id !== only).map((u) => ({ value: u.id, label: u.name, hint: [d.team(u.teamId)?.name, ...u.roleIds.map((r) => d.role(r)?.name)].filter(Boolean).join(', ') }));
  const to = d.user(userId)?.name ?? '';
  const send = (target: string | null) =>
    act({
      run: () => inTurn(chosen.filter((t) => t.userId !== target), nameOf, (t) => api.post(`/tasks/${t.id}/reassign`, { userId: target })),
      said: (n) => (target === null ? tr('Свободных задач стало больше на {n}', { n }) : tr('Передано: {n}. Новый исполнитель: {name}', { n, name: to })),
    });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (userId && chosen.length) send(userId);
  };
  const [one] = list;
  const holder = d.user(one.userId)?.name;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={list.length > 1 ? tr('Передать задачи') : tr('Передать задачу')}
      about={list.length > 1 ? tr('Выданные строки перейдут вместе с задачами.') : holder ? tr('{task}. Сейчас её выполняет {name}. Выданные строки перейдут вместе с задачей.', { task: nameOf(one), name: holder }) : tr('{task}. Сейчас её никто не взял.', { task: nameOf(one) })}>
      <form className="wt-form" onSubmit={submit}>
        {list.length > 1 && (
          <ul className="wt-pick" aria-label={tr('Какие задачи передать')}>
            {list.map((t) => (
              <li key={t.id}>
                <label>
                  <input type="checkbox" checked={!skip.includes(t.id)} onChange={(e) => setSkip((x) => (e.target.checked ? x.filter((id) => id !== t.id) : [...x, t.id]))} />
                  <span>{nameOf(t)}<small>{d.user(t.userId)?.name ?? tr('Никто не взял')}</small></span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <div className="input-field">
          <span>{tr('Кому')}</span>
          <Picker label={tr('Кому передать')} placeholder={tr('Выберите сотрудника')} value={userId ? [userId] : []} options={options} onChange={([id]) => setUserId(id ?? null)} />
        </div>
        <div className="dialog-actions">
          {chosen.some((t) => t.userId) && <button type="button" className="btn" disabled={busy} onClick={() => send(null)}>{tr('Вернуть в свободные')}</button>}
          <button type="submit" className="btn primary" disabled={!userId || !chosen.length || busy}>{chosen.length > 1 ? tr('Передать {n}', { n: chosen.length }) : tr('Передать')}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** Заявка и те, кому в ней пишут. */
export interface Letter {
  requestId: string;
  no: number;
  title: string;
  userIds: string[];
}
/** Сообщение ложится в обсуждение заявки: ответ увидят все, кто с ней работает, и он не потеряется в личной переписке. */
export function Write({ list, busy, act, onClose }: ActProps & { list: Letter[] }) {
  const d = useDirectory();
  const [text, setText] = useState('');
  const people = [...new Set(list.flatMap((x) => x.userIds))].map((id) => d.user(id)?.name ?? '').filter(Boolean);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    act({
      run: () => inTurn(list, nameOf, async (x) => {
        const names = x.userIds.map((id) => d.user(id)?.name).filter((n) => n !== undefined);
        const { missed } = await api.post<{ missed: string[] }>(`/talk/requests/${x.requestId}`, { text: `${names.map((n) => `@${n}`).join(', ')} ${text.trim()}`, files: [], mentions: x.userIds.map((id) => ({ kind: 'user', id })) });
        if (missed.length) throw new ApiFail(409, 'missed', tr('Сообщение записано в обсуждение, но заявка не открыта тому, кому оно адресовано: {names}', { names: missed.join(', ') }));
      }),
      said: (n) => (n === 1 ? tr('Сообщение отправлено') : tr('Сообщения отправлены: {n}', { n })),
    });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={people.length === 1 ? tr('Написать: {name}', { name: people[0] }) : tr('Написать исполнителям')}
      about={list.length === 1 ? tr('Сообщение появится в обсуждении заявки {request}, исполнителю придёт уведомление.', { request: nameOf(list[0]) }) : tr('Сообщение появится в обсуждении каждой из {n} {n|заявки|заявок|заявок}, исполнителям придут уведомления.', { n: list.length })}>
      <form className="wt-form" onSubmit={submit}>
        <label className="input-field">
          <span>{tr('Сообщение')}</span>
          <textarea className="input" rows={3} autoFocus required maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>{tr('Не писать')}</button>
          <button type="submit" className="btn primary" disabled={!text.trim() || busy}>{tr('Отправить')}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** Чаще, чем раз в every минут, сервер об одной задаче напомнить не даст: кнопка говорит об этом заранее. */
export const remindedNow = (at: string | null, now: number, every: number): boolean => !!at && now - new Date(at).getTime() < every * 60_000;
export const remindLabel = (told: boolean, every: number): string => (told ? tr('Уже напоминали. Можно раз в {n} {n|минуту|минуты|минут}', { n: every }) : tr('Напомнить'));

/** Чужой черновик. Открыть его можно, только если администратор это разрешил, и каждое чтение попадает в журнал. */
export function Draft({ task, name, onClose }: { task: { id: string; title: string }; name: string; onClose: () => void }) {
  const { data, error } = useGet<WatchDraft>(`/watch/drafts/${task.id}`, { staleTime: 0, gcTime: 0 });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Черновик: {task}', { task: task.title })} about={tr('Набирает {name}, это ещё не отправлено. Просмотр записан в журнал.', { name })}>
      {error ? <p className="form-error" role="alert">{error.message}</p> : !data ? <Loading /> : (
        <>
          {data.fields.length > 0 && <DataList fields={data.fields} data={data.data} labels={data.labels} />}
          {data.comment && <p className="wt-comment">{data.comment}</p>}
          <p className="hint">{tr('Менялся {when}', { when: when(data.at) })}</p>
        </>
      )}
    </Dialog>
  );
}
/** Свою задачу напоминать и писать самому себе незачем. */
export function useNotMe(): (userId: string | null) => boolean {
  const me = useMe();
  return (userId) => userId !== me.id;
}
