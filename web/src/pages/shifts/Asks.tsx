// Просьбы об обмене: ко мне, мои и те, что ждут решения руководителя.
import { ArrowLeftRight } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { addDays } from '@crm/shared/report';
import { hoursText, shiftDay, type AskAct, type AskStatus, type MyShifts, type ShiftAsk, type ShiftBoard, type ShiftKind, type ShiftView } from '@crm/shared/shifts';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Dialog, Loading, Picker, Radios, Segmented, TextField } from '../../ui/kit';
import { SHIFTS } from './data';

const when = (s: ShiftView) => tr('{day}, {time}', { day: shiftDay(s.day), time: hoursText(s) });
const STATUS = (): Record<AskStatus, string> => ({ peer: tr('Ждёт коллегу'), lead: tr('Ждёт руководителя'), done: tr('Состоялось'), declined: tr('Отклонено'), cancelled: tr('Отозвано или отменено') });

export function AskList({ asks, kinds }: { asks: ShiftAsk[]; kinds: ShiftKind[] }) {
  const d = useDirectory();
  const me = useMe();
  const [no, setNo] = useState<ShiftAsk | null>(null);
  const [why, setWhy] = useState('');
  const act = useSend(({ id, act, answer }: { id: string; act: AskAct; answer?: string }) => api.post(`/shifts/asks/${id}/${act}`, { answer: answer ?? '' }), { refresh: SHIFTS, onDone: () => { setNo(null); setWhy(''); } });
  const name = (id: string | null) => (id ? (id === me.id ? tr('вы') : (d.user(id)?.name ?? '…')) : tr('любой, кто согласится'));
  const title = (a: ShiftAsk) => {
    const from = d.user(a.userId)?.name ?? '…';
    if (a.kind === 'take') return a.userId === me.id ? tr('Вы просите свободную смену') : tr('{name} просит свободную смену', { name: from });
    if (a.kind === 'swap') return a.userId === me.id ? tr('Вы предлагаете поменяться. Коллега: {name}', { name: name(a.toUserId) }) : a.toUserId === me.id ? tr('{name} предлагает поменяться', { name: from }) : tr('{a} и {b} хотят поменяться', { a: from, b: name(a.toUserId) });
    return a.userId === me.id ? tr('Вы отдаёте смену. Кому: {name}', { name: name(a.toUserId) }) : a.toUserId === me.id || !a.toUserId ? tr('{name} отдаёт смену', { name: from }) : tr('{a} отдаёт смену, берёт {b}', { a: from, b: name(a.toUserId) });
  };
  const kind = (s: ShiftView) => kinds.find((k) => k.id === s.kindId)?.name;
  return (
    <>
      <ul className="panel sh-ask-list">
        {asks.map((a) => (
          <li key={a.id}>
            <div>
              <b>{title(a)}</b>
              <span>{when(a.shift)}{kind(a.shift) ? ` (${kind(a.shift)})` : ''}{a.toShift && <><ArrowLeftRight size={14} aria-label={tr('взамен')} />{when(a.toShift)}</>}</span>
              {a.note && <small>{a.note}</small>}
              {a.warn.map((w) => <small key={w} className="sh-bad">{w}</small>)}
              {a.answer && <small>{tr('Ответ: {text}', { text: a.answer })}</small>}
            </div>
            <div className="sh-ask-acts">
              {(!a.can.length || a.userId === me.id) && <span className="status" data-on={a.status === 'done' || undefined}>{STATUS()[a.status]}</span>}
              {a.can.includes('cancel') && <button type="button" className="btn" disabled={act.isPending} onClick={() => act.mutate({ id: a.id, act: 'cancel' })}>{tr('Отозвать')}</button>}
              {a.can.includes('decline') && <button type="button" className="btn" disabled={act.isPending} onClick={() => setNo(a)}>{tr('Отказать')}</button>}
              {a.can.includes('agree') && <button type="button" className="btn sh-yes" disabled={act.isPending} onClick={() => act.mutate({ id: a.id, act: 'agree' })}>{a.kind === 'swap' ? tr('Поменяться') : tr('Взять смену')}</button>}
              {a.can.includes('approve') && <button type="button" className="btn sh-yes" disabled={act.isPending} onClick={() => act.mutate({ id: a.id, act: 'approve' })}>{tr('Подтвердить')}</button>}
            </div>
          </li>
        ))}
      </ul>
      {no && (
        <Dialog open onOpenChange={() => setNo(null)} title={tr('Отказать')} about={title(no)}>
          <label className="input-field"><span>{tr('Почему, если хочется сказать')}</span><TextField long label={tr('Почему, если хочется сказать')} value={why} onChange={setWhy} /></label>
          <div className="dialog-actions"><button type="button" className="btn primary" disabled={act.isPending} onClick={() => act.mutate({ id: no.id, act: 'decline', answer: why })}>{tr('Отказать')}</button></div>
        </Dialog>
      )}
    </>
  );
}

