// Исправление времени: форма и просьба, о которой решает руководитель.
import { ArrowRight } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import type { FixView, ShiftView, WorkDay } from '@crm/shared/worktime';
import { api, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Pill, Select } from '../../ui/kit';
import { atClock, dayShort, spanText, TIME } from './data';

const NEW = 'new';
const digits = (s: string) => s.replace(/\D/g, '').slice(0, 4);

/** own: просьба уйдёт руководителю. Чужое время руководитель меняет сразу, причину человек увидит. */
export function FixForm({ userId, own, day, byShift, timezone, onDone }: { userId: string; own: boolean; day: WorkDay; byShift: boolean; timezone: string; onDone: () => void }) {
  const closed = day.shifts.filter((s) => s.to);
  const [shiftId, setShiftId] = useState(closed.at(-1)?.id ?? NEW);
  const at = (s: ShiftView | undefined) => ({ from: s ? atClock(s.from, timezone) : '', to: s ? atClock(s.to!, timezone) : '', rest: String(s?.rest ?? 0) });
  const [v, setV] = useState({ ...at(closed.at(-1)), hours: String(Math.floor(day.minutes / 60)), minutes: String(day.minutes % 60), reason: '' });
  const save = useSend(
    () => api.post<{ id: string; waiting: boolean }>('/time/fixes', {
      ...(own ? {} : { userId }), day: day.day, reason: v.reason,
      ...(byShift ? { shiftId: shiftId === NEW ? null : shiftId, from: v.from || undefined, to: v.to || undefined, rest: Number(v.rest) || 0 } : { minutes: (Number(v.hours) || 0) * 60 + (Number(v.minutes) || 0) }),
    }),
    { refresh: TIME, done: own ? tr('Отправлено руководителю') : tr('Время исправлено'), onDone },
  );
  const e = save.error?.fields ?? {};
  const error = (k: string) => e[k] && <small className="form-error" role="alert">{e[k]}</small>;
  return (
    <form className="form me-fix" onSubmit={(x: FormEvent) => { x.preventDefault(); save.mutate(); }}>
      {byShift ? (
        <>
          {closed.length > 0 && (
            <div className="input-field">
              <span>{tr('Что исправить')}</span>
              <Select label={tr('Что исправить')} value={shiftId} onChange={(id) => { setShiftId(id); setV({ ...v, ...at(closed.find((s) => s.id === id)) }); }}
                options={[...closed.map((s) => ({ value: s.id, label: tr('Смена {from}–{to}', { from: atClock(s.from, timezone), to: atClock(s.to!, timezone) }) })), { value: NEW, label: tr('Добавить ещё одну смену') }]} />
            </div>
          )}
          <div className="me-times">
            <label className="input-field"><span>{tr('Начало')}</span><input type="time" className="input" required value={v.from} onChange={(x) => setV({ ...v, from: x.target.value })} aria-invalid={!!e.from || undefined} />{error('from')}</label>
            <label className="input-field"><span>{tr('Конец')}</span><input type="time" className="input" required value={v.to} onChange={(x) => setV({ ...v, to: x.target.value })} aria-invalid={!!e.to || undefined} />{error('to')}</label>
            <label className="input-field"><span>{tr('Перерыв, минут')}</span><input className="input" inputMode="numeric" value={v.rest} onChange={(x) => setV({ ...v, rest: digits(x.target.value) })} aria-invalid={!!e.rest || undefined} />{error('rest')}</label>
          </div>
          {!!v.from && !!v.to && v.to <= v.from && <p className="hint">{tr('Смена закончится на следующий день.')}</p>}
        </>
      ) : (
        <div className="me-times">
          <label className="input-field"><span>{tr('Часов')}</span><input className="input" inputMode="numeric" value={v.hours} onChange={(x) => setV({ ...v, hours: digits(x.target.value) })} aria-invalid={!!e.minutes || undefined} />{error('minutes')}</label>
          <label className="input-field"><span>{tr('Минут')}</span><input className="input" inputMode="numeric" value={v.minutes} onChange={(x) => setV({ ...v, minutes: digits(x.target.value) })} /></label>
        </div>
      )}
      <label className="input-field">
        <span>{tr('Почему')}</span>
        <textarea className="input" required maxLength={500} value={v.reason} onChange={(x) => setV({ ...v, reason: x.target.value })} aria-invalid={!!e.reason || undefined} />
        {error('reason') || <small className="hint">{own ? tr('Причину увидит руководитель. Прежнее время сохранится в истории.') : tr('Причину увидит сотрудник. Прежнее время сохранится в истории, а день сразу станет одобренным.')}</small>}
      </label>
      {error('day')}
      <div className="row wrap">
        <button className="btn primary" disabled={save.isPending || !v.reason.trim()}>{own ? tr('Отправить руководителю') : tr('Исправить')}</button>
        <button type="button" className="btn" onClick={onDone}>{tr('Отмена')}</button>
      </div>
    </form>
  );
}

