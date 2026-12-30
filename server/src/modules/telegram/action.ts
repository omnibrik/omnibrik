// Шаг процесса «Написать в Телеграм»: сотруднику, группе или клиенту этой заявки.
import { isCovered, type FieldDef, type Json } from '@crm/shared/fields';
import { live, mark } from '@crm/shared/i18n';
import type { Operand } from '@crm/shared/process';
import { loadUser } from '../../core/access.ts';
import { registerAction } from '../../core/actions.ts';
import { queueMessage } from '../../core/channels.ts';
import { bad } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { everyoneSees, forClient, sightOf } from '../engine/sight.ts';
import { loadWorkdays } from '../engine/time.ts';
import type { Values } from '../engine/values.ts';
import { isDetailed, readerOf, safeFill, type Reader } from './gist.ts';
import { reachable, type Group } from './groups.ts';
import { MAX_TEXT } from './net.ts';
import { quietUntil, type Person } from './people.ts';

const TO = live([{ id: 'user', label: 'Сотруднику' }, { id: 'group', label: 'Группе' }, { id: 'client', label: 'Клиенту этой заявки' }]);

/** Текст берётся таким, каким его написал автор: по готовому уже не узнать, откуда в нём личные данные. */
const templateOf = (o: Operand | undefined): string => {
  if (o && 'value' in o) return String(o.value ?? '');
  if (o && 'ref' in o) return `{{${o.ref}}}`;
  throw bad('Текст для Телеграма пишут словами, а значения вставляют в него из списка');
};
async function toUser(tx: Db, userId: string, text: string, requestId: string): Promise<boolean> {
  const [p] = await tx<Person[]>`select p.* from telegram_people p join users u on u.id = p.user_id and u.status = 'active' where p.user_id = ${userId} and p.bot_id is not null and p.stopped_at is null`;
  if (!p) return false;
  const now = new Date();
  await tx`insert into telegram_jobs ${tx({ bot_id: p.bot_id, user_id: userId, request_id: requestId, payload: tx.json({ text }), next_at: quietUntil(p, now, (await loadWorkdays(tx)).timezone) ?? now })}`;
  return true;
}
async function toGroup(tx: Db, id: string, text: string, requestId: string): Promise<boolean> {
  const [g] = await tx<Group[]>`select g.* from telegram_groups g join telegram_bots b on b.id = g.bot_id and b.archived_at is null where g.id = ${id} and g.archived_at is null`;
  if (!g) throw bad('Группы, куда пишет этот шаг, больше нет');
  if (!reachable(g)) return false;
  await tx`insert into telegram_jobs ${tx({ bot_id: g.bot_id, group_id: id, request_id: requestId, payload: tx.json({ text }) })}`;
  return true;
}
async function toClient(tx: Db, text: string, ctx: { requestId: string; stepId: string }): Promise<boolean> {
  const [c] = await tx<{ id: string; dialog_id: string }[]>`select c.id, c.dialog_id from requests r join contacts c on c.dialog_id = r.dialog_id and c.channel = 'telegram' where r.id = ${ctx.requestId} order by c.last_in_at desc nulls last limit 1`;
  if (!c) return false;
  await queueMessage(tx, { dialogId: c.dialog_id, contactId: c.id, text, userId: null, requestId: ctx.requestId, stepId: ctx.stepId });
  return true;
}

/** Открыто ли поле тому, кому уходит сообщение. */
async function openTo(tx: Db, to: unknown, userId: unknown, values: Values, requestId: string): Promise<Reader> {
  if (to === 'client') return { full: (f: FieldDef) => { const seen = forClient(f); return !!seen && !isCovered(seen); }, personal: false };
  const { def } = values.s;
  const user = to === 'user' && userId ? await loadUser(tx, String(userId)) : null;
  const [r] = user ? await tx<{ id: string; process_id: string; version: number; starter_id: string | null; team_id: string | null }[]>`select id, process_id, version, starter_id, team_id from requests where id = ${requestId}` : [];
  return readerOf(tx, user && r ? await sightOf(tx, user, r, { def }) : everyoneSees(def), !!user && !!r);
}

registerAction({
  id: 'telegram.send', name: mark('Написать в Телеграм'), cap: 'telegram', template: 'text',
  about: mark('Пишет сотруднику, группе или клиенту этой заявки. В сообщениях сотрудникам и группам значения из заявки закрыты точками, пока для процесса не включены подробности: «Настройки», «Телеграм». Личные и скрытые поля закрыты, пока их не разрешили писать сотрудникам: «Настройки», «Правила»'),
  inputs: [
    { id: 'to', name: mark('Кому'), type: 'list', required: true, options: TO }, { id: 'userId', name: mark('Сотрудник, если пишем сотруднику'), type: 'user' },
    { id: 'groupId', name: mark('Группа, если пишем в группу'), type: 'text', pick: 'chat' }, { id: 'text', name: mark('Текст'), type: 'long', required: true },
  ],
  outputs: [{ id: 'sent', name: mark('Получатель есть в Телеграме'), type: 'bool' }],
  async run(tx, inputs, ctx): Promise<Record<string, Json>> {
    const values = ctx.values as Values;
    const { def } = values.s;
    const client = inputs.to === 'client';
    // Клиенту уходит ровно то, что написано в процессе. Остальным значения открывает администратор, отдельно для каждого процесса.
    const text = (await safeFill(values, templateOf(ctx.given?.text), client || (await isDetailed(tx, ctx.processId, def)), await openTo(tx, inputs.to, inputs.userId, values, ctx.requestId))).slice(0, MAX_TEXT);
    if (!text) throw bad('Сообщение для Телеграма пустое');
    if (client) return { sent: await toClient(tx, text, ctx) };
    if (inputs.to === 'group') {
      if (!inputs.groupId) throw bad('Для действия «Написать в Телеграм» не выбрана группа');
      return { sent: await toGroup(tx, String(inputs.groupId), text, ctx.requestId) };
    }
    if (!inputs.userId) throw bad('Для действия «Написать в Телеграм» не выбран сотрудник');
    return { sent: await toUser(tx, String(inputs.userId), text, ctx.requestId) };
  },
});
