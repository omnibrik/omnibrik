// Прогон вхолостую для агента: тот же пробный запуск, что в конструкторе. Ничего не пишет, чего не знает, то придумывает и говорит об этом.
import type { CodeRun, RunWorld } from '@crm/shared/dry-run';
import { advance, asks, choices, codeInput, defaults, found, pickedRows, START_ROW, startRun, withRows } from '@crm/shared/dry-run';
import { testFilter } from '@crm/shared/cast';
import { answered, limitsPeople, picks, refsIn, unansweredText } from '@crm/shared/choose';
import { filterFields, isCovered, isEmpty, parseValue, SYSTEM_FIELDS, toHuman, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { currencyOf, formatMoney, mainCurrency } from '@crm/shared/money';
import type { ProcessDef } from '@crm/shared/process';
import { allSteps, branchesOf, locate } from '@crm/shared/tree';
import { processValues } from '@crm/shared/values';
import { rowValue } from '../../core/base-fields.ts';
import { castNow, limited, strangers } from '../../core/choose.ts';
import { AppError } from '../../core/errors.ts';
import { companyToday } from '../../core/lang.ts';
import { exprEnv } from '../../core/rates.ts';
import type { Db } from '../../db.ts';
import type { SessionUser } from '../../core/access.ts';
import { auditPersonal, openRow, titleOf } from '../bases/common.ts';
import { fresh, runCode } from '../engine/code/sandbox.ts';
import { logView, needViews } from '../guard/views.ts';
import { alone } from '../processes/code.ts';
import { loadWorld } from '../processes/world.ts';
import { hint } from './friendly.ts';

const MAX_MOVES = 300;
/** Столько раз заявка может вернуться на один шаг, пока ответы разные. Дальше это круг. */
const MAX_VISITS = 6;

export interface Answer {
  values?: Record<string, unknown>;
  approve?: boolean;
  branch?: string;
}
export interface Walk {
  finished: boolean;
  result: string;
  path: { step: string; kind: string; title: string; note?: string }[];
  invented: Record<string, string>;
  /** Какие условия выбора в полях прогон сверить не смог и почему. */
  unchecked: string[];
  not_visited: string[];
  values: Record<string, unknown>;
}

const low = (s: string) => s.trim().toLowerCase().replaceAll('ё', 'е');
const show = (f: FieldDef | undefined, v: Json | undefined, near: RowData): string => {
  if (isEmpty(v)) return '';
  if (f && (f.type === 'money' || f.resultType === 'money') && typeof v === 'number') return formatMoney(v, currencyOf(f, near));
  const h = toHuman(f, v, near);
  return Array.isArray(h) ? h.join(', ') : String(h ?? '');
};
/** Правдоподобное значение, чтобы прогон шёл дальше. */
function sample(f: FieldDef): Json {
  switch (f.type) {
    case 'number': return 1;
    case 'money': return '100';
    case 'date': return companyToday();
    case 'datetime': return new Date().toISOString();
    case 'bool': return true;
    case 'list': return f.options?.[0]?.id ?? null;
    case 'multi': return f.options?.length ? [f.options[0].id] : null;
    case 'phone': return '+12025550123';
    case 'email': return 'primer@example.com';
    case 'url': return 'https://example.com';
    case 'currency': return mainCurrency() ?? 'USD';
    case 'text': case 'long': return tr('пример');
    default: return null;
  }
}
/** Ссылки на людей, строки и файлы в прогоне проверять нечем: достаточно, что поле заполнено. */
const linked = (f: FieldDef) => ['user', 'team', 'link', 'file'].includes(f.type) || !!f.pick;

function given(fields: FieldDef[], raw: Record<string, unknown>, step: string, near: RowData): RowData {
  const out: RowData = {};
  const errors: Record<string, string> = {};
  const rows = Object.entries(raw).map(([name, v]) => {
    const own = name === START_ROW || name.startsWith('data.') || name.startsWith('step.') || name.startsWith('row.') ? name : `data.${name}`;
    return { name, v, f: fields.find((f) => f.id === own) ?? fields.find((f) => low(f.name) === low(name)) };
  });
  // Сначала валюты: по ним читаются суммы.
  for (const { name, v, f } of rows.sort((a, b) => Number(b.f?.type === 'currency') - Number(a.f?.type === 'currency'))) {
    const at = `answers.${step}.values.${name}`;
    if (!f) {
      errors[at] = tr('На этом шаге такого поля нет. {hint}', { hint: hint(name, fields.map((x) => ({ key: x.id.replace(/^data\./, ''), name: x.name }))) });
      continue;
    }
    if (linked(f)) {
      const one = Array.isArray(v) ? v[0] : v;
      out[f.id] = isEmpty(one as Json) ? null : f.type === 'link' || f.type === 'file' ? [String(one)] : String(one);
      continue;
    }
    const r = parseValue(f, (f.type === 'money' && typeof v === 'number' ? String(v) : v) as Json, { ...near, ...out });
    if (r.ok && f.required && !isEmpty(r.value) && !answered(f, r.value)) errors[at] = unansweredText(f, r.value);
    else if (r.ok) out[f.id] = r.value ?? null;
    else errors[at] = r.error;
  }
  if (Object.keys(errors).length) throw new AppError(400, 'bad', tr('Проверьте ответы для прогона'), errors);
  return out;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Строка глазами подключения: те же права, предел просмотров и запись в журнал, что у карточки. Чего ему не видно, того в ответе нет, и прогон об этом поле спросит. */
async function openCard(db: Db, reader: SessionUser, baseId: string, id: string): Promise<RowData | null> {
  if (!UUID.test(id)) return null;
  try {
    const s = await openRow(db, reader, id, 'view');
    if (s.base.id !== baseId) return null;
    await needViews(db, reader, s.base, s.grant, 'card', [id]);
    await logView(db, reader.id, { kind: 'card', baseId, rowId: id });
    await auditPersonal(db, reader, s, 'row', id, titleOf(s, s.row));
    const open = [...s.fields, ...SYSTEM_FIELDS].filter((f) => !isCovered(f));
    return Object.fromEntries(open.map((f) => [f.id, rowValue(s.row, f.id) ?? null]));
  } catch (e) {
    if (e instanceof AppError) return null;
    throw e;
  }
}

/** reader: кому читать строки, которые назвали в ответах. null: подключению строки не открыты. read: какие строки прочитаны. */
export async function simulate(db: Db, user: SessionUser, def: ProcessDef, o: { answers: Record<string, Answer | Answer[]>; code: boolean; processId?: string; title: (stepId: string) => string; reader?: SessionUser | null; read?: string[] }): Promise<Walk> {
  const world = await loadWorld(db, user.access, o.processId);
  const cards = new Map<string, RowData | null>();
  const w: RunWorld = { def, values: processValues(def, { ...world, stepName: (s) => o.title(s.id) }), env: exprEnv, show, calculator: world.calculator, accountCurrency: world.accountCurrency, row: (_, id) => cards.get(id) ?? null };
  /** Загружает строки, которые уже выбраны: дальше их поля берутся как в настоящей заявке. */
  const load = async (values: RowData): Promise<void> => {
    // Строка запуска сама ссылается на другие, поэтому второй проход.
    for (let i = 0; i < 2; i++) {
      for (const { baseId, id } of pickedRows(w, values)) {
        if (cards.has(id)) continue;
        const card = o.reader ? await openCard(db, o.reader, baseId, id) : null;
        cards.set(id, card);
        if (card) o.read?.push(id);
      }
    }
  };
  const steps = allSteps(def.steps);
  const unknown = Object.keys(o.answers).filter((id) => id !== 'start' && !steps.some((s) => s.id === id));
  if (unknown.length) throw new AppError(400, 'bad', tr('Проверьте ответы для прогона'), Object.fromEntries(unknown.map((id) => [`answers.${id}`, tr('Такого шага нет. {hint}', { hint: hint(id, steps.map((s) => ({ key: s.id, name: o.title(s.id) }))) })])));

  const visits: Record<string, number> = {};
  const unchecked = new Set<string>();
  const guessed = new Set<string>();
  /** Можно ли выбрать то, что назвали в ответах. Настоящая заявка такую строку не примет, поэтому и прогон на ней останавливается. */
  const checkChosen = async (id: string, fields: FieldDef[], own: RowData, values: RowData): Promise<void> => {
    const errors: Record<string, string> = {};
    const skip = (f: FieldDef, why: string) => unchecked.add(tr('Поле «{name}»: можно ли это выбрать, не проверено. {why}', { name: f.name, why }));
    const full = withRows(w, { ...state.values, ...values });
    const at = (f: FieldDef) => `answers.${id}.values.${f.name}`;
    for (const f of fields.filter(limited)) {
      const chosen = Array.isArray(own[f.id]) ? String((own[f.id] as Json[])[0] ?? '') : String(own[f.id] ?? '');
      if (!chosen) {
        // Прогон ходит по кругу, а выбрали раньше: второй раз не проверяют и настоящую заявку.
        if (isEmpty(state.values[f.id])) skip(f, tr('Назовите id в answers.{id}.values', { id }));
        continue;
      }
      if (f.type === 'user') {
        if (!UUID.test(chosen)) skip(f, tr('Нужен id сотрудника'));
        else if (limitsPeople(f.people) && (await strangers(db, [{ rule: f.people, ids: [chosen], who: { id: user.id } }]))[0].length) errors[at(f)] = tr('Этого сотрудника здесь выбрать нельзя: он не подходит под условие поля. Настоящая заявка его не примет');
        continue;
      }
      const card = cards.get(chosen);
      const base = f.linkBaseId ? world.base(f.linkBaseId) : undefined;
      if (!picks(f) || !card || !base) {
        skip(f, !o.reader ? tr('Этому подключению базы не открыты') : tr('Строка «{id}» не нашлась или этому подключению не видна. Нужен id строки', { id: chosen.slice(0, 60) }));
        continue;
      }
      const row = { ...card, ...state.rows?.[chosen] };
      const closed = filterFields(f.where).find((x) => !(x in row));
      const other = refsIn(f.where).map((r) => r.split('.').slice(0, 2).join('.')).find((r) => guessed.has(r) || (r.startsWith('data.') && isEmpty(full[r])));
      if (closed) skip(f, tr('Условие смотрит на поле «{name}», а оно этому подключению не видно', { name: base.find((x) => x.id === closed)?.name ?? closed }));
      else if (other) skip(f, tr('Условие зависит от поля «{name}», а его в ответах нет', { name: w.values.find((v) => v.ref === other)?.field.name ?? other }));
      else if (!testFilter(f.where!, (x) => ({ field: SYSTEM_FIELDS.find((y) => y.id === x) ?? base.find((y) => y.id === x), value: row[x], data: row }), (ref) => found(w, full, ref), castNow())) {
        errors[at(f)] = tr('Эта строка не подходит под условие поля. Настоящая заявка её не примет: выберите другую');
      }
    }
    if (Object.keys(errors).length) throw new AppError(400, 'bad', tr('Проверьте ответы для прогона'), errors);
  };
  const invented: Record<string, string> = {};
  const notes: Record<number, string> = {};
  let state = startRun(w);
  let moves = 0;
  while (state.current && moves++ < MAX_MOVES) {
    const id = state.current;
    const n = (visits[id] = (visits[id] ?? 0) + 1);
    if (n > MAX_VISITS) return { ...walked(), finished: false, result: tr('Прогон остановлен: заявка ходит по кругу через шаг «{step}». Дайте на этом шаге другой ответ или исправьте условие возврата', { step: id }) };
    const raw = o.answers[id];
    const answer: Answer = (Array.isArray(raw) ? (raw[n - 1] ?? raw.at(-1)) : raw) ?? {};
    const step = id === 'start' ? null : locate(def.steps, id)!.step;
    // Строку могли назвать прямо в этом ответе: тогда её поля уже не спрашивают, но вписанное руками важнее.
    const example = Object.fromEntries(asks(w, id, state.values).filter((f) => f.type === 'link' && f.id !== START_ROW && isEmpty(state.values[f.id])).map((f) => [f.id, [tr('пример')]]));
    const own = given(asks(w, id, { ...state.values, ...example }), answer.values ?? {}, id, state.values);
    await load({ ...state.values, ...own });
    const fields = asks(w, id, { ...state.values, ...example, ...own });
    const values: RowData = { ...defaults(w, state), ...own };
    for (const f of [...fields].sort((a, b) => Number(b.type === 'currency') - Number(a.type === 'currency'))) {
      // Без строки запуска прогон идёт как раньше: её поля придумываются по одному.
      if (f.id === START_ROW || !isEmpty(values[f.id]) || (f.id in state.values && !isEmpty(state.values[f.id]))) continue;
      const made = linked(f) ? (f.type === 'link' || f.type === 'file' ? [tr('пример')] : tr('пример')) : parseValue(f, sample(f), { ...state.values, ...values });
      const v = typeof made === 'object' && !Array.isArray(made) ? (made.ok ? (made.value ?? null) : null) : made;
      if (isEmpty(v)) continue;
      values[f.id] = v;
      guessed.add(f.id);
      invented[f.id.replace(/^data\./, '')] = show(f, v, { ...state.values, ...values });
    }
    await checkChosen(id, fields, own, values);
    let branch: string | undefined;
    if (step && (step.kind === 'condition' || step.kind === 'answer' || step.kind === 'record' || step.kind === 'paper' || step.kind === 'wait') && branchesOf(step).length) {
      const all = branchesOf(step);
      const wish = answer.branch && all.find((b) => b.id === answer.branch || low(b.label) === low(answer.branch!));
      if (answer.branch && !wish) throw new AppError(400, 'bad', tr('Проверьте ответы для прогона'), { [`answers.${id}.branch`]: tr('Такой ветки нет. {hint}', { hint: hint(answer.branch, all.map((b) => ({ key: b.id, name: b.label }))) }) });
      branch = wish ? wish.id : undefined;
      if (!branch && choices(step, { ...state.values, ...values }, w).length) {
        branch = all[0].id;
        notes[state.log.length] = step.kind === 'condition' ? tr('данных для условия нет, взята первая ветка; другую выберите через answers.{id}.branch', { id }) : tr('взята ветка «{name}»; другую выберите через answers.{id}.branch', { name: all[0].label, id });
      }
    }
    let code: CodeRun | undefined;
    if (step?.kind === 'code') {
      const input = codeInput(w, { ...state.values, ...values }, step);
      code = o.code ? await alone(user.id, () => runCode(step.code, input, fresh(), `user:${user.id}`)).then((r): CodeRun => ({ value: r.value, error: r.error, log: r.log })) : { skipped: tr('код не выполнялся: у подключения нет разрешения на код') };
    }
    state = advance(state, w, { values, reject: answer.approve === false, branch, code });
  }
  return { ...walked(), finished: !state.current, result: state.current ? tr('Прогон остановлен: слишком много шагов') : (state.result ?? '') };

  function walked(): Omit<Walk, 'finished' | 'result'> {
    const seen = new Set(state.visited);
    const been = new Set(state.log.map((l) => l.id));
    const slot = (id: string) => seen.has(id) || been.has(id);
    return {
      path: state.log.map((l, i) => ({ step: l.id, kind: locate(def.steps, l.id)?.step.kind ?? '', title: o.title(l.id), ...(l.note || notes[i] ? { note: [l.note, notes[i]].filter(Boolean).join('; ') } : {}) })),
      invented, unchecked: [...unchecked], not_visited: steps.filter((s) => !slot(s.id)).map((s) => s.id),
      values: Object.fromEntries(w.values.filter((v) => v.ref.startsWith('data.') && !v.ref.slice(5).includes('.') && !isEmpty(state.values[v.ref])).map((v) => [v.field.name, show(v.field, state.values[v.ref], state.values)])),
    };
  }
}