const COLOR = { waiting: 'gold', approved: 'green', declined: 'red', cancelled: 'slate' } as const;
const statusName = (s: FixView['status']) => ({ waiting: tr('Ждёт решения'), approved: tr('Подтверждено'), declined: tr('Отклонено'), cancelled: tr('Отозвано') })[s];

/** who: показать, чьё это время. manage: решать здесь же. */
export function FixRow({ fix, who, manage, own }: { fix: FixView; who?: boolean; manage?: boolean; own?: boolean }) {
  const d = useDirectory();
  const [declining, setDeclining] = useState(false);
  const [answer, setAnswer] = useState('');
  const act = useSend((kind: 'approve' | 'decline' | 'cancel') => api.post(`/time/fixes/${fix.id}/${kind}`, kind === 'decline' ? { answer } : {}), { refresh: TIME, onDone: () => setDeclining(false) });
  const waiting = fix.status === 'waiting';
  return (
    <li className="me-fix-row">
      <div>
        <p>{who && <b>{d.user(fix.userId)?.name ?? '…'}, </b>}<span>{dayShort(fix.day)}</span> {!waiting && <Pill color={COLOR[fix.status]}>{statusName(fix.status)}</Pill>}</p>
        <p className="me-was"><s>{spanText(fix.before)}</s> <ArrowRight size={14} aria-label={tr('станет')} /> <b>{spanText(fix.after)}</b></p>
        <p className="hint">{fix.authorId && fix.authorId !== fix.userId ? tr('{name}: {reason}', { name: d.user(fix.authorId)?.name ?? '…', reason: fix.reason }) : fix.reason}</p>
        {fix.answer && <p className="hint">{tr('Ответ: {answer}', { answer: fix.answer })}</p>}
      </div>
      {waiting && (manage || own) && (
        <div className="me-fix-actions">
          {manage && <button type="button" className="btn primary" disabled={act.isPending} onClick={() => act.mutate('approve')}>{tr('Подтвердить⟨решение⟩')}</button>}
          {manage && <button type="button" className="btn" disabled={act.isPending} onClick={() => setDeclining(true)}>{tr('Отклонить')}</button>}
          {!manage && own && <button type="button" className="btn" disabled={act.isPending} onClick={() => act.mutate('cancel')}>{tr('Отозвать просьбу')}</button>}
        </div>
      )}
      <Dialog open={declining} onOpenChange={setDeclining} title={tr('Отклонить исправление')}>
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); act.mutate('decline'); }}>
          <label className="input-field"><span>{tr('Почему')}</span><textarea className="input" autoFocus required maxLength={500} value={answer} onChange={(e) => setAnswer(e.target.value)} /><small className="hint">{tr('Ответ придёт сотруднику')}</small></label>
          <div className="dialog-actions"><button className="btn primary" disabled={!answer.trim() || act.isPending}>{tr('Отклонить')}</button></div>
        </form>
      </Dialog>
    </li>
  );
}
