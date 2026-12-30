// Случайные процессы с ветками, возвратами, обходом строк, паузами и вложенными процессами: что бы ни пропустила публикация,
// заявка в каждый миг чего-то ждёт и ни одна задача не остаётся без заявки. Больше процессов: COUNT=200 SEED=5 node --test …
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { everything } from '@crm/shared/fields';
import { emptyDef, type FormField, type ProcessDef, type Step } from '@crm/shared/process';
import { allSteps, formOf, locate } from '@crm/shared/tree';
import { testApp, type TestApp, draft, makeBase, turn, until } from './bricks-kit.ts';

let t: TestApp;
let baseId = '';
const blocks: string[] = [];
before(async () => {
  t = await testApp();
  const b = await makeBase(t, { Имя: { type: 'text' } });
  baseId = b.id;
  await b.add({ Имя: 'а' });
  await b.add({ Имя: 'б' });
});
after(() => t?.close());

const first = Number(process.env.SEED ?? 1);
let seed = first;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const int = (n: number) => Math.floor(rnd() * n);
const pick = <T,>(l: T[]): T => l[int(l.length)];

function makeDef(block: boolean): ProcessDef {
  let n = 0;
  const done: string[] = [];
  const me = { kind: 'starter' } as const;
  const choice = (id: string): FormField[] => [{ id: `f_${id}`, name: `Поле ${id}`, type: 'number', required: true }];
  const list = (depth: number, loop: boolean, most: number): Step[] => Array.from({ length: 1 + int(most) }, () => step(depth, loop)).flat();
  const ask = (): [Step, string] => { const id = `s${++n}`; done.push(id); return [{ id, kind: 'task', who: me, action: id, form: choice(id), due: null, late: 'remind', watchers: [] }, `data.f_${id}`]; };
  const step = (depth: number, loop: boolean): Step[] => {
    const id = `s${++n}`;
    if (loop) {
      if (int(3) || !blocks.length) return [{ id, kind: 'calc', field: { id: `f_${id}`, name: id, type: 'number' }, expr: '1' }];
      return [{ id, kind: 'subprocess', processId: pick(blocks), inputs: [], wait: !!int(2) }];
    }
    const roll = int(14);
    if (roll < 3) return [ask()[0]];
    if (roll === 3) { const reject = int(2) && done.length ? pick(done) : null; done.push(id); return [{ id, kind: 'approval', who: me, action: id, form: [], mode: 'one', due: null, reject, watchers: [] }]; }
    if (roll < 7 && depth < 4) return [{ id, kind: 'parallel', join: pick(['all', 'first']), branches: Array.from({ length: 2 + int(2) }, (_, i) => ({ id: `${id}_${i}`, label: `Ветка ${i}`, rule: null, steps: list(depth + 1, false, 3) })) }];
    if (roll < 10) {
      const [q, ref] = ask();
      const rule = { match: 'all' as const, items: [{ id: 'c', field: ref, op: 'eq' as const, value: 1 }] };
      const end = int(4);
      const yes: Step[] = end === 0 && done.length ? [{ id: `${id}g`, kind: 'goto', target: pick(done) }] : end === 1 ? [{ id: `${id}e`, kind: 'end', outcome: pick(['ok', 'fail']), label: 'Всё' }] : depth < 4 ? list(depth + 1, false, 2) : [];
      return [q, { id, kind: 'condition', question: id, branches: [{ id: `${id}y`, label: 'Да', rule, steps: yes }, { id: `${id}n`, label: 'Нет', rule: null, steps: int(2) && depth < 4 ? list(depth + 1, false, 2) : [] }] }];
    }
    if (roll === 10) return [{ id, kind: 'each', baseId, filter: everything, order: 'old', limit: 10, sum: null, branches: [{ id: `${id}_b`, label: 'Строка', rule: null, steps: list(depth, true, 2) }] }];
    if (roll === 11) return [{ id, kind: 'wait', mode: 'time', due: { n: 1, unit: 'min' }, until: null, filter: everything }];
    if (roll === 12 && blocks.length) return [{ id, kind: 'subprocess', processId: pick(blocks), inputs: [], wait: !!int(3) }];
    return [{ id, kind: 'calc', field: { id: `f_${id}`, name: id, type: 'number' }, expr: '1' }];
  };
  return { ...emptyDef(), steps: list(block ? 2 : 0, false, block ? 2 : 5) };
}

