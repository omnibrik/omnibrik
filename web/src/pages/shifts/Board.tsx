// График: люди по строкам, дни по столбцам. На телефоне вместо таблицы один день и те, кто в нём работает.
import { ChevronLeft, ChevronRight, CopyPlus, Redo2, Repeat, Send, TriangleAlert, Undo2, UserPlus } from 'lucide-react';
import { keepPreviousData } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { addDays, nextStep, rangeText, startOf } from '@crm/shared/report';
import { can } from '@crm/shared/rights';
import { hoursText, problemText, shiftDay, plainDay, type ShiftBoard, type ShiftEdited, type ShiftKind } from '@crm/shared/shifts';
import { api, useGet, useOnce, useSend } from '../../app/api';
import { useAskedDay } from '../../app/day';
import { useDirectory, useMe } from '../../app/session';
import { ConfirmButton, Dialog, Empty, IconButton, Loading, NumberField, Picker, Segmented } from '../../ui/kit';
import { say } from '../../ui/toast';
import { useNarrow } from '../../ui/media';
import { AskList } from './Asks';
import { activePeople, fresh, plain, SHIFTS, useEdits, usePlans, useUndoKeys, type Edits } from './data';
import { DayList } from './Day';
import { Fill } from './Fill';
import { Grid, type Look } from './Grid';
import { ShiftDialog, type Opened } from './ShiftDialog';

type Step = 'week' | 'month';
const localToday = () => new Date().toLocaleDateString('en-CA');
/** Запоминается на этом устройстве: руководитель открывает один и тот же вид. */
const saved = { get: (): Step => (localStorage.getItem('crm-shifts-step') === 'month' ? 'month' : 'week'), set: (s: Step) => localStorage.setItem('crm-shifts-step', s) };

