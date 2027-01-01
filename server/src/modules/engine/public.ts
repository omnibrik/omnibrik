// Адреса для людей без входа в CRM и для других сервисов. Наружу уходят только форма и название.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isOpenLink, siblingsIn } from '@crm/shared/choose';
import { isBooked, outerSlot, outerStay, type FreeTimes } from '@crm/shared/slots';
import { currencyList, currencyOf, mainCurrency } from '@crm/shared/money';
import type { FormField, Step } from '@crm/shared/process';
import { tr } from '@crm/shared/i18n';
import { isCovered, isEmpty, isSecretRef, soonAsDates, type FieldDef, type Filter, type RowData } from '@crm/shared/fields';
import { eyesOf, seeOf } from '@crm/shared/sight';
import type { ExternalPage, OuterRows } from '@crm/shared/runtime';
import { locate } from '@crm/shared/tree';
import { companyZone } from '../../core/lang.ts';
import { read } from '../../core/read.ts';
import { forgetHits, tooOften, tooOftenHere } from '../../core/bus.ts';
import { AppError, bad, conflict, missing } from '../../core/errors.ts';
import { freeTimes } from '../../core/slots.ts';
import { idOf, idsOf } from '../../core/spots.ts';
import type { Db, Sql } from '../../db.ts';
import { netOf } from '../auth/attempts.ts';
import { saveFile } from '../bases/files.ts';
import { published, type Published } from './defs.ts';
import { takeAnswer } from './answer.ts';
import { handedRows, handOut } from '../guard/handout.ts';
import { outerPick, outerPicked, outerRows, sureRows, type OuterPick } from './outside.ts';
import { atomic, Run } from './run.ts';
import { seenData, Sight } from './sight.ts';
import { loadWorkdays } from './time.ts';
import { Values, type Typed } from './values.ts';
import { byName, startRequest } from './start.ts';
import { completeTask, decideTask, formValues, outerForm, settleForm, type Doer } from './tasks.ts';

/** Не больше max обращений в минуту с одного адреса или по одной ссылке, сколько бы процессов сервера ни работало. */
export function limit(key: string, max: number): void {
  if (tooOftenHere(key, max)) throw new AppError(429, 'wait', 'Слишком много запросов. Подождите минуту и повторите');
}
export const forgetLimits = forgetHits;

const MAX_FILES = 20;
/** Форму по общей ссылке заполняют многие сразу, поэтому двадцать файлов там считаются на одного посетителя, а это предел на всю форму. */
const MAX_SHARED = 300;
const token = z.string().regex(/^[\w-]{20,100}$/);
const tokenOf = (req: FastifyRequest) => {
  const t = token.safeParse((req.params as { token?: string }).token);
  if (!t.success) throw missing('Ссылка не работает. Проверьте, что скопировали её целиком');
  return t.data;
};
export const guard = (kind: string, perIp: number, perToken: number) => async (req: FastifyRequest, reply: FastifyReply) => {
  limit(`${kind}:ip:${req.ip}`, perIp);
  limit(`${kind}:token:${String((req.params as { token?: string }).token).slice(0, 100)}`, perToken);
  // Страница по секретной ссылке не должна оставаться в чужих кэшах и поисковиках.
  reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').header('x-robots-tag', 'noindex');
};

/** Настройки поля, которые нужны форме. Начальные значения со ссылками, условия и связи с базами остаются внутри. whole: форма с условиями, если в form их уже убрали. */
export const outer = (form: FormField[], data: RowData = {}, whole = form): FormField[] => {
  const list = outerForm(form);
  /** Соседнее поле, которое человек видит сам: от выбранного в нём зависит свободное время. */
  const seen = (id: string | undefined) => (list.some((f) => f.id === id && isOpenLink(f)) ? id : undefined);
  const dated = (when: Filter) => soonAsDates(when, whole, companyZone());
  return list.map(({ id, name, type, required, hint, options, currency, currencyField, resultType, showWhen, requiredWhen, slot, stay, outside, shut, onlyYes }) => {
    // Валюту могли выбрать на другом шаге. Поля с ней на этой странице нет, поэтому называем саму валюту, иначе человек увидит основную.
    const near = currencyField && list.some((f) => f.id === currencyField);
    const from = outside && siblingsIn(whole.find((f) => f.id === id)?.where, 'data').filter((x) => list.some((f) => f.id === x));
    const code = near || !currencyField ? currency : currencyOf({ currency, currencyField }, data);
    return {
      id, name, type, ...(shut ? { shut, locked: true as const } : {}), ...(required ? { required } : {}), ...(hint ? { hint } : {}), ...(options ? { options } : {}), ...(code ? { currency: code } : {}), ...(near ? { currencyField } : {}), ...(resultType ? { resultType } : {}), ...(showWhen ? { showWhen: dated(showWhen) } : {}), ...(requiredWhen ? { requiredWhen: dated(requiredWhen) } : {}), ...(slot ? { slot: outerSlot({ ...(seen(slot.by) ? { by: slot.by } : {}), ...(seen(slot.service) ? { service: slot.service } : {}) }) } : {}),
      ...(stay ? { stay: outerStay(stay.until, seen(stay.by)) } : {}), ...(type === 'link' && outside ? { outside: { show: [], ...(outside.many ? { many: true } : {}), ...(from?.length ? { near: from } : {}) } } : {}), ...(onlyYes ? { onlyYes } : {}),
    };
  });
};
const page = (p: Pick<ExternalPage, 'title' | 'mode'> & Partial<ExternalPage>): ExternalPage => ({ about: '', form: [], values: {}, currencies: currencyList(), currency: mainCurrency(), zone: companyZone(), ...p });
const only = (form: FormField[], data: RowData): RowData => Object.fromEntries(form.filter((f) => f.id in data).map((f) => [f.id, data[f.id]]));

