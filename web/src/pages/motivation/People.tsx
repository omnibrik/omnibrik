// Команда и все сотрудники: кто на каком уровне, как работает и кто готов к повышению.
import { useState } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import type { Growth, LevelReply, LinesReply, PeopleReply, PersonRow } from '@crm/shared/motivation';
import { isAdmin, LEAD_SHORT, leadMay } from '@crm/shared/rights';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Avatar, Dialog, Empty, Loading, Pill, Segmented } from '../../ui/kit';
import { monthName } from '../finance/data';
import { Labeled, MonthNav, Note, Pick, Sum } from '../finance/parts';
import { useChoices } from '../settings/Choices';
import { dayOf, MOT, useRights } from './data';
import { GrowthView } from './Growth';
import { Head, Level } from './parts';

const percent = (n: number | null) => (n === null ? <span className="hint">{tr('нет задач')}</span> : `${n.toLocaleString(locale())}%`);

/** Уровень вручную. Причина останется в истории, сотрудник получит уведомление. */
export function GradeDialog({ userId, name, now, onClose }: { userId: string; name: string; now: LevelReply['lines']; onClose: () => void }) {
  const { data } = useGet<LinesReply>('/motivation/lines');
  const [v, setV] = useState<{ lineId: string | null; gradeId: string | null; reason: string }>({ lineId: now[0]?.id ?? null, gradeId: null, reason: '' });
  const save = useSend(() => api.post(`/motivation/users/${userId}/grade`, { ...v, gradeId: v.gradeId === 'none' ? null : v.gradeId }), { refresh: MOT, done: tr('Уровень изменён'), onDone: onClose });
  if (!data) return null;
  const lines = data.lines.filter((l) => !l.archived && l.grades.some((g) => !g.archived));
  const lineId = v.lineId ?? (lines.length === 1 ? lines[0].id : null);
  const at = now.find((l) => l.id === lineId)?.grade.id;
  const grades = lines.find((l) => l.id === lineId)?.grades.filter((g) => !g.archived && g.id !== at).map((g) => ({ id: g.id, name: g.name })) ?? [];
  const e = save.error?.fields ?? {};
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Уровень: {name}', { name })}>
      {!lines.length ? <p className="hint">{tr('Уровней пока нет. Добавьте их на вкладке «Уровни».')}</p> : (
        <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
          {lines.length > 1 && <Labeled name={tr('Линейка')} error={e.lineId}><Pick label={tr('Линейка')} value={lineId} onChange={(x) => setV({ ...v, lineId: x, gradeId: null })} options={lines} placeholder={tr('Выберите')} /></Labeled>}
          <Labeled name={tr('Новый уровень')} error={e.gradeId}><Pick label={tr('Новый уровень')} value={v.gradeId} onChange={(gradeId) => setV({ ...v, lineId, gradeId })} options={[...grades, ...(at ? [{ id: 'none', name: tr('Убрать из линейки') }] : [])]} placeholder={tr('Выберите')} /></Labeled>
          <Labeled name={tr('Почему')} error={e.reason} hint={tr('Останется в истории, её видит и сам сотрудник')}><textarea className="input" aria-label={tr('Почему')} value={v.reason} onChange={(x) => setV({ ...v, lineId, reason: x.target.value })} /></Labeled>
          <div className="dialog-actions"><button className="btn primary" disabled={!lineId || !v.gradeId || !v.reason.trim() || save.isPending}>{tr('Назначить')}</button></div>
        </form>
      )}
    </Dialog>
  );
}

function PersonPanel({ person, start, onClose }: { person: PersonRow; start: string; onClose: () => void }) {
  const { manage } = useRights();
  const me = useMe();
  // Свой уровень меняет администратор, остальные по правилу компании.
  const self = useChoices().data?.values.gradeSelf || isAdmin(me.access);
  const [month, setMonth] = useState(start);
  const [grade, setGrade] = useState(false);
  const { data: g, error } = useGet<Growth>(`/motivation/people/${person.id}?month=${month}`, { placeholderData: (old) => old });
  return (
    <Dialog open side wide onOpenChange={(o) => !o && onClose()} title={person.name}>
      <div className="fin mot mot-panel">
        {manage && (person.id !== me.id || self) && <button type="button" className="btn" onClick={() => setGrade(true)}>{tr('Изменить уровень')}</button>}
        {error ? <p className="form-error" role="alert">{error.message}</p> : !g ? <Loading /> : <GrowthView g={g} month={month} setMonth={setMonth} own={false} />}
        {grade && <GradeDialog userId={person.id} name={person.name} now={person.lines} onClose={() => setGrade(false)} />}
      </div>
    </Dialog>
  );
}

