// Виды смен, сколько людей нужно и правила графика.
import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { weekOrder } from '@crm/shared/habits';
import { locale, tr } from '@crm/shared/i18n';
import { addDays } from '@crm/shared/report';
import { APPROVERS, CHECKS, DUTY_BY, hoursText, NOW_SIGHTS, SIGHTS, SWAP_MODES, TAKE_MODES, type CheckKind, type ShiftBoard, type ShiftKind, type ShiftNeed, type ShiftRules } from '@crm/shared/shifts';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { useUnsaved } from '../../app/leave';
import { Chips, ColorPicker, Dialog, Empty, IconButton, Loading, NumberField, Picker, Radios, Select, TextField, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import { SHIFTS, usePlans } from './data';
import { Times } from './ShiftDialog';

const DAYS = () => weekOrder().map((n) => ({ value: String(n), label: new Date(Date.UTC(2024, 0, n)).toLocaleDateString(locale(), { weekday: 'short', timeZone: 'UTC' }) }));
const localToday = () => new Date().toLocaleDateString('en-CA');

/** Убрать можно без вопросов: тут же предлагается вернуть. */
function useArchive(path: 'kinds' | 'needs', done: () => void) {
  const back = useSend((id: string) => api.post(`/shifts/${path}/${id}/restore`), { refresh: SHIFTS });
  return useSend((id: string) => api.post(`/shifts/${path}/${id}/archive`), { refresh: SHIFTS, onDone: (_r, id) => { done(); say(tr('Убрано'), () => back.mutate(id)); } });
}

function KindDialog({ kind, onClose }: { kind: ShiftKind | null; onClose: () => void }) {
  const [k, setK] = useState<Omit<ShiftKind, 'id'>>(kind ?? { name: '', color: 'teal', from: '09:00', to: '18:00', rest: 60 });
  const save = useSend(() => { const { name, color, from, to, rest } = k; const b = { name, color, from, to, rest }; return kind ? api.patch(`/shifts/kinds/${kind.id}`, b) : api.post('/shifts/kinds', b); }, { refresh: SHIFTS, onDone: onClose });
  const archive = useArchive('kinds', onClose);
  const e = save.error?.fields ?? {};
  return (
    <Dialog open onOpenChange={onClose} title={kind ? tr('Вид смены') : tr('Новый вид смены')} about={kind ? tr('Уже поставленные смены не изменятся: новое время получат только новые.') : undefined}>
      <form className="sh-form" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <label className="input-field"><span>{tr('Название')}</span><TextField label={tr('Название')} placeholder={tr('Например, Утро')} value={k.name} onChange={(name) => setK({ ...k, name })} />{e.name && <span className="form-error">{e.name}</span>}</label>
        <div className="input-field"><span>{tr('Цвет')}</span><ColorPicker value={k.color} onChange={(color) => setK({ ...k, color })} /></div>
        <Times value={{ ...k, kindId: null }} kinds={[]} onChange={({ from, to, rest }) => setK({ ...k, from, to, rest })} />
        <div className="dialog-actions spread">{kind ? <button type="button" className="btn" disabled={archive.isPending} onClick={() => archive.mutate(kind.id)}>{tr('Убрать вид')}</button> : <span />}<button type="submit" className="btn primary" disabled={save.isPending || !k.name.trim()}>{tr('Сохранить')}</button></div>
      </form>
    </Dialog>
  );
}

function NeedDialog({ need, onClose }: { need: ShiftNeed | null; onClose: () => void }) {
  const d = useDirectory();
  const plans = usePlans();
  const teams = plans.all ? d.teams : d.teams.filter((t) => plans.teams.includes(t.id));
  const [n, setN] = useState<Omit<ShiftNeed, 'id'>>(need ?? { name: '', teamId: plans.all ? null : (teams[0]?.id ?? null), roleId: '', days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', people: 2 });
  const save = useSend(() => { const { teamId, roleId, days, from, to, people, name } = n; const b = { teamId, roleId, days, from, to, people, ...(need ? {} : { name }) }; return need ? api.patch(`/shifts/needs/${need.id}`, b) : api.post('/shifts/needs', b); }, { refresh: SHIFTS, onDone: onClose });
  const archive = useArchive('needs', onClose);
  return (
    <Dialog open onOpenChange={onClose} title={tr('Сколько людей нужно')} about={tr('График покажет дни и часы, в которые людей меньше.')}>
      <form className="sh-form" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <div className="input-field"><span>{tr('Кого')}</span><Picker required label={tr('Роль')} placeholder={tr('Выберите роль')} value={n.roleId ? [n.roleId] : []} options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} onChange={([roleId]) => setN({ ...n, roleId: roleId ?? '' })} /></div>
        <div className="input-field"><span>{tr('В какой команде')}</span><Picker required={!plans.all} label={tr('Команда')} placeholder={tr('Во всей компании')} value={n.teamId ? [n.teamId] : []} options={teams.map((t) => ({ value: t.id, label: t.name }))} onChange={([id]) => setN({ ...n, teamId: id ?? null })} /></div>
        <div className="input-field"><span>{tr('По каким дням')}</span><Chips options={DAYS()} value={n.days.map(String)} onChange={(x) => setN({ ...n, days: x.map(Number) })} /></div>
        <div className="sh-times">
          <label className="input-field"><span>{tr('С какого часа')}</span><input className="input" type="time" required value={n.from} onChange={(e) => e.target.value && setN({ ...n, from: e.target.value })} /></label>
          <label className="input-field"><span>{tr('До какого')}</span><input className="input" type="time" required value={n.to} onChange={(e) => e.target.value && setN({ ...n, to: e.target.value })} /></label>
          <label className="input-field"><span>{tr('Сколько людей')}</span><NumberField label={tr('Сколько людей')} max={1000} value={n.people} onChange={(people) => setN({ ...n, people })} /></label>
        </div>
        <div className="dialog-actions spread">{need ? <button type="button" className="btn" disabled={archive.isPending} onClick={() => archive.mutate(need.id)}>{tr('Убрать')}</button> : <span />}<button type="submit" className="btn primary" disabled={save.isPending || !n.roleId || !n.days.length}>{tr('Сохранить')}</button></div>
      </form>
    </Dialog>
  );
}

const pairs = <T extends string>(x: Record<T, string>) => (Object.keys(x) as T[]).map((value) => ({ value, label: tr(x[value]) }));
function Ask({ q, hint, children }: { q: string; hint?: string; children: ReactNode }) {
  return <div className="sh-rule"><div><b>{q}</b>{hint && <small>{hint}</small>}</div><div>{children}</div></div>;
}
function Rules({ saved }: { saved: ShiftRules }) {
  const [r, setR] = useState(saved);
  const set = (patch: Partial<ShiftRules>) => setR((x) => ({ ...x, ...patch }));
  const save = useSend(() => api.put('/settings/shifts', r), { refresh: SHIFTS, done: tr('Правила сохранены') });
  const dirty = JSON.stringify(r) !== JSON.stringify(saved);
  useUnsaved(dirty);
  const checks: [CheckKind, string][] = [['overlap', tr('Две смены в одно время')], ['rest', tr('Мало отдыха между сменами')], ['away', tr('Смена в отпуск')], ['cant', tr('Просьба не ставить в этот день')]];
  const minutes = tr('минут');
  return (
    <form className="panel sh-rules" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <Ask q={tr('Чей график видят сотрудники?')} hint={tr('Руководителю его люди видны всегда')}><Radios label={tr('Чей график видят сотрудники?')} value={r.see} options={pairs(SIGHTS)} onChange={(see) => set({ see })} /></Ask>
      <Ask q={tr('Кому видно, кто сейчас на смене?')} hint={tr('Отметка в «Кто есть кто» и блок «Кто на смене» на странице раздела')}><Radios label={tr('Кому видно, кто сейчас на смене?')} value={r.now} options={pairs(NOW_SIGHTS)} onChange={(now) => set({ now })} /></Ask>
      <Ask q={tr('Можно ли меняться сменами и отдавать их?')}><Radios label={tr('Можно ли меняться сменами и отдавать их?')} value={r.swaps} options={pairs(SWAP_MODES)} onChange={(swaps) => set({ swaps })} /></Ask>
      <Ask q={tr('Можно ли самому взять свободную смену?')}><Radios label={tr('Можно ли самому взять свободную смену?')} value={r.take} options={pairs(TAKE_MODES)} onChange={(take) => set({ take })} /></Ask>
      {(r.swaps === 'lead' || r.take === 'lead') && <Ask q={tr('Кто решает?')} hint={tr('Свой обмен человек себе не подтверждает: решает тот, кто над ним')}><Radios label={tr('Кто решает?')} value={r.approver} options={pairs(APPROVERS)} onChange={(approver) => set({ approver })} /></Ask>}
      <Ask q={tr('Можно ли отмечать «не могу в этот день»?')}><Toggle on={r.wishes} onChange={(wishes) => set({ wishes })}>{tr('Да, отметку увидит тот, кто составляет график')}</Toggle></Ask>
      <Ask q={tr('Что делать с неудобными сменами?')} hint={tr('«Предупреждать»: решает тот, кто составляет график. «Запрещать»: опубликовать не получится. Сам человек себе такую смену не возьмёт в обоих случаях')}>
        <div className="sh-checks">{checks.map(([k, name]) => <label key={k} className="input-field"><span>{name}</span><Select label={name} value={r.checks[k]} options={pairs(CHECKS)} onChange={(x) => set({ checks: { ...r.checks, [k]: x } })} /></label>)}</div>
        <div className="row"><span>{tr('Отдыхать нужно не меньше')}</span><NumberField label={tr('Сколько часов отдыха нужно')} min={0} max={48} value={r.minRest} onChange={(minRest) => set({ minRest })} /><span>{tr('часов')}</span></div>
      </Ask>
      <details>
        <summary>{tr('Дополнительно')}</summary>
        <Ask q={tr('Кого считать на смене, если смены отмечают кнопкой?')} hint={tr('От этого зависит, кому достаются задачи «только кто сейчас на смене»')}><Radios label={tr('Кого считать на смене, если смены отмечают кнопкой?')} value={r.duty} options={pairs(DUTY_BY)} onChange={(duty) => set({ duty })} /></Ask>
        <Ask q={tr('Сколько можно доделывать начатое после конца смены?')} hint={tr('Потом задача перейдёт тому, кто работает')}><div className="row"><NumberField label={tr('Сколько минут доделывать')} min={0} max={720} value={r.keep} onChange={(keep) => set({ keep })} /><span>{minutes}</span></div></Ask>
        <Ask q={tr('На сколько можно опоздать, чтобы это не считалось?')} hint={tr('Так же и с уходом раньше конца')}><div className="row"><NumberField label={tr('Сколько минут не считать опозданием')} min={0} max={240} value={r.late} onChange={(late) => set({ late })} /><span>{minutes}</span></div></Ask>
        <Ask q={tr('С какого времени сверх плана считать переработку?')}><div className="row"><NumberField label={tr('Сколько минут сверх плана')} min={0} max={480} value={r.over} onChange={(over) => set({ over })} /><span>{minutes}</span></div></Ask>
        <Ask q={tr('На сколько дней назад можно менять график?')} hint={tr('По прошлому графику посчитаны опоздания: чем дольше его можно менять, тем меньше им можно верить')}><div className="row"><NumberField label={tr('Сколько дней назад')} min={0} max={366} value={r.back} onChange={(back) => set({ back })} /><span>{tr('дней')}</span></div></Ask>
      </details>
      {dirty && <div className="dialog-actions"><button type="button" className="btn" onClick={() => setR(saved)}>{tr('Не сохранять')}</button><button type="submit" className="btn primary" disabled={save.isPending}>{tr('Сохранить правила')}</button></div>}
    </form>
  );
}

export function Setup() {
  const d = useDirectory();
  const plans = usePlans();
  const today = localToday();
  const { data: b, error } = useGet<ShiftBoard>(`/shifts?from=${today}&to=${addDays(today, 1)}`);
  const { data: rules } = useGet<ShiftRules>('/settings/shifts');
  const [kind, setKind] = useState<ShiftKind | 'new' | null>(null);
  const [need, setNeed] = useState<ShiftNeed | 'new' | null>(null);
  const order = useSend((ids: string[]) => api.put('/shifts/kinds/order', { ids }), { refresh: SHIFTS });
  if (error && !b) return <Empty title={tr('Не загрузилось')} text={error.message} />;
  if (!b || !rules) return <Loading />;
  const shift = (i: number, n: number) => { const ids = b.kinds.map((k) => k.id); [ids[i], ids[i + n]] = [ids[i + n], ids[i]]; order.mutate(ids); };
  return (
    <div className="sh-setup">
      <section className="me-part">
        <h2>{tr('Виды смен')}</h2>
        <p className="hint">{plans.all ? tr('Заготовки с временем и цветом. С ними график ставится щелчком, а смены разного времени видно по цвету.') : tr('Виды смен добавляет тот, кто ведёт график всей компании.')}</p>
        {b.kinds.length > 0 && <ul className="panel sh-setup-list">{b.kinds.map((k, i) => (
          <li key={k.id}>
            <button type="button" disabled={!plans.all} onClick={() => setKind(k)}><i className="dot" data-color={k.color} /><span><b>{k.name}</b><small>{[hoursText(k), k.rest ? tr('перерыв {n} мин', { n: k.rest }) : null].filter(Boolean).join(', ')}</small></span></button>
            {plans.all && b.kinds.length > 1 && <><IconButton label={tr('Выше')} disabled={!i || order.isPending} onClick={() => shift(i, -1)}><ArrowUp size={16} /></IconButton><IconButton label={tr('Ниже')} disabled={i === b.kinds.length - 1 || order.isPending} onClick={() => shift(i, 1)}><ArrowDown size={16} /></IconButton></>}
          </li>
        ))}</ul>}
        {plans.all && <button type="button" className="add" onClick={() => setKind('new')}><Plus size={16} aria-hidden="true" /> {tr('Добавить вид смены')}</button>}
      </section>
      <section className="me-part">
        <h2>{tr('Сколько людей нужно')}</h2>
        <p className="hint">{tr('По ролям и часам. График подскажет, где людей не хватает.')}</p>
        {b.needs.length > 0 && <ul className="panel sh-setup-list">{b.needs.map((n) => (
          <li key={n.id}><button type="button" onClick={() => setNeed(n)}><i className="dot" data-color={d.role(n.roleId)?.color} /><span><b>{tr('{role}: {n} {n|человек|человека|человек}', { role: d.role(n.roleId)?.name ?? '…', n: n.people })}</b><small>{[d.team(n.teamId)?.name ?? tr('вся компания'), hoursText(n), n.days.length === 7 ? tr('каждый день') : DAYS().filter((x) => n.days.includes(Number(x.value))).map((x) => x.label).join(', ')].join(', ')}</small></span></button></li>
        ))}</ul>}
        <button type="button" className="add" onClick={() => setNeed('new')}><Plus size={16} aria-hidden="true" /> {tr('Добавить')}</button>
      </section>
      {plans.all && <section className="me-part"><h2>{tr('Правила')}</h2><Rules key={JSON.stringify(rules)} saved={rules} /></section>}
      {kind && <KindDialog kind={kind === 'new' ? null : kind} onClose={() => setKind(null)} />}
      {need && <NeedDialog need={need === 'new' ? null : need} onClose={() => setNeed(null)} />}
    </div>
  );
}
