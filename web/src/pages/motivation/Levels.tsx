// Линейки и уровни. Порядок уровней сверху вниз: от первого к старшему.
import { Archive, ArrowDown, ArrowUp, Pencil, Plus, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { formatMoney, mainCurrency, toMajor } from '@crm/shared/money';
import type { GradeRow, LineRow, LinesReply } from '@crm/shared/motivation';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { ColorPicker, Dialog, Empty, IconButton, Loading, Pill } from '../../ui/kit';
import { say } from '../../ui/toast';
import { AmountInput, CurrencyPick, Labeled, Note, Pick } from '../finance/parts';
import { LEVELS, typed } from './data';
import { Head } from './parts';

function LineDialog({ row, onClose }: { row: LineRow | null; onClose: () => void }) {
  const d = useDirectory();
  const [v, setV] = useState({ name: row?.name ?? '', about: row?.about ?? '', roleId: row?.roleId ?? null });
  const save = useSend(() => (row ? api.patch(`/motivation/lines/${row.id}`, v) : api.post('/motivation/lines', v)), { refresh: LEVELS, done: tr('Сохранено'), onDone: onClose });
  const e = save.error?.fields ?? {};
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={row ? tr('Линейка уровней') : tr('Новая линейка уровней')}>
      <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <Labeled name={tr('Название')} error={e.name}><input className="input" aria-label={tr('Название')} autoFocus={!row} placeholder={tr('Например, Продажи')} value={v.name} onChange={(x) => setV({ ...v, name: x.target.value })} /></Labeled>
        <Labeled name={tr('Описание')}><textarea className="input" aria-label={tr('Описание')} value={v.about} onChange={(x) => setV({ ...v, about: x.target.value })} /></Labeled>
        <Labeled name={tr('Для какой роли')} error={e.roleId} hint={tr('Новый сотрудник с этой ролью сразу встанет на первый уровень')}><Pick label={tr('Для какой роли')} value={v.roleId} onChange={(roleId) => setV({ ...v, roleId })} options={d.roles} placeholder={tr('Уровни назначают вручную')} /></Labeled>
        <div className="dialog-actions"><button className="btn primary" disabled={!v.name.trim() || save.isPending}>{tr('Сохранить')}</button></div>
      </form>
    </Dialog>
  );
}

function GradeForm({ lineId, row, onClose }: { lineId: string; row: GradeRow | null; onClose: () => void }) {
  const [v, setV] = useState({ name: row?.name ?? '', color: row?.color ?? 'slate', about: row?.about ?? '', hour: row?.hourRate ? typed(toMajor(row.hourRate, row.hourCurrency)) : '', currency: row?.hourCurrency ?? mainCurrency() });
  const set = (patch: Partial<typeof v>) => setV({ ...v, ...patch });
  const body = { name: v.name, color: v.color, about: v.about, hourRate: v.hour.trim() || null, hourCurrency: v.hour.trim() && v.currency !== mainCurrency() ? v.currency : null };
  const save = useSend(() => (row ? api.patch(`/motivation/grades/${row.id}`, body) : api.post('/motivation/grades', { ...body, lineId })), { refresh: [...LEVELS, '/finance'], done: tr('Сохранено'), onDone: onClose });
  const e = save.error?.fields ?? {};
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={row ? tr('Уровень') : tr('Новый уровень')}>
      <form className="fin-dialog" onSubmit={(x) => { x.preventDefault(); save.mutate(); }}>
        <Labeled name={tr('Название')} error={e.name}><input className="input" aria-label={tr('Название')} autoFocus={!row} placeholder={tr('Например, Джун 1')} value={v.name} onChange={(x) => set({ name: x.target.value })} /></Labeled>
        <Labeled name={tr('Цвет')}><ColorPicker value={v.color} onChange={(color) => set({ color })} /></Labeled>
        <Labeled name={tr('Описание')} hint={tr('Что умеет человек на этом уровне. Сотрудник увидит его в «Моём росте»')}><textarea className="input" aria-label={tr('Описание')} value={v.about} onChange={(x) => set({ about: x.target.value })} /></Labeled>
        <Labeled name={tr('Ставка часа')} error={e.hourRate} hint={tr('Действует с сегодняшнего дня у тех, кому в финансах назначена оплата по часам «По уровню сотрудника». Пусто: от уровня не зависит')}>
          <div className="quick-sum"><AmountInput label={tr('Ставка часа')} value={v.hour} onChange={(hour) => set({ hour })} code={null} invalid={!!e.hourRate} /><CurrencyPick value={v.currency} onChange={(currency) => set({ currency })} /></div>
        </Labeled>
        <div className="dialog-actions"><button className="btn primary" disabled={!v.name.trim() || save.isPending}>{tr('Сохранить')}</button></div>
      </form>
    </Dialog>
  );
}

