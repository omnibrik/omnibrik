// Шаг «Инструмент сервиса»: значения заявки становятся аргументами, ответ сервиса становится полями.
import type { Obj } from '@crm/shared/config/doc';
import { calc, exprRefs } from '@crm/shared/expr';
import { isSecretRef, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { textRefs, type Ref, type ToolStep } from '@crm/shared/process';
import { toolArgs, toolFields, type ToolInfo } from '@crm/shared/service';
import { locate } from '@crm/shared/tree';
import { config } from '../../config.ts';
import { AppError, bad } from '../../core/errors.ts';
import { outside, Waits, type Exit } from '../../core/outside.ts';
import { exprEnv } from '../../core/rates.ts';
import type { Sql } from '../../db.ts';
import { loadDef } from '../engine/defs.ts';
import { asksOf, fillJson, outward, pickPath, placePaths } from '../engine/http.ts';
import type { Run, Token } from '../engine/run.ts';
import { callTool, type ToolAnswer } from './mcp.ts';
import { needGiven, outsideQueue, settle } from './queue.ts';
import { needTool } from './store.ts';

interface Task {
  args: Obj;
}

const refsOf = (step: ToolStep): Ref[] =>
  [...new Set(step.inputs.flatMap((x) => ('text' in x ? textRefs(x.text) : 'ref' in x.value ? [x.value.ref] : 'expr' in x.value ? exprRefs(x.value.expr) : [])))];

/** Собирает аргументы. get: значение по ссылке, expr: результат формулы. */
function argsFrom(tool: ToolInfo, step: ToolStep, get: (ref: Ref) => Json, expr: (text: string) => Json): Obj {
  const fields = toolFields(tool.input);
  const given = new Map<string, Json>();
  for (const x of step.inputs) {
    const field = fields.find((f) => f.path === x.path);
    if (!field) throw bad(tr('Сервис больше не принимает поле «{name}»', { name: x.path }));
    if ('text' in x) {
      const plain = (v: Json) => (v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
      given.set(x.path, field.kind === 'json' ? fillJson(x.text, get, '') : x.text.replace(/\{\{([^{}]+)\}\}/g, (_, ref: string) => plain(get(ref.trim()))));
    } else given.set(x.path, 'ref' in x.value ? get(x.value.ref) : 'expr' in x.value ? expr(x.value.expr) : x.value.value);
  }
  const { args, errors } = toolArgs(fields, given);
  const [first] = Object.values(errors);
  if (first) throw bad(first, errors);
  return args;
}

export async function queueTool(run: Run, token: Token, step: ToolStep): Promise<void> {
  const { tool } = await needTool(run.db, step.connectionId, step.tool);
  const refs = refsOf(step);
  await needGiven(run, step.connectionId!, refs);
  const values = new Map<Ref, Json>();
  for (const ref of refs) {
    const t = outward(run.values.look(ref));
    if (isSecretRef(t.value)) throw bad(tr('Секрет «{name}» наружу не передаётся. Уберите его из шага', { name: t.field?.name ?? ref }));
    values.set(ref, t.field?.type === 'multi' ? (Array.isArray(t.value) ? t.value : []).map((id) => t.field!.options?.find((o) => o.id === id)?.label ?? id) : await run.values.plain(t, true));
  }
  const args = argsFrom(tool, step, (ref) => values.get(ref) ?? null, (text) => run.values.calc(text));
  token.wait = 'tool';
  await run.timer(token, 'tool', new Date(), { args });
}

/** Берёт значение из ответа. Сервис без описания ответа присылает просто текст: он лежит под именем text. */
const pick = (answer: ToolAnswer, path: string): Json | undefined => pickPath(answer.data, path) ?? (path.trim() === 'text' ? answer.text : undefined);

/** Описание вызова и его ответ для пробной копии. */
const exitOf = (service: string, step: ToolStep, title: string, args: Obj): Exit => ({ kind: 'tool', to: `${service}: ${title}`, title: step.title ?? '', body: JSON.stringify(args, null, 2), ask: asksOf(step.save) });
const fake = (values: Record<string, Json>): ToolAnswer => ({ data: placePaths(values), text: tr('Пробная копия: наружу ничего не отправлено') });

async function save(run: Run, token: Token, step: ToolStep, answer: ToolAnswer, service: string, title: string): Promise<void> {
  const next: RowData = {};
  for (const { path, field } of [...step.save].sort((a, b) => Number(b.field.type === 'currency') - Number(a.field.type === 'currency'))) {
    const raw = pick(answer, path);
    const value = await run.values.convert({ value: typeof raw === 'object' && raw !== null && field.type !== 'multi' ? JSON.stringify(raw) : raw }, field, { ...run.data, ...next });
    if (value === undefined && field.required) throw bad(tr('В ответе сервиса нет значения «{name}» ({path})', { name: field.name, path }));
    next[field.id] = value ?? null;
  }
  run.setData(next);
  run.steps[step.id] = { status: 'done', called: true };
  await run.log('tool', config.sandbox ? tr('Пробная копия: сервис «{name}» не вызывался, ответ вымышленный', { name: service }) : tr('Сервис «{name}» выполнил «{tool}»', { name: service, tool: title }), { stepId: step.id });
  await run.leave(token);
}

export const toolQueue = outsideQueue<Task>('tool', 10, '4 minutes', async (sql, job) => {
  const step = locate((await loadDef(sql, job.process_id, job.version)).steps, job.step_id)?.step as ToolStep | undefined;
  let answer: ToolAnswer | null = null;
  let error: string | null = null;
  let service = '';
  let title = '';
  try {
    if (step?.kind !== 'tool') throw bad('Шага, на котором стояла заявка, нет в процессе');
    const { connection, tool } = await needTool(sql, step.connectionId, step.tool);
    service = connection.name;
    title = tool.title;
    // Сервер остановился посреди вызова. Повторить сам он не может: сервис мог уже всё сделать.
    if (job.payload.started && tool.changes) throw bad('Связь прервалась во время запроса, и неизвестно, получил ли его сервис. Проверьте это и нажмите «Повторить»');
    answer = await outside(sql, { ...exitOf(service, step, title, job.payload.args), requestId: job.request_id, timer: job.id, place: `${job.process_id}/${job.step_id}` }, () => callTool(sql, connection, step.tool, job.payload.args, step.seconds), fake);
  } catch (e) {
    if (e instanceof Waits) return;
    if (!(e instanceof AppError)) throw e;
    error = e.message;
  }
  await settle(sql, job, 'tool', async (run, token) => {
    const step = run.step(job.step_id) as ToolStep;
    const stop = step.onError === 'stop';
    if (error === null) {
      const work = () => save(run, token, step, answer!, service, title);
      if (stop) return run.guard(token, work);
      try {
        return await run.trial(work);
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        error = e.message;
      }
    }
    // После отката точки сохранения метка в памяти уже другая.
    const live = run.state.tokens.find((t) => t.id === token.id)!;
    if (stop) return run.fail(live, error);
    run.steps[step.id] = { status: 'failed', called: false };
    await run.log('note', tr('Сервис не выполнил запрос, заявка идёт дальше. Причина: {error}', { error }), { stepId: step.id });
    await run.leave(live);
  });
});

/** «Попробовать» в конструкторе: настоящий вызов на значениях, которые вписал автор. */
export async function tryTool(sql: Sql, step: ToolStep, values: Record<string, Json>): Promise<{ text: string; saved: { name: string; path: string; value: Json }[] }> {
  const { connection, tool } = await needTool(sql, step.connectionId, step.tool);
  const get = (ref: Ref): Json => (Object.hasOwn(values, ref) ? values[ref] : null);
  const args = argsFrom(tool, step, get, (text) => calc(text, get, undefined, exprEnv));
  const answer = await outside(sql, exitOf(connection.name, step, tool.title, args), () => callTool(sql, connection, step.tool, args, step.seconds), fake);
  if (config.sandbox) return { text: answer.text, saved: step.save.map((s) => ({ name: s.field.name, path: s.path, value: pick(answer, s.path) ?? null })) };
  return { text: (typeof answer.data === 'object' && answer.data !== null && !('text' in answer.data && Object.keys(answer.data).length === 1) ? JSON.stringify(answer.data, null, 2) : answer.text).slice(0, 5000), saved: step.save.map((s) => ({ name: s.field.name, path: s.path, value: pick(answer, s.path) ?? null })) };
}