interface Raw { id: string; status: string; error: string | null; state: { tokens: { id: number; step: string; visit: number; wait?: string; child?: string; error?: string }[] } }
/** Чего не хватает заявке, чтобы когда-нибудь пойти дальше. */
async function stuck(id: string, def: ProcessDef): Promise<string[]> {
  const [r] = await t.sql<Raw[]>`select id, status, error, state from requests where id = ${id}`;
  const tasks = await t.sql<{ step_id: string; visit: number }[]>`select step_id, visit from tasks where request_id = ${id} and status = 'open'`;
  const timers = await t.sql<{ step_id: string; visit: number; kind: string }[]>`select step_id, visit, kind from timers where request_id = ${id} and done_at is null`;
  const out: string[] = [];
  const open = r.status === 'active' || r.status === 'error';
  if (!open) {
    if (tasks.length || timers.length) out.push(`закрыта, а остались задачи ${JSON.stringify(tasks)} и таймеры ${JSON.stringify(timers)}`);
    // Запущенные «не ждать» живут сами по себе, остальные без основной заявки не нужны никому.
    const free = new Set(allSteps(def.steps).flatMap((s) => (s.kind === 'subprocess' && !s.wait ? [s.processId] : [])));
    const kids = await t.sql`select process_id from requests where parent_id = ${id} and status in ('active', 'error')`;
    if (kids.some((x) => !free.has(x.process_id))) out.push('закрыта, а вложенные идут');
    return out;
  }
  if (r.error) out.push(`ошибка: ${r.error}`);
  if (!r.state.tokens.length) out.push('идёт, а на схеме её нигде нет');
  const has = (l: { step_id: string; visit: number }[], x: { step: string; visit: number }) => l.some((y) => y.step_id === x.step && y.visit === x.visit);
  for (const x of r.state.tokens) {
    if (x.wait === 'task' || x.wait === 'approval' ? !has(tasks, x) : x.wait === 'time' ? !has(timers, x) : !x.wait) out.push(`${x.step} ничего не ждёт: ${x.wait}`);
    if (x.wait === 'child') { const [c] = await t.sql`select status from requests where id = ${x.child!}`; if (c?.status !== 'active') out.push(`${x.step} ждёт вложенную, а она ${c?.status}`); }
    if (x.wait === 'each') { const [c] = await t.sql`select count(*)::int as n from each_passes p join each_rows r on r.pass_id = p.id where p.request_id = ${id} and p.step_id = ${x.step} and p.visit = ${x.visit} and r.status in ('wait', 'busy', 'child')`; if (!c.n) out.push(`${x.step} ждёт обхода, а ждать нечего`); }
  }
  for (const x of tasks) if (!r.state.tokens.some((y) => y.step === x.step_id && y.visit === x.visit)) out.push(`задача ${x.step_id} осталась без места на схеме`);
  return out;
}

test('ни одна заявка не застревает', async () => {
  const count = Number(process.env.COUNT ?? 25);
  const wrong: string[] = [];
  const kinds = new Map<string, number>();
  let published = 0;
  let finished = 0;
  for (let k = 0; k < count + 3; k++) {
    const own = seed;
    const def = makeDef(k < 3);
    const p = await draft(t, def);
    const pub = await t.admin.post(`/processes/${p.id}/publish`, { rev: 1 });
    if (pub.status !== 200) { const why = String(Object.values(pub.body.error?.fields ?? { x: pub.body.error?.message })[0]); kinds.set(why, (kinds.get(why) ?? 0) + 1); continue; }
    await turn(t);
    if (k < 3) { blocks.push(p.id); continue; }
    published++;
    if (process.env.SHOW) console.log(new Date().toISOString(), own);
    const st = await t.admin.post(`/processes/${p.id}/start`, { data: {} });
    if (st.status !== 200) { wrong.push(`${own}: не запустилась ${JSON.stringify(st.body)}`); continue; }
    const id = st.body.requestId as string;
    // Строка обхода может ждать вложенную заявку, а та человека: тогда обход закончится после ответа.
    const calm = () => until(t, 'обходы закончились', async () => {
      await t.sql`update timers set fire_at = now() where kind = 'time' and done_at is null and ${rnd()} < 0.5`;
      return !(await t.sql`select 1 from requests r, jsonb_array_elements(r.state -> 'tokens') x where r.id = ${id} and r.status = 'active' and x ->> 'wait' = 'each'`).length;
    }, 5).catch(() => {});
    for (let i = 0; i < 50; i++) {
      await calm();
      const bad = await stuck(id, def);
      if (bad.length) { wrong.push(`${own}: ${bad.join('; ')}`); break; }
      // Задачи самой заявки и вложенных в неё.
      const open = await t.sql<{ id: string; kind: string; step_id: string; def: ProcessDef }[]>`with recursive all_of as (select ${id}::uuid as id union select r.id from requests r join all_of a on r.parent_id = a.id)
        select t.id, t.kind, t.step_id, v.def from tasks t join all_of a on a.id = t.request_id join requests r on r.id = t.request_id join process_versions v on v.process_id = r.process_id and v.version = r.version where t.status = 'open' order by t.created_at, t.id`;
      if (!open.length) {
        const [{ status }] = await t.sql`select status from requests where id = ${id}`;
        if (status !== 'active') { finished++; break; }
        continue;
      }
      const x = pick([...open]);
      const data = Object.fromEntries(formOf(locate(x.def.steps, x.step_id)!.step).map((f) => [f.id, int(3) === 0 && i < 30 ? 1 : 2]));
      const r = await t.admin.post(`/tasks/${x.id}/${x.kind === 'task' ? 'complete' : 'decide'}`, x.kind === 'task' ? { data } : { ok: !!int(4) || i > 30, comment: 'так', data });
      if (r.status !== 200) { wrong.push(`${own}: ответ на ${x.step_id}: ${JSON.stringify(r.body)}`); break; }
    }
  }
  if (process.env.COUNT) console.log(`опубликовано ${published} из ${count}, дошли до конца ${finished}`, [...kinds]);
  if (process.env.SHOW) for (const x of wrong) console.log(x.slice(0, 900));
  assert.deepEqual(wrong, [], `зерно ${first}`);
  assert.ok(published > count / 3, `опубликовано мало: ${published}, ${JSON.stringify([...kinds])}`);
});
