// Что делает каждый вид шага.
import { createHash } from 'node:crypto';
import { amountOf, withMarkup } from '@crm/shared/cast';
import { isEmpty, ownerFieldOf, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { moves, NEEDS_PERSON } from '@crm/shared/ai';
import { locale, phrase, type Phrase, recall, tr } from '@crm/shared/i18n';
import { convertMinor, currencyOf, formatMoney, mainCurrency, rescale } from '@crm/shared/money';

import { allSteps, locate, loopOf, startBaseId } from '@crm/shared/tree';
import { doerStep } from '@crm/shared/values';
import { textRefs, type Branch, type ConditionStep, type ConvertStep, type MoneyStep, type Operand, type ProcessDef, type RecordStep, type Step, type SubprocessStep, type WaitStep } from '@crm/shared/process';
import { seeOf } from '@crm/shared/sight';
import { loadUser } from '../../core/access.ts';
import { getAction } from '../../core/actions.ts';
import { choiceOf } from '../../core/choices.ts';
import { AppError, bad } from '../../core/errors.ts';
import { whereSql } from '../../core/filter-sql.ts';
import { addAccrual, openDay, postOperation } from '../../core/ledger.ts';
import { rateBook, rateNow } from '../../core/rates.ts';
import { createRow, holdBase, loadBase, loadRow, rowTitle, tellOwners, updateRow, type Given, type RowRecord, type Source } from '../../core/rows.ts';
import { afresh, type Db } from '../../db.ts';
import { openAnswer } from './answer.ts';
import { knownRows, waitChange } from './change.ts';
import { queueCode } from './code/step.ts';
import { queueAi } from '../connections/ai-step.ts';
import { queueTool } from '../connections/tool-step.ts';
import { mailStep } from '../mail/step.ts';
import { paperStep } from '../papers/step.ts';
import { messageStep } from '../talk/step.ts';
import { published } from './defs.ts';
import { keepGiven, openPass } from './each.ts';
import { queueHttp } from './http.ts';
import { issue } from './issue.ts';
import { heirOf, holdTurn, tookTurn, type Heir } from './owner.ts';
import { mayWatch } from './people.ts';
import { savepoint, type Run, type Token } from './run.ts';
import { sightOf } from './sight.ts';
import { startRequest } from './start.ts';
import { openStep } from './tasks.ts';
import { addDue, instant, momentText } from './time.ts';
import { total } from './total.ts';


const MAX_UPDATE = 1000;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Число как его пишут на языке читающего. Двенадцати знаков хватает любому курсу, дальше идёт только шум деления. */
const exact = (n: number): string => n.toLocaleString(locale(), { maximumSignificantDigits: 12, useGrouping: false });

/** Название шага для фразы, которую прочтут на разных языках. То, что написал человек, остаётся как есть. */
export const stepPhrase = (s: Step): string | Phrase => recall(stepName(s));
/** Название шага для людей. В нём бывают значения заявки, {{data.sum}}: здесь они неизвестны, и вместо скобок стоит многоточие. */
export const stepName = (s: Step): string => {
  const text = stepTemplate(s);
  return text.includes('{{') ? text.replace(/\{\{[^{}]*\}\}/g, '…') : text;
};
/** Почему по ссылке на исполнителя шага никого нет. */
export function undone(def: ProcessDef, ref: string): string {
  const step = locate(def.steps, doerStep(ref) ?? '')?.step;
  return tr('шаг «{step}» никто из сотрудников не выполнял', { step: step ? stepName(step) : '…' });
}
/** То же вместе со скобками: их заполняет values.fill. */
export function stepTemplate(s: Step): string {
  if (s.title?.trim()) return s.title.trim();
  switch (s.kind) {
    case 'task':
    case 'approval': return capital(s.action.trim()) || (s.kind === 'task' ? tr('Задача') : tr('Подтверждение'));
    case 'issue': return tr('Выдача строк');
    case 'record': return { create: tr('Новая строка'), update: tr('Изменение строки'), find: tr('Поиск строки') }[s.op];
    case 'money': return { income: tr('Доход'), expense: tr('Расход'), accrual: tr('Начисление') }[s.op];
    case 'calc': return tr('Расчёт «{name}»', { name: s.field.name });
    case 'convert': return tr('Пересчёт валюты');
    case 'http': return tr('Запрос в сервис');
    case 'tool': return s.tool.trim() || tr('Инструмент сервиса');
    case 'ai': return tr('ИИ');
    case 'condition': return s.question.trim() || tr('Условие');
    case 'parallel': return tr('Параллельная работа');
    case 'wait': return tr('Ожидание');
    case 'notify': return tr('Уведомление');
    case 'message': return tr('Сообщение клиенту');
    case 'mail': return tr('Письмо');
    case 'paper': return tr('Документ');
    case 'subprocess': return tr('Другой процесс');
    case 'action': return getAction(s.action)?.name ?? tr('Системное действие');
    case 'code': return tr('Код');
    case 'calculator': return capital(s.action.trim()) || tr('Калькулятор');
    case 'each': return tr('Для каждой строки');
    case 'answer': return tr('Ожидание ответа сервиса');
    case 'total': return s.field.name.trim() ? tr('Подсчёт «{name}»', { name: s.field.name.trim() }) : tr('Подсчёт по базе');
    case 'goto': return tr('Возврат назад');
    case 'end': return s.label.trim() || tr('Конец');
  }
}

/** Публикация это уже проверила, но другой процесс мог измениться позже и начать приводить сюда ответы ИИ. */
async function needPerson(run: Run, step: Step): Promise<void> {
  if (!['money', 'action', 'record'].includes(step.kind) || !run.unsure(step.id)) return;
  const [base] = step.kind === 'record' && step.baseId ? await run.db<{ key: string | null }[]>`select key from bases where id = ${step.baseId}` : [];
  const why = moves(step, { baseKey: () => base?.key, aiMoney: step.kind === 'money' && (await choiceOf(run.db, 'aiMoney')) });
  if (why) throw bad(`${why}. ${tr(NEEDS_PERSON)}`);
}

export async function execute(run: Run, token: Token, step: Step): Promise<void> {
  const { values } = run;
  await needPerson(run, step);
  switch (step.kind) {
    case 'task':
    case 'approval':
    case 'calculator':
      return openStep(run, token, step);
    case 'code':
      return queueCode(run, token, step);
    case 'issue':
      return issue(run, token, step);
    case 'http':
      return queueHttp(run, token, step);
    case 'tool':
      return queueTool(run, token, step);
    case 'ai':
      return queueAi(run, token, step);
    case 'record': {
      const branch = await record(run, step);
      return branch ? run.enter(token, step, branch.steps) : run.leave(token);
    }
    case 'each':
      return openPass(run, token, step);
    case 'answer':
      return openAnswer(run, token, step);
    case 'total':
      await total(run, step);
      return run.leave(token);
    case 'paper':
      return paperStep(run, token, step);
    case 'money':
      await money(run, step);
      return run.leave(token);
    case 'convert':
      await convert(run, step);
      return run.leave(token);
    case 'calc': {
      const value = await values.convert({ value: values.calc(step.expr) }, step.field, run.data);
      run.setData({ [step.field.id]: value ?? null });
      await run.log('calc', tr('«{name}» = {value}', { name: step.field.name, value: await values.result(step.field.id) }), { stepId: step.id });
      return run.leave(token);
    }
    case 'condition': {
      const { branch, luck } = await choose(run, step);
      const text = phrase('{step}: {branch}', { step: stepPhrase(step), branch: branch?.label.trim() || phrase('ни один вариант не подошёл') });
      await run.log('condition', luck === null ? text : phrase('{text}. Случайный выбор: выпало {n} из 100', { text, n: luck }), { stepId: step.id, ...(luck === null ? {} : { data: { luck, branch: branch?.id ?? null } }) });
      return run.enter(token, step, branch?.steps ?? []);
    }
    case 'parallel':
      await run.log('parallel', tr('Работа разделилась: {n} {n|ветка|ветки|веток}', { n: step.branches.length }), { stepId: step.id });
      return run.fork(token, step);
    case 'wait':
      // После ожидания прежние слова исполнителя уже не причина возврата.
      delete run.state.said;
      return wait(run, token, step);
    case 'notify': {
      const text = await values.fill(step.text);
      // В тексте есть поле, которое видят не все: тогда каждый получает его своими глазами.
      const ruledText = textRefs(step.text).some((ref) => !!seeOf(values.look(ref).field));
      const crew = await run.crew(step.who, false);
      const people = await run.people();
      const ids = crew.kind === 'people' ? crew.ids : [];
      for (const id of ids) {
        const p = people.list.get(id)!;
        const [works] = await run.db`select 1 from tasks where request_id = ${run.id} and coalesce(done_by, assignee_id) = ${id} limit 1`;
        const sees = id === run.starterId || p.admin || works || (await mayWatch(run.db, id, p.teamId, run));
        const own = ruledText ? await textFor(run, step.text, id) : text;
        await run.tell([id], own || run.name, sees ? run.link : null, 'message');
      }
      await run.log('notify', tr('Уведомление: {text}', { text }), { stepId: step.id, data: { userIds: ids } });
      return run.leave(token);
    }
    case 'message':
      return messageStep(run, token, step);
    case 'mail':
      return mailStep(run, token, step);
    case 'subprocess':
      return subprocess(run, token, step);
    case 'action': {
      const action = getAction(step.action);
      if (!action) throw bad('Такого действия в системе больше нет');
      if (action.off) throw bad(action.off);
      const inputs: Record<string, Json | undefined> = {};
      for (const f of action.inputs) {
        inputs[f.id] = await values.operand(step.inputs[f.id], f, inputs as RowData);
        if (f.required && isEmpty(inputs[f.id])) throw bad(tr('Для действия «{name}» не заполнено «{name2}»', { name: action.name, name2: f.name }));
      }
      if (action.later) return action.later(run, token, step, inputs);
      const out = await action.run(run.db, inputs, { requestId: run.id, processId: run.processId, stepId: step.id, starterId: run.starterId, teamId: run.teamId, given: step.inputs, values });
      run.steps[step.id] = { ...out };
      await run.log('action', tr('Выполнено: {name}', { name: action.name }), { stepId: step.id });
      return run.leave(token);
    }
    case 'goto': {
      const target = run.step(step.target ?? '');
      await run.log('return_to', tr('Заявка возвращена на шаг «{target}»', { target: stepName(target) }), { stepId: step.id, comment: run.state.said });
      return run.jump(token, step.target, run.state.said, run.state.saidBy ?? null);
    }
    case 'end':
      if (step.show) run.said = stepName(step);
      return run.close(step.outcome === 'ok' ? 'done' : 'failed', stepName(step));
  }
}

/** Текст уведомления глазами того, кому оно придёт. */
async function textFor(run: Run, text: string, userId: string): Promise<string> {
  const user = await loadUser(run.db, userId);
  if (!user) return run.values.fill(text);
  const sight = await sightOf(run.db, user, { id: run.id, process_id: run.processId, version: run.version, starter_id: run.starterId, team_id: run.teamId }, { def: run.def });
  return run.values.fill(text, undefined, (f) => sight.field(f));
}

/**
 * Ветка условия. Жребий вычисляется из номеров заявки и шага, поэтому повтор шага даёт то же число.
 * Кому какая доля досталась, запоминается: даже если сама доля потом изменится, заявка пойдёт туда же.
 */
async function choose(run: Run, step: ConditionStep): Promise<{ branch: Branch | undefined; luck: number | null }> {
  const drawn = { ...run.steps[step.id] };
  const luck = Math.floor((createHash('sha256').update(`${run.id}:${run.row?.rowId ?? ''}:${step.id}`).digest().readUIntBE(0, 6) / 2 ** 48) * 10_000) / 100;
  let share = 0;
  let used = false;
  for (const branch of step.branches) {
    if (branch.rule && !run.values.test(branch.rule)) continue;
    if (!branch.share) return { branch, luck: used ? luck : null };
    const part = await run.values.operand(branch.share, { id: 'share', name: tr('Доля'), type: 'number' });
    if (typeof part !== 'number') throw bad(tr('Доля ветки «{name}» не заполнена', { name: branch.label }));
    share += Math.min(100, Math.max(0, part));
    used = true;
    const won = (drawn[branch.id] ??= luck < share);
    run.steps[step.id] = drawn;
    if (won) return { branch, luck };
  }
  return { branch: undefined, luck: used ? luck : null };
}

const source = (run: Run, step: Step): Source => ({ userId: run.actorId ?? run.starterId, requestId: run.id, depth: run.depth + 1, secrets: true, ...(run.row ? { batch: true } : {}), ...(run.unsure(step.id) ? { ai: true } : {}) });

/** В строке меньше, чем нужно отнять. Это не ошибка настройки: у автора для такого случая может быть своя ветка. */
class Short extends AppError {
  constructor(message: string) {
    super(400, 'short', message);
  }
}

/** Возвращает ветку, если у шага они есть: «Хватило» или «Не хватило». */
async function record(run: Run, step: RecordStep): Promise<Branch | undefined> {
  if (!step.baseId) throw bad('Не выбрана база');
  const { db, values } = run;
  const base = await loadBase(db, step.baseId);
  values.know(base.id, base.fields);
  /** Валюты раньше сумм: от них зависит, в какой валюте записать сумму. row: строка под замком, поэтому прибавить и отнять можно только здесь. */
  const collect = async (current: RowData, row?: RowRecord): Promise<RowData> => {
    const out: RowData = {};
    const list = step.set.map((x) => ({ ...x, field: base.fields.find((f) => f.id === x.fieldId) }));
    if (list.some((x) => !x.field)) throw bad(tr('В базе «{name}» больше нет поля, которое записывает этот шаг', { name: base.name }));
    for (const x of list.sort((a, b) => Number(b.field!.type === 'currency') - Number(a.field!.type === 'currency'))) {
      const field = x.field!;
      if (x.op === 'clear') {
        out[field.id] = null;
        continue;
      }
      const near = { ...current, ...out };
      let next = (await values.operand(x.value, field, near, (id) => step.set.find((y) => y.fieldId === id)?.value)) ?? null;
      if (x.op === 'add' || x.op === 'sub') {
        if (typeof next !== 'number') throw bad(x.op === 'add' ? tr('Не заполнено, сколько прибавить к «{name}»', { name: field.name }) : tr('Не заполнено, сколько отнять от «{name}»', { name: field.name }));
        const old = current[field.id];
        const before = typeof old !== 'number' ? 0 : field.type === 'money' ? rescale(old, currencyOf(field, current), currencyOf(field, near)) : old;
        next = Number((x.op === 'add' ? before + next : before - next).toPrecision(15));
      }
      const least = x.min && (await values.operand(x.min, field, near, (id) => step.set.find((y) => y.fieldId === id)?.min));
      if (typeof least === 'number' && typeof next === 'number' && next < least) {
        const text = (value: Json) => values.text({ value, field, data: near });
        throw new Short(tr('Не хватает: в строке «{row}» стало бы «{name}» {n}, а меньше {min} нельзя', { row: row ? rowTitle(base, row) : base.name, name: field.name, n: await text(next), min: await text(least) }));
      }
      out[field.id] = next;
    }
    return out;
  };
  const found = async (limit: number) =>
    (await afresh(db<{ id: string }[]>`select r.id from rows r where r.base_id = ${base.id} and r.deleted_at is null and ${whereSql(db, base.fields, values.bind(step.filter, base.fields))} order by r.created_at desc, r.id limit ${limit}`)).map((r) => r.id);
  const finish = async (ids: string[], text: string) => {
    run.steps[step.id] = { count: ids.length, rowIds: ids, ...(ids.length ? { rowId: ids[0] } : {}) };
    await run.log('record', text, { stepId: step.id, data: { rowIds: ids.slice(0, 50) } });
  };

  /** Условие самой базы скрыло поле: значение туда не попало, и автор процесса должен об этом узнать. */
  const dropped = (wanted: RowData, saved: RowData) => {
    for (const f of base.fields) if (f.showWhen && !isEmpty(wanted[f.id]) && JSON.stringify(saved[f.id] ?? null) !== JSON.stringify(wanted[f.id])) values.notes.push(tr('Поле «{name}» базы «{base}» скрыто её условием, поэтому значение не записано', { name: f.name, base: base.name }));
  };

  const lead = ownerFieldOf(base.fields);
  /** Поле, за которым следует ответственный, заполняет сам этот шаг: выбирать больше некого. */
  const own = !!lead && step.set.some((x) => x.fieldId === lead.id);
  const from: Source = { ...source(run, step), given: [] as Given[] };
  const heads = new Set<string>();
  let lost: string | undefined;
  /** Новый ответственный строки. Поле, за которым он следует, меняется вместе с ним. */
  const give = async (tx: Db, wanted: RowData, row?: RowRecord): Promise<Heir | null> => {
    if (!step.owner || own) return null;
    const heir = await heirOf(run, tx, base.id, step.owner, lead, lead && row?.data[lead.id]);
    if (!heir.id) {
      lost ??= heir.why;
      return null;
    }
    if (lead) wanted[lead.id] = heir.id;
    return heir;
  };
  /** Верить нужно самой строке: условие базы могло скрыть поле, и тогда отвечает прежний. */
  const gave = async (tx: Db, heir: Heir | null, row: RowRecord, was?: RowRecord): Promise<void> => {
    if (heir && row.ownerId !== heir.id) return void (lost ??= tr('поле «{name}» скрыто своим условием', { name: lead!.name }));
    if (heir?.way === 'turn' || (heir?.way && was?.ownerId !== heir.id)) await tookTurn(tx, base.id, heir.id!);
    if (step.owner && (heir || own) && row.ownerId) heads.add(row.ownerId);
  };
  const tellHeads = async (): Promise<void> => {
    const people = await run.people();
    const names = [...heads].map((id) => people.name(id) ?? '');
    if (names.length) await run.log('record', names.length === 1 ? tr('Отвечает {name}', { name: names[0] }) : tr('Отвечают {list}', { list: names.slice(0, 10).join(', ') + (names.length > 10 ? '…' : '') }), { stepId: step.id });
    if (lost) await run.log('note', tr('Ответственный не назначен: {why}', { why: lost }), { stepId: step.id });
    // Процесс сам пишет новому ответственному, и своими словами: второе уведомление о том же лишнее, а с названием строки выдало бы и имя клиента.
    const told = allSteps(run.def.steps).some((x) => x.kind === 'notify' && x.who?.kind === 'ref' && x.who.ref === `step.${step.id}.@owner`);
    if (told || !from.given!.length) return;
    if (run.row) await keepGiven(run, base.id, from.given!);
    else await tellOwners(run.db, base.id, from.given!);
  };

  if (step.op === 'find') {
    if (!step.filter.items.length) throw bad('Не указано, какую строку искать');
    const ids = await found(100);
    await finish(ids.slice(0, 100), ids.length ? tr('В базе «{name}» найдена строка «{base}»', { name: base.name, base: rowTitle(base, await loadRow(db, ids[0])) }) : tr('В базе «{name}» подходящей строки нет', { name: base.name }));
    return;
  }
  if (step.op === 'create') {
    const wanted = await collect({});
    const heir = await give(db, wanted);
    const row = await createRow(db, base.id, wanted, from, heir ? { ownerId: heir.id, teamId: heir.teamId ?? run.teamId, given: true } : { ownerId: run.starterId, teamId: run.teamId });
    dropped(wanted, row.data);
    await gave(db, heir, row);
    await finish([row.id], tr('В базу «{name}» добавлена строка «{base}»', { name: base.name, base: rowTitle(base, row) }));
    await tellHeads();
    return;
  }

  let ids: string[];
  const { target } = step;
  if (target === 'source' || target === 'issued' || /^(step|ref):/.test(target)) {
    ids = await knownRows(run, target, base.id);
    if (target.startsWith('ref:')) ids = ids.slice(0, 1);
  } else {
    if (!step.filter.items.length) throw bad('Не указано, какие строки менять');
    ids = await found(MAX_UPDATE + 1);
    if (ids.length > MAX_UPDATE) throw bad(tr('Под условие подходит больше {MAX_UPDATE} строк. Уточните условие', { MAX_UPDATE }));
  }
  if (!ids.length && target !== 'filter' && target !== 'issued') throw bad(tr('Менять нечего: строка базы «{name}» не найдена', { name: base.name }));
  const change = async (tx: Db): Promise<void> => {
    await holdBase(tx, base.id);
    // Замки берутся в одном порядке, чтобы две заявки не ждали друг друга по кругу. Очередь из роли раньше строк.
    if (step.owner && !own && run.actual(step.owner)?.kind === 'role') await holdTurn(tx, base.id);
    for (const id of [...ids].sort()) {
      const row = await loadRow(tx, id, true);
      if (row.baseId !== base.id) throw bad(tr('Эта строка не из базы «{name}»', { name: base.name }));
      const wanted = await collect(row.data, row);
      const heir = await give(tx, wanted, row);
      const next = await updateRow(tx, id, wanted, from, { clear: step.set.flatMap((x) => (x.op === 'clear' ? [x.fieldId] : [])), ...(heir ? { ownerId: heir.id, teamId: heir.teamId ?? undefined, given: true } : {}) });
      dropped(wanted, next.data);
      await gave(tx, heir, next, row);
    }
  };
  const [enough, short] = step.branches ?? [];
  if (short) {
    try {
      // Не хватило хотя бы в одной строке: остальные тоже остаются как были.
      await savepoint(db, change);
    } catch (e) {
      if (!(e instanceof Short)) throw e;
      await finish([], e.message);
      return short;
    }
  } else await change(db);
  await finish(ids, ids.length === 1 ? tr('В базе «{name}» изменена строка «{base}»', { name: base.name, base: rowTitle(base, await loadRow(db, ids[0])) }) : tr('В базе «{name}» изменено: {n} {n|строка|строки|строк}', { name: base.name, n: ids.length }));
  await tellHeads();
  return enough;
}

/** Сумма вместе с её валютой. Число без валюты считается суммой в валюте fallback. by: откуда валюта суммы. */
function sumOf(run: Run, o: Operand | null, code: string | null, fallback: string | null, by: Operand | null | undefined): { amount: number; currency: string | null } {
  if (!o) throw bad('Не указана сумма');
  const t = run.values.read(o);
  if (isEmpty(t.value)) throw bad('Сумма не заполнена');
  const sum = amountOf(o, t, code, fallback, !!by && !('value' in by));
  if (!sum) throw bad('Сумма должна быть числом');
  return sum;
}
async function currencyCode(run: Run, o: Operand | null | undefined, name: string, empty: string): Promise<string | null> {
  if (!o) return null;
  const code = await run.values.operand(o, { id: 'currency', name, type: 'currency' });
  if (typeof code !== 'string') throw bad(empty);
  return code;
}

async function money(run: Run, step: MoneyStep): Promise<void> {
  const { db, values } = run;
  const code = await currencyCode(run, step.currency, tr('Валюта суммы'), tr('Не выбрана валюта суммы'));
  const comment = (await values.fill(step.comment)) || run.name;
  const userId = run.actorId ?? run.starterId;

  if (step.op === 'accrual') {
    const { amount, currency } = sumOf(run, step.amount, code, mainCurrency(), step.currency);
    const id = await payee(run, step);
    await addAccrual(db, { userId: id, kind: amount < 0 ? 'penalty' : 'task', amount, currency, requestId: run.id, comment, createdBy: userId });
    run.steps[step.id] = { userId: id, amount };
    return run.log('money', tr('Начислено {name}: {sum}', { name: (await run.people()).name(id) ?? '', sum: values.hushed(step.amount) ? '•••' : formatMoney(amount, currency) }), { stepId: step.id });
  }

  if (!step.accountId) throw bad('Не выбран счёт');
  const [account] = await db<{ name: string; currency: string }[]>`select name, currency from accounts where id = ${step.accountId} and archived_at is null`;
  if (!account) throw bad('Выбранного счёта больше нет');
  const { amount, currency } = sumOf(run, step.amount, code, account.currency, step.currency);
  const day = step.day ? await values.operand(step.day, { id: 'day', name: tr('День операции'), type: 'date' }) : null;
  const id = await postOperation(db, { kind: step.op, ...(typeof day === 'string' ? { date: await openDay(db, day) } : {}), accountId: step.accountId, amount, currency, rateSetId: step.rateSetId, categoryId: step.categoryId, teamId: run.teamId, requestId: run.id, comment, userId });
  const [op] = await db<{ amount: number; rate: number | null }[]>`select amount, rate from operations where id = ${id}`;
  run.steps[step.id] = { operationId: id, amount: op.amount };
  const whole = formatMoney(amount, currency);
  const sum = values.hushed(step.amount) ? '•••' : op.rate ? tr('{sum}, по курсу {rate} это {result}', { sum: whole, rate: op.rate, result: formatMoney(op.amount, account.currency) }) : whole;
  await run.log('money', step.op === 'income' ? tr('Доход: {sum}. Счёт «{account}»', { sum, account: account.name }) : tr('Расход: {sum}. Счёт «{account}»', { sum, account: account.name }), { stepId: step.id });
}
/** Деньги начисляются только определённому человеку: замену на руководителя или администратора здесь делать нельзя. */
async function payee(run: Run, step: MoneyStep): Promise<string> {
  const people = await run.people();
  const who = run.actual(step.who ?? null);
  let id: string | null | undefined;
  if (who?.kind === 'user') id = who.userId;
  if (who?.kind === 'starter') id = run.starterId;
  if (who?.kind === 'lead') id = people.leadOf(await run.teamBy(who));
  if (who?.kind === 'ref') id = [run.values.look(who.ref).value].flat()[0] as string | undefined;
  if (who?.kind === 'role') {
    id = run.state.workers[who.roleId];
    const all = people.holders(who.roleId, who.team === 'any' ? null : who.team === 'request' ? run.teamId : who.team);
    if (!id && all.length === 1) id = all[0].id;
    if (!id) throw bad(all.length ? 'Непонятно, кому начислить: с этой ролью несколько сотрудников, и никто из них в заявке не работал' : 'Некому начислить: сотрудника с этой ролью нет');
  }
  if (!id && who?.kind === 'ref' && doerStep(who.ref)) throw bad(tr('Начислить некому: {why}', { why: undone(run.def, who.ref) }));
  if (!id || !people.list.has(id)) throw bad('Не указан сотрудник, которому нужно начислить');
  return id;
}

/** Пересчитывает сумму и запоминает курс. Записанный курс больше не меняется, новый берётся только при повторе шага. */
async function convert(run: Run, step: ConvertStep): Promise<void> {
  const from = await currencyCode(run, step.from, tr('Исходная валюта'), tr('Не выбрана исходная валюта'));
  const to = await currencyCode(run, step.to, tr('Валюта результата'), tr('Не выбрана валюта результата'));
  const { amount, currency } = sumOf(run, step.amount, from, mainCurrency(), step.from);
  if (!currency) throw bad('Не выбрана исходная валюта');
  if (!to) throw bad('Не выбрана валюта результата');
  let rate: number | null;
  if (step.rate.kind === 'value') {
    rate = Number(await run.values.operand(step.rate.value, { id: 'rate', name: tr('Курс'), type: 'number' }));
    if (!(rate > 0)) throw bad('Курс должен быть больше нуля');
  } else {
    const { setId } = step.rate;
    rate = rateNow(currency, to, setId);
    const set = setId ? rateBook().sets.find((s) => s.id === setId) : null;
    if (setId && !set) throw bad('Выбранного набора курсов больше нет');
    if (!rate) throw bad(set ? tr('Нет курса {from} к {to} в наборе «{name}». Добавьте его в разделе «Финансы», «Курсы» и повторите шаг', { from: currency, to, name: set.name }) : tr('Нет курса {from} к {to}. Добавьте его в разделе «Финансы», «Курсы» и повторите шаг', { from: currency, to }));
  }
  const final = withMarkup(rate, step.markup);
  if (!(final > 0)) throw bad('После наценки курс получился нулевым или отрицательным');
  const result = convertMinor(amount, currency, to, final);
  // Поле результата могло остаться в другой валюте: тогда convert пересчитает и напишет об этом в историю.
  const value = await run.values.convert({ value: result, field: { ...step.field, type: 'money', currency: to, currencyField: undefined } }, step.field, run.data);
  run.setData({ [step.field.id]: value ?? null, ...(step.rateField ? { [step.rateField.id]: final } : {}) });
  run.steps[step.id] = { rate: final };
  const shown = (minor: number, code: string) => (run.values.hushed(step.amount) || run.values.hushed({ ref: `data.${step.field.id}` }) ? '•••' : formatMoney(minor, code));
  await run.log('convert', step.markup ? tr('{sum} = {result}. Курс {rate}, наценка {markup}%', { sum: shown(amount, currency), result: shown(result, to), rate: exact(final), markup: exact(step.markup) }) : tr('{sum} = {result}. Курс {rate}', { sum: shown(amount, currency), result: shown(result, to), rate: exact(final) }), { stepId: step.id, data: { rate: final } });
}

async function wait(run: Run, token: Token, step: WaitStep): Promise<void> {
  const { values } = run;
  const until = async (at: Date) => {
    token.wait = 'time';
    await run.timer(token, 'time', at);
    await run.log('wait', tr('Ожидание до {at}', { at: momentText(at, run.workdays.timezone) }), { stepId: step.id });
  };
  if (step.mode === 'time') return until(addDue(new Date(), step.due, run.workdays));
  if (step.mode === 'date') {
    const t = step.until ? values.look(step.until) : { value: undefined };
    if (isEmpty(t.value)) throw bad('Дата, до которой нужно ждать, не заполнена');
    const text = String(t.value);
    const at = /^\d{4}-\d{2}-\d{2}$/.test(text) ? instant(text, '00:00', run.workdays.timezone) : new Date(text);
    if (Number.isNaN(at.getTime())) throw bad('До этого значения ждать нельзя: это не дата');
    if (at.getTime() > Date.now()) return until(at);
    await run.log('wait', tr('Дата уже наступила, ждать не нужно'), { stepId: step.id });
    return run.leave(token);
  }
  return waitChange(run, token, step);
}

async function subprocess(run: Run, token: Token, step: SubprocessStep): Promise<void> {
  const p = step.processId ? await published(run.db, step.processId, true) : null;
  if (!p) throw bad('Процесс, который нужно запустить, не опубликован или удалён');
  const data: RowData = {};
  const pairs = step.inputs.map((x) => ({ value: x.value, field: p.def.form.find((f) => f.id === x.fieldId) })).filter((x): x is { value: Operand; field: FieldDef } => !!x.field);
  for (const x of pairs.sort((a, b) => Number(b.field.type === 'currency') - Number(a.field.type === 'currency'))) {
    const v = await run.values.operand(x.value, x.field, data, (id) => step.inputs.find((y) => y.fieldId === id)?.value);
    if (!isEmpty(v)) data[x.field.id] = v as Json;
  }
  // Строка запуска передаётся дальше, если вложенный процесс работает с той же базой. Внутри «Для каждой строки» это текущая строка.
  const wants = startBaseId(p.def);
  const each = !!wants && !!run.row && loopOf(run.def.steps, step.id)?.baseId === wants;
  const rowId = each ? run.row!.rowId : wants && wants === startBaseId(run.def) ? run.rowId : null;
  const child = await startRequest(run.db, p, {
    data, strict: true, starterId: run.starterId, teamId: run.teamId, actorId: run.actorId, depth: run.depth + 1, rowId, ...(each ? {} : { dialogId: run.dialogId, client: run.steps['@client'] }),
    parent: { id: run.id, step: step.id, wait: step.wait, row: run.row?.id }, later: true, ai: run.unsure(step.id), many: !!run.row || run.state.many,
  });
  run.steps[step.id] = { requestId: child.id, status: 'active' };
  await run.log('subprocess', tr('Запущена заявка № {no} «{title}»', { no: child.no, title: child.title }), { stepId: step.id, data: { requestId: child.id } });
  if (!step.wait) return run.leave(token);
  token.wait = 'child';
  token.child = child.id;
}
