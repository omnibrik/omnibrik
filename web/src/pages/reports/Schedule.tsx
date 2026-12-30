// Рассылка: кому и когда приходит уведомление со ссылкой на отчёт.
import { useState, type FormEvent } from 'react';
import { weekOrder } from '@crm/shared/habits';
import { tr } from '@crm/shared/i18n';
import type { ReportCard, Schedule } from '@crm/shared/report';
import { api, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Chips, Dialog, Segmented, Select } from '../../ui/kit';

const DAYS = [tr('Понедельник'), tr('Вторник'), tr('Среда'), tr('Четверг'), tr('Пятница'), tr('Суббота'), tr('Воскресенье')];
export function ScheduleDialog({ card, onClose }: { card: ReportCard; onClose: () => void }) {
  const d = useDirectory();
  const [s, setS] = useState<Schedule>(card.schedule ?? { every: 'week', day: 1, time: '09:00', roleIds: [] });
  const done = { refresh: ['/reports'], onDone: onClose };
  const save = useSend((schedule: Schedule | null) => api.put(`/reports/${card.id}/schedule`, { schedule }), { ...done, done: tr('Сохранено') });
  const open = useSend(async () => { for (const roleId of card.blind) await api.put('/grants', { roleId, object: 'report', objectId: card.id, rights: { view: true } }); }, { refresh: ['/reports', '/grants'], done: tr('Отчёт открыт этим ролям') });
  const submit = (e: FormEvent) => { e.preventDefault(); if (s.roleIds.length) save.mutate(s); };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Присылать отчёт')} about={tr('В назначенное время придёт уведомление со ссылкой. Числа каждый увидит по своим правам.')}>
      <form onSubmit={submit}>
        <Segmented label={tr('Как часто')} value={s.every} onChange={(every) => setS({ ...s, every, day: every === 'week' ? Math.min(s.day, 7) : s.day })} options={[{ value: 'day', label: tr('Каждый день') }, { value: 'week', label: tr('Каждую неделю') }, { value: 'month', label: tr('Каждый месяц') }]} />
        <div className="rp-pair">
          {s.every === 'week' && <Select label={tr('День недели')} value={String(s.day)} options={weekOrder().map((n) => ({ value: String(n), label: tr(DAYS[n - 1]) }))} onChange={(v) => setS({ ...s, day: Number(v) })} />}
          {s.every === 'month' && <Select label={tr('Число месяца')} value={String(s.day)} options={Array.from({ length: 28 }, (_, i) => ({ value: String(i + 1), label: tr('{n}-го числа', { n: String(i + 1) }) }))} onChange={(v) => setS({ ...s, day: Number(v) })} />}
          <input className="input" type="time" aria-label={tr('Время')} value={s.time} onChange={(e) => e.target.value && setS({ ...s, time: e.target.value })} />
        </div>
        <div className="input-field">
          <span>{tr('Кому')}</span>
          <Chips options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} value={s.roleIds} onChange={(roleIds) => setS({ ...s, roleIds })} />
          <small className="hint">{tr('Время по часам компании. Придёт только тем, кому открыт сам отчёт.')}</small>
        </div>
        {card.blind.length > 0 && (
          <p className="rp-warn">{tr('Этим ролям отчёт не открыт, и он им не придёт: {roles}', { roles: card.blind.map((id) => d.role(id)?.name ?? '').join(', ') })} <button type="button" className="link" disabled={open.isPending} onClick={() => open.mutate()}>{tr('Открыть им отчёт')}</button></p>
        )}
        <div className="dialog-actions">
          {card.schedule && <button type="button" className="btn" disabled={save.isPending} onClick={() => save.mutate(null)}>{tr('Не присылать')}</button>}
          <button type="submit" className="btn primary" disabled={!s.roleIds.length || save.isPending}>{tr('Сохранить')}</button>
        </div>
      </form>
    </Dialog>
  );
}
