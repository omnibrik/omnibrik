// Что начислено по правилам: проверить, отменить с причиной, посчитать заново.
import { useState } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { CommissionRow, CommissionsReply, RuleRow } from '@crm/shared/motivation';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Empty, Loading, Toggle } from '../../ui/kit';
import { dayText, monthName, query, thisMonth } from '../finance/data';
import { Labeled, MonthNav, Pick, Sum } from '../finance/parts';
import { MOT } from './data';
import { Head } from './parts';

function ReverseDialog({ row, onClose }: { row: CommissionRow; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const save = useSend(() => api.post(`/motivation/commissions/${row.id}/reverse`, { reason }), { refresh: [...MOT, '/finance'], done: tr('Комиссия отменена'), onDone: onClose });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Отменить комиссию')} about={tr('{name}, заявка № {no}. Начисление останется в истории, рядом появится обратное на ту же сумму. Если зарплата за этот месяц уже утверждена, сумма вычтется в следующей.', { name: row.user.name, no: String(row.no) })}>
      <form className="fin-dialog" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Labeled name={tr('Причина')} error={save.error?.fields.reason} hint={tr('Её увидит сотрудник')}><textarea className="input" autoFocus aria-label={tr('Причина')} value={reason} onChange={(e) => setReason(e.target.value)} /></Labeled>
        <div className="dialog-actions"><button className="btn danger" disabled={!reason.trim() || save.isPending}>{tr('Отменить комиссию')}</button></div>
      </form>
    </Dialog>
  );
}

export function AccruedPage() {
  const d = useDirectory();
  const [f, setF] = useState({ month: thisMonth(), ruleId: null as string | null, userId: null as string | null, problem: new URLSearchParams(location.search).has('problem'), page: 0 });
  const set = (patch: Partial<typeof f>) => setF({ ...f, page: 0, ...patch });
  const [reverse, setReverse] = useState<CommissionRow | null>(null);
  const rules = useGet<RuleRow[]>('/motivation/rules');
  // Непосчитанное ждёт сколько угодно, поэтому месяц его не прячет.
  const { data, error } = useGet<CommissionsReply>(`/motivation/commissions${query({ month: f.problem ? null : f.month, ruleId: f.ruleId, userId: f.userId, problem: f.problem ? 'true' : null, page: f.page || null })}`, { placeholderData: (old) => old });
  const retry = useSend((id: string) => api.post(`/motivation/commissions/${id}/retry`), { refresh: [...MOT, '/finance'], done: tr('Посчитано') });
  if (error) return <Empty title={tr('Начисления не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  return (
    <div className="page fin mot">
      <Head title={tr('Начислено')} about={tr('Комиссии по заявкам. В зарплатную ведомость они попадают сами.')} />
      <div className="mot-tools">
        {!f.problem && <MonthNav value={f.month} onChange={(month) => set({ month })} />}
        <Pick label={tr('Правило')} placeholder={tr('Все правила')} value={f.ruleId} onChange={(ruleId) => set({ ruleId })} options={rules.data ?? []} />
        <Pick label={tr('Сотрудник')} placeholder={tr('Все сотрудники')} value={f.userId} onChange={(userId) => set({ userId })} options={d.users.filter((u) => !u.agent).map((u) => ({ id: u.id, name: u.name, hint: d.team(u.teamId)?.name }))} />
        <Toggle on={f.problem} onChange={(problem) => set({ problem })}>{tr('Не посчитанные')}</Toggle>
      </div>
      {!data.rows.length ? <Empty title={f.problem ? tr('Всё посчитано') : tr('Комиссий нет')} text={f.problem ? tr('Здесь появятся заявки, по которым не хватило курса или заполненного поля.') : tr('За {month} по этим условиям ничего не начислено.', { month: monthName(f.month) })} /> : (
        <div className="panel">
          {data.rows.map((c) => (
            <div key={c.id} className="plain-row mot-paid" data-off={!!c.reversed || undefined}>
              <span>
                <b>{c.user.name}</b>
                <small>{c.title ? <Link href={`/requests/${c.requestId}`}>{tr('№ {no}. {title}', { no: String(c.no), title: c.title })}</Link> : tr('№ {no}. {title}', { no: String(c.no), title: c.process })}{` · ${[dayText(c.day), c.rule, c.how].filter(Boolean).join(' · ')}`}</small>
                {c.problem && <small className="over">{c.problem}</small>}
                {c.reversed && <small className="over">{tr('Отменил(а) {name}: {reason}', { name: c.reversed.by ?? '', reason: c.reversed.reason })}</small>}
              </span>
              {!c.problem && <Sum v={c.amount} c={c.currency} />}
              {c.problem ? <button type="button" className="btn small" disabled={retry.isPending} onClick={() => retry.mutate(c.id)}>{tr('Посчитать снова')}</button> : !c.reversed && c.amount > 0 && <button type="button" className="btn small" onClick={() => setReverse(c)}>{tr('Отменить')}</button>}
            </div>
          ))}
        </div>
      )}
      {(f.page > 0 || data.more) && <div className="pager"><button type="button" className="btn" disabled={!f.page} onClick={() => setF({ ...f, page: f.page - 1 })}>{tr('Новее')}</button><button type="button" className="btn" disabled={!data.more} onClick={() => setF({ ...f, page: f.page + 1 })}>{tr('Раньше')}</button></div>}
      {reverse && <ReverseDialog row={reverse} onClose={() => setReverse(null)} />}
    </div>
  );
}