/** «Отдать смену» и «Поменяться». */
export function AskDialog({ shift, m, onClose }: { shift: ShiftView; m: MyShifts; onClose: () => void }) {
  const swapping = m.rules.see !== 'own' && m.mates.length > 0;
  const [way, setWay] = useState<'give' | 'swap'>('give');
  const [to, setTo] = useState<string | null>(null);
  const [other, setOther] = useState<string | null>(null);
  const [note, setNote] = useState('');
  // Смены коллеги видны ровно так же, как в графике команды.
  const from = shift.day < addDays(m.today, 7) ? m.today : addDays(shift.day, -7);
  const { data } = useGet<ShiftBoard>(way === 'swap' && to ? `/shifts?from=${from}&to=${addDays(from, 34)}` : null);
  const theirs = data?.shifts.filter((s) => s.userId === to && s.draft !== 'new' && Date.parse(s.startsAt) > Date.parse(m.now)) ?? [];
  const send = useSend(() => api.post(`/shifts/${shift.id}/ask`, { toUserId: way === 'give' ? to : null, toShiftId: way === 'swap' ? other : null, note }), { refresh: SHIFTS, done: tr('Просьба отправлена'), onDone: onClose });
  const next = m.rules.swaps === 'free' ? tr('Смены поменяются, как только коллега согласится. Руководитель об этом узнает.') : tr('Когда коллега согласится, решит руководитель. До этого смена остаётся вашей.');
  return (
    <Dialog open onOpenChange={onClose} title={when(shift)} about={next}>
      <form className="sh-form" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
        {swapping && <Segmented label={tr('Что сделать')} value={way} onChange={(x) => { setWay(x); setOther(null); }} options={[{ value: 'give', label: tr('Отдать смену') }, { value: 'swap', label: tr('Поменяться') }]} />}
        <div className="input-field"><span>{way === 'give' ? tr('Кому') : tr('С кем')}</span><Picker label={tr('Коллега')} placeholder={way === 'give' ? tr('Любому, кто согласится') : tr('Выберите коллегу')} value={to ? [to] : []} options={m.mates.map((x) => ({ value: x.id, label: x.name }))} onChange={([id]) => { setTo(id ?? null); setOther(null); }} />
          {!m.mates.length && <p className="hint">{tr('Коллег с такой же ролью, которым можно предложить смену, пока нет.')}</p>}</div>
        {way === 'swap' && to && (!data ? <Loading /> : theirs.length ? <Radios label={tr('На какую смену')} value={other ?? ''} onChange={setOther} options={theirs.map((s) => ({ value: s.id, label: when(s) }))} /> : <p className="hint">{tr('В ближайший месяц у этого человека нет смен. Можно просто отдать ему свою.')}</p>)}
        <label className="input-field"><span>{tr('Пояснение')}</span><TextField label={tr('Пояснение')} value={note} onChange={setNote} /></label>
        <div className="dialog-actions"><button type="submit" className="btn primary" disabled={send.isPending || (way === 'swap' && !other) || (way === 'give' && !m.mates.length)}>{tr('Отправить просьбу')}</button></div>
      </form>
    </Dialog>
  );
}