interface Shown {
  n: number;
  name: string;
  row?: string;
  typed: Typed;
  sealedId: string | null;
}
/** Скрытые значения, которые автор процесса разрешил открыть на этой странице. Возвращённую строку уже могли выдать другому. */
export async function shownTo(run: Run, step: Step): Promise<Shown[]> {
  if (step.kind !== 'task' || !step.reveal?.length) return [];
  const back = new Set((await run.db<{ row_id: string }[]>`select row_id from issued_rows where request_id = ${run.id} group by row_id having bool_and(status = 'returned')`).map((r) => r.row_id));
  const handed = await handedRows(run.db, run.id);
  const out: Shown[] = [];
  for (const [n, ref] of step.reveal.entries()) {
    for (const { rowId, typed } of await run.values.every(ref, handed)) {
      if (!(isCovered(typed.field) || seeOf(typed.field)) || isEmpty(typed.value) || (rowId && back.has(rowId))) continue;
      out.push({ n, name: typed.field!.name, ...(rowId ? { row: rowId } : {}), typed, sealedId: isSecretRef(typed.value) ? typed.value.secret : null });
    }
  }
  return out;
}
/** Открывает одно значение и отмечает, что товар получен. */
export async function openShown(run: Run, step: Step, o: { n: number; row?: string }, note: (field: string) => string): Promise<{ value: string }> {
  await run.values.prepare(step);
  const x = (await shownTo(run, step)).find((y) => y.n === o.n && y.row === o.row);
  if (!x) throw missing('Показать это по ссылке нельзя');
  const first = x.sealedId ? await handOut(run.db, run.id, { sealedId: x.sealedId, field: x.name, way: 'page' }) : false;
  if (first) await run.log('handout', note(x.name), { stepId: step.id, userId: null });
  else if (!x.sealedId && seeOf(x.typed.field)) {
    // Поле закрыто правилом процесса, значит первое открытие остаётся в истории заявки.
    const { id } = x.typed.field!;
    const [was] = await run.db`select 1 from request_log where request_id = ${run.id} and step_id = ${step.id} and kind = 'handout' and data ->> 'field' = ${id}`;
    if (!was) await run.log('handout', tr('«{field}» открыто человеком без входа в CRM', { field: x.name }), { stepId: step.id, userId: null, data: { field: id } });
  }
  return { value: await run.values.text(x.typed, true) };
}

export async function openLink(db: Db, link: string, kind: 'link' | 'webhook'): Promise<Published> {
  const [l] = await db<{ process_id: string }[]>`select process_id from process_links where token = ${link} and active`;
  const p = l && (await published(db, l.process_id));
  if (!p || p.isBlock || p.def.start.kind !== kind) throw missing('Эта ссылка больше не работает');
  return p;
}

/** По ссылке команду никто не выбирает: процесс нескольких команд начинается у первой из них. */
export const linkTeam = (p: Published) => p.def.teams?.[0] ?? null;

export const outerAnswer = z.object({ data: z.record(z.string(), z.json()).default({}), ok: z.boolean().optional(), comment: z.string().trim().max(5000).default('') });
export const revealBody = z.object({ n: z.number().int().min(0).max(100), row: z.guid().optional() });
/** Свободное время для поля формы: у кого, с какого дня и на какие услуги (id через запятую). */
export const timesQuery = z.object({ field: z.string().min(1).max(60), who: z.guid().optional(), from: z.iso.date().optional(), service: z.string().max(2000).default('') });
export type TimesQuery = z.infer<typeof timesQuery>;