function TeamPick({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const d = useDirectory();
  const plans = usePlans();
  const { access } = useMe();
  const teams = plans.all ? d.teams : d.teams.filter((t) => plans.teams.includes(t.id) || access.teamId === t.id);
  if (teams.length < 2) return null;
  return <Picker label={tr('Команда')} placeholder={tr('Все команды')} value={value ? [value] : []} options={teams.map((t) => ({ value: t.id, label: t.name }))} onChange={([v]) => onChange(v ?? null)} />;
}

/** Виды смен как кисть: выбрал вид и щёлкаешь по дням. */
function Palette({ b, brush, onBrush }: { b: ShiftBoard; brush: string | null; onBrush: (id: string | null) => void }) {
  const { access } = useMe();
  const make = useSend(async () => {
    for (const k of [{ name: tr('День⟨смена⟩'), color: 'teal', from: '09:00', to: '18:00', rest: 60 }, { name: tr('Вечер⟨смена⟩'), color: 'orange', from: '14:00', to: '22:00', rest: 30 }, { name: tr('Ночь⟨смена⟩'), color: 'indigo', from: '22:00', to: '06:00', rest: 30 }]) await api.post('/shifts/kinds', k);
  }, { refresh: SHIFTS, done: tr('Виды смен готовы. Время и цвет меняются на вкладке «Виды смен и правила»') });
  if (!b.kinds.length) {
    return can(access, 'schedule')
      ? <p className="sh-palette"><span className="hint">{tr('Видов смен пока нет: каждой смене время ставится вручную.')}</span><button type="button" className="btn small" disabled={make.isPending} onClick={() => make.mutate()}>{tr('Добавить день, вечер и ночь')}</button></p> : null;
  }
  return (
    <div className="sh-palette" role="group" aria-label={tr('Какую смену ставить')}>
      {b.kinds.map((k) => <button key={k.id} type="button" className="chip" data-color={k.color} aria-pressed={brush === k.id} onClick={() => onBrush(brush === k.id ? null : k.id)}><i className="dot" data-color={k.color} />{k.name} <span className="hint">{hoursText(k)}</span></button>)}
      <span className="hint">{brush ? tr('Щёлкайте по пустым дням. Второе нажатие на вид убирает его из руки') : tr('Выберите вид и щёлкайте по дням. Готовую смену можно перетащить, с Ctrl она скопируется')}</span>
    </div>
  );
}

function CopyWeek({ from, team, onClose, edits }: { from: string; team: string | null; onClose: () => void; edits: Edits }) {
  const [weeks, setWeeks] = useState(1);
  const go = useOnce(async () => {
    let skipped = 0;
    const done = await edits.send(async () => { const r = await api.post<ShiftEdited & { skipped: number }>('/shifts/copy', { from, to: addDays(from, 7), weeks, teamId: team }); skipped = r.skipped; return r; });
    if (!done) return;
    say(skipped ? tr('Скопировано. Не поставлено {n} {n|смена|смены|смен}: отпуск или человек больше не работает', { n: skipped }) : tr('Скопировано'));
    onClose();
  });
  return (
    <Dialog open onOpenChange={onClose} title={tr('Повторить эту неделю')} about={tr('Неделя с {from} по {to} появится и дальше. У тех, кто в ней работал, следующие недели станут такими же, остальные не изменятся.', { from: plainDay(from), to: plainDay(addDays(from, 6)) })}>
      <div className="row"><span>{tr('На сколько недель вперёд')}</span><NumberField label={tr('На сколько недель вперёд')} max={12} value={weeks} onChange={setWeeks} /></div>
      <p className="hint">{tr('Последняя неделя: с {from} по {to}. Люди ничего не увидят, пока вы не опубликуете график.', { from: plainDay(addDays(from, 7 * weeks)), to: plainDay(addDays(from, 7 * weeks + 6)) })}</p>
      <div className="dialog-actions"><button type="button" className="btn primary" disabled={edits.busy} onClick={() => void go()}>{tr('Повторить')}</button></div>
    </Dialog>
  );
}

function Warnings({ b, onDay }: { b: ShiftBoard; onDay: (day: string) => void }) {
  const [open, setOpen] = useState(false);
  const total = b.problems.length + b.gaps.length;
  if (!total) return null;
  const name = (id: string) => b.people.find((p) => p.id === id)?.name ?? '';
  const need = (id: string) => b.needs.find((n) => n.id === id);
  return (
    <>
      <button type="button" className="btn sh-warn-btn" onClick={() => setOpen(true)}><TriangleAlert size={16} aria-hidden="true" /> {tr('Замечаний: {n}', { n: total })}</button>
      <Dialog open={open} onOpenChange={setOpen} title={tr('Что стоит проверить')} about={tr('Публиковать график можно и с замечаниями, кроме тех, что запрещены правилами.')}>
        {b.problems.length > 0 && <ul className="sh-lines">{b.problems.map((p) => <li key={`${p.kind}${p.shiftId}`}><button type="button" onClick={() => { setOpen(false); onDay(p.day); }}><b>{name(p.userId)}</b><span>{shiftDay(p.day)}. {problemText(p)}</span>{p.deny && <em className="status" data-bad>{tr('Запрещено правилами')}</em>}</button></li>)}</ul>}
        {b.gaps.length > 0 && <><h3>{tr('Не хватает людей')}</h3><ul className="sh-lines">{b.gaps.map((g) => <li key={`${g.needId}${g.day}${g.from}`}><button type="button" onClick={() => { setOpen(false); onDay(g.day); }}><b>{need(g.needId)?.name}</b><span>{tr('{day}, {from}–{to}: есть {have}, нужно {need}', { day: shiftDay(g.day), from: g.from, to: g.to, have: g.have, need: need(g.needId)?.people ?? 0 })}</span></button></li>)}</ul></>}
      </Dialog>
    </>
  );
}

export function BoardPage() {
  const asked = useAskedDay();
  const narrow = useNarrow();
  const plans = usePlans();
  const [step, setStep] = useState<Step>(saved.get);
  const [at, setAt] = useState(() => asked ?? localToday());
  useEffect(() => { if (asked) setAt(asked); }, [asked]);
  const [team, setTeam] = useState<string | null>(null);
  const [look, setLook] = useState<Look>('plan');
  const [brush, setBrush] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [filling, setFilling] = useState<{ userId: string | null } | null>(null);
  const [copying, setCopying] = useState(false);
  const real: Step = narrow ? 'week' : step;
  const from = startOf(at, real);
  const range = { from, to: addDays(nextStep(from, real), -1) };
  const { data: b, error, isPlaceholderData } = useGet<ShiftBoard>(`/shifts?from=${range.from}&to=${range.to}${team ? `&team=${team}` : ''}`, { placeholderData: keepPreviousData });
  const edits = useEdits();
  useUndoKeys(edits, !!b?.manage);
  const publish = useSend(() => api.post<{ people: number; shifts: number; lost?: number }>('/shifts/publish', { ...range, teamId: team }), {
    refresh: SHIFTS, onDone: (r) => {
      edits.forget();
      say(r.lost ? tr('График опубликован. Без сотрудника остались записи клиентов: {n}. Ответственные за них уже получили уведомление', { n: r.lost }) : r.people ? tr('График опубликован. О своих сменах узнают {n} {n|человек|человека|человек}', { n: r.people }) : tr('График опубликован'));
    },
  });
  const kind = useMemo<ShiftKind | undefined>(() => b?.kinds.find((k) => k.id === brush), [b, brush]);
  if (error && !b) return <Empty title={tr('График не загрузился')} text={error.message} />;
  if (!b) return <Loading />;
  const manage = b.manage !== null;
  const denied = b.problems.some((p) => p.deny);

  const add = (userId: string | null, day: string) => {
    if (!kind) return setOpened({ userId, day });
    void edits.send({ add: [fresh(day, kind, { userId, teamId: userId ? null : (team ?? (plans.all ? null : plans.teams[0] ?? null)) })] });
  };
  const move = (id: string, userId: string | null, day: string, copy: boolean) => {
    const s = b.shifts.find((x) => x.id === id);
    if (!s || (!copy && s.userId === userId && s.day === day)) return;
    const teamId = userId ? null : (s.teamId ?? team);
    void edits.send(copy ? { add: [{ ...plain(s), userId, day, teamId }] } : { change: [{ id, userId, day, teamId }] }, copy ? tr('Смена скопирована') : tr('Смена перенесена'));
  };
  const go = (n: number) => setAt(nextStep(from, real, n));
  const openDay = (day: string) => { setAt(day); document.querySelector(`[data-day="${day}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest' }); };
  const props = { b, look, onAdd: add, onOpen: (id: string) => setOpened({ id }), onMove: move, brush: !!kind };
  return (
    <>
      {b.asks.length > 0 && <section className="me-part sh-asks"><h2>{tr('Ждут вашего решения')}</h2><AskList asks={b.asks} kinds={b.kinds} /></section>}
      <div className="sh-tools">
        {!narrow && <Segmented label={tr('Период')} value={step} onChange={(x) => { setStep(x); saved.set(x); }} options={[{ value: 'week', label: tr('Неделя') }, { value: 'month', label: tr('Месяц') }]} />}
        <div className="sh-nav">
          <IconButton label={tr('Раньше')} onClick={() => go(-1)}><ChevronLeft size={18} /></IconButton>
          <span>{rangeText(range)}</span>
          <IconButton label={tr('Позже')} onClick={() => go(1)}><ChevronRight size={18} /></IconButton>
          {(b.today < range.from || b.today > range.to) && <button type="button" className="link" onClick={() => setAt(b.today)}>{tr('Сегодня')}</button>}
        </div>
        <TeamPick value={team} onChange={setTeam} />
        {b.facts && <Segmented label={tr('Что показать')} value={look} onChange={setLook} options={[{ value: 'plan', label: tr('План') }, { value: 'fact', label: tr('План и факт') }]} />}
        {manage && (
          <div className="sh-tools-end">
            <Warnings b={b} onDay={openDay} />
            <IconButton label={tr('Отменить (Ctrl+Z)')} disabled={!edits.canUndo || edits.busy} onClick={edits.undo}><Undo2 size={17} /></IconButton>
            <IconButton label={tr('Вернуть отменённое (Ctrl+Shift+Z)')} disabled={!edits.canRedo || edits.busy} onClick={edits.redo}><Redo2 size={17} /></IconButton>
            <button type="button" className="btn" onClick={() => setFilling({ userId: null })}><Repeat size={16} aria-hidden="true" /> {tr('Заполнить по образцу')}</button>
            {real === 'week' && <button type="button" className="btn" disabled={!b.shifts.some((s) => s.draft !== 'gone')} onClick={() => setCopying(true)}><CopyPlus size={16} aria-hidden="true" /> {tr('Повторить неделю')}</button>}
          </div>
        )}
      </div>
      {manage && !narrow && look === 'plan' && <Palette b={b} brush={brush} onBrush={setBrush} />}
      {!b.people.length ? <Empty title={tr('В команде пока никого нет')} text={tr('Людей в команду добавляют в разделе «Сотрудники».')} />
        : !b.shifts.length && !manage ? <Empty title={tr('Смен на это время пока нет')} text={tr('Когда руководитель опубликует график, он появится здесь.')} />
          : <div data-old={isPlaceholderData || undefined}>{narrow ? <DayList {...props} at={at} onDay={setAt} /> : <Grid {...props} month={real === 'month'} onPerson={(userId) => manage && setFilling({ userId })} />}</div>}
      {!manage && b.rules.see === 'own' && <p className="hint sh-start">{tr('В вашей компании каждый видит только свой график')}</p>}
      {look === 'fact' && <ul className="me-legend sh-legend"><li><i data-mark="ok" /> {tr('По плану')}</li><li><i data-mark="late" /> {tr('Опоздание или раньше конца')}</li><li><i data-mark="absent" /> {tr('Не вышел на смену')}</li><li><i data-mark="over" /> {tr('Сверх смены')}</li></ul>}

      {manage && b.drafts > 0 && (
        <div className="sh-publish" role="status">
          <span><b>{tr('Черновик: {n} {n|изменение|изменения|изменений}', { n: b.drafts })}</b><small>{denied ? tr('Публикации мешают смены, запрещённые правилами') : tr('Люди этого пока не видят')}</small></span>
          <ConfirmButton title={tr('Убрать черновик?')} text={tr('График за {period} снова станет таким, каким его видят люди.', { period: rangeText(range) })} confirm={tr('Убрать')} disabled={edits.busy} onConfirm={() => void edits.send(() => api.post<ShiftEdited>('/shifts/discard', { ...range, teamId: team }), tr('Черновик убран'))}>{tr('Убрать черновик')}</ConfirmButton>
          <button type="button" className="btn primary" disabled={publish.isPending || edits.busy || denied} onClick={() => publish.mutate()}><Send size={16} aria-hidden="true" /> {tr('Опубликовать')}</button>
        </div>
      )}
      {manage && !b.shifts.length && !b.drafts && <p className="hint sh-start"><UserPlus size={15} aria-hidden="true" /> {tr('Нажмите на день, чтобы поставить смену, или на имя, чтобы заполнить человеку сразу несколько недель.')}</p>}
      {opened && <ShiftDialog key={'id' in opened ? opened.id : `${opened.userId}${opened.day}`} b={b} opened={opened} team={team} edits={edits} onClose={() => setOpened(null)} onRepeat={(userId) => { setOpened(null); setFilling({ userId }); }} />}
      {filling && <Fill b={b} userId={filling.userId} team={team} people={activePeople(b.people)} edits={edits} onClose={() => setFilling(null)} />}
      {copying && <CopyWeek from={from} team={team} edits={edits} onClose={() => setCopying(false)} />}
    </>
  );
}
