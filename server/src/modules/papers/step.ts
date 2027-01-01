// Шаг «Создать документ»: значения и номер берутся сразу, а заявка ждёт, пока файл соберётся в стороне.
import { isMasked, type Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { PaperStep } from '@crm/shared/process';
import { commonField } from '@crm/shared/sight';
import { branchesOf } from '@crm/shared/tree';
import { bad } from '../../core/errors.ts';
import { loadRow, updateRow } from '../../core/rows.ts';
import type { Db } from '../../db.ts';
import type { Run, Token } from '../engine/run.ts';
import { addDue } from '../engine/time.ts';
import { askConsent, chatContact, contactFrom, contactText } from './consent.ts';
import { createDocument, loadPaper, requestTopic, rowTopic, type DocRecord, type FileKind } from './make.ts';

const KINDS: Record<PaperStep['format'], FileKind[]> = { pdf: ['pdf'], word: ['word'], both: ['pdf', 'word'] };

/** Строка, о которой документ: выбранная связь, строка прохода или строка запуска. */
function rowOf(run: Run, step: PaperStep): string | null {
  if (!step.row) return run.rowId;
  const v = run.values.look(step.row).value;
  const id = Array.isArray(v) ? v[0] : v;
  return typeof id === 'string' ? id : null;
}

export async function paperStep(run: Run, token: Token, step: PaperStep): Promise<void> {
  const { db } = run;
  if (!step.paperId) throw bad('Не выбран шаблон документа');
  const paper = await loadPaper(db, step.paperId);
  const { source } = paper.def;
  let rowId: string | null = null;
  if (source.kind === 'base') {
    rowId = rowOf(run, step);
    if (!rowId) throw bad('Документ делать не о чем: связь со строкой пустая');
    if ((await loadRow(db, rowId)).baseId !== source.baseId) throw bad('Шаблон документа сделан для строк другой базы');
  } else if (source.processId !== run.processId) throw bad('Шаблон документа сделан для другого процесса');
  const topic = rowId ? await rowTopic(db, rowId) : await requestTopic(run, paper.def);
  const item = run.row?.id ?? null;
  // Заявка вернулась сюда или шаг повторяют после сбоя: документ тот же, поэтому и номер прежний.
  const [last] = await db<DocRecord[]>`select * from documents where request_id = ${run.id} and step_id = ${step.id} and item is not distinct from ${item} and paper_id = ${paper.id} order by created_at desc, edition desc limit 1`;
  const again = last?.status === 'failed' && last.visit === token.visit ? last : undefined;
  const before = !again && last && !step.renew ? last : undefined;
  await createDocument(db, { paper, topic, requestId: run.id, rowId, step: { id: step.id, visit: token.visit, item }, formats: KINDS[step.format], userId: run.actorId ?? run.starterId, again, before });
  token.wait = 'paper';
}

/** Файлы одного и того же документа заменяются новыми, остальные в поле остаются. */
async function withFiles(db: Db, d: DocRecord, old: Json | undefined, files: string[]): Promise<string[]> {
  const list = Array.isArray(old) ? (old as string[]) : [];
  if (!list.length) return files;
  const same = await db<{ pdf_id: string | null; word_id: string | null }[]>`select pdf_id, word_id from documents where first_id = ${d.first_id} and id <> ${d.id}`;
  const gone = new Set(same.flatMap((x) => [x.pdf_id, x.word_id]));
  return [...list.filter((id) => !gone.has(id) && !files.includes(id)), ...files];
}

/** Файлы готовы: кладём их на место и просим согласие, если шаг этого хочет. */
export async function paperReady(run: Run, token: Token, step: PaperStep, d: DocRecord): Promise<void> {
  const { db } = run;
  const files = [d.pdf_id, d.word_id].filter((x): x is string => !!x);
  if (step.field) run.setData({ [step.field.id]: await withFiles(db, d, run.data[step.field.id], files) });
  if (step.rowField && d.row_id) {
    const row = await loadRow(db, d.row_id, true);
    await updateRow(db, d.row_id, { [step.rowField]: await withFiles(db, d, row.data[step.rowField], files) }, { userId: run.actorId, requestId: run.id, depth: run.depth });
  }
  run.steps[step.id] = { documentId: d.id, number: d.number, ...(step.consent ? { agreed: false } : {}) };
  await run.log('paper', d.edition > 1 ? tr('Документ «{title}» готов, версия {n}', { title: d.title, n: d.edition }) : tr('Документ «{title}» готов', { title: d.title }), { stepId: step.id });
  delete token.wait;
  if (!step.consent) return run.leave(token);

  const { to, due } = step.consent;
  const field = to && 'ref' in to ? commonField(run.values.look(to.ref).field) : undefined;
  const contact = to ? await contactFrom(db, await run.values.operand(to, { id: 'to', name: tr('Куда прислать код'), type: 'text' }), isMasked(field) || !!field?.shut) : await chatContact(db, run.dialogId);
  if (!contact) throw bad('Код прислать некуда: клиент ещё не писал в чат. Укажите в шаге его почту или телефон');
  const until = due ? addDue(new Date(), due, run.workdays) : undefined;
  const { consent, sent } = await askConsent(db, d, contact, { userId: run.actorId ?? run.starterId, until, waits: true });
  token.wait = 'consent';
  await run.timer(token, 'consent', consent.expires_at);
  const shown = await contactText(db, contact);
  await run.log('paper', sent ? tr('Клиента попросили согласиться с документом: {contact}', { contact: shown }) : tr('Ссылка на согласие готова. Отправьте её клиенту сами, код придёт на {contact}', { contact: shown }), { stepId: step.id });
  if (!sent) await run.tell([run.starterId], tr('{request}: отправьте клиенту ссылку на согласие с документом «{title}»', { request: run.name, title: d.title }), undefined, 'message');
}

/** Клиент ответил, просьбу закрыли или вышел срок. agreed null: ответа не было. */
export async function consentDone(run: Run, token: Token, step: PaperStep, agreed: boolean | null, note = ''): Promise<void> {
  await run.stopTimers(token);
  run.steps[step.id] = { ...run.steps[step.id], agreed: agreed === true, answered: agreed !== null };
  await run.log('paper', agreed ? tr('Клиент согласился с документом') : agreed === false ? tr('Клиент не согласился с документом') : tr('Согласия с документом нет: клиент не ответил'), { stepId: step.id, comment: note || null });
  delete token.wait;
  await run.enter(token, step, branchesOf(step)[agreed ? 0 : 1]?.steps ?? []);
}
/** Вышел срок ответа. */
export async function consentLate(run: Run, token: Token): Promise<void> {
  const step = run.step(token.step);
  if (step.kind !== 'paper') return;
  await run.db`update document_consents set state = 'closed', answered_at = now() where state = 'open' and document_id in (select id from documents where request_id = ${run.id} and step_id = ${step.id} and visit = ${token.visit})`;
  await consentDone(run, token, step, null);
}