// ——— Страница задачи и запуска. Ими пользуются ссылка и кабинет клиента ———

const formStep = (run: Run, stepId: string) => {
  const step = locate(run.def.steps, stepId)?.step;
  return step?.kind === 'task' || step?.kind === 'approval' ? step : undefined;
};
export async function taskPage(sql: Sql, link: string): Promise<ExternalPage> {
  const [t] = await sql`select t.id, t.request_id, t.step_id, t.status, t.title, t.kind, r.status as request_status from tasks t join requests r on r.id = t.request_id where t.token = ${link}`;
  if (!t) throw missing('Ссылка не работает. Проверьте, что скопировали её целиком');
  const closed = page({ title: tr('Ссылка больше не работает'), mode: 'closed' });
  if (t.status !== 'open' || !['active', 'error'].includes(t.request_status)) return closed;
  return sql.begin(async (tx) => {
    const run = await Run.load(tx, t.request_id);
    const step = formStep(run, t.step_id);
    if (!step) return closed;
    await run.values.prepare(step);
    // Человек по ссылке это исполнитель шага и чаще всего сам клиент. Вписанное раньше другими он видит только по правилу поля.
    const sight = new Sight(run.def, eyesOf(run.def, `step:${step.id}`));
    sight.touch('client');
    const seen = sight.fields(settleForm(run.values, outerForm(step.form)), { own: new Set(step.form.map((f) => f.id)) });
    const form = outer(seen, run.data, step.form);
    const values = await seenData(tx, null, seen, only(form, await formValues(run.values, outerForm(step.form), run.data)));
    const hidden = (await shownTo(run, step)).map(({ n, name, row }) => ({ n, name, ...(row ? { row } : {}) }));
    const picked = await outerPicked(run.values, step.form, values);
    return page({ title: t.title, about: run.processName, form, values, mode: t.kind === 'approval' ? 'decide' : 'fill', ...(hidden.length ? { hidden } : {}), ...(Object.keys(picked).length ? { picked } : {}) });
  }) as Promise<ExternalPage>;
}
/** Открытая задача по ссылке: её форма и значения заявки. */
async function askedStep(tx: Db, t: { request_id: string; step_id: string }): Promise<{ run: Run; form: FormField[] }> {
  const run = await Run.load(tx, t.request_id);
  const step = formStep(run, t.step_id);
  if (!step) throw missing('Эта ссылка больше не работает');
  await run.values.prepare(step);
  return { run, form: step.form };
}
/** Соседние поля, от которых зависит свободное время. Что человек выбирает сам, берётся из запроса и проверяется, остальное уже решено раньше. known: что стоит в заявке или в начальных значениях. */
async function timesFor(db: Db, values: Values, form: FormField[], known: RowData, q: TimesQuery, o: { nameless: boolean; requestId?: string }): Promise<FreeTimes> {
  const f = form.find((x) => x.id === q.field);
  if (!f || !isBooked(f)) throw missing('Такого поля в форме нет');
  const [by, service] = [form.find((x) => x.id === (f.slot?.by ?? f.stay?.by)), form.find((x) => x.id === f.slot?.service)];
  const was = by ? idOf(known[by.id]) : null;
  const open = !!by && isOpenLink(by);
  return freeTimes(db, f, form as FieldDef[], {
    from: q.from, outside: true, ...o, who: open && q.who === was ? null : q.who, fixed: open && q.who !== was ? null : was,
    service: service && isOpenLink(service) ? await sureRows(values, form, service, idsOf(q.service.split(','))) : service && known[service.id],
  });
}
export async function taskTimes(sql: Sql, link: string, q: TimesQuery, nameless = false): Promise<FreeTimes> {
  const [t] = await sql`select request_id, step_id from tasks where token = ${link} and status = 'open'`;
  if (!t) throw missing('Эта ссылка больше не работает');
  return sql.begin(async (tx) => {
    const { run, form } = await askedStep(tx, t as never);
    return timesFor(tx, run.values, form, await formValues(run.values, form, run.data), q, { nameless, requestId: run.id });
  }) as Promise<FreeTimes>;
}
/** Строки базы для поля формы, которое автор открыл человеку без входа. */
export async function taskRows(sql: Sql, link: string, b: OuterPick): Promise<OuterRows> {
  const [t] = await sql`select request_id, step_id from tasks where token = ${link} and status = 'open'`;
  if (!t) throw missing('Эта ссылка больше не работает');
  return sql.begin(async (tx) => {
    const { run, form } = await askedStep(tx, t as never);
    return outerRows(run.values, form, await formValues(run.values, form, run.data), b);
  }) as Promise<OuterRows>;
}
export async function answerTask(sql: Sql, link: string, b: z.infer<typeof outerAnswer>, doer: Doer): Promise<Run> {
  const [t] = await sql<{ kind: string }[]>`select kind from tasks where token = ${link}`;
  if (!t) throw missing('Ссылка не работает. Проверьте, что скопировали её целиком');
  if (t.kind === 'approval' && b.ok === undefined) throw bad('Выберите: подтвердить или отказать');
  try {
    return await atomic(sql, (tx) => (t.kind === 'approval' ? decideTask(tx, { token: link }, doer, b.ok!, b.comment, b.data) : completeTask(tx, { token: link }, doer, b.data, b.comment)));
  } catch (e) {
    if (e instanceof AppError && e.status === 409) throw conflict('Эта ссылка больше не работает: ответ уже получен');
    throw e;
  }
}
/** Начальные значения, которые известны до запуска. */
const plainDefaults = (form: FormField[]): RowData => Object.fromEntries(form.filter((f) => f.default && 'value' in f.default).map((f) => [f.id, (f.default as { value: RowData[string] }).value]));
/** Значения формы, пока заявки ещё нет. rowId: строка, с которой она начнётся, например карточка самого клиента. */
async function startValues(db: Db, p: Published, rowId: string | null = null): Promise<Values> {
  const v = new Values({ db, def: p.def, no: null, starterId: null, teamId: linkTeam(p), createdAt: new Date(), rowId, data: {}, steps: {}, me: { id: null, teamId: null }, workdays: await loadWorkdays(db) });
  await v.prepare(p.def.form);
  return v;
}
/** skip: поле, которое заполнит сама система. */
export async function startPage(db: Db, p: Published, skip?: string | null): Promise<ExternalPage> {
  const form = outer(p.def.form.filter((f) => f.id !== skip));
  const values = only(form, plainDefaults(p.def.form));
  const picked = form.some((f) => f.outside && !isEmpty(values[f.id])) ? await outerPicked(await startValues(db, p), p.def.form, values) : {};
  return page({ title: p.name, form, values, mode: 'fill', ...(Object.keys(picked).length ? { picked } : {}) });
}
export const startTimes = async (db: Db, p: Published, q: TimesQuery, nameless = false, rowId?: string | null): Promise<FreeTimes> => timesFor(db, await startValues(db, p, rowId), p.def.form, plainDefaults(p.def.form), q, { nameless });
export const startRows = async (db: Db, p: Published, b: OuterPick, rowId?: string | null): Promise<OuterRows> => outerRows(await startValues(db, p, rowId), p.def.form, plainDefaults(p.def.form), b);

