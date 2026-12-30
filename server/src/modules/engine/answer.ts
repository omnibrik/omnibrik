// Шаг «Ждать ответа сервиса»: адрес для ответа, приём и проверка ответа, срок.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { holds, isDyn, needsValue, parseNumber, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { AnswerStep } from '@crm/shared/process';
import { locate } from '@crm/shared/tree';
import { config } from '../../config.ts';
import { AppError, bad, missing } from '../../core/errors.ts';
import { newToken, openSecret } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { loadDef } from './defs.ts';
import { pickPath } from './http.ts';
import { atomic, Run, type State, type Token } from './run.ts';
import { addDue } from './time.ts';
import type { Typed } from './values.ts';

/** Ответов, которые пришли раньше времени, на один адрес хранится не больше: сервис присылает один-два, остальное это мусор. */
const MAX_EARLY = 20;

/** Который заход на шаг ответит по адресу: если заявка уже ждёт, то нынешний, иначе следующий. */
function visitOf(state: State, stepId: string): number {
  const here = state.tokens.find((t) => t.step === stepId && t.visit);
  return here?.visit ?? (state.visits[stepId] ?? 0) + 1;
}
/** Адреса шагов. create: создать недостающие; без этого возвращаются только уже созданные. */
export async function answerUrls(db: Db, requestId: string, state: State, stepIds: string[], create: boolean): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const stepId of stepIds) {
    const visit = visitOf(state, stepId);
    if (create) await db`insert into answer_links (token, request_id, step_id, visit) values (${newToken()}, ${requestId}, ${stepId}, ${visit}) on conflict (request_id, step_id, visit) do nothing`;
    const [l] = await db<{ token: string }[]>`select token from answer_links where request_id = ${requestId} and step_id = ${stepId} and visit = ${visit}`;
    if (l) out.set(stepId, `${config.publicUrl}/api/answer/${l.token}`);
  }
  return out;
}

const plain = (v: Json | undefined): Json | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? JSON.stringify(v) : v);
/** Сервисы присылают одно и то же то числом, то текстом: «100», 100 и 100.0 здесь равны. */
function fits(run: Run, step: AnswerStep, body: Json): boolean {
  return step.accept.every((x) => {
    const got = plain(pickPath(body, x.path));
    if (!needsValue(x.op)) return holds(x.op, got, undefined);
    const wish = isDyn(x.value) ? run.values.human(x.value.ref) : x.value;
    const want = x.op === 'in' && typeof wish === 'string' ? wish.split(/[;,]/).map((v) => v.trim()) : wish;
    const [a, b] = [got, want].map((v) => (typeof v === 'string' ? (parseNumber(v) ?? v) : v));
    if (typeof a === 'number' && typeof b === 'number') return holds(x.op, a, b);
    const text = (v: Json | undefined) => (typeof v === 'number' || typeof v === 'boolean' ? String(v) : v);
    return holds(x.op, Array.isArray(got) ? got : text(got), Array.isArray(want) ? want.map((v) => String(v)) : text(want));
  });
}

/** Подходящий ответ пришёл: значения записываются в заявку, и она идёт по ветке «Ответ пришёл». */
async function accept(run: Run, token: Token, step: AnswerStep, body: Json): Promise<void> {
  const next: RowData = {};
  for (const { path, field } of [...step.save].sort((a, b) => Number(b.field.type === 'currency') - Number(a.field.type === 'currency'))) {
    const raw = pickPath(body, path);
    const value: Typed = { value: typeof raw === 'object' && raw !== null && field.type !== 'multi' ? JSON.stringify(raw) : raw };
    const ready = await run.values.convert(value, field, { ...run.data, ...next });
    if (ready === undefined && field.required) throw bad(tr('В ответе сервиса нет значения «{name}» ({path})', { name: field.name, path }));
    next[field.id] = ready ?? null;
  }
  run.setData(next);
  await settle(run, token, step, true);
}
async function settle(run: Run, token: Token, step: AnswerStep, came: boolean): Promise<void> {
  run.steps[step.id] = { answered: came };
  await run.stopTimers(token);
  const [link] = await run.db<{ token: string }[]>`update answer_links set used_at = now(), taken = ${came} where request_id = ${run.id} and step_id = ${step.id} and visit = ${token.visit} returning token`;
  if (link) await run.db`delete from answers where token = ${link.token}`;
  await run.log('answer', came ? tr('Сервис прислал ответ') : tr('Сервис не ответил вовремя'), { stepId: step.id });
  delete token.wait;
  await run.enter(token, step, step.branches[came ? 0 : 1]?.steps ?? []);
}

/** Заявка дошла до ожидания. Ответ мог прийти раньше неё. */
export async function openAnswer(run: Run, token: Token, step: AnswerStep): Promise<void> {
  const early = await run.db<{ body: Json }[]>`select a.body from answers a join answer_links l on l.token = a.token where l.request_id = ${run.id} and l.step_id = ${step.id} and l.visit = ${token.visit} order by a.id`;
  const good = early.find((a) => fits(run, step, a.body));
  if (good) return accept(run, token, step, good.body);
  await answerUrls(run.db, run.id, run.state, [step.id], true);
  token.wait = 'answer';
  if (step.due) await run.timer(token, 'answer', addDue(new Date(), step.due, run.workdays));
  await run.log('answer', early.length ? tr('Ответ сервиса уже приходил, но не подошёл. Заявка ждёт следующего') : tr('Ожидание ответа сервиса'), { stepId: step.id });
}
/** Срок вышел. */
export const noAnswer = (run: Run, token: Token): Promise<void> => run.guard(token, () => settle(run, run.token(token.step, token.visit)!, run.step(token.step) as AnswerStep, false));

