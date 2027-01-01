import './tasks.css';
import { useRef, useState, type FormEvent } from 'react';
import { useLocation } from 'wouter';
import type { RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { FormField } from '@crm/shared/process';
import { isAdmin } from '@crm/shared/rights';
import type { SavedDraft, StartReply } from '@crm/shared/runtime';
import { rowField } from '@crm/shared/tree';
import { api, refresh, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { FieldsForm } from '../../ui/fields';
import { PickFrom } from '../../ui/picks';
import { SlotsFrom } from '../../ui/slot';
import { Dialog, Loading, Picker } from '../../ui/kit';
import { say } from '../../ui/toast';
import { SAVE_TEXT, touched, useAutosave, useBackTo, useSavedDraft } from './draft';
import { when } from './parts';

/**
 * Запуск процесса: форма запуска в окне. После отправки открывает первую задачу, если она досталась мне, иначе заявку. stay: остаёмся на месте, а задача или заявка открывается из сообщения.
 * Общий компонент: им пользуются списки процессов, карточка строки, главная и разделы.
 */
export interface StartDialogProps {
  processId: string;
  /** Строка, с которой запускают процесс. */
  rowId?: string;
  /** О какой строке заявка: её карточка или клиент из переписки. Она сама встанет в поле формы, где выбирают из той же базы. */
  about?: { id: string; baseId: string; title: string };
  /** Диалог с клиентом, из которого создают заявку. Черновик в этом случае не хранится: иначе он достался бы другому клиенту. */
  dialogId?: string;
  /** Чем заполнить форму: запускают из сообщения чата. Черновик и здесь не хранится. */
  first?: { data: RowData; labels?: Record<string, string> };
  /** Запускают один за другим, и страница под окном нужна дальше: календарь за стойкой. */
  stay?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Постоянные начальные значения видны сразу. Те, что зависят от заявки, подставит сервер. */
export const initial = (form: FormField[]): RowData => Object.fromEntries(form.flatMap((f) => (f.default && 'value' in f.default ? [[f.id, f.default.value]] : [])));

function StartForm({ processId, rowId, about, dialogId, first, stay, onOpenChange, saved }: StartDialogProps & { saved: SavedDraft | null }) {
  const me = useMe();
  const d = useDirectory();
  const [, go] = useLocation();
  const process = d.process(processId);
  const form = process?.form ?? [];
  const box = useRef<HTMLFormElement>(null);
  const own = about && rowField(form, about.baseId);
  const start = (): RowData => ({ ...initial(form), ...(own ? { [own.id]: [about.id] } : {}) });
  const labels = { ...(about ? { [about.id]: about.title } : {}), ...(saved?.labels ?? first?.labels) };
  const [values, setValues] = useState<RowData>(() => ({ ...start(), ...first?.data, ...saved?.data }));
  const [teamId, setTeamId] = useState(saved?.teamId ?? me.teamId);
  const [restored, setRestored] = useState(!!saved);
  const auto = useAutosave({ processId, rowId }, undefined, form.filter((f) => f.type === 'secret').map((f) => f.id));
  useBackTo(box, saved?.last);
  const keep = (data: RowData, team: string | null, last: string | null) => {
    setValues(data);
    setTeamId(team);
    if (!dialogId && !first) auto.save({ data, teamId: team, last });
  };
  const send = useSend(async () => {
    // Черновик, сохранённый после запуска, предлагал бы запустить то же самое ещё раз.
    await auto.flush();
    const body = { data: Object.fromEntries(form.filter((f) => f.id in values).map((f) => [f.id, values[f.id]])), ...(teamId ? { teamId } : {}) };
    return dialogId ? api.post<StartReply>(`/inbox/${dialogId}/requests`, { processId, ...body }) : api.post<StartReply>(`/processes/${processId}/start`, { ...body, ...(rowId ? { rowId } : {}) });
  }, {
    onDone: (r) => {
      auto.close();
      onOpenChange(false);
      const next = () => go(r.taskId ? `/tasks/${r.taskId}` : `/requests/${r.requestId}`);
      say(tr('Заявка № {no} создана', { no: r.no }), stay ? next : undefined, r.taskId ? tr('Открыть задачу') : tr('Открыть заявку'));
      if (!stay) next();
      void refresh('/tasks', '/requests', '/inbox', ...(stay ? ['/bases'] : []));
    },
  });
  // Запускать от чужой команды могут не все. Остальным выбор не показываем: сервер всё равно откажет.
  const anyTeam = !me.teamId || isAdmin(me.access) || process?.grant.watch === 'all';
  const teams = d.teams.filter((t) => anyTeam || t.id === me.teamId || t.leadId === me.id);
  // В самой форме уже может быть поле «Команда», например куда берут человека: два одинаковых названия рядом путают.
  const teamName = form.some((f) => f.name.trim().toLowerCase() === tr('Команда').toLowerCase()) ? tr('Команда заявки') : tr('Команда');
  const errors = send.error?.fields ?? {};
  const hidden = Object.keys(errors).some((id) => id !== 'teamId' && !form.some((f) => f.id === id));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!send.isPending) send.mutate();
  };
  return (
    <form ref={box} data-kept={(!dialogId && !first) || undefined} onSubmit={submit} noValidate>
      {restored && saved && <p className="hint">{tr('Вы остановились здесь {when}.', { when: when(saved.at) })} <button type="button" className="link" onClick={() => { keep(start(), me.teamId, null); setRestored(false); }}>{tr('Начать заново')}</button></p>}
      {form.length > 0 && <SlotsFrom value={`/slots?process=${processId}&${rowId ? `row=${rowId}&` : ''}`}><PickFrom value={{ url: `/processes/${processId}/pick`, rowId }}><FieldsForm addRows fields={form} values={values} errors={errors} labels={labels} onChange={(v) => keep(v, teamId, touched(values, v))} /></PickFrom></SlotsFrom>}
      {teams.length > 1 && (
        <div className="input-field">
          <span>{teamName}</span>
          <Picker label={teamName} placeholder={tr('Без команды')} value={teamId ? [teamId] : []} options={teams.map((t) => ({ value: t.id, label: t.name }))} onChange={([id]) => keep(values, id ?? null, null)} />
          {errors.teamId ? <small className="form-error" role="alert">{errors.teamId}</small> : <small className="hint">{tr('От чьего имени идёт заявка: по команде выбираются исполнители')}</small>}
        </div>
      )}
      {hidden && <p className="form-error" role="alert">{send.error!.message}</p>}
      <div className="dialog-actions tk-start-foot">
        <small className="hint" role="status">{SAVE_TEXT[auto.state]}</small>
        <button type="button" className="btn" onClick={() => onOpenChange(false)}>{tr('Закрыть')}</button>
        <button type="submit" className="btn primary" disabled={send.isPending}>{send.isPending ? tr('Запускаем…') : tr('Запустить')}</button>
      </div>
    </form>
  );
}

function StartWindow(props: StartDialogProps) {
  const { processId, rowId, dialogId, first, onOpenChange } = props;
  const process = useDirectory().process(processId);
  const stop = !process
    ? tr('Процесс удалён, ещё не опубликован или вам не открыт.')
    : (process.startKind === 'row' || process.startKind === 'date') && !rowId
      ? tr('Этот процесс начинается со строки базы. Откройте нужную строку и нажмите «Запустить процесс» в её карточке.')
      : null;
  const { data, error, refetch } = useSavedDraft(stop || dialogId || first ? null : { processId, rowId });
  return (
    <Dialog open onOpenChange={onOpenChange} title={process?.name ?? tr('Запустить процесс')} about={stop ?? (process?.form.length ? undefined : tr('Заполнять ничего не нужно.'))}>
      {stop ? (
        <div className="dialog-actions"><button type="button" className="btn" onClick={() => onOpenChange(false)}>{tr('Понятно')}</button></div>
      ) : data || dialogId || first ? (
        <StartForm {...props} saved={data?.draft ?? null} />
      ) : error ? (
        <>
          <p>{error.message}</p>
          <div className="dialog-actions"><button type="button" className="btn" onClick={() => void refetch()}>{tr('Повторить')}</button></div>
        </>
      ) : (
        <Loading />
      )}
    </Dialog>
  );
}

export function StartDialog(props: StartDialogProps) {
  return props.open ? <StartWindow key={`${props.processId}:${props.rowId}`} {...props} /> : null;
}