/** Файл привязан к ссылке: приложить его к чужой форме нельзя. shared: ссылка одна на всех посетителей, а не личная. */
export async function takeUpload(sql: Sql, req: FastifyRequest, link: string, shared = false) {
  if (shared && (await tooOften(sql, `upload:${link}:${netOf(req.ip)}`, MAX_FILES, 3600))) throw new AppError(429, 'wait', 'Загружено слишком много файлов. Отправьте форму с теми, что уже есть');
  const [{ n }] = await sql<{ n: number }[]>`select count(*) as n from link_files l join files f on f.id = l.file_id where l.token = ${link} and f.used_at is null`;
  if (n >= (shared ? MAX_SHARED : MAX_FILES)) throw bad('Загружено слишком много файлов. Отправьте форму с теми, что уже есть');
  const part = await req.file();
  if (!part) throw bad('Выберите файл');
  const file = await saveFile(sql, part, null);
  await sql`insert into link_files (file_id, token) values (${file.id}, ${link})`;
  return file;
}
export const needFileField = (form: FormField[]): void => {
  if (!form.some((f) => f.type === 'file')) throw bad('В этой форме нет поля для файла');
};
export async function taskForm(sql: Sql, link: string): Promise<FormField[]> {
  const [t] = await sql`select t.step_id, r.process_id, r.version from tasks t join requests r on r.id = t.request_id where t.token = ${link} and t.status = 'open' and r.status in ('active', 'error')`;
  if (!t) throw missing('Эта ссылка больше не работает');
  const [v] = await sql<{ def: Published['def'] }[]>`select def from process_versions where process_id = ${t.process_id} and version = ${t.version}`;
  const step = locate(v.def.steps, t.step_id)?.step;
  return step?.kind === 'task' || step?.kind === 'approval' ? step.form : [];
}

