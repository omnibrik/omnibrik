// Экран заявки: где она сейчас и у кого, что известно, что уже произошло.
import './tasks.css';
import { Copy } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { RequestDetail, TaskCard } from '@crm/shared/runtime';
import { api, useGet, useOne, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Empty, Loading, PageHead, Picker, Pill } from '../../ui/kit';
import { DocumentBlock } from '../papers/Documents';
import { ModuleButtons, ModulePanels } from '../settings/plugins/Spots';
import { TalkPanel } from '../talk/TalkPanel';
import { Loops } from './Loops';
import { Block, Converts, copy, DataList, Due, LogList, STATUS, useNow, when } from './parts';
import { Reveals } from '../../ui/secret';

type Now = RequestDetail['now'][number];

function Reassign({ step, onClose }: { step: Now; onClose: () => void }) {
  const d = useDirectory();
  const [userId, setUserId] = useState<string | null>(null);
  const give = useSend((to: string | null) => api.post(`/tasks/${step.taskId}/reassign`, { userId: to }), { refresh: ['/requests', '/tasks'], done: tr('Задача передана'), onDone: onClose });
  const options = d.users.filter((u) => u.active && u.name !== step.person).map((u) => ({ value: u.id, label: u.name, hint: [d.team(u.teamId)?.name, ...u.roleIds.map((r) => d.role(r)?.name)].filter(Boolean).join(', ') }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (userId && !give.isPending) give.mutate(userId);
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Передать задачу')} about={`${step.text}. ${step.person ? tr('Сейчас: {person}. Выданные строки перейдут вместе с задачей.', { person: step.person }) : tr('Сейчас её никто не взял.')}`}>
      <form onSubmit={submit}>
        <div className="input-field">
          <span>{tr('Кому')}</span>
          <Picker label={tr('Кому передать')} placeholder={tr('Выберите сотрудника')} value={userId ? [userId] : []} options={options} onChange={([id]) => setUserId(id ?? null)} />
          {give.error?.fields.userId && <small className="form-error" role="alert">{give.error.message}. {give.error.fields.userId}</small>}
        </div>
        <div className="dialog-actions">
          {step.person && <button type="button" className="btn" disabled={give.isPending} onClick={() => give.mutate(null)}>{tr('Вернуть в свободные')}</button>}
          <button type="submit" className="btn primary" disabled={!userId || give.isPending}>{tr('Передать')}</button>
        </div>
      </form>
    </Dialog>
  );
}

function Cancel({ request, onClose }: { request: RequestDetail; onClose: () => void }) {
  const [comment, setComment] = useState('');
  const cancel = useSend(() => api.post(`/requests/${request.id}/cancel`, { comment }), { refresh: ['/requests', '/tasks'], done: tr('Заявка № {no} отменена', { no: request.no }), onDone: onClose });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Отменить заявку № {no}?', { no: request.no })} about={tr('Задачи по ней закроются, выданные строки вернутся в базу. Продолжить отменённую заявку нельзя.')}>
      <form onSubmit={(e) => { e.preventDefault(); if (!cancel.isPending) cancel.mutate(); }}>
        <label className="input-field">
          <span>{tr('Причина')}</span>
          <textarea className="input" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />
          <small className="hint">{tr('Необязательно, но поможет остальным понять, что случилось')}</small>
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>{tr('Не отменять')}</button>
          <button type="submit" className="btn danger" disabled={cancel.isPending}>{tr('Отменить заявку')}</button>
        </div>
      </form>
    </Dialog>
  );
}

const Other = ({ r, kind }: { r: { id: string; no: number; title: string; status?: string }; kind: string }) => (
  <li>
    <small>{kind}</small>
    <Link href={`/requests/${r.id}`}>{tr('№ {no}. {title}', { no: r.no, title: r.title })}</Link>
    {r.status && r.status in STATUS && <Pill color={STATUS[r.status as RequestDetail['status']].color}>{STATUS[r.status as RequestDetail['status']].name}</Pill>}
  </li>
);

