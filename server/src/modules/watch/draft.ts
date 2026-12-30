// Чтение чужого черновика. По умолчанию закрыто: администратор открывает его в настройках, исполнитель видит об этом надпись, а каждое чтение попадает в журнал.
import { coverData, isEmpty, type RowData } from '@crm/shared/fields';
import { can } from '@crm/shared/rights';
import { formOf, locate } from '@crm/shared/tree';
import { tr } from '@crm/shared/i18n';
import type { WatchDraft } from '@crm/shared/watch';
import type { SessionUser } from '../../core/access.ts';
import { forbidden, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { hideFields, loadLabels } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import { loadDef } from '../engine/defs.ts';
import { sightOf as requestEyes } from '../engine/sight.ts';
import { seenSql, sightOf } from './rules.ts';
import { loadSettings } from './settings.ts';

export async function readDraft(tx: Db, u: SessionUser, taskId: string): Promise<WatchDraft> {
  const settings = await loadSettings(tx);
  if (settings.drafts !== 'text') throw forbidden(tr('Чужие черновики закрыты. Открыть их может администратор в настройках «Присмотра»'));
  const [t] = await tx`select t.step_id, t.title, r.id, r.no, r.process_id, r.version, r.starter_id, r.team_id, d.data, d.comment, d.updated_at from tasks t join requests r on r.id = t.request_id join drafts d on d.task_id = t.id and d.user_id = t.assignee_id
    where t.id = ${taskId} and t.status = 'open' and ${seenSql(tx, u, await sightOf(tx, u))} and (d.data <> '{}' or d.comment <> '') and d.updated_at >= ${settings.draftsSince!}`;
  if (!t) throw missing(tr('Черновика нет, его уже отправили или он набран раньше, чем черновики открыли'));
  const def = await loadDef(tx, t.process_id, t.version);
  const step = locate(def.steps, t.step_id)?.step;
  // Скрытые, личные и секретные поля закрыты здесь так же, как в самой заявке. Недописанный секрет не показываем никому.
  const eyes = await requestEyes(tx, u, { id: t.id, process_id: t.process_id, version: t.version, starter_id: t.starter_id, team_id: t.team_id }, { def });
  const form = formOf(step).filter((f) => !isEmpty((t.data as RowData)[f.id]));
  const secret = new Set(form.filter((f) => f.type === 'secret').map((f) => f.id));
  const fields = eyes.fields(form).map((f) => (secret.has(f.id) && f.type !== 'secret' ? { ...f, type: 'secret' as const, locked: true as const } : f));
  const known = new Set(fields.map((f) => f.id));
  const data = coverData(fields, hideFields(Object.fromEntries(fields.map((f) => [f.id, t.data[f.id]])), form.filter((f) => known.has(f.id)), [], can(u.access, 'personal')));
  await audit(tx, { userId: u.id, action: 'view', entity: 'draft', entityId: taskId, title: tr('Черновик: «{task}», заявка № {no}', { task: t.title, no: t.no }) });
  return { at: t.updated_at.toISOString(), comment: t.comment, fields, data, labels: await loadLabels(tx, fields, [data]) };
}
