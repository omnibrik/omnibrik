// Шаги «Код» и «Калькулятор». Код выполняется вне транзакций: заявка не держит соединение с базой, пока он работает.
import { calculate, hasCode, type CalcResult, type CalculatorDef } from '@crm/shared/calculator';
import { exprRefs } from '@crm/shared/expr';
import { isCovered, isEmpty, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { CalculatorStep, CodeStep, Operand } from '@crm/shared/process';
import { commonShow, seeOf } from '@crm/shared/sight';
import { locate } from '@crm/shared/tree';
import { AppError, bad } from '../../../core/errors.ts';
import { exprEnv } from '../../../core/rates.ts';
import type { Db, Sql } from '../../../db.ts';
import { calculateAll, calculatorDef } from '../../calculators/store.ts';
import { loadDef } from '../defs.ts';
import { atomic, Run, type Token } from '../run.ts';
import type { Typed, Values } from '../values.ts';
import { closeSandbox, crowded, fresh, runCode } from './sandbox.ts';

/** Заявок, которые выполняют код одновременно. Остальные ждут в базе, а не в памяти. */
const LANES = 4;
/** Чей код сейчас выполняется: один процесс не занимает всё, даже если его код зависает раз за разом. */
const working: string[] = [];
const OWNER = 'process:';

interface Task {
  /** Что получит код или поля калькулятора. */
  input: Record<string, Json>;
  now: number;
  seed: number;
  /** Среди значений есть личные данные: вывод кода увидит только тот, кому они открыты. */
  personal?: boolean;
}

/** Значение для кода: деньги в основных единицах, варианты и люди подписью, даты строкой. */
async function human(values: Values, o: Operand): Promise<Json> {
  if ('value' in o) return o.value;
  if ('expr' in o) return values.calc(o.expr);
  const t = values.look(o.ref);
  if (t.field?.type === 'multi') return (Array.isArray(t.value) ? t.value : []).map((id) => t.field!.options?.find((x) => x.id === id)?.label ?? id);
  return values.plain(t);
}
/** Личное или видимое не всем: вывод кода с такими значениями читает только тот, кому открыты личные данные. */
const isPersonal = (values: Values, o: Operand): boolean => ('ref' in o ? [o.ref] : 'expr' in o ? exprRefs(o.expr) : []).some((r) => { const { field } = values.look(r); const see = seeOf(field); return !!field?.personal || (!!see && commonShow(see) !== 'full'); });

async function queue(run: Run, token: Token, task: Omit<Task, 'now' | 'seed'>): Promise<void> {
  token.wait = 'code';
  await run.timer(token, 'code', new Date(), { ...task, ...fresh() });
}

export async function queueCode(run: Run, token: Token, step: CodeStep): Promise<void> {
  const input: [string, Json][] = [];
  for (const x of step.inputs) input.push([x.name, await human(run.values, x.value)]);
  await queue(run, token, { input: Object.fromEntries(input), personal: step.inputs.some((x) => isPersonal(run.values, x.value)) });
}

/** Записывает результат в поля заявки. Это такой же чужой ввод, как форма: проверяются тип и вид значения. */
async function save(run: Run, step: CodeStep | CalculatorStep, list: { field: FieldDef & { required?: boolean }; from: Typed }[]): Promise<void> {
  const next: RowData = {};
  for (const { field, from } of [...list].sort((a, b) => Number(b.field.type === 'currency') - Number(a.field.type === 'currency'))) {
    let { value } = from;
    const simple = (v: unknown) => typeof v !== 'object' || v === null;
    if (field.type === 'multi' ? Array.isArray(value) && !value.every(simple) : !simple(value)) throw bad(tr('В поле «{name}» получился список или объект, а нужно одно значение', { name: field.name }));
    // Дата из кода приходит вместе со временем: new Date() в JSON это 2026-01-31T00:00:00.000Z.
    if (field.type === 'date' && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) value = value.slice(0, 10);
    const ready = await run.values.convert({ ...from, value }, field, { ...run.data, ...next });
    if (ready === undefined && field.required) throw bad(tr('Нет значения для обязательного поля «{name}»', { name: field.name }));
    next[field.id] = ready ?? null;
  }
  run.setData(next);
  run.steps[step.id] = { ...run.steps[step.id], status: 'done' };
}

// ——— Калькулятор ———

export async function stepCalculator(db: Db, step: CalculatorStep): Promise<CalculatorDef> {
  const def = step.calculatorId && step.version ? await calculatorDef(db, step.calculatorId, step.version) : null;
  if (!def) throw bad('Калькулятора, который нужен этому шагу, больше нет');
  return def;
}
/** Поля калькулятора из формы и из заявки. data: значения заявки вместе с тем, что заполнил сотрудник. */
export async function calculatorInput(values: Values, step: CalculatorStep, def: CalculatorDef, data: RowData, only: 'all' | 'fixed' = 'all', seen: (f: FieldDef) => boolean = () => true): Promise<RowData> {
  const out: RowData = {};
  const list = def.fields.flatMap((field) => {
    const from = step.inputs.find((x) => x.key === field.id);
    return from && (only === 'all' || 'value' in from) ? [{ field, from }] : [];
  });
  for (const { field, from } of list.sort((a, b) => Number(b.field.type === 'currency') - Number(a.field.type === 'currency'))) {
    const t: Typed = 'field' in from ? { value: data[from.field.id], field: from.field, data } : values.read(from.value);
    // Закрытое от сотрудника на экран не уходит. Итог всё равно верный: его считает сервер по настоящим значениям.
    if (seeOf(t.field) && !seen(t.field!)) continue;
    // Поля калькулятора видит сотрудник, поэтому скрытая часть остаётся скрытой.
    const v = t.field && isCovered(t.field) ? await values.text(t) : await values.convert(t, field, out);
    if (!isEmpty(v)) out[field.id] = v as Json;
  }
  return out;
}
async function saveCalculated(run: Run, step: CalculatorStep, def: CalculatorDef, r: CalcResult): Promise<void> {
  const [wrong] = def.lines.filter((l) => l.id in r.errors);
  if (wrong) throw bad(tr('Расчёт «{name}»: {error}', { name: wrong.name, error: r.errors[wrong.id] }));
  await save(run, step, step.outputs.flatMap((x) => {
    const line = def.lines.find((l) => l.id === x.key);
    return line ? [{ field: x.field, from: { value: r.values[x.key], field: { id: line.id, name: line.name, type: line.type, currency: line.currency, currencyField: line.currencyField }, data: r.values } }] : [];
  }));
  const shown = await Promise.all(step.outputs.map(async (x) => tr('«{name}» = {value}', { name: x.field.name, value: await run.values.result(x.field.id) })));
  await run.log('calc', shown.join(', '), { stepId: step.id });
}
/** Сотрудник заполнил калькулятор. Присланный браузером результат не читается: всё считается заново. */
export async function finishCalculator(run: Run, token: Token, step: CalculatorStep): Promise<void> {
  const def = await stepCalculator(run.db, step);
  const input = await calculatorInput(run.values, step, def, run.data);
  if (hasCode(def)) return queue(run, token, { input, personal: step.inputs.some((x) => ('field' in x ? x.field.personal : isPersonal(run.values, x.value))) });
  const done = calculate(def, input, exprEnv).next();
  if (done.done) await saveCalculated(run, step, def, done.value);
  await run.leave(token);
}

// ——— Выполнение ———

interface Answer {
  error: string | null;
  log: string[];
  ms: number;
  save: (run: Run) => Promise<void>;
}
async function compute(sql: Sql, step: CodeStep | CalculatorStep, task: Task, owner: string): Promise<Answer> {
  if (step.kind === 'calculator') {
    const def = await stepCalculator(sql, step);
    const r = await calculateAll(def, task.input, task, owner);
    return { error: null, log: r.log, ms: r.ms, save: (run) => saveCalculated(run, step, def, r) };
  }
  const r = await runCode(step.code, task.input, task, owner);
  return {
    error: r.error, log: r.log, ms: r.ms,
    async save(run) {
      const { value } = r;
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw bad(tr('Код должен вернуть объект, например: return { итог: 5 }'));
      await save(run, step, step.outputs.map((x) => ({ field: x.field, from: { value: Object.hasOwn(value, x.key) ? value[x.key] : undefined } })));
    },
  };
}

interface Claimed {
  id: number;
  request_id: string;
  item_id: number | null;
  step_id: string;
  visit: number;
  payload: Task;
  process_id: string;
  version: number;
}
async function perform(sql: Sql, t: Claimed): Promise<void> {
  const def = await loadDef(sql, t.process_id, t.version);
  const step = locate(def.steps, t.step_id)?.step;
  let answer: Answer;
  try {
    if (step?.kind !== 'code' && step?.kind !== 'calculator') throw bad('Шага, на котором стояла заявка, нет в процессе');
    answer = await compute(sql, step, t.payload, OWNER + t.process_id);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    if (e.code === 'busy') return void (await sql`update timers set fire_at = now() + interval '2 seconds' where id = ${t.id} and done_at is null`);
    answer = { error: e.message, log: [], ms: 0, save: async () => {} };
  }
  await atomic(sql, async (tx) => {
    const run = await Run.resume(tx, t);
    // Значения заявки в задании больше не нужны. Повторённое другим сервером задание второй раз не засчитывается.
    const [mine] = await tx`update timers set done_at = now(), payload = '{}' where id = ${t.id} and done_at is null returning id`;
    const token = run?.token(t.step_id, t.visit);
    if (!mine || !run?.open || token?.wait !== 'code') return;
    const { now, seed, personal } = t.payload;
    // Чистый расчёт с теми же временем и случайностью даёт тот же ответ: по этой записи его можно повторить.
    await run.log('code', tr('«{name}»: код выполнен за {ms} мс', { name: step?.kind === 'calculator' ? tr('Калькулятор') : step?.title?.trim() || tr('Код'), ms: answer.ms }), { stepId: t.step_id, data: { now, seed, ms: answer.ms, ...(answer.log.length ? { output: answer.log } : {}), ...(personal ? { personal } : {}) } });
    if (answer.error !== null) await run.fail(token, answer.error);
    else {
      await run.guard(token, async () => {
        await run.values.prepare(run.step(t.step_id));
        await answer.save(run);
        await run.leave(token);
      });
    }
    await run.go();
  });
}

const claim = async (sql: Sql): Promise<Claimed | undefined> =>
  (await sql<Claimed[]>`with x as (select w.id from timers w join requests q on q.id = w.request_id where w.kind = 'code' and w.done_at is null and w.fire_at <= now()
      and q.process_id <> all(${crowded(working).filter((x) => x.startsWith(OWNER)).map((x) => x.slice(OWNER.length))}::uuid[]) order by w.fire_at, w.id limit 1 for update of w skip locked)
    update timers t set fire_at = now() + interval '1 minute' from x, requests r where t.id = x.id and r.id = t.request_id
    returning t.id, t.request_id, t.item_id, t.step_id, t.visit, t.payload, r.process_id, r.version`)[0];

const lanes = new Set<Promise<void>>();
let closing = false;
async function lane(sql: Sql): Promise<void> {
  for (let t = await claim(sql); t && !closing; t = await claim(sql)) {
    const owner = OWNER + t.process_id;
    working.push(owner);
    try {
      await perform(sql, t);
    } catch (e) {
      // Задание осталось в базе и через минуту повторится.
      console.error(tr('Код заявки:'), e);
    } finally {
      working.splice(working.indexOf(owner), 1);
    }
  }
}
/** Берёт ожидающий код и сразу отпускает очередь событий. */
export async function codeTick(sql: Sql): Promise<void> {
  if (lanes.size >= LANES) return;
  const [due] = await sql`select 1 from timers where kind = 'code' and done_at is null and fire_at <= now() limit 1`;
  if (!due) return;
  closing = false;
  while (lanes.size < LANES) {
    const work: Promise<void> = lane(sql).catch((e) => console.error(tr('Код заявки:'), e)).finally(() => lanes.delete(work));
    lanes.add(work);
  }
}
/** Ждёт весь начатый код: нужна тестам. */
export const codeIdle = async (): Promise<void> => void (await Promise.all(lanes));
export async function closeCode(): Promise<void> {
  closing = true;
  await codeIdle();
  await closeSandbox();
}