export function PeoplePage({ scope }: { scope: 'team' | 'all' }) {
  const d = useDirectory();
  const me = useMe();
  const [month, setMonth] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [show, setShow] = useState<'all' | 'ready'>('all');
  const [open, setOpen] = useState<PersonRow | null>(null);
  const { data, error } = useGet<PeopleReply>(`/motivation/people?scope=${scope}${month ? `&month=${month}` : ''}`, { placeholderData: (old) => old });
  if (error) return <Empty title={tr('Список не загрузился')} text={error.message} />;
  if (!data) return <Loading />;
  const ready = data.people.filter((p) => p.lines.some((l) => l.ready || l.request));
  const words = text.trim().toLowerCase();
  const list = (show === 'ready' ? ready : data.people).filter((p) => !words || p.name.toLowerCase().includes(words) || d.team(p.teamId)?.name.toLowerCase().includes(words));
  const shown = list.slice(0, 200);
  const money = scope === 'all' || leadMay(me.access, 'accruals');
  const closed = scope === 'all' ? [] : (['accruals', 'rates', 'pay'] as const).filter((x) => !leadMay(me.access, x)).map((x) => LEAD_SHORT[x]);
  return (
    <div className="page fin mot">
      <Head title={scope === 'team' ? tr('Команда') : tr('Все сотрудники')} about={scope === 'team' ? [tr('Уровни и показатели вашей команды.'), closed.length > 0 && tr('Ваша роль не открывает: {list}.', { list: closed.join(', ') })].filter(Boolean).join(' ') : tr('Уровни, показатели и комиссии по всей компании.')} />
      {!data.people.length ? <Empty title={tr('В команде пока никого нет')} text={tr('Людей в команду добавляют в разделе «Люди».')} /> : (
        <>
          <div className="mot-tools">
            <MonthNav value={month ?? data.month} onChange={setMonth} />
            <Segmented label={tr('Кого показать')} value={show} onChange={setShow} options={[{ value: 'all', label: tr('Все') }, { value: 'ready', label: tr('Готовы к повышению: {n}', { n: ready.length }) }]} />
            {data.people.length > 8 && <input className="input" type="search" placeholder={tr('Имя или команда')} aria-label={tr('Найти сотрудника')} value={text} onChange={(e) => setText(e.target.value)} />}
          </div>
          {!shown.length ? <div className="panel"><p className="hint pad">{show === 'ready' && !words ? tr('Условия следующего уровня пока никто не выполнил.') : tr('Никого не нашлось.')}</p></div> : (
            <div className="table-wrap">
              <table className="fin-table mot-table">
                <thead><tr><th>{tr('Сотрудник')}</th><th>{tr('Уровень')}</th><th className="r">{tr('Закрыто')}</th><th className="r">{tr('Просрочено')}</th><th className="r">{tr('Возвращено')}</th>{money && <th className="r">{tr('Комиссии')}</th>}<th>{tr('До повышения')}</th></tr></thead>
                <tbody>
                  {shown.map((p) => (
                    <tr key={p.id}>
                      <th scope="row"><button type="button" className="mot-name" onClick={() => setOpen(p)}><Avatar name={p.name} /><span><b>{p.name}</b>{scope === 'all' && <small>{d.team(p.teamId)?.name ?? tr('Без команды')}</small>}</span></button></th>
                      <td data-label={tr('Уровень')}>{p.lines.length ? <span className="pills">{p.lines.map((l) => <Level key={l.id} grade={l.grade} />)}</span> : <span className="hint">{tr('нет')}</span>}</td>
                      <td className="r num-text" data-label={tr('Закрыто')}>{p.closed}</td>
                      <td className="r num-text" data-label={tr('Просрочено')}>{percent(p.late)}</td>
                      <td className="r num-text" data-label={tr('Возвращено')}>{percent(p.returned)}</td>
                      {money && <td className="r" data-label={tr('Комиссии')}><Sum v={p.commission} c={data.main} />{p.unrated > 0 && <small> {tr('без {n} в другой валюте', { n: p.unrated })}</small>}</td>}
                      <td data-label={tr('До повышения')}>
                        {p.lines.map((l) => !l.next ? null : l.request ? <Pill key={l.id} color="blue">{tr('Ждёт решения')}</Pill> : l.refusedUntil ? <span key={l.id} className="hint">{tr('Отказ, снова после {day}', { day: dayOf(l.refusedUntil) })}</span> : l.ready ? <Pill key={l.id} color="green">{tr('Готов')}</Pill>
                          : <span key={l.id} className="meter-cell" title={tr('Следующий уровень: {name}', { name: l.next })}><span className="meter"><i style={{ width: `${Math.round(l.readiness * 100)}%` }} /></span><small>{Math.round(l.readiness * 100)}%</small></span>)}
                        {!p.lines.some((l) => l.next) && <span className="hint">{tr('не задано')}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {list.length > shown.length && <p className="hint">{tr('Показаны первые {n}. Остальных найдите по имени.', { n: shown.length })}</p>}
          <p className="hint mot-foot">{money ? tr('Показатели и комиссии за {month}, расстояние до повышения на сегодня.', { month: monthName(data.month) }) : tr('Показатели за {month}, расстояние до повышения на сегодня.', { month: monthName(data.month) })}</p>
          {data.people.some((p) => p.unrated > 0) && <Note>{tr('У части комиссий нет курса к основной валюте, в сумму они не вошли. Добавьте курс в разделе «Финансы».')}</Note>}
        </>
      )}
      {open && <PersonPanel person={open} start={month ?? data.month} onClose={() => setOpen(null)} />}
    </div>
  );
}