export function LevelsPage() {
  const d = useDirectory();
  const { data, error } = useGet<LinesReply>('/motivation/lines');
  const [line, setLine] = useState<LineRow | 'new' | null>(null);
  const [grade, setGrade] = useState<{ lineId: string; row: GradeRow | null } | null>(null);
  const [archived, setArchived] = useState(false);
  const act = useSend(({ url, to }: { url: string; to: 'archive' | 'restore' }) => api.post(`/motivation/${url}/${to}`), { refresh: LEVELS, onDone: (_, x) => (x.to === 'archive' ? say(tr('Убрано в архив'), () => act.mutate({ url: x.url, to: 'restore' })) : undefined) });
  const order = useSend((ids: string[]) => api.put('/motivation/grades/order', { ids }), { refresh: LEVELS });
  const fill = useSend((id: string) => api.post<{ people: number }>(`/motivation/lines/${id}/fill`), { refresh: LEVELS, onDone: (r) => say(tr('На первый уровень встали: {n}', { n: r.people })) });
  if (error) return <Empty title={tr('Уровни не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const lines = data.lines.filter((l) => archived || !l.archived);
  const hidden = data.lines.some((l) => l.archived || l.grades.some((g) => g.archived));
  const move = (list: GradeRow[], i: number, by: number) => {
    const ids = list.map((g) => g.id);
    [ids[i], ids[i + by]] = [ids[i + by], ids[i]];
    order.mutate(ids);
  };
  return (
    <div className="page fin mot">
      <Head title={tr('Уровни')} about={tr('Своя линейка для каждого вида работы. От уровня зависят ставки комиссий и часа.')} actions={<button type="button" className="btn primary" onClick={() => setLine('new')}><Plus size={16} /> {tr('Создать линейку')}</button>} />
      {!lines.length && <Empty title={tr('Линеек пока нет')} text={tr('Начните с одной: например, «Джун 1 → Джун 2 → Старший». Привяжите её к роли, и новые сотрудники сами встанут на первый уровень.')} />}
      {lines.map((l) => {
        const live = l.grades.filter((g) => !g.archived);
        const list = archived ? l.grades : live;
        return (
          <section key={l.id} className="fin-section">
            <div className="team-head">
              <h2>{l.name} {l.roleId && <Pill color={d.role(l.roleId)?.color}>{d.role(l.roleId)?.name ?? tr('Роль')}</Pill>}{l.archived && <Pill>{tr('В архиве')}</Pill>}</h2>
              <span className="row-tools">
                {l.archived ? <IconButton label={tr('Вернуть: {name}', { name: l.name })} onClick={() => act.mutate({ url: `lines/${l.id}`, to: 'restore' })}><RotateCcw size={16} /></IconButton> : <>
                  <IconButton label={tr('Изменить: {name}', { name: l.name })} onClick={() => setLine(l)}><Pencil size={16} /></IconButton>
                  <IconButton label={tr('В архив: {name}', { name: l.name })} onClick={() => act.mutate({ url: `lines/${l.id}`, to: 'archive' })}><Archive size={16} /></IconButton>
                </>}
              </span>
            </div>
            {l.about && <p className="hint">{l.about}</p>}
            {!l.archived && l.waiting > 0 && live.length > 0 && <Note tone="plain"><span>{tr('С этой ролью работают и без уровня: {n}.', { n: l.waiting })}</span><span className="note-actions"><button type="button" className="btn small" disabled={fill.isPending} onClick={() => fill.mutate(l.id)}>{tr('Поставить на «{name}»', { name: live[0].name })}</button></span></Note>}
            <div className="panel">
              {list.map((g) => {
                const i = live.indexOf(g);
                return (
                  <div key={g.id} className="plain-row" data-off={g.archived || undefined}>
                    <span><b className="mot-grade"><i className="dot" data-color={g.color} /> {g.name}</b><small>{[tr('{n} {n|человек|человека|человек}', { n: g.people }), g.hourRate !== null && tr('{sum} за час', { sum: formatMoney(g.hourRate, g.hourCurrency ?? mainCurrency()) }), g.about].filter(Boolean).join(' · ')}</small></span>
                    {!l.archived && <span className="row-tools">
                      {g.archived ? <IconButton label={tr('Вернуть: {name}', { name: g.name })} onClick={() => act.mutate({ url: `grades/${g.id}`, to: 'restore' })}><RotateCcw size={16} /></IconButton> : <>
                        {live.length > 1 && <><IconButton label={tr('Выше: {name}', { name: g.name })} disabled={!i || order.isPending} onClick={() => move(live, i, -1)}><ArrowUp size={16} /></IconButton><IconButton label={tr('Ниже: {name}', { name: g.name })} disabled={i === live.length - 1 || order.isPending} onClick={() => move(live, i, 1)}><ArrowDown size={16} /></IconButton></>}
                        <IconButton label={tr('Изменить: {name}', { name: g.name })} onClick={() => setGrade({ lineId: l.id, row: g })}><Pencil size={16} /></IconButton>
                        <IconButton label={tr('В архив: {name}', { name: g.name })} onClick={() => act.mutate({ url: `grades/${g.id}`, to: 'archive' })}><Archive size={16} /></IconButton>
                      </>}
                    </span>}
                  </div>
                );
              })}
              {!l.archived && <button type="button" className="plain-row more-row" onClick={() => setGrade({ lineId: l.id, row: null })}><Plus size={16} /> <span>{live.length ? tr('Следующий уровень') : tr('Первый уровень')}</span></button>}
            </div>
          </section>
        );
      })}
      {hidden && <button type="button" className="btn mot-foot" onClick={() => setArchived(!archived)}>{archived ? tr('Скрыть архив') : tr('Показать архив')}</button>}
      {line && <LineDialog row={line === 'new' ? null : line} onClose={() => setLine(null)} />}
      {grade && <GradeForm {...grade} onClose={() => setGrade(null)} />}
    </div>
  );
}
