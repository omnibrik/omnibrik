// Кто принял последнее решение в заявке. Этим подписываются действия, которые без согласия человека делать нельзя: ведомость, уровень.
import { tr } from '@crm/shared/i18n';
import { locate } from '@crm/shared/tree';
import { bad } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { loadDef } from './defs.ts';

/** null: подтверждений в заявке ещё не было. by null: решал человек без входа в CRM. */
export async function lastDecision(tx: Db, requestId: string): Promise<{ by: string | null } | null> {
  const [last] = await tx<{ status: string; step_id: string; process_id: string; version: number }[]>`select t.status, t.step_id, r.process_id, r.version from tasks t join requests r on r.id = t.request_id
    where t.request_id = ${requestId} and t.kind = 'approval' and t.status in ('done', 'rejected') order by t.done_at desc, t.id desc limit 1`;
  // Из ветки «Отказ» заявка может прийти к тому же действию, что и после согласия. Подписать его прошлым согласием было бы неправдой.
  if (last?.status === 'rejected') {
    const step = locate((await loadDef(tx, last.process_id, last.version)).steps, last.step_id)?.step;
    if (step?.kind === 'approval' && step.branches) throw bad(tr('Последнее решение в заявке это отказ, поэтому утвердить здесь нечего. Поставьте это действие в ветку «Подтверждено» или проверьте решение шагом «Условие»'));
  }
  const [t] = await tx<{ done_by: string | null }[]>`select done_by from tasks where request_id = ${requestId} and kind = 'approval' and status = 'done' order by done_at desc, id desc limit 1`;
  return t ? { by: t.done_by } : null;
}
