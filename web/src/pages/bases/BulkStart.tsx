// Запуск одного процесса сразу для выбранных строк. Права проверяются у каждой строки, как при обычном запуске.
import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import type { Directory } from '@crm/shared/directory';
import type { RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { StartManyReply } from '@crm/shared/runtime';
import { rowField } from '@crm/shared/tree';
import { api, ApiFail, refresh, useOnce } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { FieldsForm } from '../../ui/fields';
import { PickFrom } from '../../ui/picks';
import { SlotsFrom } from '../../ui/slot';
import { Dialog, Picker, Toggle } from '../../ui/kit';
import { initial } from '../tasks/StartDialog';

type Process = Directory['processes'][number];
/** Процессы, которые этот человек может запустить со строкой этой базы. Сначала те, что для неё и сделаны. */
export const startable = (list: Process[], baseId: string): Process[] =>
  list.filter((p) => p.published && p.grant.start && !p.isBlock && (p.startBaseId ? p.startBaseId === baseId : p.startKind === 'button'))
    .sort((a, b) => Number(b.startBaseId === baseId) - Number(a.startBaseId === baseId));

const PORTION = 100;

export function BulkStart({ baseId, ids, onClose }: { baseId: string; ids: string[]; onClose: (started: boolean) => void }) {
  const d = useDirectory();
  const me = useMe();
  const list = startable(d.processes, baseId);
  const [id, setId] = useState<string | null>(list.length === 1 ? list[0].id : null);
  const process = list.find((p) => p.id === id);
  const [values, setValues] = useState<RowData>(() => initial(process?.form ?? []));
  /** Поле, которое выбирает из этой же базы: обычно в нём и должна стоять сама строка, у каждой заявки своя. */
  const own = process && rowField(process.form, baseId);
  const [each, setEach] = useState(true);
  const [teamId, setTeamId] = useState(me.teamId);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [state, setState] = useState<{ passed: number; done: number; failed: StartManyReply['failed']; going: boolean } | null>(null);
  const halt = useRef(false);

  const launch = useOnce(async () => {
    if (!process || state?.going) return;
    halt.current = false;
    setErrors({});
    setProblem('');
    let now = { passed: 0, done: 0, failed: [] as StartManyReply['failed'], going: true };
    setState(now);
    try {
      while (now.passed < ids.length && !halt.current) {
        const rowIds = ids.slice(now.passed, now.passed + PORTION);
        const r = await api.post<StartManyReply>(`/processes/${process.id}/start-many`, { rowIds, data: values, ...(own && each ? { own: own.id } : {}), ...(teamId ? { teamId } : {}) });
        now = { passed: now.passed + rowIds.length, done: now.done + r.done.length, failed: [...now.failed, ...r.failed], going: true };
        setState(now);
      }
    } catch (x) {
      if (!(x instanceof ApiFail)) throw x;
      if (!now.passed && Object.keys(x.fields).length) {
        setState(null);
        return setErrors(x.fields);
      }
      // Ответ на последнюю порцию не дошёл, поэтому часть её строк могла запуститься.
      setProblem(x.status === 0 ? tr('Связь прервалась: {error}. Последние строки могли запуститься, проверьте список заявок.', { error: x.message.replace(/\.$/, '') }) : x.message);
    }
    setState({ ...now, going: false });
    void refresh('/requests', '/tasks', `/bases/${baseId}`);
  });
  const over = state && !state.going;
  const other = Object.entries(errors).filter(([k]) => k !== 'teamId' && !process?.form.some((f) => f.id === k)).map(([, v]) => v);
  return (
    <Dialog open onOpenChange={(o) => !o && !state?.going && onClose(!!state)} title={over ? tr('Готово') : tr('Запустить процесс для {n} {n|строки|строк|строк}', { n: ids.length })} about={over ? undefined : tr('Для каждой строки появится своя заявка.')}>
      {state ? (
        <div className="progress-box" aria-live="polite">
          <progress max={ids.length} value={state.passed} aria-label={tr('Ход запуска')} />
          <p>{state.going ? tr('Обработано {done} из {total}', { done: state.passed, total: ids.length }) : tr('Заявок создано: {n}', { n: state.done })}</p>
          {over && state.passed < ids.length && !problem && <p className="hint">{tr('Остановлено. Не запускали: {n}', { n: ids.length - state.passed })}</p>}
          {problem && <p className="form-error" role="alert">{problem}</p>}
          {state.failed.length > 0 && (
            <div className="problems">
              <p><b>{tr('Не запустилось: {n}', { n: state.failed.length })}</b></p>
              <div className="problems-list">{state.failed.slice(0, 50).map((f) => <p key={f.rowId}><Link href={`/bases/${baseId}?row=${f.rowId}`}>{tr('Открыть строку')}</Link> {f.message}</p>)}</div>
            </div>
          )}
          <div className="dialog-actions">
            {state.going ? <button type="button" className="btn" onClick={() => { halt.current = true; }}>{tr('Остановить')}</button>
              : <button type="button" className="btn primary" onClick={() => onClose(true)}>{tr('Закрыть')}</button>}
          </div>
        </div>
      ) : (
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); void launch(); }} noValidate>
          <div className="input-field">
            <span>{tr('Какой процесс')}</span>
            <Picker label={tr('Процесс')} placeholder={tr('Выберите процесс')} value={id ? [id] : []} options={list.map((p) => ({ value: p.id, label: p.name }))}
              onChange={([v]) => { setId(v ?? null); setValues(initial(list.find((p) => p.id === v)?.form ?? [])); setErrors({}); }} />
          </div>
          {own && <Toggle on={each} onChange={setEach}>{tr('В поле «{name}» поставить саму строку, у каждой заявки свою', { name: own.name })}</Toggle>}
          {process && process.form.some((f) => f.id !== own?.id || !each) && <SlotsFrom value={`/slots?process=${process.id}&`}><PickFrom value={{ url: `/processes/${process.id}/pick`, rowId: ids[0] }}><FieldsForm fields={own && each ? process.form.filter((f) => f.id !== own.id) : process.form} values={values} errors={errors} onChange={setValues} /></PickFrom></SlotsFrom>}
          {process && !me.teamId && d.teams.length > 1 && (
            <div className="input-field">
              <span>{tr('Команда')}</span>
              <Picker label={tr('Команда')} placeholder={tr('Без команды')} value={teamId ? [teamId] : []} options={d.teams.map((t) => ({ value: t.id, label: t.name }))} onChange={([v]) => setTeamId(v ?? null)} />
              {errors.teamId ? <small className="form-error" role="alert">{errors.teamId}</small> : <small className="hint">{tr('По команде выбираются исполнители')}</small>}
            </div>
          )}
          {other.map((x) => <p key={x} className="form-error" role="alert">{x}</p>)}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => onClose(false)}>{tr('Отмена')}</button>
            <button type="submit" className="btn primary" disabled={!process}>{tr('Запустить')}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
