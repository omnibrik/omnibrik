// Шаг «Сообщение клиенту»: отправить туда, откуда клиент писал, и по желанию дождаться ответа.
import type { Json } from '@crm/shared/fields';
import type { MessageStep } from '@crm/shared/process';
import { isEmpty } from '@crm/shared/fields';
import { clientShow } from '@crm/shared/sight';
import { tr } from '@crm/shared/i18n';
import { allSteps, loopOf } from '@crm/shared/tree';
import { queueMessage } from '../../core/channels.ts';
import { bad } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { loadDef } from '../engine/defs.ts';
import { Run, type Token } from '../engine/run.ts';
import { addDue } from '../engine/time.ts';
import { handedRows, handOut } from '../guard/handout.ts';
import { dialogForRequest } from './dialogs.ts';

export async function messageStep(run: Run, token: Token, step: MessageStep): Promise<void> {
  // Скрытое уходит клиенту целиком, только если автор процесса это отметил. В переписке и в журнале остаются точки.
  const { shown: text, full, given } = await run.values.fillOpen(step.text, step.reveal ?? [], undefined, step.reveal?.length ? await handedRows(run.db, run.id) : undefined);
  // Файл, который правило процесса закрывает от клиента, в сообщение не попадает.
  const files = step.files.map((ref) => run.values.look(ref)).filter((x) => clientShow(x.field) === 'full').flatMap((x) => [x.value ?? []].flat() as string[]);
  // Внутри «Для каждой строки» письмо уходит клиенту этой строки, а не тому, с кем связана вся заявка.
  const dialogId = await dialogForRequest(run.db, run.id, run.row ? { dialogId: null, rowId: run.row.rowId, many: true } : { dialogId: run.dialogId, rowId: run.rowId });
  if (!dialogId) throw bad('Писать некуда: клиент ещё не писал, а в его строке нет адреса, на который можно написать первым');
  if (!run.row) run.dialogId = dialogId;
  const { id } = await queueMessage(run.db, { dialogId, text, files, userId: null, requestId: run.id, stepId: step.id, sealed: full !== text ? full : null });
  for (const g of given) if (g.id) await handOut(run.db, run.id, { sealedId: g.id, field: g.name, way: 'message', messageId: id }) && await run.log('handout', tr('«{field}» выдано клиенту в сообщении', { field: g.name }), { stepId: step.id });
  run.steps[step.id] = { messageId: id, ...(step.wait ? { replied: false } : {}) };
  if (run.row) {
    // Строка обработана, когда сообщение дошло до канала: иначе в отчёте рассылки не видно, кому не дошло.
    token.wait = 'sent';
    return;
  }
  await run.log('message', tr('Клиенту отправлено: {text}', { text: text || tr('файл') }), { stepId: step.id });
  if (!step.wait) return run.leave(token);
  token.wait = 'reply';
  // Время базы: по нему сравнивается, что клиент написал уже после вопроса.
  const [{ at }] = await run.db<{ at: Date }[]>`select created_at as at from client_messages where id = ${id}`;
  await run.timer(token, 'reply', step.due ? addDue(new Date(), step.due, run.workdays) : 'infinity', { since: at.toISOString() });
}

interface Reply {
  id: string;
  request_id: string | null;
  text: string;
  created_at: Date;
}
/** Ответ клиента двигает заявку. true: сообщение и было ответом. */
export async function takeReply(tx: Db, m: Reply, files: string[]): Promise<boolean> {
  if (!m.request_id) return false;
  const run = await Run.load(tx, m.request_id);
  if (!run.open) return false;
  // Вопросов может быть два, если ветки идут рядом: ответ относится к последнему.
  const list = await tx`select id, step_id, visit, payload from timers where request_id = ${run.id} and kind = 'reply' and done_at is null order by id desc for update`;
  for (const t of list) {
    const token = run.token(t.step_id, t.visit);
    if (token?.wait !== 'reply' || m.created_at < new Date(t.payload.since)) continue;
    const step = run.step(t.step_id) as MessageStep;
    const field = step.reply!;
    const raw: Json = field.type === 'file' ? files : m.text;
    // Прислали картинку вместо текста: это ещё не ответ, ждём дальше.
    if (isEmpty(raw)) continue;
    await run.stopTimers(token);
    run.state.autos = 0;
    await run.guard(token, async () => {
      run.setData({ [field.id]: (await run.values.convert({ value: field.type === 'text' ? String(raw).slice(0, 1000) : raw }, field, run.data)) ?? null });
      run.steps[step.id] = { ...run.steps[step.id], replied: true };
      await run.log('reply', tr('Клиент ответил: {text}', { text: m.text || tr('файл') }), { stepId: step.id });
      delete run.token(t.step_id, t.visit)!.wait;
      await run.leave(run.token(t.step_id, t.visit)!);
    });
    await run.go();
    return true;
  }
  return false;
}

/** Клиент не ответил в срок: заявка идёт дальше, поле остаётся пустым. */
export async function noReply(run: Run, token: Token): Promise<void> {
  await run.log('wait', tr('Клиент не ответил вовремя'), { stepId: token.step });
  delete token.wait;
  await run.leave(token);
}

/** Сообщение процесса не дошло. Если заявка ждёт ответа, без человека она не сдвинется никогда, поэтому шаг останавливается. */
export async function stepFailed(tx: Db, m: { request_id: string; step_id: string; error: string }, messageId: string): Promise<void> {
  // Сообщение отправила строка прохода: ошибка останется у этой строки, история заявки не нужна.
  const [r] = await tx<{ process_id: string; version: number }[]>`select process_id, version from requests r where id = ${m.request_id} and exists (select 1 from each_passes p where p.request_id = r.id)`;
  if (r && loopOf((await loadDef(tx, r.process_id, r.version)).steps, m.step_id)) return;
  const run = await Run.load(tx, m.request_id);
  const mail = allSteps(run.def.steps).find((s) => s.id === m.step_id)?.kind === 'mail';
  const text = mail ? tr('Письмо не дошло: {error}', { error: m.error }) : tr('Сообщение клиенту не дошло: {error}', { error: m.error });
  // Отказ почты приходит и через день, когда заявка уже закрыта: в истории он всё равно нужен.
  if (!run.open) return void (await run.log('note', text, { stepId: m.step_id }));
  const token = run.state.tokens.find((t) => t.step === m.step_id && t.wait === 'reply');
  if (token && run.steps[m.step_id]?.messageId === messageId) {
    await run.stopTimers(token);
    await run.fail(token, text);
  } else await run.log('note', text, { stepId: m.step_id });
  await run.save();
}
