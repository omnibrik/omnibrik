// Случайные процессы: пробный запуск и настоящая заявка с теми же ответами обязаны пройти один путь и дать одни числа.
import assert from 'node:assert/strict';
import { advance, choices, defaults, startRun, type RunWorld } from '@crm/shared/dry-run';
import { isEmpty, parseValue, toHuman, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { currencyOf, formatMoney } from '@crm/shared/money';
import { emptyDef, type FormField, type ProcessDef, type Step } from '@crm/shared/process';
import { allSteps, formOf, locate } from '@crm/shared/tree';
import { processValues } from '@crm/shared/values';
import { exprEnv, ratesChanged } from '../src/core/rates.ts';
import { rowValue } from '../src/core/base-fields.ts';
import { loadUser } from '../src/core/access.ts';
import { loadRow } from '../src/core/rows.ts';
import { loadWorld } from '../src/modules/processes/world.ts';
import { draft, makeBase, ok, turn, type TestApp } from './bricks-kit.ts';

export async function rates(t: TestApp): Promise<void> {
  await ok(t.admin.put('/finance/main', { currency: 'USD' }));
  await t.sql`insert into rates (set_id, code, rate) select s.id, x.code, x.rate from rate_sets s, (values ('EUR', 1.25), ('USDT', 1), ('BTC', 100000)) x(code, rate) where s.key = 'main'`;
  await t.sql.begin((tx) => ratesChanged(tx));
  await turn(t);
}

const shown = (f: FieldDef | undefined, v: Json | undefined, near: RowData): string => (isEmpty(v) ? '' : f && f.type === 'money' && typeof v === 'number' ? formatMoney(v, currencyOf(f, near)) : String(toHuman(f, v, near) ?? ''));
const TYPES = ['number', 'money', 'moneyIn', 'list', 'date', 'datetime', 'bool', 'text'] as const;
type Goods = Awaited<ReturnType<typeof makeBase<'Товар' | 'Цена' | 'Штук' | 'Вид'>>> & { options: { id: string; label: string }[] };

/**
 * count: сколько процессов, seed: с какого начать. SHOW=1 печатает последний процесс и причины, по которым процесс не опубликовался.
 * people: в процессах есть отказы со своей веткой, исполнители прошлых шагов и строка базы, поля которой берут и меняют.
 */
export async function compareRuns(t: TestApp, o: { count: number; seed: number; people?: boolean }): Promise<{ ran: number; refused: number; wrong: string[] }> {
  let { seed } = o;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const int = (n: number) => Math.floor(rnd() * n);
  const pick = <T,>(l: T[]): T => l[int(l.length)];
  let goods: Goods | null = null;
  if (o.people) {
    const base = await makeBase(t, { Товар: { type: 'text' }, Цена: { type: 'money', currency: 'USD' }, Штук: { type: 'number' }, Вид: { type: 'list', options: [{ id: '', label: 'Первый' }, { id: '', label: 'Второй' }] } });
    goods = { ...base, options: (await ok(t.admin.get(`/bases/${base.id}`))).fields.find((f: FieldDef) => f.id === base.f.Вид).options };
  }

  function makeDef(size: number): ProcessDef {
    let n = 0;
    const fields: { ref: string; f: FormField; kind: string }[] = [];
    const known = (f: FormField, kind: string, ref = `data.${f.id}`) => fields.push({ ref, f, kind });
    const newField = (kind: string): FormField[] => {
      const id = `f${++n}`;
      const base = { id, name: `Поле ${id}` };
      if (kind === 'moneyIn') { const c: FormField = { id: `${id}c`, name: `Валюта ${id}`, type: 'currency', required: true }; const f: FormField = { ...base, type: 'money', currencyField: c.id, required: true }; known(f, kind); return [c, f]; }
      const f: FormField = kind === 'list' ? { ...base, type: 'list', options: [{ id: `${id}a`, label: 'Первый' }, { id: `${id}b`, label: 'Второй' }] } : { ...base, type: kind as never };
      known(f, kind);
      return [f];
    };
    const some = (kinds: string[]) => { const l = fields.filter((x) => kinds.includes(x.kind)); return l.length ? pick(l) : null; };
    const rule = () => {
      const x = fields.length ? pick(fields) : null;
      if (!x) return null;
      const { f, kind, ref } = x;
      const c = (op: string, value?: unknown) => ({ match: 'all' as const, items: [{ id: 'c', field: ref, op, value } as never] });
      const other = (kinds: string[]) => { const y = some(kinds); return y && y.ref !== ref ? { ref: y.ref } : null; };
      if (kind === 'decision') return c(pick(['eq', 'ne']), pick(['ok', 'reject']));
      if (kind === 'by') return int(2) ? c(pick(['empty', 'filled'])) : c(pick(['eq', 'ne']), t.admin.id);
      if (int(6) === 0) return c(pick(['empty', 'filled']));
      const op = pick(['gt', 'gte', 'lt', 'lte', 'eq', 'ne']);
      if (kind === 'number' || kind === 'money' || kind === 'moneyIn' || kind === 'calc') return c(op, int(2) ? (other(['number', 'money', 'moneyIn', 'calc']) ?? '500') : pick(['1', '500', '100']));
      if (kind === 'list') return c(pick(['eq', 'ne']), int(2) ? (other(['list']) ?? f.options![0].id) : f.options![0].id);
      if (kind === 'date' || kind === 'datetime') return c(op, int(2) ? (other(['date', 'datetime']) ?? '2026-06-15') : '2026-06-15');
      if (kind === 'bool') return c('eq', pick([true, false]));
      return c(pick(['eq', 'ne', 'has']), int(2) ? (other(['text', 'list']) ?? 'Первый') : 'Первый');
    };
    /** Ветки идут одновременно, поэтому поля соседней ветки в них не берутся: об этом предупреждает публикация. */
    const lanes = (id: string, make: () => Step[]) => {
      const [shared, own] = [fields.length, [] as typeof fields];
      const out = ['a', 'b'].map((x) => { const steps = make(); own.push(...fields.splice(shared)); return { id: `${id}${x}`, label: x, rule: null, steps }; });
      fields.push(...own);
      return out;
    };
    const list = (depth: number, inPar: boolean): Step[] => Array.from({ length: 1 + int(depth ? 3 : size) }, () => step(depth, inPar));
    /** Исполнитель: автор или тот, кто делал один из прошлых шагов. */
    const who = (): Extract<Step, { kind: 'task' }>['who'] => {
      const x = o.people && int(3) === 0 ? some(['by']) : null;
      return x ? { kind: 'ref', ref: x.ref, otherwise: { kind: 'starter' } } : { kind: 'starter' };
    };
    const done = (id: string) => { if (o.people) known({ id, name: id, type: 'user' }, 'by', `step.${id}.@by`); };
    const step = (depth: number, inPar: boolean): Step => {
      const id = `s${++n}`;
      const roll = int(o.people ? 15 : 12);
      if (roll < 3) { const s: Step = { id, kind: 'task', who: who(), action: `Задача ${id}`, form: newField(pick([...TYPES])), due: null, late: 'remind', watchers: [] }; done(id); return s; }
      if (roll === 3 || roll === 12 || roll === 13) {
        const s: Step = { id, kind: 'approval', who: who(), action: `Решение ${id}`, form: int(2) ? newField(pick([...TYPES])) : [], mode: 'one', due: null, reject: null, watchers: [] };
        if (roll > 3 && depth < 2) {
          Object.assign(s, { branches: ['a', 'b'].map((x, i) => ({ id: `${id}${x}`, label: i ? 'Отказ' : 'Подтверждено', rule: null, steps: int(3) ? list(depth + 1, inPar) : [] })) }, int(2) ? { afterReject: 'next' } : {});
          known({ id: `${id}d`, name: id, type: 'list' }, 'decision', `step.${id}.decision`);
        }
        done(id);
        return s;
      }
      if (roll === 14 && goods && !inPar) return { id, kind: 'record', op: 'update', baseId: goods.id, target: 'ref:data.item', filter: { match: 'all', items: [] }, set: [int(2) ? { fieldId: goods.f.Штук, op: pick(['add', 'sub']), value: { value: 3 } } : { fieldId: goods.f.Вид, value: { value: pick(goods.options).id } }] } as Step;
      if (roll < 7 && depth < 3) {
        const r = rule();
        if (r) return { id, kind: 'condition', question: id, branches: [{ id: `${id}a`, label: 'Да', rule: r, steps: list(depth + 1, inPar) }, { id: `${id}b`, label: 'Нет', rule: null, steps: int(2) ? list(depth + 1, inPar) : [] }] };
      }
      if (roll === 7 && depth < 2) return { id, kind: 'parallel', join: 'all', branches: lanes(id, () => list(depth + 1, true)) };
      if (roll === 8) {
        const a = some(['money', 'moneyIn', 'number', 'calc']);
        if (a) {
          const f: FormField = { id: `f${++n}`, name: `Поле f${n}`, type: 'money', currency: 'EUR' };
          const s: Step = { id, kind: 'convert', amount: { ref: a.ref }, from: int(2) || a.kind === 'number' || a.kind === 'calc' ? { value: pick(['USD', 'EUR']) } : null, to: { value: 'EUR' }, rate: { kind: 'set', setId: null }, markup: pick([0, 3]), field: f, rateField: null };
          known(f, 'money');
          return s;
        }
      }
      if (roll === 9) return { id, kind: 'notify', who: { kind: 'starter' }, text: `Привет ${id}` };
      const [a, b] = [some(['number', 'money', 'moneyIn', 'calc']), some(['number', 'money', 'moneyIn', 'calc'])];
      const type = pick(['number', 'money', 'text']);
      const f: FormField = { id: `f${++n}`, name: `Поле f${n}`, type: type as never };
      const expr = a && b ? pick([`{${a.ref}} + {${b.ref}} * 2`, `{${a.ref}} / 3`, `если({${a.ref}} > {${b.ref}}; 1; 700)`]) : '2 * 250';
      known(f, type === 'number' ? 'calc' : type);
      return { id, kind: 'calc', field: f, expr };
    };
    const form = [...newField('number'), ...newField(pick([...TYPES]))];
    if (goods) {
      form.push({ id: 'item', name: 'Товар', type: 'link', linkBaseId: goods.id, required: true });
      known({ id: 'item.price', name: 'Цена', type: 'money', currency: 'USD' }, 'money', `data.item.${goods.f.Цена}`);
      known({ id: 'item.count', name: 'Штук', type: 'number' }, 'number', `data.item.${goods.f.Штук}`);
      known({ id: 'item.kind', name: 'Вид', type: 'list', options: goods.options }, 'list', `data.item.${goods.f.Вид}`);
    }
    return { ...emptyDef(), form, steps: list(0, false) };
  }
  /** Ответ человека: одинаковый для пробного и настоящего запуска, зависит только от поля. */
  const reply = new Map<string, Json>();
  function valueFor(f: FieldDef, id: string): Json {
    if (!reply.has(id)) {
      const v: Json = f.type === 'number' ? pick([1, 100, 500, 600.5]) : f.type === 'money' ? pick(['1', '500', '100,5', '700']) : f.type === 'currency' ? pick(['USD', 'EUR', 'USDT', 'BTC']) : f.type === 'list' ? pick(f.options!).id
        : f.type === 'date' ? pick(['2026-06-15', '2026-06-16', '2026-01-01']) : f.type === 'datetime' ? pick(['2026-06-15T00:00:00.000Z', '2026-06-15T22:00:00.000Z', '2026-06-14T20:00:00.000Z']) : f.type === 'bool' ? pick([true, false]) : pick(['Первый', 'второй', 'просто']);
      reply.set(id, !f.required && int(5) === 0 ? null : v);
    }
    return reply.get(id)!;
  }
  /** Решение на подтверждении: отказывают на трети шагов со своей веткой. */
  const agrees = (step: Step): boolean => {
    if (step.kind !== 'approval' || !step.branches) return true;
    if (!reply.has(step.id)) reply.set(step.id, int(3) > 0);
    return reply.get(step.id) === true;
  };

  const access = (await loadUser(t.sql, t.admin.id))!.access;
  const wrong: string[] = [];
  let ran = 0;
  let refused = 0;
  let last: ProcessDef | null = null;
  for (let k = 0; k < o.count; k++) {
    const own = seed;
    reply.clear();
    const raw = makeDef(5);
    last = raw;
    const p = await draft(t, raw);
    const pub = await t.admin.post(`/processes/${p.id}/publish`, { rev: 1 });
    if (pub.status !== 200) { if (process.env.SHOW) console.log('не публикуется', JSON.stringify(pub.body.error.fields)); continue; }
    ran++;
    const [{ def }] = await t.sql<{ def: ProcessDef }[]>`select def from process_versions where process_id = ${p.id} and version = 1`;
    const item = goods ? await goods.add({ Товар: `Товар ${k}`, Цена: pick(['1', '500', '700']), Штук: pick([1, 100, 500]), ...(int(4) ? { Вид: pick(goods.options).id } : {}) }) : null;
    if (item) reply.set('item', [item]);
    const row = item ? await loadRow(t.sql, item) : null;
    const world = await loadWorld(t.sql, access, p.id);
    const w: RunWorld = {
      def, values: processValues(def, world), env: exprEnv, show: shown, calculator: world.calculator,
      ...(row ? { row: (baseId: string, id: string) => (id === item && baseId === row.baseId ? Object.fromEntries(Object.values(goods!.f).map((f) => [f, rowValue(row, f) ?? null])) : null) } : {}),
    };
    // Пробный.
    let s = startRun(w);
    const path: string[] = [];
    let stopped: string | null = null;
    for (let i = 0; s.current && i < 200; i++) {
      const id = s.current;
      const step = id === 'start' ? null : locate(def.steps, id)!.step;
      const form = id === 'start' ? def.form : formOf(step!);
      const values: RowData = { ...defaults(w, s) };
      const near: RowData = {};
      for (const f of [...form].sort((a, b) => Number(b.type === 'currency') - Number(a.type === 'currency'))) {
        const v = valueFor(f, f.id);
        if (v === null) { values[`data.${f.id}`] = null; continue; }
        near[f.id] = v;
        const r = parseValue(f, v, near);
        assert.ok(r.ok);
        values[`data.${f.id}`] = r.value ?? null;
        near[f.id] = r.value ?? null;
      }
      // Все задачи делает один человек.
      if (step && (step.kind === 'task' || step.kind === 'approval')) values[`step.${id}.@by`] = t.admin.id;
      if (step) path.push(id);
      if (step && choices(step, { ...s.values, ...values }, w).length) { stopped = `выбор ${id}`; break; }
      s = advance(s, w, { values, reject: step ? !agrees(step) : false });
      const note = s.log.at(-1)?.note ?? '';
      if (/остановится/.test(note)) { stopped = `${id}: ${note}`; break; }
    }
    // Настоящий.
    const st = await t.admin.post(`/processes/${p.id}/start`, { data: Object.fromEntries(def.form.map((f) => [f.id, valueFor(f, f.id)])) });
    if (st.status !== 200) { wrong.push(`seed ${own}: запуск ${JSON.stringify(st.body)}`); continue; }
    const rid = st.body.requestId;
    for (let i = 0; i < 200; i++) {
      const open = await t.sql<{ id: string; step_id: string; kind: string }[]>`select id, step_id, kind from tasks where request_id = ${rid} and status = 'open'`;
      if (!open.length) break;
      const order = allSteps(def.steps).map((z) => z.id);
      const x = [...open].sort((a, b) => order.indexOf(a.step_id) - order.indexOf(b.step_id))[0];
      const step = locate(def.steps, x.step_id)!.step;
      const data = Object.fromEntries(formOf(step).map((f) => [f.id, valueFor(f, f.id)]));
      const yes = agrees(step);
      const r = await t.admin.post(`/tasks/${x.id}/${x.kind === 'task' ? 'complete' : 'decide'}`, x.kind === 'task' ? { data } : { ok: yes, comment: yes ? '' : 'Нет', data });
      if (r.status !== 200) { wrong.push(`seed ${own}: ${x.step_id} ${JSON.stringify(r.body)}`); break; }
    }
    const [q] = await t.sql<{ status: string; error: string; data: RowData; state: any }[]>`select status, error, data, state from requests where id = ${rid}`;
    const went = Object.keys(q.state.visits).sort();
    const dry = [...new Set(path)].sort();
    const errStep = q.state.tokens.find((x: any) => x.wait === 'error')?.step;
    const say = (text: string) => wrong.push(`seed ${own}: ${text}`);
    if (stopped?.startsWith('выбор')) { say(`пробный не смог решить: ${stopped}`); continue; }
    if (!!stopped !== (q.status === 'error')) { say(`пробный ${stopped ?? 'дошёл'} / настоящий ${q.status} ${errStep ?? ''} ${q.error ?? ''}`); continue; }
    if (stopped) continue;
    if (!!s.failed !== (q.status === 'failed')) { say(`конец: пробный ${s.failed ? 'отказ' : 'успех'} «${s.result}» / настоящий ${q.status}`); continue; }
    if (s.failed) refused++;
    // Отказ закрывает заявку, когда соседняя ветка уже начала работу: пробный запуск проходит ветки по очереди и до неё не дошёл.
    const partly = s.failed && allSteps(def.steps).some((x) => x.kind === 'parallel');
    if (partly ? dry.some((x) => !went.includes(x)) : dry.join() !== went.join()) { say(`путь: пробный ${dry} / настоящий ${went}; лишнее ${JSON.stringify(allSteps(def.steps).filter((x) => x.kind === 'condition').map((x) => [x.id, (x as any).branches[0].rule.items[0]]))} data=${JSON.stringify(q.data)}`); continue; }
    const been = new Set(dry);
    for (const f of [...def.form, ...allSteps(def.steps).filter((x) => !partly || been.has(x.id)).flatMap((x) => ('field' in x && x.field ? [x.field as FormField] : formOf(x)))]) {
      const [a, b] = [s.values[`data.${f.id}`] ?? null, q.data[f.id] ?? null];
      if (JSON.stringify(a) !== JSON.stringify(b)) say(`поле ${f.id} ${f.type}: пробный ${JSON.stringify(a)} / настоящий ${JSON.stringify(b)} ← ${JSON.stringify(allSteps(def.steps).find((x) => 'field' in x && (x.field as any)?.id === f.id))} data=${JSON.stringify(q.data)}`);
    }
    if (goods && item && !partly) {
      const now = await loadRow(t.sql, item);
      const seen = { ...row!.data, ...s.rows?.[item] };
      for (const f of [goods.f.Штук, goods.f.Вид]) if (JSON.stringify(seen[f] ?? null) !== JSON.stringify(now.data[f] ?? null)) say(`строка, поле ${f}: пробный ${JSON.stringify(seen[f] ?? null)} / настоящий ${JSON.stringify(now.data[f] ?? null)}`);
    }
  }
  if (process.env.SHOW) { const show = (l: Step[], pad = ''): string => l.map((s: any) => `${pad}${s.id} ${s.kind} ${s.form?.map((f: any) => f.id).join() ?? ''} ${s.field?.id ?? ''} ${s.expr ?? ''} ${s.amount ? JSON.stringify(s.amount) : ''} ${s.branches ? JSON.stringify(s.branches[0].rule?.items[0] ?? '') : ''} ${s.afterReject ?? ''}\n${(s.branches ?? []).map((b: any) => `${pad} [${b.label}]\n${show(b.steps, `${pad}  `)}`).join('')}`).join(''); console.log(show(last!.steps)); }
  return { ran, refused, wrong };
}
