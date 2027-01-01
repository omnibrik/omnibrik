// Шаги процессов и каналы переписки, которые приносят модули. Движок и «Переписка» видят их так же, как свои.
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { isSecretRef, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { tr, under } from '@crm/shared/i18n';
import { say, type PluginChannel, type PluginField, type PluginStep } from '@crm/shared/plugin';
import type { ActionStep, Operand } from '@crm/shared/process';
import { exprRefs } from '@crm/shared/expr';
import { locate } from '@crm/shared/tree';
import { config } from '../../config.ts';
import { registerAction, removeAction } from '../../core/actions.ts';
import type { Act } from '../../core/channel-acts.ts';
import { ChannelError, registerChannel, removeChannel, type Outgoing, type Sent } from '../../core/channels.ts';
import { AppError, bad, missing } from '../../core/errors.ts';
import { companyLang } from '../../core/lang.ts';
import { newToken } from '../../core/security.ts';
import type { Sql } from '../../db.ts';
import { outsideQueue, settle, type Job } from '../connections/queue.ts';
import { loadDef } from '../engine/defs.ts';
import { outward } from '../engine/http.ts';
import type { Run, Token } from '../engine/run.ts';
import { stepName } from '../engine/steps.ts';
import { seesPersonal } from './rights.ts';
import { execute, lostAfter, note, type Work } from './runner.ts';
import { plugin, type Live } from './store.ts';

export const actionId = (code: string, step: string): string => `${code}:${step}`;
export const channelId = (code: string, channel: string): string => `${code}:${channel}`;
export const splitId = (id: string): [code: string, own: string] => [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];

export const fieldOf = (f: PluginField): FieldDef => ({ id: f.id, name: say(f.name), type: f.type, ...(f.required ? { required: true } : {}), ...(f.hint ? { hint: say(f.hint) } : {}), ...(f.options ? { options: f.options.map((o) => ({ ...o, label: say(o.label) })) } : {}), ...(f.currency ? { currency: f.currency } : {}) });

interface Task {
  input: Record<string, Json>;
  /** Номер запуска: повтор того же запуска не сделает то же второй раз. */
  run: string;
  /** Отпечаток адреса, на который программа разработчика пришлёт результат. */
  answer?: string;
}
const refsOf = (o: Operand): string[] => ('ref' in o ? [o.ref] : 'expr' in o ? exprRefs(o.expr) : []);

async function queueStep(p: Live, s: PluginStep, run: Run, token: Token, step: ActionStep, inputs: Record<string, Json | undefined>): Promise<void> {
  const open = seesPersonal(p);
  for (const o of Object.values(step.inputs)) for (const ref of refsOf(o)) {
    const { field, value } = run.values.look(ref);
    // Публикация это уже проверила, но поле могли сделать личным позже.
    if (isSecretRef(value)) throw bad(tr('Секрет «{name}» модулю не передаётся. Уберите его из шага', { name: field?.name ?? ref }));
    if (field?.personal && !open) throw bad(tr('«{name}»: личные данные, а у модуля «{module}» нет права их видеть', { name: field.name, module: p.name }));
  }
  /** Автор процесса закрыл поле для других сервисов и модулей. */
  const closed = (id: string) => (step.inputs[id] ? refsOf(step.inputs[id]) : []).some((ref) => { const t = run.values.look(ref); return outward(t).value !== t.value; });
  const input: [string, Json][] = [];
  for (const f of s.inputs.map(fieldOf)) input.push([f.id, closed(f.id) ? null : await run.values.plain({ value: inputs[f.id], field: f, data: inputs as RowData }, true)]);
  token.wait = 'module';
  await run.timer(token, 'module', new Date(), { input: Object.fromEntries(input), run: randomUUID() } satisfies Task);
}

/** Приводит то, что вернула функция, к типам выходов. Лишнее отбрасывается. */
async function save(run: Run, token: Token, s: PluginStep, value: Json, name: string): Promise<void> {
  if (s.outputs.length && (typeof value !== 'object' || value === null || Array.isArray(value))) throw bad('Модуль должен вернуть объект с результатами шага');
  const got = (value ?? {}) as Record<string, Json>;
  const out: RowData = {};
  for (const f of s.outputs.map(fieldOf)) {
    const raw = Object.hasOwn(got, f.id) ? got[f.id] : undefined;
    const ready = await run.values.convert({ value: typeof raw === 'object' && raw !== null && f.type !== 'multi' && f.type !== 'file' ? JSON.stringify(raw) : raw }, f, out);
    if (ready === undefined && f.required) throw bad(tr('Модуль не вернул обязательное значение «{name}»', { name: f.name }));
    out[f.id] = ready ?? null;
  }
  run.steps[token.step] = out;
  await run.log('action', tr('Модуль выполнил «{name}»', { name }), { stepId: token.step });
  await run.leave(token);
}

type Result = { value: Json } | { error: string };
async function finish(sql: Sql, job: Job<Task>, r: Result): Promise<void> {
  await settle(sql, job, 'module', async (run, token) => {
    if ('error' in r) return run.fail(token, r.error);
    const step = run.step(job.step_id) as ActionStep;
    const [code, own] = splitId(step.action);
    const s = plugin(code)?.file.steps.find((x) => x.id === own);
    if (!s) return run.fail(token, tr('Этого шага в новой версии модуля больше нет. Поправьте процесс'));
    await run.guard(token, () => save(run, token, s, r.value, say(s.name)));
  });
}

let host: FastifyInstance | null = null;
export const stepQueue = outsideQueue<Task>('module', 10, () => `${lostAfter()} seconds`, async (sql, job) => {
  if (job.payload.answer) return finish(sql, job, { error: tr('Программа модуля приняла запрос, но так и не прислала результат') });
  const step = locate((await loadDef(sql, job.process_id, job.version)).steps, job.step_id)?.step;
  if (step?.kind !== 'action') return finish(sql, job, { error: tr('Шага, на котором стояла заявка, нет в процессе') });
  const [code, own] = splitId(step.action);
  const p = plugin(code);
  const s = p?.file.steps.find((x) => x.id === own);
  const off = !p || !s ? tr('Этого шага в новой версии модуля больше нет. Поправьте процесс') : offReason(p);
  if (off) return finish(sql, job, { error: off });
  const answer = 'url' in s!.run ? newToken() : null;
  const work: Work = {
    kind: 'step', title: stepName(step), handler: s!.run, id: job.payload.run,
    input: { step: s!.id, input: job.payload.input, request: job.request_id, process: job.process_id, ...(answer ? { answer: `${config.publicUrl}/api/modules/answer/${job.id}-${answer}` } : {}) },
  };
  try {
    // Адрес для ответа должен работать раньше, чем программа его получит.
    if (answer) await sql`update timers set payload = payload || ${sql.json({ hash: hashOf(answer) })} where id = ${job.id}`;
    // Коду нужны сами значения входов, а остальное лежит рядом в crm.
    const r = await execute(host!, p!, 'fn' in s!.run || 'tool' in s!.run ? { ...work, input: job.payload.input } : work);
    await note(sql, p!, work, r);
    if (r.later) {
      await sql`update timers set fire_at = now() + make_interval(secs => ${s!.waitHours * 3600}), payload = payload || '{"answer": "waits"}' where id = ${job.id} and done_at is null`;
      return;
    }
    await finish(sql, job, r.error ? { error: r.error.own ? r.error.text : tr('Модуль «{name}» не справился: {text}', { name: p!.name, text: r.error.text }) } : { value: r.value });
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    if (e.code === 'busy' || e.code === 'limit') return void (await sql`update timers set fire_at = now() + ${e.code === 'busy' ? '3 seconds' : '1 minute'}::interval where id = ${job.id} and done_at is null`);
    await finish(sql, job, { error: e.message });
  }
});
const hashOf = (token: string) => createHash('sha256').update(token).digest('base64url');

/** Программа разработчика прислала результат шага. */
export async function answerStep(sql: Sql, key: string, body: { output?: Json; error?: string }): Promise<void> {
  const [id, token] = [key.slice(0, key.indexOf('-')), key.slice(key.indexOf('-') + 1)];
  const [t] = /^\d{1,18}$/.test(id) ? await sql<Job<Task & { hash?: string }>[]>`select t.id, t.request_id, t.item_id, t.step_id, t.visit, t.payload, r.process_id, r.version from timers t join requests r on r.id = t.request_id where t.id = ${id} and t.kind = 'module' and t.done_at is null` : [];
  if (!t || !token || t.payload.hash !== hashOf(token)) throw missing('Этого ответа уже никто не ждёт');
  await finish(sql, t, body.error ? { error: body.error.slice(0, 1000) } : { value: body.output ?? {} });
}

// ——— Регистрация ———

export const offReason = (p: Live): string | undefined =>
  p.state === 'on' ? undefined : p.state === 'removed' ? tr('Модуль «{name}» удалён, поэтому шаг выполнить некому. Поставьте модуль снова или уберите шаг', { name: p.name }) : tr('Модуль «{name}» выключен, поэтому шаг выполнить некому. Включите его в «Настройках», «Модули»', { name: p.name });

let actions: string[] = [];
let channels: string[] = [];
/** Название шага и канала одно на всех, поэтому оно на языке компании, а не того, кто последним менял модули. */
export const registerAll = (app: FastifyInstance, list: Live[]): void => under(companyLang(), () => declareAll(app, list));
function declareAll(app: FastifyInstance, list: Live[]): void {
  host = app;
  const [oldActions, oldChannels] = [actions, channels];
  actions = [];
  channels = [];
  for (const p of list) {
    for (const s of p.file.steps) {
      const id = actionId(p.code, s.id);
      actions.push(id);
      registerAction({
        id, name: say(s.name), about: s.about ? say(s.about) : tr('Шаг модуля «{name}»', { name: p.name }), cap: 'processes', inputs: s.inputs.map(fieldOf), outputs: s.outputs.map(fieldOf), off: offReason(p),
        noPersonal: !seesPersonal(p),
        run: async () => { throw new Error('Шаг модуля идёт через очередь'); },
        later: (run, token, step, inputs) => queueStep(p, s, run, token, step, inputs),
      });
    }
    if (p.state !== 'on') continue;
    for (const c of p.file.channels) {
      const id = channelId(p.code, c.id);
      channels.push(id);
      registerChannel({
        id, name: say(c.name), icon: c.icon, address: c.address, first: c.first, limits: { text: c.text, files: c.files, fileSize: 25 * 1024 * 1024 },
        ...(c.send ? { send: (m) => send(app, p.code, c.id, m) } : {}), ...(c.act ? { acts: c.acts ?? {}, act: (a) => change(app, p.code, c.id, a) } : {}),
        ...(c.note ? { note: say(c.note) } : {}), oneByOne: c.oneByOne, ...(c.firstBy ? { firstBy: c.firstBy } : {}), ...(c.replyHours ? { replyHours: c.replyHours } : {}), ...(c.reactions?.length ? { reactions: c.reactions } : {}), ...(c.voice?.length ? { voice: c.voice } : {}),
      });
    }
  }
  for (const id of oldActions) if (!actions.includes(id)) removeAction(id);
  for (const id of oldChannels) if (!channels.includes(id)) removeChannel(id);
}

async function send(app: FastifyInstance, code: string, id: string, m: Outgoing): Promise<Sent> {
  const { p, c } = live(code, id);
  if (!c.send) throw new ChannelError(tr('Модуль этого канала выключен'), { fatal: true });
  const got = await ask(app, p, {
    kind: 'channel', title: say(c.name), handler: c.send, id: m.id,
    input: { channel: c.id, id: m.id, address: m.address, account: m.account, name: m.name, text: m.text, files: m.files.map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size })), replyTo: m.replyTo, last: m.last } as unknown as Json,
  });
  const text = (x: unknown): string | undefined => (typeof x === 'string' && x ? x.slice(0, 500) : undefined);
  const later = Number(got.later);
  return {
    externalId: text(got.externalId) ?? text(got.id) ?? null, ...(got.status === 'delivered' || got.status === 'read' ? { status: got.status } : {}), ...(later > 0 ? { later: Math.min(later, 7 * 1440) } : {}),
    ...Object.fromEntries((['address', 'label', 'name', 'phone'] as const).flatMap((k) => (text(got[k]) ? [[k, text(got[k])]] : []))),
  };
}
/** Правка, удаление, отклик, «прочитано», «печатает»: отвечать модулю нечего, хватит того, что ошибки нет. */
async function change(app: FastifyInstance, code: string, id: string, a: Act): Promise<void> {
  const { p, c } = live(code, id);
  if (!c.act) return;
  await ask(app, p, { kind: 'channel', title: say(c.name), handler: c.act, id: a.id, input: { channel: c.id, act: a.kind, id: a.id, message: a.externalId, incoming: a.incoming, address: a.address, account: a.account, text: a.text } });
}
function live(code: string, id: string): { p: Live; c: PluginChannel } {
  const p = plugin(code);
  const c = p?.file.channels.find((x) => x.id === id);
  if (!p || !c || p.state !== 'on') throw new ChannelError(tr('Модуль этого канала выключен'), { fatal: true });
  return { p, c };
}
async function ask(app: FastifyInstance, p: Live, work: Work): Promise<Record<string, unknown>> {
  let r;
  try {
    r = await execute(app, p, work);
  } catch (e) {
    throw new ChannelError(e instanceof AppError ? e.message : tr('Модуль канала не ответил'));
  }
  // «Печатает» уходит каждые несколько секунд: в отчёте о работе модуля за ним не видно было бы остального.
  if (!(work.input as { act?: string }).act?.startsWith('typing')) await note(app.sql, p, { ...work, id: randomUUID() }, { ...r, id: randomUUID() });
  // «Такого номера нет» говорит сам автор модуля, и повтор не поможет. Остальное повторится.
  if (r.error) throw new ChannelError(r.error.text, { fatal: r.error.own });
  return (r.value ?? {}) as Record<string, unknown>;
}