function View({ id }: { id: string }) {
  const d = useDirectory();
  const now = useNow();
  const { data: r, error, refetch } = useOne<RequestDetail>(`/requests/${id}`);
  const { data: cards } = useGet<TaskCard[]>('/tasks');
  const [passing, setPassing] = useState<Now | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const retry = useSend(() => api.post(`/requests/${id}/retry`), { refresh: ['/requests', '/tasks'], done: tr('Шаг запущен ещё раз') });
  if (error && !r) {
    return error.status === 404 || error.status === 400 ? (
      <Empty title={tr('Заявка недоступна')} text={tr('Её нет, ссылка неполная или заявка вам не открыта.')}><Link href="/tasks?tab=requests" className="btn">{tr('К моим заявкам')}</Link></Empty>
    ) : (
      <Empty title={tr('Заявка не загрузилась')} text={error.message}><button type="button" className="btn" onClick={() => void refetch()}>{tr('Повторить')}</button></Empty>
    );
  }
  if (!r) return <Loading />;
  const mine = r.now.find((n) => cards?.some((c) => c.id === n.taskId));
  const starter = d.user(r.starterId)?.name;
  const base = d.base(r.row?.baseId);
  const seesRow = !!base && r.row?.open !== false;
  return (
    <div className="page tk-page">
      <PageHead
        title={tr('№ {no}. {title}', { no: r.no, title: r.title })}
        about={[r.process.name, d.team(r.teamId)?.name, `${starter ? `${starter}, ` : ''}${when(r.createdAt)}`].filter(Boolean).join(' · ')}
        actions={
          <>
            {r.can.cancel && <button type="button" className="btn" onClick={() => setCancelling(true)}>{tr('Отменить заявку')}</button>}
            {r.can.retry && <button type="button" className={mine ? 'btn' : 'btn primary'} disabled={retry.isPending} onClick={() => retry.mutate()}>{tr('Повторить шаг')}</button>}
            {mine && <Link href={`/tasks/${mine.taskId}`} className="btn primary">{tr('Открыть задачу')}</Link>}
          </>
        }
      />
      {r.error && (
        <div className="tk-note" data-tone="late" role="alert">
          <b>{tr('Заявка остановилась')}</b>
          <p>{r.error}</p>
          {!r.can.retry && <small>{tr('Повторить шаг может ответственный за процесс. Ему уже пришло уведомление.')}</small>}
        </div>
      )}
      <ModuleButtons of={r.process.id} subject={{ kind: 'request', id: r.id }} />
      <div className="tk-columns">
        <div className="tk-main">
          <section className="tk-block tk-state">
            <header>
              <h2>{r.now.length ? tr('Где заявка сейчас') : tr('Чем закончилась')}</h2>
              <Pill color={STATUS[r.status].color}>{STATUS[r.status].name}</Pill>
            </header>
            {!r.now.length && <p>{r.result && r.result !== STATUS[r.status].name && `${r.result} `}{r.finishedAt && <small>{when(r.finishedAt)}</small>}</p>}
            {r.now.length > 0 && <ul>
              {r.now.map((n, i) => (
                <li key={n.taskId ?? `${n.stepId}:${i}`}>
                  <div>
                    <b>{n.text}</b>
                    {n.taskId && <small>{n.person ?? tr('Ещё никто не взял')}</small>}
                    {n.row && <small>{tr('Строка')}: <Link href={`/bases/${n.row.baseId}?row=${n.row.id}`}>{n.row.title || tr('Без названия')}</Link></small>}
                  </div>
                  {n.blocked && <Pill color="orange">{tr('Не получается')}</Pill>}
                  {n.dueAt && <Due at={n.dueAt} now={now} />}
                  {r.can.reassign && n.taskId && !n.link && <button type="button" className="btn small" onClick={() => setPassing(n)}>{tr('Передать')}</button>}
                  {n.blocked && <p className="tk-blocked">{n.blocked.note}{n.blocked.pass && <small> {tr('Просит передать задачу другому.')}</small>}</p>}
                  {n.link && (
                    <div className="tk-link">
                      <small>{n.person ? tr('Отправьте эту ссылку: {name}. Войти в CRM для ответа не нужно.', { name: n.person }) : tr('Отправьте эту ссылку. Войти в CRM для ответа не нужно.')}</small>
                      <div className="row">
                        <input className="input" readOnly value={n.link} aria-label={tr('Ссылка для ответа')} onFocus={(e) => e.target.select()} />
                        <button type="button" className="btn" onClick={() => void copy(n.link!, tr('Ссылка скопирована'))}><Copy size={15} /> {tr('Скопировать')}</button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>}
          </section>
          <Loops request={r} />
          <TalkPanel requestId={id} />
          <Converts log={r.log} />
          <Block title={tr('История')}><LogList log={r.log} short={30} /></Block>
        </div>
        <aside className="tk-aside">
          <Block title={tr('Данные')}>{r.fields.length ? <Reveals url={`/requests/${r.id}`} can={!!r.reveals}><DataList fields={r.fields} data={r.data} labels={r.labels} /></Reveals> : <p className="hint">{tr('Пока ничего не заполнено.')}</p>}</Block>
          <DocumentBlock requestId={r.id} />
          <ModulePanels of={r.process.id} subject={{ kind: 'request', id: r.id }} className="tk-block" />
          {(r.row || r.parent || r.children.length > 0) && (
            <Block title={tr('Связано с заявкой')}>
              <ul className="tk-links">
                {r.row && <li><small>{base?.name ?? tr('Строка')}</small>{seesRow ? <Link href={`/bases/${r.row.baseId}?row=${r.row.id}`}>{r.row.title || tr('Без названия')}</Link> : <span>{r.row.title || tr('Без названия')}</span>}</li>}
                {r.parent && <Other r={r.parent} kind={tr('Запущена из заявки')} />}
                {r.children.map((c) => <Other key={c.id} r={c} kind={tr('Запустила заявку')} />)}
              </ul>
            </Block>
          )}
        </aside>
      </div>
      {passing && <Reassign step={passing} onClose={() => setPassing(null)} />}
      {cancelling && <Cancel request={r} onClose={() => setCancelling(false)} />}
    </div>
  );
}

export default function Request() {
  const { id } = useParams<{ id: string }>();
  return <View key={id} id={id} />;
}
