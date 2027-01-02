// Шаг «Сообщение клиенту»: отправить туда, откуда клиент писал, и по желанию дождаться ответа.
import type { Json } from '@crm/shared/fields';
import type { MailStep, MessageStep } from '@crm/shared/process';
import { isEmpty } from '@crm/shared/fields';
import { clientShow } from '@crm/shared/sight';
import { phrase, tr, type Phrase } from '@crm/shared/i18n';
import { allSteps, loopOf } from '@crm/shared/tree';
import { queueMessage, templateContact } from '../../core/channels.ts';
import { nowhere, Nowhere } from '../../core/errors.ts';
import type { Db } from '../../db.ts';
import { loadDef } from '../engine/defs.ts';
import { Run, savepoint, type Token } from '../engine/run.ts';
import { addDue } from '../engine/time.ts';
import { handedRows, handOut } from '../guard/handout.ts';
import { dialogForRequest, dialogForRow } from './dialogs.ts';

// ——— Ветки «Отправлено» и «Не вышло»: одинаковые у сообщения и у письма ———

type Sending = MessageStep | MailStep;
/** Сколько ждать новостей о сообщении, прежде чем спросить о нём самим. Обычно канал сообщает о его судьбе сам. */
const ASK_AGAIN = 3_600_000;

/** Отправить не вышло. queued: сообщение уже стояло в очереди. */
export async function missed(run: Run, token: Token, step: Sending, why: string | Phrase, more: Record<string, Json> = {}): Promise<void> {
  run.steps[step.id] = { ...more, sent: false, ...(step.kind === 'message' && step.wait ? { replied: false } : {}) };
  await run.log('note', phrase('Отправить не вышло: {why}', { why }), { stepId: step.id });
  delete token.wait;
  await run.enter(token, step, step.branches?.[1]?.steps ?? []);
}
/** Писать некуда или нечем: заявка идёт в ветку «Не вышло», а всё, что шаг успел записать, отменяется. Нет ветки: шаг останавливается, как и любая ошибка. */
export async function trySend(run: Run, token: Token, step: Sending, send: () => Promise<void>): Promise<void> {
  if (!step.branches) return send();
  const { db, dialogId } = run;
  try {
    await savepoint(db, async (sp) => {
      run.db = sp;
      await send();
    });
  } catch (e) {
    run.db = db;
    if (!(e instanceof Nowhere)) throw e;
    run.dialogId = dialogId;
    await missed(run, token, step, e.phrase);
  } finally {
    run.db = db;
  }
}
/** Сообщение в очереди. С ветками заявка ждёт, чем это закончится, без них идёт дальше. */
export async function sending(run: Run, token: Token, step: Sending): Promise<void> {
  if (!step.branches) return run.leave(token);
  token.wait = 'sent';
  await run.timer(token, 'sent', new Date(Date.now() + ASK_AGAIN));
}
/** Судьба сообщения известна. why null: ушло. */
const settled = (run: Run, token: Token, why: string | null): Promise<void> => run.guard(token, async () => {
  const own = run.token(token.step, token.visit)!;
  const step = run.step(token.step) as Sending;
  await run.stopTimers(own);
  if (why !== null) return missed(run, own, step, why, run.steps[step.id]);
  delete own.wait;
  await run.enter(own, step, step.branches?.[0]?.steps ?? []);
});
export async function stepSent(tx: Db, m: { id: string; request_id: string; step_id: string }): Promise<void> {
  const run = await Run.load(tx, m.request_id);
  const token = run.state.tokens.find((t) => t.step === m.step_id && t.wait === 'sent');
  if (!run.open || !token || run.steps[m.step_id]?.messageId !== m.id) return;
  await settled(run, token, null);
  await run.go();
}
/** Новостей о сообщении давно нет: его могли удалить вместе с диалогом. Ещё не ушло: ждём дальше. */
export async function sentLate(run: Run, token: Token): Promise<void> {
  const [m] = await run.db<{ status: string; error: string | null }[]>`select status, error from client_messages where id = ${String(run.steps[token.step]?.messageId)}`;
  if (m && ['queued', 'sending'].includes(m.status)) return run.timer(token, 'sent', new Date(Date.now() + ASK_AGAIN));
  await settled(run, token, m && m.status !== 'failed' ? null : (m?.error ?? tr('диалог удалён')));
}

