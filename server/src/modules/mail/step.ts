// Шаг «Отправить письмо»: один получатель, тема, оформленный текст и файлы.
import { tr } from '@crm/shared/i18n';
import { escapeMarks, marksToText, oneAddress, oneLine } from '@crm/shared/mail';
import type { MailStep } from '@crm/shared/process';
import { clientShow } from '@crm/shared/sight';
import { isClosed } from '../../core/accounts.ts';
import { loadInbox, queueMessage } from '../../core/channels.ts';
import { AppError, bad, nowhere } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import type { Run, Token } from '../engine/run.ts';
import { handedRows, handOut } from '../guard/handout.ts';
import { missed, sending, trySend } from '../talk/step.ts';
import { loadBox, pickBox, type Mailbox } from './boxes.ts';
import { offByBox, personOf } from './optout.ts';
import { MAX_FILES_SIZE } from './send.ts';

/** Выбранный в шаге, иначе тот, куда писал клиент, иначе ящик команды. */
async function boxFor(run: Run, step: MailStep): Promise<Mailbox> {
  if (step.mailboxId) return loadBox(run.db, step.mailboxId).catch((e) => { throw step.branches && e instanceof AppError ? nowhere(e.message) : e; });
  const asked = run.row ? null : run.steps['@client']?.box;
  const [b] = run.row ? [] : await run.db<Mailbox[]>`select b.* from mailboxes b left join contacts c on c.account = b.id::text and c.channel = 'mail' and c.dialog_id = ${run.dialogId}
    where b.archived_at is null and b.secret is not null and (b.address = ${typeof asked === 'string' ? asked : null} or c.last_in_at is not null) order by b.address = ${typeof asked === 'string' ? asked : ''} desc, c.last_in_at desc nulls last limit 1`;
  return b ?? pickBox(run.db, { teamId: run.teamId });
}

/** Переписка с этим адресом через этот ящик: прежняя или новая. rowId: строка клиента, если адрес взят из неё. */
async function dialogWith(tx: Db, b: Mailbox, address: string, rowId: string | null, quiet: boolean): Promise<{ dialogId: string; contactId: string }> {
  // Тот же замок, что при приёме: письмо клиента и письмо ему не создадут два диалога.
  await tx`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['mail', b.id, address])}, 1))`;
  const [known] = await tx<{ id: string; dialog_id: string }[]>`select id, dialog_id from contacts where channel = 'mail' and account = ${b.id} and address = ${address}`;
  if (known) return { dialogId: known.dialog_id, contactId: known.id };
  const { baseId, emailField } = await loadInbox(tx);
  const [client] = rowId && baseId && emailField ? await tx<{ id: string }[]>`select id from rows where id = ${rowId} and base_id = ${baseId} and deleted_at is null and lower(trim(data ->> ${emailField})) = ${address}` : [];
  // Ящик открыт не всем: его письма не должны оказаться в общем диалоге этого клиента.
  const apart = isClosed(b);
  let [d] = client && !apart ? await tx<{ id: string }[]>`select id from dialogs where row_id = ${client.id} order by last_at desc limit 1` : [];
  if (!d) [d] = await tx<{ id: string }[]>`insert into dialogs (name, row_id, status) values (${address}, ${client?.id ?? null}, ${quiet ? 'closed' : 'open'}) returning id`;
  const [c] = await tx<{ id: string }[]>`insert into contacts (dialog_id, channel, account, address, apart) values (${d.id}, 'mail', ${b.id}, ${address}, ${apart}) returning id`;
  return { dialogId: d.id, contactId: c.id };
}

export const mailStep = (run: Run, token: Token, step: MailStep): Promise<void> => trySend(run, token, step, () => write(run, token, step));
async function write(run: Run, token: Token, step: MailStep): Promise<void> {
  const { db, values } = run;
  const raw = await values.operand(step.to, { id: 'to', name: tr('Кому'), type: 'text' });
  if (!raw) throw nowhere('Писать некуда: адрес получателя пустой');
  const address = oneAddress(String(raw));
  if (!address) throw nowhere('Адрес получателя записан неверно. Нужен один адрес, например anna@example.com');
  // В истории адрес выглядит так же, как в поле: если его закрыли точками, точки будут и здесь.
  const shownTo = step.to && 'ref' in step.to ? await values.fill(`{{${step.to.ref}}}`) : address;

  // Внутри «Для каждой строки» письмо уходит многим, поэтому это всегда рассылка.
  const bulk = !!step.bulk || !!run.row;
  // Отписка от одного ящика: сначала нужно знать, с какого пишем.
  const from = bulk && (await offByBox(db)) ? await boxFor(run, step) : null;
  if (bulk && (await personOf(db, address, from?.id)).off) {
    const said = tr('Письмо не отправлено: {address} больше не получает рассылки', { address: shownTo });
    if (step.branches) return missed(run, token, step, said, { optedOut: true });
    run.steps[step.id] = { sent: false, optedOut: true };
    await run.log('message', said, { stepId: step.id });
    return run.leave(token);
  }

  const box = from ?? (await boxFor(run, step));
  const subject = oneLine(await values.fill(step.subject)) || oneLine(run.title);
  const { shown, full, given } = await values.fillOpen(step.text, step.reveal ?? [], escapeMarks, step.reveal?.length ? await handedRows(db, run.id) : undefined);
  // Файл, который правило процесса закрывает от клиента, в письмо не попадает.
  const files = [...new Set(step.files.map((ref) => values.look(ref)).filter((x) => clientShow(x.field) === 'full').flatMap((x) => [x.value ?? []].flat() as string[]))];
  if (files.length) {
    const [{ size }] = await db<{ size: number }[]>`select coalesce(sum(size), 0)::bigint as size from files where id = any(${files}::uuid[])`;
    if (size > MAX_FILES_SIZE) throw bad(tr('Вложения вместе больше {n} МБ, почта такое письмо не примет', { n: MAX_FILES_SIZE / 1024 / 1024 }));
  }
  const { dialogId, contactId } = await dialogWith(db, box, address, run.row ? run.row.rowId : run.rowId, bulk);
  const [before] = await db`select status, waiting_since, last_at, last_text, last_out from dialogs where id = ${dialogId} for update`;
  const { id } = await queueMessage(db, {
    dialogId, contactId, text: marksToText(shown), files, userId: null, requestId: run.id, stepId: step.id, sealed: full !== shown ? full : null,
    meta: { mail: { subject, marks: shown, full: true, doubt: false, ...(full !== shown ? { sealed: true } : {}), ...(bulk ? { bulk: true } : {}) } },
  });
  // Рассылка это не разговор: клиент, который ждёт ответа, продолжает его ждать, а список диалогов не перемешивается.
  if (bulk) await db`update dialogs set ${db(before as never)} where id = ${dialogId}`;
  for (const g of given) if (g.id && (await handOut(db, run.id, { sealedId: g.id, field: g.name, way: 'message', messageId: id }))) await run.log('handout', tr('«{field}» выдано получателю в письме', { field: g.name }), { stepId: step.id });
  run.steps[step.id] = { messageId: id, sent: true };
  if (run.row) {
    // Строка обработана, когда почтовый сервер принял письмо: иначе в отчёте рассылки не видно, кому не дошло.
    token.wait = 'sent';
    return;
  }
  if (!run.dialogId && !bulk) {
    run.dialogId = dialogId;
    await db`update requests set dialog_id = ${dialogId} where id = ${run.id}`;
  }
  await run.log('message', tr('Письмо для {address}: «{subject}»', { address: shownTo, subject }), { stepId: step.id });
  return sending(run, token, step);
}
