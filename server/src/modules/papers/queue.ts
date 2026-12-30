// Сборка файлов идёт вне транзакций и вне общей очереди: длинный документ никого не задерживает.
import { tr } from '@crm/shared/i18n';
import type { PaperStep } from '@crm/shared/process';
import { AppError } from '../../core/errors.ts';
import type { Db, Sql } from '../../db.ts';
import { loadWorkdays } from '../engine/time.ts';
import { atomic, Run } from '../engine/run.ts';
import { touched, type ConsentRecord } from './consent.ts';
import { buildFiles, fileName, produce, store, type DocRecord, type Produced } from './make.ts';
import { consentSheet } from './sheet-consent.ts';
import { PaperError } from './sheet.ts';
import { paperReady } from './step.ts';

const TRIES = 4;

/** Заявка, которая ждёт этот файл. Её замок берётся раньше замка документа, как и во всех остальных местах. */
async function waiting(tx: Db, d: DocRecord): Promise<Run | null> {
  return d.request_id && d.step_id ? Run.resume(tx, { request_id: d.request_id, item_id: d.item }) : null;
}
async function move(run: Run | null, d: DocRecord, work: (run: Run, step: PaperStep) => Promise<void>): Promise<void> {
  const token = run?.token(d.step_id!, d.visit!);
  if (!run?.open || token?.wait !== 'paper') return;
  const step = run.step(d.step_id!);
  if (step.kind !== 'paper') return;
  await run.values.prepare(step);
  await work(run, step);
  await run.go();
}

async function finish(sql: Sql, d: DocRecord, made: Produced): Promise<void> {
  await atomic(sql, async (tx) => {
    const run = await waiting(tx, d);
    const [ready] = await tx<DocRecord[]>`update documents set status = 'ready', content = null, error = ${made.note}, ready_at = now(), pdf_id = ${made.pdf?.id ?? null}, pdf_hash = ${made.pdf?.hash ?? null}, word_id = ${made.word?.id ?? null}, word_hash = ${made.word?.hash ?? null}
      where id = ${d.id} and status = 'making' returning *`;
    if (!ready) return;
    await tx`update files set used_at = now() where id = any(${[made.pdf?.id, made.word?.id].filter((x): x is string => !!x)}::uuid[])`;
    await touched(tx, ready);
    await move(run, ready, (r, step) => r.guard(r.token(d.step_id!, d.visit!)!, () => paperReady(r, r.token(d.step_id!, d.visit!)!, step, ready)));
  });
}
async function stop(sql: Sql, d: DocRecord, reason: string): Promise<void> {
  await atomic(sql, async (tx) => {
    const run = await waiting(tx, d);
    const [failed] = await tx<DocRecord[]>`update documents set status = 'failed', content = null, error = ${reason} where id = ${d.id} and status = 'making' returning *`;
    if (!failed) return;
    await touched(tx, failed);
    await move(run, failed, (r) => r.fail(r.token(d.step_id!, d.visit!)!, reason));
  });
}

/** Собирает один документ, если его ещё никто не взял. */
export async function makeNow(sql: Sql, id: string): Promise<void> {
  // Взятое, но не законченное дело через пять минут возьмут снова: сервер мог остановиться посередине.
  const [d] = await sql<DocRecord[]>`update documents set run_at = now() + interval '5 minutes', tries = tries + 1 where id = ${id} and status = 'making' and run_at <= now() returning *`;
  if (!d) return;
  let made: Produced;
  try {
    made = await produce(sql, d);
  } catch (e) {
    if (e instanceof PaperError || e instanceof AppError) return stop(sql, d, e.message);
    console.error(tr('Документ {id}:', { id: d.id }), e);
    if (d.tries >= TRIES) return stop(sql, d, tr('Документ не собрался. Повторите, а если не поможет, передайте его номер администратору'));
    await sql`update documents set run_at = now() + make_interval(secs => ${5 * d.tries ** 2}) where id = ${d.id} and status = 'making'`;
    return;
  }
  await finish(sql, d, made);
}

/** Печатает лист с отметкой о согласии. */
export async function makeSheet(sql: Sql, id: string): Promise<void> {
  const [c] = await sql<ConsentRecord[]>`select * from document_consents where id = ${id} and state = 'agreed' and sheet_id is null`;
  if (!c) return;
  const [d] = await sql<DocRecord[]>`select * from documents where id = ${c.document_id}`;
  const { timezone } = await loadWorkdays(sql);
  const sheet = await consentSheet(sql, c, d, timezone);
  const { pdf } = await buildFiles(sql, { sheet }, ['pdf']);
  const file = await store(sql, pdf!, fileName(sheet.title, 'pdf'), 'pdf', null);
  const [mine] = await sql`with x as (update document_consents set sheet_id = ${file.id} where id = ${id} and sheet_id is null returning id) update files set used_at = now() where id = ${file.id} and exists (select 1 from x) returning id`;
  if (mine) await touched(sql, d);
}

const busy = new Map<string, Promise<void>>();
function start(id: string, work: () => Promise<void>): Promise<void> {
  const mine = work().catch((e) => console.error(tr('Документы:'), e)).finally(() => busy.delete(id));
  busy.set(id, mine);
  return mine;
}
export async function papersTick(sql: Sql): Promise<void> {
  if (busy.size >= 4) return;
  const taken = [...busy.keys()];
  for (const { id } of await sql<{ id: string }[]>`select id from documents where status = 'making' and run_at <= now() and id <> all(${taken}::uuid[]) order by run_at limit 4`) void start(id, () => makeNow(sql, id));
  for (const { id } of await sql<{ id: string }[]>`select id from document_consents where state = 'agreed' and sheet_id is null and answered_at > now() - interval '1 day' and id <> all(${taken}::uuid[]) order by answered_at limit 4`) void start(id, () => makeSheet(sql, id));
}
/** Собирает прямо сейчас, не дожидаясь очереди: человек нажал кнопку и ждёт. */
export const makeWith = (sql: Sql, id: string): Promise<void> => busy.get(id) ?? start(id, () => makeNow(sql, id));
export const sheetWith = (sql: Sql, id: string): Promise<void> => busy.get(id) ?? start(id, () => makeSheet(sql, id));
/** Ждёт всё начатое: нужно тестам и остановке сервера. */
export const papersIdle = async (): Promise<void> => void (await Promise.all(busy.values()));