/** Рассылка: строка прохода «Для каждой строки» или одна из заявок, запущенных сразу по многим строкам. */
const toMany = (run: Run): boolean => !!run.row || !!run.state.many;
/** Кому пишет шаг: клиенту заявки, клиенту текущей строки прохода или тому, кого выбрали в поле. */
async function dialogOf(run: Run, step: MessageStep): Promise<string | null> {
  const how = { many: toMany(run), robot: true, ...(step.template ? { template: step.template.channel } : {}) };
  if (!step.to) {
    const own = await dialogForRequest(run.db, run.id, run.row ? { dialogId: null, rowId: run.row.rowId, many: true, send: true, how } : { dialogId: run.dialogId, rowId: run.rowId, send: true, how });
    if (own && !run.row) run.dialogId ??= own;
    return own;
  }
  const { field, value } = run.values.look(step.to);
  const rowId = [value].flat()[0];
  if (typeof rowId !== 'string' || !rowId) throw nowhere(tr('Писать некуда: в поле «{name}» никто не выбран', { name: field?.name ?? step.to }));
  // Переписка с клиентом остаётся и после удаления строки, но писать ему уже незачем.
  if (!(await run.db`select 1 from rows where id = ${rowId} and deleted_at is null`).length) throw nowhere('Писать некуда: строка клиента удалена');
  const dialogId = await dialogForRow(run.db, rowId, { requestId: run.id, send: true, how });
  // Своего клиента у заявки ещё нет: им становится тот, кому она написала. Тогда переписка видна в самой заявке.
  if (dialogId && !run.row && !run.dialogId && (!run.rowId || run.rowId === rowId)) {
    run.dialogId = dialogId;
    await run.db`update requests set dialog_id = ${dialogId} where id = ${run.id}`;
  }
  return dialogId;
}

/** Обычный текст уже не примут: вместо него уйдёт одобренный шаблон. null: шаблон не понадобился. */
async function reserve(run: Run, t: NonNullable<MessageStep['template']>, dialogId: string): Promise<{ contactId: string; template: { id: string; values: string[] } } | null> {
  const contactId = await templateContact(run.db, dialogId, run.id, { many: toMany(run), robot: true }, t.channel);
  if (!contactId) return null;
  const values: string[] = [];
  // Скрытое остаётся точками: шаблон хранится в переписке целиком, и настоящее значение увидели бы все.
  for (const v of t.values) values.push((await run.values.fillOpen(v, [])).shown);
  return { contactId, template: { id: t.id, values } };
}