export default async function publicRoutes(app: FastifyInstance) {
  const { sql } = app;
  const open = (perIp: number, perToken: number, kind: string) => ({ config: { public: true }, preHandler: guard(kind, perIp, perToken) });

  app.get('/x/:token', open(60, 60, 'x'), async (req): Promise<ExternalPage> => taskPage(sql, tokenOf(req)));
  app.get('/x/:token/slots', open(60, 60, 'x-slots'), async (req): Promise<FreeTimes> => taskTimes(sql, tokenOf(req), read(timesQuery, req.query)));
  app.post('/x/:token/pick', open(60, 60, 'x-pick'), async (req): Promise<OuterRows> => taskRows(sql, tokenOf(req), read(outerPick, req.body)));
  /** Покупатель открыл купленный код. Кнопкой, а не сразу: иначе выдачу отметил бы предпросмотр ссылки в мессенджере. */
  app.post('/x/:token/reveal', open(30, 30, 'x-open'), async (req): Promise<{ value: string }> => {
    const link = tokenOf(req);
    const b = read(revealBody, req.body);
    const [t] = await sql`select request_id, step_id from tasks where token = ${link} and status = 'open'`;
    if (!t) throw missing('Эта ссылка больше не работает');
    return atomic(sql, async (tx) => {
      const run = await Run.load(tx, t.request_id);
      const step = formStep(run, t.step_id);
      const [live] = await tx`select 1 from tasks where token = ${link} and status = 'open'`;
      if (!live || !run.open || !step) throw missing('Эта ссылка больше не работает');
      return openShown(run, step, b, (field) => tr('«{field}» открыто по ссылке: товар получен', { field }));
    });
  });
  app.post('/x/:token', open(20, 20, 'x-send'), async (req) => {
    const link = tokenOf(req);
    await answerTask(sql, link, read(outerAnswer, req.body), { link });
    return { ok: true };
  });

  app.get('/start/:token', open(60, 240, 'start'), async (req): Promise<ExternalPage> => startPage(sql, await openLink(sql, tokenOf(req), 'link')));
  app.get('/start/:token/slots', open(60, 240, 'start-slots'), async (req): Promise<FreeTimes> => startTimes(sql, await openLink(sql, tokenOf(req), 'link'), read(timesQuery, req.query)));
  app.post('/start/:token/pick', open(60, 240, 'start-pick'), async (req): Promise<OuterRows> => startRows(sql, await openLink(sql, tokenOf(req), 'link'), read(outerPick, req.body)));
  app.post('/start/:token', open(10, 60, 'start-send'), async (req) => {
    const link = tokenOf(req);
    const b = read(outerAnswer, req.body);
    const p = await openLink(sql, link, 'link');
    const { said } = await atomic(sql, (tx) => startRequest(tx, p, { data: b.data, strict: true, doer: { link }, starterId: null, teamId: linkTeam(p), how: tr('Заявка создана по ссылке') }));
    return { ok: true, ...(said ? { said } : {}) };
  });

  app.post('/hook/:token', open(120, 120, 'hook'), async (req) => {
    const link = tokenOf(req);
    const p = await openLink(sql, link, 'webhook');
    const body = req.body as unknown;
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw bad('Пришлите JSON с полями формы');
    await atomic(sql, (tx) => startRequest(tx, p, { data: byName(p.def, body as Record<string, unknown>), strict: true, doer: { link }, starterId: null, teamId: linkTeam(p), how: tr('Заявка создана другим сервисом') }));
    return { ok: true };
  });

  // Подпись считается от тела ровно в том виде, в каком его прислали, поэтому здесь тело не разбирается заранее.
  await app.register(async (own) => {
    own.removeAllContentTypeParsers();
    own.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));
    own.post('/answer/:token', open(240, 60, 'answer'), async (req) => {
      await takeAnswer(sql, tokenOf(req), Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), req.headers);
      return { ok: true };
    });
  });

  app.post('/x/:token/files', open(20, 20, 'x-file'), async (req) => {
    const link = tokenOf(req);
    needFileField(await taskForm(sql, link));
    return takeUpload(sql, req, link);
  });
  app.post('/start/:token/files', open(20, 60, 'start-file'), async (req) => {
    const link = tokenOf(req);
    needFileField((await openLink(sql, link, 'link')).def.form);
    return takeUpload(sql, req, link, true);
  });
}