// ——— Приём ———

function signed(raw: Buffer, header: unknown, secret: string, algo: string): boolean {
  if (typeof header !== 'string') return false;
  const given = header.trim().replace(/^sha\d+=/i, '');
  const real = createHmac(algo, secret).update(raw).digest();
  const sent = Buffer.from(given, /^[0-9a-f]+$/i.test(given) && given.length === real.length * 2 ? 'hex' : 'base64');
  return sent.length === real.length && timingSafeEqual(sent, real);
}
/** JSON или обычная форма: у части сервисов ответ приходит как a=1&b=2. */
function parse(raw: Buffer, type: string): Json {
  // Нулевой символ база не хранит.
  const text = raw.toString('utf8').replace(/\0|\\u0000/g, '').trim();
  if (!text) return {};
  if (!type.includes('form-urlencoded')) {
    try {
      return JSON.parse(text) as Json;
    } catch {
      if (type.includes('json')) throw bad('Тело ответа не похоже на JSON');
    }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

/** Ответ сервиса. Повтор и ответ на прошлый заход ничего не меняют, но сервис получает «принято», чтобы не слать их снова. */
export async function takeAnswer(sql: Sql, link: string, raw: Buffer, headers: Record<string, unknown>): Promise<void> {
  const [l] = await sql`select l.request_id, l.step_id, l.visit, l.taken, r.process_id, r.version from answer_links l join requests r on r.id = l.request_id where l.token = ${link}`;
  if (!l) throw missing('Этот адрес не работает');
  const step = locate((await loadDef(sql, l.process_id, l.version)).steps, l.step_id)?.step;
  if (step?.kind !== 'answer') throw missing('Этот адрес не работает');
  if (step.sign) {
    const [s] = await sql<{ value: Buffer }[]>`select value from secrets where name = ${step.sign.secret}`;
    if (!s || !signed(raw, headers[step.sign.header.trim().toLowerCase()], openSecret(s.value), step.sign.algo)) {
      await atomic(sql, async (tx) => {
        const run = await Run.load(tx, l.request_id);
        const [first] = await tx`update answer_links set refused_at = now() where token = ${link} and refused_at is null returning token`;
        if (first && run.open) await run.log('note', s ? tr('На адрес для ответа пришёл запрос с неверной подписью, он не принят') : tr('Проверить подпись ответа нельзя: секрета «{name}» нет в настройках', { name: step.sign!.secret }), { stepId: step.id });
      });
      throw new AppError(401, 'signature', 'Подпись не подходит');
    }
  }
  if (l.taken) return;
  const body = parse(raw, String(headers['content-type'] ?? '').toLowerCase());
  const keep = async (tx: Db): Promise<void> => {
    const [{ n }] = await tx<{ n: number }[]>`select count(*) as n from answers where token = ${link}`;
    if (n < MAX_EARLY) await tx`insert into answers (token, hash, body) values (${link}, ${createHash('sha256').update(raw).digest()}, ${tx.json(body as never)}) on conflict (token, hash) do nothing`;
  };

  await atomic(sql, async (tx) => {
    const run = await Run.load(tx, l.request_id);
    const [now] = await tx`select used_at, taken from answer_links where token = ${link}`;
    if (now.taken) return;
    const token = run.token(step.id, l.visit);
    if (now.used_at || !run.open || (!token && (run.state.visits[step.id] ?? 0) >= l.visit)) {
      // Заявка ушла дальше без этого ответа. Если это была оплата, о ней должен узнать человек.
      const [first] = await tx`update answer_links set late_at = now() where token = ${link} and late_at is null returning token`;
      if (first) await run.log('note', tr('Сервис прислал ответ, когда заявка его уже не ждала. Проверьте, не нужно ли что-то сделать вручную'), { stepId: step.id });
      return;
    }
    if (token?.wait === 'answer') {
      await run.values.prepare(step);
      if (!fits(run, step, body)) {
        const seen = step.accept.map((x) => `${x.path} = ${JSON.stringify(pickPath(body, x.path) ?? null).slice(0, 100)}`).join(', ');
        await run.log('note', tr('Пришёл ответ сервиса, но он не подходит: {seen}. Заявка ждёт дальше', { seen }), { stepId: step.id });
        return run.save();
      }
      run.state.autos = 0;
      await run.guard(token, () => accept(run, run.token(step.id, l.visit)!, step, body));
      // Ответ не записался, например нет курса валюты: повтор шага возьмёт его снова.
      if (run.token(step.id, l.visit)?.wait === 'error') await keep(tx);
      return run.go();
    }
    // Шаг остановлен ошибкой или заявка до него ещё не дошла: ответ подождёт.
    await keep(tx);
  });
}