export const messageStep = (run: Run, token: Token, step: MessageStep): Promise<void> => trySend(run, token, step, () => write(run, token, step));
async function write(run: Run, token: Token, step: MessageStep): Promise<void> {
  // Скрытое уходит клиенту целиком, только если автор процесса это отметил. В переписке и в журнале остаются точки.
  const { shown: text, full, given } = await run.values.fillOpen(step.text, step.reveal ?? [], undefined, step.reveal?.length ? await handedRows(run.db, run.id) : undefined);
  // Файл, который правило процесса закрывает от клиента, в сообщение не попадает.
  const files = step.files.map((ref) => run.values.look(ref)).filter((x) => clientShow(x.field) === 'full').flatMap((x) => [x.value ?? []].flat() as string[]);
  // Внутри «Для каждой строки» письмо уходит клиенту этой строки, а не тому, с кем связана вся заявка.
  const dialogId = await dialogOf(run, step);
  if (!dialogId) throw nowhere('Писать некуда: клиент ещё не писал, а в его строке нет адреса, на который можно написать первыми');
  const template = step.template && (await reserve(run, step.template, dialogId));
  const { id } = await queueMessage(run.db, { dialogId, ...(template ? { text: '', ...template } : { text, files, sealed: full !== text ? full : null }), userId: null, requestId: run.id, stepId: step.id, many: toMany(run) });
  for (const g of template ? [] : given) if (g.id) await handOut(run.db, run.id, { sealedId: g.id, field: g.name, way: 'message', messageId: id }) && await run.log('handout', tr('«{field}» выдано клиенту в сообщении', { field: g.name }), { stepId: step.id });
  run.steps[step.id] = { messageId: id, ...(step.branches ? { sent: true } : {}), ...(step.wait ? { replied: false } : {}) };
  if (run.row) {
    // Строка обработана, когда сообщение дошло до канала: иначе в отчёте рассылки не видно, кому не дошло.
    token.wait = 'sent';
    return;
  }
  const [{ said }] = template ? await run.db<{ said: string }[]>`select text as said from client_messages where id = ${id}` : [{ said: text }];
  await run.log('message', tr('Клиенту отправлено: {text}', { text: said || tr('файл') }), { stepId: step.id });
  if (!step.wait) return sending(run, token, step);
  token.wait = 'reply';
  // Время базы: по нему сравнивается, что клиент написал уже после вопроса.
  const [{ at }] = await run.db<{ at: Date }[]>`select created_at as at from client_messages where id = ${id}`;
  await run.timer(token, 'reply', step.due ? addDue(new Date(), step.due, run.workdays) : 'infinity', { since: at.toISOString(), ...(dialogId === run.dialogId ? {} : { dialogId }) });
}

interface Reply {
  id: string;
  request_id: string | null;
  dialog_id: string;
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
    // Спрашивали не своего клиента: ответить на этот вопрос может только тот, кому его задали, а он отвечает только на него.
    if (t.payload.dialogId ? t.payload.dialogId !== m.dialog_id : list.some((x) => x.payload.dialogId === m.dialog_id)) continue;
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
      const own = run.token(t.step_id, t.visit)!;
      delete own.wait;
      await run.enter(own, step, step.branches?.[0]?.steps ?? []);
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
  const step = run.step(token.step) as MessageStep;
  await run.enter(token, step, step.branches?.[0]?.steps ?? []);
}

/** Сообщение процесса не дошло: заявка идёт в ветку «Не вышло». Ветки нет, а заявка ждёт ответа: без человека она не сдвинется никогда, поэтому шаг останавливается. */
export async function stepFailed(tx: Db, m: { request_id: string; step_id: string; error: string }, messageId: string): Promise<void> {
  // Сообщение отправила строка прохода: ошибка останется у этой строки, история заявки не нужна.
  const [r] = await tx<{ process_id: string; version: number }[]>`select process_id, version from requests r where id = ${m.request_id} and exists (select 1 from each_passes p where p.request_id = r.id)`;
  if (r && loopOf((await loadDef(tx, r.process_id, r.version)).steps, m.step_id)) return;
  const run = await Run.load(tx, m.request_id);
  const mail = allSteps(run.def.steps).find((s) => s.id === m.step_id)?.kind === 'mail';
  const text = mail ? tr('Письмо не дошло: {error}', { error: m.error }) : tr('Сообщение клиенту не дошло: {error}', { error: m.error });
  // Отказ почты приходит и через день, когда заявка уже закрыта: в истории он всё равно нужен.
  if (!run.open) return void (await run.log('note', text, { stepId: m.step_id }));
  const token = run.state.tokens.find((t) => t.step === m.step_id && (t.wait === 'reply' || t.wait === 'sent'));
  if (token && run.steps[m.step_id]?.messageId === messageId) {
    if ((run.step(m.step_id) as Sending).branches) {
      await settled(run, token, m.error);
      return run.go();
    }
    await run.stopTimers(token);
    await run.fail(token, text);
  } else await run.log('note', text, { stepId: m.step_id });
  await run.save();
}
