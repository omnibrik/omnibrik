// Экран задачи: что сделать, данные, выданные строки, форма и кнопки ответа.
import { CornerUpLeft, PackageOpen, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'wouter';
import { isComputed, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { currencyOf, toMajor } from '@crm/shared/money';
import type { Blocked, RequestDetail, SavedDraft, TaskCard, TaskDetail } from '@crm/shared/runtime';
import { api, refresh, useGet, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { FieldsForm } from '../../ui/fields';
import { PickFrom } from '../../ui/picks';
import { SlotsFrom } from '../../ui/slot';
import { Reveals } from '../../ui/secret';
import { Dialog, Empty, Loading, PageHead, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { Results, useCalculated, type Answer as Calculation } from '../calculators/calc';
import { HowTo } from '../talk/HowTo';
import { TalkPanel } from '../talk/TalkPanel';
import { SAVE_TEXT, touched, useAutosave, useBackTo, useSavedDraft } from './draft';
import { Issued } from './Issued';
import { Block, Converts, DataList, Due, LogList, useNow, when } from './parts';

interface Answer {
  requestId: string;
  taskId: string | null;
}
const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Куда заявка ушла после ответа. */
function whereNow(r: RequestDetail | null): string {
  if (!r) return '';
  if (r.status === 'done') return tr('Заявка № {no} закончена.', { no: r.no });
  if (r.status === 'failed' || r.status === 'cancelled') return r.result ? tr('Заявка № {no} закрыта: {result}.', { no: r.no, result: lower(r.result) }) : tr('Заявка № {no} закрыта.', { no: r.no });
  if (r.status === 'error') return tr('Заявка № {no} остановилась на автоматическом шаге, ответственный уже знает.', { no: r.no });
  const [n] = r.now;
  // Сначала имя: текст шага бывает вопросом клиенту на несколько фраз.
  return !n ? '' : n.person ? tr('Дальше: {person}. {text}', { person: n.person, text: n.text }) : tr('Дальше: {text}', { text: lower(n.text) });
}

/** «Не получается»: зовёт на помощь руководителя и ответственных за процесс. */
function Stuck({ taskId, flush, onClose }: { taskId: string; flush: () => Promise<void>; onClose: () => void }) {
  const [note, setNote] = useState('');
  const [pass, setPass] = useState(false);
  const tell = useSend(
    async () => {
      // Сначала дописываем черновик: сохранение после метки означало бы, что работа продолжилась.
      await flush();
      return api.post<{ told: number }>(`/tasks/${taskId}/stuck`, { note, pass });
    },
    // Кому об этом писать, решают правила «Присмотра»: может оказаться, что никому.
    { refresh: ['/tasks', '/requests', '/drafts'], onDone: ({ told }) => { say(told ? tr('Сообщили тем, кто следит за процессом') : tr('Отмечено: это видно в «Присмотре»')); onClose(); } },
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (note.trim() && !tell.isPending) tell.mutate();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Не получается')} about={tr('Это увидят те, кто следит за процессом. Введённое сохранится.')}>
      <form onSubmit={submit} noValidate>
        <label className="input-field">
          <span>{tr('Что мешает')}<i className="must">*</i></span>
          <textarea className="input" rows={3} autoFocus value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <Toggle on={pass} onChange={setPass}>{tr('Попросить передать задачу другому')}</Toggle>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button>
          <button type="submit" className="btn primary" disabled={!note.trim() || tell.isPending}>{tr('Сообщить')}</button>
        </div>
      </form>
    </Dialog>
  );
}
function BlockedNote({ blocked, taskId, mine }: { blocked: Blocked; taskId: string; mine?: boolean }) {
  const resume = useSend(() => api.post(`/tasks/${taskId}/resume`), { refresh: ['/tasks', '/requests', '/drafts'] });
  return (
    <div className="tk-note" data-tone="soon">
      <b>{mine ? tr('Вы сообщили, что не получается') : tr('Не получается')}</b>
      <p>{blocked.note}</p>
      <small>{when(blocked.at)}{blocked.pass && ` · ${mine ? tr('вы просили передать задачу другому') : tr('просит передать задачу другому')}`}</small>
      {mine && <button type="button" className="btn small" disabled={resume.isPending} onClick={() => resume.mutate()}>{tr('Продолжить работу')}</button>}
    </div>
  );
}

/** Результат калькулятора, пока его заполняют. В заявку он не отправляется: сервер посчитает сам. */
function TaskResult({ task, calculator: c, values }: { task: TaskDetail; calculator: NonNullable<TaskDetail['calculator']>; values: RowData }) {
  const data = useMemo(() => {
    const out: RowData = { ...c.fixed };
    for (const [key, id] of Object.entries(c.fields)) {
      const v = values[id];
      const field = task.form.find((f) => f.id === id);
      // Сохранённая сумма записана в мелких единицах валюты заявки, а у калькулятора валюта может быть своя.
      out[key] = field?.type === 'money' && typeof v === 'number' ? String(toMajor(v, currencyOf(field, values))) : (v ?? null);
    }
    return out;
  }, [c, task.form, values]);
  const state = useCalculated(c.def, data, (clean) => api.post<Calculation>(`/tasks/${task.id}/calculate`, { data: clean }));
  return (
    <section className="tk-calc" aria-label={tr('Расчёт')}>
      <Results def={c.def} state={state} />
      {c.def.note && <p className="calc-note">{c.def.note}</p>}
    </section>
  );
}

function Work({ task, pool, saved, open, converts }: { task: TaskDetail; saved: SavedDraft | null; /** Черновик могут прочитать те, кто следит за заявкой. */ open?: boolean; /** Задача свободна: решить её может любой с этой ролью. */ pool: boolean; converts: RequestDetail | undefined }) {
  const me = useMe();
  const [, go] = useLocation();
  const [draft, setDraft] = useState({ data: saved?.data ?? {}, comment: saved?.comment ?? '' });
  const [restored, setRestored] = useState(!!saved);
  const [stuck, setStuck] = useState(false);
  const auto = useAutosave({ taskId: task.id }, () => void refresh('/tasks', '/requests'), task.form.filter((f) => f.type === 'secret').map((f) => f.id));
  const keep = (next: typeof draft, last: string | null) => {
    setDraft(next);
    auto.save({ ...next, last });
  };
  const [errors, setErrors] = useState<Record<string, string>>({});
  const saves = useRef(new Set<Promise<unknown>>());
  const box = useRef<HTMLFormElement>(null);
  const approval = task.kind === 'approval';
  const labels = useMemo(() => ({ ...task.labels, ...saved?.labels }), [task.labels, saved]);
  useBackTo(box, saved?.last);

  // Валюта суммы может лежать в поле, которое заполнили раньше, поэтому форме нужны и остальные данные.
  const around = useMemo(() => Object.fromEntries(task.context.map((c) => [c.field.id, c.value])) as RowData, [task.context]);
  const values = { ...around, ...task.values, ...draft.data };
  const change = (next: RowData) => {
    const data = Object.fromEntries(task.form.filter((f) => !isComputed(f) && !same(next[f.id], task.values[f.id])).map((f) => [f.id, next[f.id] ?? null]));
    keep({ ...draft, data }, touched(values, next));
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([id]) => same(next[id], values[id]))));
  };

  const take = useSend(() => api.post(`/tasks/${task.id}/take`), { refresh: ['/tasks', '/requests'], done: tr('Задача ваша') });
  const send = useSend(
    async (path: 'complete' | 'ok' | 'reject') => {
      await Promise.allSettled([...saves.current, auto.flush()]);
      const data = Object.fromEntries(task.form.filter((f) => !isComputed(f)).map((f) => [f.id, values[f.id] ?? null]));
      const answer = path === 'complete' ? await api.post<Answer>(`/tasks/${task.id}/complete`, { data }) : await api.post<Answer>(`/tasks/${task.id}/decide`, { ok: path === 'ok', comment: draft.comment, data });
      auto.close();
      // Ответ уже принят. Дальше только узнаём, что открыть, и сбой здесь не должен выглядеть как отказ.
      const [cards, request] = await Promise.all([api.get<TaskCard[]>('/tasks').catch(() => []), api.get<RequestDetail>(`/requests/${answer.requestId}`).catch(() => null)]);
      const next = answer.taskId ?? cards.find((c) => c.id !== task.id && c.assigneeId === me.id && c.kind === task.kind)?.id;
      say([path === 'complete' ? tr('Готово.') : path === 'ok' ? tr('Подтверждено.') : tr('Отказ отправлен.'), whereNow(request), next && tr('Открыта ваша следующая задача.')].filter(Boolean).join(' '));
      go(next ? `/tasks/${next}` : approval ? '/tasks?tab=approvals' : '/tasks');
      void refresh('/tasks', '/requests');
    },
  );
  const submit = (path: 'complete' | 'ok' | 'reject') => {
    if (send.isPending || send.isSuccess) return;
    if (path === 'reject' && !draft.comment.trim()) return setErrors({ comment: tr('Напишите, почему отказываете') });
    setErrors({});
    send.mutate(path, { onError: (e) => setErrors(e.fields) });
  };
  useEffect(() => {
    const [first] = [...task.form.map((f) => f.id), 'comment'].filter((id) => errors[id]);
    const el = first && box.current?.querySelector(`[data-field="${CSS.escape(first)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.querySelector<HTMLElement>('input, textarea, button')?.focus({ preventScroll: true });
    // Только при новых ошибках сервера, а не на каждую букву.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [send.failureCount, errors.comment]);

  // Ответ принят, но переход ещё не случился: закрытую задачу показывать незачем.
  if (send.isSuccess) return <Loading />;
  const left = task.issued.flatMap((g) => g.rows).filter((r) => r.status === 'active').length;
  const free = pool && !approval;
  return (
    <>
      {task.issued.map((g, i) => <Issued key={`${g.baseId}:${i}`} taskId={task.id} group={g} labels={task.labels} saves={saves} />)}
      {converts && <Converts log={converts.log} />}
      <form ref={box} className="tk-form" noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); if (free) take.mutate(); else submit(approval ? 'ok' : 'complete'); }}>
        {free ? (
          <p className="hint">{task.form.length ? tr('Нужно будет заполнить: {list}.', { list: task.form.map((f) => f.name).join(', ') }) : tr('Заполнять ничего не нужно: сделайте работу и нажмите «Готово».')} {tr('Возьмите задачу, и она закрепится за вами.')}</p>
        ) : (
          <>
            {restored && saved && <p className="hint">{tr('Вы остановились здесь {when}, введённое на месте.', { when: when(saved.at) })} <button type="button" className="link" onClick={() => { keep({ data: {}, comment: '' }, null); setErrors({}); setRestored(false); }}>{tr('Начать заново')}</button></p>}
            {task.form.length > 0 && <Reveals url={`/requests/${task.requestId}`} can={!!task.reveals}><SlotsFrom value={`/slots?task=${task.id}&`}><PickFrom value={{ url: `/tasks/${task.id}/pick` }}><FieldsForm addRows fields={task.form} values={values} onChange={change} errors={errors} labels={labels} /></PickFrom></SlotsFrom></Reveals>}
            {task.calculator && <TaskResult task={task} calculator={task.calculator} values={values} />}
            {approval && (
              <label className="input-field" data-field="comment">
                <span>{tr('Комментарий')}</span>
                <textarea className="input" rows={2} aria-label={tr('Комментарий')} aria-invalid={!!errors.comment || undefined} value={draft.comment} onChange={(e) => { keep({ ...draft, comment: e.target.value }, 'comment'); if (errors.comment) setErrors({}); }} />
                {errors.comment ? <small className="form-error" role="alert">{errors.comment}</small> : <small className="hint">{tr('Для отказа обязателен: его увидит тот, кому вернётся заявка')}</small>}
              </label>
            )}
          </>
        )}
        <footer className="tk-foot">
          {!pool && !task.blocked && <button type="button" className={approval ? 'btn tk-stuck' : 'btn'} onClick={() => setStuck(true)}>{tr('Не получается')}</button>}
          <span className="hint">
            {!free && left > 0 && <span>{tr('Ещё не отмечены готовыми: {left} {left|строка|строки|строк}', { left })}</span>}
            {!free && auto.state !== 'idle' && <span role="status" data-failed={auto.state === 'failed' || undefined}>{SAVE_TEXT[auto.state]}</span>}
            {!free && open && <span>{tr('Черновик виден тем, кто следит за заявкой')}</span>}
          </span>
          {pool && approval && <button type="button" className="btn" disabled={take.isPending} onClick={() => take.mutate()}>{tr('Взять')}</button>}
          {free ? (
            <button type="submit" className="btn primary" disabled={take.isPending}>{tr('Взять')}</button>
          ) : approval ? (
            <>
              <button type="button" className="btn" disabled={send.isPending} onClick={() => submit('reject')}>{tr('Отказать')}</button>
              <button type="submit" className="btn primary" disabled={send.isPending}>{tr('Подтвердить⟨решение⟩')}</button>
            </>
          ) : (
            <button type="submit" className="btn primary" disabled={send.isPending}>{send.isPending ? tr('Отправляем…') : tr('Готово')}</button>
          )}
        </footer>
      </form>
      {stuck && <Stuck taskId={task.id} flush={auto.flush} onClose={() => setStuck(false)} />}
    </>
  );
}
/** Форму показываем только вместе с черновиком: иначе новый ввод затёр бы сохранённый. */
function WorkWithDraft(props: Omit<Parameters<typeof Work>[0], 'saved'>) {
  const free = props.pool && props.task.kind === 'task';
  const { data, error, refetch } = useSavedDraft(free ? null : { taskId: props.task.id });
  if (error && !data) return <Empty title={tr('Черновик не загрузился')} text={error.message}><button type="button" className="btn" onClick={() => void refetch()}>{tr('Повторить')}</button></Empty>;
  return free || data ? <Work {...props} saved={data?.draft ?? null} open={data?.open} /> : <Loading />;
}

const CLOSED: Record<TaskDetail['status'], string> = { open: '', done: tr('Задача выполнена'), rejected: tr('По этой задаче отказали'), cancelled: tr('Задача отменена: отвечать на неё больше не нужно') };
/** Задача закрыта или её выполняет кто-то другой. */
function Look({ task, request }: { task: TaskDetail; request: RequestDetail | undefined }) {
  const d = useDirectory();
  const saves = useRef(new Set<Promise<unknown>>());
  const person = d.user(task.assigneeId)?.name ?? request?.now.find((n) => n.taskId === task.id)?.person;
  return (
    <>
      <div className="tk-note">
        <b>{CLOSED[task.status] || (person ? tr('Выполняет: {person}', { person }) : tr('Задачу ещё никто не взял'))}</b>
        {task.status !== 'open' && person && <span>{person}</span>}
      </div>
      {task.blocked && <BlockedNote blocked={task.blocked} taskId={task.id} />}
      {request && <Converts log={request.log} />}
      {task.issued.map((g, i) => <Issued key={`${g.baseId}:${i}`} taskId={task.id} group={g} labels={task.labels} saves={saves} />)}
      {Object.keys(task.values).length > 0 && (
        <Block title={task.status === 'open' ? tr('Заполнено сейчас') : tr('Ответ')}>
          <Reveals url={`/requests/${task.requestId}`} can={!!task.reveals}><DataList fields={task.form} data={{ ...Object.fromEntries(task.context.map((c) => [c.field.id, c.value])), ...task.values }} labels={task.labels} /></Reveals>
        </Block>
      )}
    </>
  );
}

export function TaskPage({ id }: { id: string }) {
  const me = useMe();
  const d = useDirectory();
  const now = useNow();
  const { data: task, error, refetch } = useGet<TaskDetail>(`/tasks/${id}`);
  const { data: cards } = useGet<TaskCard[]>('/tasks');
  const { data: request } = useGet<RequestDetail>(task ? `/requests/${task.requestId}` : null);
  if (error && !(task && error.status !== 404)) {
    return error.status === 404 || error.status === 400 ? (
      <Empty title={tr('Задача недоступна')} text={tr('Её взял или уже сделал другой сотрудник, заявку отменили, либо ссылка неполная.')}><Link href="/tasks" className="btn">{tr('К моим задачам')}</Link></Empty>
    ) : (
      <Empty title={tr('Задача не загрузилась')} text={error.message}><button type="button" className="btn" onClick={() => void refetch()}>{tr('Повторить')}</button></Empty>
    );
  }
  if (!task) return <Loading />;
  const pool = !task.assigneeId && !!cards?.some((c) => c.id === id);
  const works = task.status === 'open' && (task.assigneeId === me.id || pool);
  const known = { ...task.values, ...Object.fromEntries(task.context.map((c) => [c.field.id, c.value])) };
  // Секрет и остальные поля открывают в карточке строки: отсюда до неё один шаг.
  const seesRow = !!d.base(task.row?.baseId) && task.row?.open !== false;
  return (
    <div className="page tk-page">
      <PageHead
        title={task.title}
        about={<><Link href={`/requests/${task.requestId}`}>{tr('Заявка № {requestNo}. {requestTitle}', { requestNo: task.requestNo, requestTitle: task.requestTitle })}</Link>{!task.requestTitle.includes(task.processName) && ` · ${task.processName}`}</>}
        actions={task.status === 'open' && <Due at={task.dueAt} now={now} />}
      />
      {task.ai && works && (
        <div className="tk-note">
          <b><Sparkles size={16} /> {task.ai.drafted ? tr('ИИ предложил ответ, проверьте его') : tr('Ответа ИИ нет, заполните поля сами')}</b>
          {task.ai.why && <p>{task.ai.why}</p>}
        </div>
      )}
      {task.returnedWith && (
        <div className="tk-note" data-tone="soon">
          <b><CornerUpLeft size={16} /> {tr('Задачу вернули')}</b>
          <p>{task.returnedWith}</p>
        </div>
      )}
      {works && task.lacking && (
        <div className="tk-note" data-tone="soon">
          <b><PackageOpen size={16} /> {task.issued.length ? tr('Строк выдано меньше, чем нужно') : tr('Строк для вас не нашлось')}</b>
          <p>{tr('{lacking}. Если без них задачу не сделать, нажмите «Не получается» и напишите почему.', { lacking: upper(task.lacking.join('; ')) })}</p>
        </div>
      )}
      {task.action.trim() && lower(task.action.trim()) !== lower(task.title.trim()) && <p className="tk-action">{task.action}</p>}
      <div className="tk-columns" data-wide={task.issued.length > 0 || undefined}>
        <div className="tk-main">
          {works && task.blocked && <BlockedNote blocked={task.blocked} taskId={task.id} mine />}
          <HowTo task={task} />
          {works ? !task.learning?.locked && <WorkWithDraft key={String(pool)} task={task} pool={pool} converts={request} /> : <Look task={task} request={request} />}
          {request && <TalkPanel requestId={task.requestId} />}
        </div>
        <aside className="tk-aside">
          {task.context.length > 0 && <Block title={tr('Данные заявки')}><Reveals url={`/requests/${task.requestId}`} can={!!task.reveals}><DataList fields={task.context.map((c) => c.field)} data={known} labels={task.labels} /></Reveals></Block>}
          {task.row && (
            <Block title={seesRow ? <Link className="link" href={`/bases/${task.row.baseId}?row=${task.row.id}`}>{task.row.title || tr('Без названия')}</Link> : task.row.title}>
              {task.row.fields.length ? <DataList fields={task.row.fields} data={task.row.data} labels={task.labels} /> : <p className="hint">{tr('С этой строки началась заявка. Её поля вам не открыты.')}</p>}
            </Block>
          )}
          {request && <Block title={tr('История заявки')}><LogList log={request.log} short={5} /></Block>}
        </aside>
      </div>
    </div>
  );
}
