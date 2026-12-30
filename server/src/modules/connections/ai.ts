// Поставщик ИИ компании: настройки, расход, предел и сам запрос. Claude через официальный SDK, остальные через адрес, совместимый с OpenAI.
import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk';
import { CLAUDE_MODELS, DEFAULT_MODEL, type AiSettings } from '@crm/shared/ai';
import type { Obj } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import { addMonths } from '@crm/shared/zone';
import { config } from '../../config.ts';
import { AppError, bad } from '../../core/errors.ts';
import { needOutside } from '../../core/outside.ts';
import { openSecret } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { instant, loadWorkdays, zoned } from '../engine/time.ts';
import { clean, isInner, needUrl, openNet, safeFetch } from './net.ts';

/** Тесты направляют сюда свою заглушку. */
export const endpoints = { claude: 'https://api.anthropic.com', openai: 'api.openai.com' };
const MINUTES = 4;
/** Самый длинный ответ вместе с размышлениями. Он же закладывается в предел заранее, поэтому предел не превысить даже одновременными запросами. */
const MAX_OUT = 16_000;

export interface AiConfig extends AiSettings {
  /** Ключ как он лежит в базе. Расшифровывается только перед запросом: настройки открываются, даже когда прочитать его нечем. */
  sealed: Uint8Array | null;
}
const keyOf = (s: AiConfig): string | null => s.sealed && openSecret(s.sealed);
export async function loadAi(db: Db): Promise<AiConfig> {
  const [s] = await db`select * from ai_settings`;
  if (!s) return { enabled: false, provider: 'claude', url: '', model: DEFAULT_MODEL, hasKey: false, sealed: null, limit: null, priceIn: null, priceOut: null };
  return { enabled: s.enabled, provider: s.provider, url: s.url, model: s.model, hasKey: !!s.key, sealed: s.key, limit: s.month_limit, priceIn: s.price_in, priceOut: s.price_out };
}
/** Модель на своём сервере ключа обычно не просит, поэтому без него обходится только адрес из файла настроек сервера. */
export function isReady(s: AiSettings): boolean {
  if (s.provider === 'claude') return s.hasKey && !!s.model;
  if (!s.url || !s.model) return false;
  return s.hasKey || (URL.canParse(s.url) && isInner(new URL(s.url)));
}
/** В пробной копии поставщик не нужен: вместо его ответов стоят примеры. */
export async function aiState(db: Db): Promise<{ enabled: boolean; ready: boolean }> {
  const s = await loadAi(db);
  return { enabled: s.enabled, ready: config.sandbox || isReady(s) };
}
/** ИИ внутри CRM выключен: наружу не уходит ни заявка, ни проба. */
export async function needOn(db: Db): Promise<void> {
  if (!(await loadAi(db)).enabled) throw new AppError(409, 'off', 'ИИ внутри CRM выключен. Включает его администратор в «Настройках», «ИИ»');
}

// ——— Расход ———

/** Цена запроса в долларах. null: цена модели неизвестна. */
export function costOf(s: Pick<AiSettings, 'provider' | 'priceIn' | 'priceOut'>, model: string, input: number, output: number): number | null {
  const listed = s.provider === 'claude' ? CLAUDE_MODELS.find((m) => m.id === model) : undefined;
  const long = listed?.long && input > listed.long.over ? listed.long : listed;
  const [a, b] = s.priceIn !== null && s.priceOut !== null ? [s.priceIn, s.priceOut] : long ? [long.in, long.out] : [null, null];
  return a === null || b === null ? null : (input * a + output * b) / 1_000_000;
}
/** Месяц по часам компании. back: сколько месяцев назад, 0 это нынешний. Границы считаются здесь, а не в базе: у неё свои часы. */
export async function monthOf(db: Db, back = 0): Promise<{ month: string; from: Date; to: Date }> {
  const { timezone } = await loadWorkdays(db);
  const month = addMonths(zoned(new Date(), timezone).date.slice(0, 7), -back);
  const start = (m: string) => instant(`${m}-01`, '00:00', timezone);
  return { month, from: start(month), to: start(addMonths(month, 1)) };
}
export const spentSince = async (db: Db, at: Date): Promise<number> => (await db<{ sum: number }[]>`select coalesce(sum(cost), 0)::float8 as sum from ai_calls where at >= ${at}`)[0].sum;

export interface Place {
  processId?: string | null;
  requestId?: string | null;
  stepId?: string | null;
  userId?: string | null;
}
/** Место в пределе освободится само: сейчас его держат другие запросы. */
export class Busy extends AppError {
  constructor() {
    super(429, 'busy', tr('ИИ сейчас занят другими заявками'));
  }
}
async function reserve(sql: Sql, s: AiConfig, place: Place, size: number): Promise<number> {
  const cost = costOf(s, s.model, size, MAX_OUT);
  if (cost === null && s.limit !== null) throw bad(tr('Цена модели «{model}» неизвестна, поэтому следить за пределом расхода нельзя. Впишите цену в «Настройках», «ИИ»', { model: s.model }));
  return sql.begin(async (tx) => {
    if (s.limit !== null) {
      // Без замка два одновременных запроса оба увидели бы, что место ещё есть.
      await tx`select pg_advisory_xact_lock(730002)`;
      // Запрос, который прервала остановка сервера, больше не ответит. Его цена неизвестна, поэтому остаётся наибольшей.
      await tx`update ai_calls set status = 'failed' where status = 'wait' and at < now() - interval '15 minutes'`;
      const [n] = await tx<{ spent: number; held: number }[]>`select coalesce(sum(cost) filter (where status <> 'wait'), 0)::float8 as spent, coalesce(sum(cost) filter (where status = 'wait'), 0)::float8 as held from ai_calls where at >= ${(await monthOf(tx)).from}`;
      if (n.spent + cost! > s.limit) throw bad(tr('Предел расхода на ИИ в этом месяце исчерпан: потрачено ${spent} из ${limit}, а этот запрос может стоить до ${cost}. Увеличить предел может администратор в «Настройках», «ИИ», после этого нажмите «Повторить»', { spent: n.spent.toFixed(2), limit: s.limit.toFixed(2), cost: cost!.toFixed(2) }));
      if (n.spent + n.held + cost! > s.limit) throw new Busy();
    }
    const [{ id }] = await tx<{ id: number }[]>`insert into ai_calls (process_id, request_id, step_id, user_id, model, cost) values (${place.processId ?? null}, ${place.requestId ?? null}, ${place.stepId ?? null}, ${place.userId ?? null}, ${s.model}, ${cost ?? 0}) returning id`;
    return id;
  }) as Promise<number>;
}

// ——— Запрос ———

export type Part = { kind: 'text'; text: string } | { kind: 'image' | 'pdf'; name: string; mime: string; data: string };
export interface Ask {
  system: string;
  parts: Part[];
  schema: Obj;
}
/** json: разобранный ответ. Нет ответа: why говорит, почему ИИ его не дал. */
export type Answer = { json: unknown } | { why: string };
interface Reply {
  answer: Answer;
  input: number;
  output: number;
  cost: number | null;
}
/** Сколько токенов займёт запрос, с запасом: русский текст это примерно токен на два знака, картинка до пяти тысяч. */
const sizeOf = (ask: Ask) => Math.round((ask.system.length + JSON.stringify(ask.schema).length) / 2 + ask.parts.reduce((n, p) => n + (p.kind === 'text' ? p.text.length / 2 : p.kind === 'image' ? 5_000 : Math.min(500_000, Math.max(5_000, p.data.length / 15))), 0));

function parse(text: string | undefined): Answer {
  try {
    if (text) return { json: JSON.parse(text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '')) };
  } catch {
    // Ниже.
  }
  return { why: tr('ИИ ответил не по форме') };
}
const claude = (s: AiConfig, fetch: ClientOptions['fetch']) =>
  // Адрес и ключ заданы явно: переменные окружения сервера не должны подменить поставщика компании.
  new Anthropic({ apiKey: keyOf(s), authToken: null, credentials: null, baseURL: endpoints.claude, fetch, maxRetries: 2, timeout: MINUTES * 60_000, logLevel: 'off' });

async function askClaude(s: AiConfig, ask: Ask, signal: AbortSignal, fetch: ClientOptions['fetch']): Promise<Reply> {
  const message = await claude(s, fetch).beta.messages.create({
    model: s.model, max_tokens: MAX_OUT, system: ask.system, output_config: { effort: 'medium', format: { type: 'json_schema', schema: ask.schema } },
    // Если модель откажется отвечать из осторожности, Anthropic сам спросит запасную.
    betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    messages: [{
      role: 'user',
      content: ask.parts.map((p) => {
        if (p.kind === 'text') return { type: 'text' as const, text: p.text };
        if (p.kind === 'pdf') return { type: 'document' as const, title: p.name.slice(0, 200), source: { type: 'base64' as const, media_type: 'application/pdf' as const, data: p.data } };
        return { type: 'image' as const, source: { type: 'base64' as const, media_type: p.mime as 'image/png', data: p.data } };
      }),
    }],
  }, { signal });
  const { usage } = message;
  // Запасная модель считается по своей цене, а отказавшая по своей.
  const parts = usage.iterations?.length ? usage.iterations.map((x) => ({ model: 'model' in x ? String(x.model) : s.model, input: x.input_tokens, output: x.output_tokens })) : [{ model: message.model, input: usage.input_tokens, output: usage.output_tokens }];
  const costs = parts.map((p) => costOf(s, p.model, p.input, p.output) ?? costOf(s, s.model, p.input, p.output));
  const total = { input: parts.reduce((n, p) => n + p.input, 0), output: parts.reduce((n, p) => n + p.output, 0), cost: costs.includes(null) ? null : (costs as number[]).reduce((n, x) => n + x, 0) };
  const answer: Answer = message.stop_reason === 'refusal' ? { why: tr('ИИ отказался отвечать на такой запрос') }
    : message.stop_reason === 'max_tokens' ? { why: tr('Ответ ИИ получился слишком длинным и оборвался') }
    : message.stop_reason !== 'end_turn' ? { why: tr('ИИ ответил не по форме') }
    : parse(message.content.findLast((b) => b.type === 'text')?.text);
  return { answer, ...total };
}

const headers = (s: AiConfig): Record<string, string> => ({ 'content-type': 'application/json', ...(s.sealed ? { authorization: `Bearer ${keyOf(s)}` } : {}) });
const at = (s: AiConfig, path: string) => `${s.url.replace(/\/+$/, '')}${path}`;
async function askOther(s: AiConfig, ask: Ask, signal: AbortSignal): Promise<Reply> {
  if (ask.parts.some((p) => p.kind === 'pdf')) throw bad('PDF читает только Claude. Выберите его в «Настройках», «ИИ» или передайте файл картинкой');
  const res = await safeFetch(at(s, '/chat/completions'), {
    method: 'POST', headers: headers(s), signal,
    body: JSON.stringify({
      model: s.model, [needUrl(s.url).hostname === endpoints.openai ? 'max_completion_tokens' : 'max_tokens']: MAX_OUT,
      messages: [{ role: 'system', content: ask.system }, { role: 'user', content: ask.parts.map((p) => (p.kind === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: `data:${p.mime};base64,${p.data}` } })) }],
      response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: ask.schema } },
    }),
  });
  if (!res.ok) throw refused(res.status, await res.text().catch(() => ''), s);
  const body = (await res.json().catch(() => null)) as { choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } } | null;
  const choice = body?.choices?.[0];
  if (!choice) throw bad('По адресу поставщика ИИ отвечает что-то другое. Проверьте адрес: обычно он заканчивается на /v1');
  const input = Number(body.usage?.prompt_tokens) || sizeOf(ask);
  const output = Number(body.usage?.completion_tokens) || Math.ceil((choice.message?.content?.length ?? 0) / 2);
  const answer: Answer = choice.message?.refusal ? { why: tr('ИИ отказался отвечать на такой запрос') } : choice.finish_reason === 'length' ? { why: tr('Ответ ИИ получился слишком длинным и оборвался') } : parse(choice.message?.content ?? undefined);
  return { answer, input, output, cost: costOf(s, s.model, input, output) };
}

/** Ошибка поставщика словами. Его собственный текст показывается только там, где без него не разобраться. */
function refused(status: number | undefined, text: string, s: AiConfig): AppError {
  if (status === 401 || status === 403) return bad('Поставщик ИИ не принял ключ. Проверьте его в «Настройках», «ИИ»');
  if (status === 404) return bad(tr('У поставщика ИИ нет модели «{model}» или такого адреса', { model: s.model }));
  if (status === 429 || (status !== undefined && status >= 500)) return new AppError(503, 'later', 'Поставщик ИИ перегружен или просит подождать');
  if (status === 413) return bad('Для ИИ это слишком много данных. Уберите часть файлов или переписки');
  return bad(tr('Поставщик ИИ отклонил запрос: {text}', { text: clean(text, [keyOf(s)]) || String(status) }));
}
function explain(e: unknown, s: AiConfig, problem: AppError | null, late: boolean): AppError {
  if (e instanceof AppError) return e;
  if (late || e instanceof Anthropic.APIConnectionTimeoutError) return new AppError(503, 'later', tr('ИИ не ответил за {n} минуты', { n: MINUTES }));
  if (e instanceof Anthropic.APIConnectionError) return problem ?? new AppError(503, 'later', 'Не удалось связаться с поставщиком ИИ');
  if (e instanceof Anthropic.APIError) return refused(e.status, e.message, s);
  console.error(tr('Запрос к ИИ:'), (e as Error)?.name);
  return problem ?? bad('Поставщик ИИ ответил непонятно');
}

/** Единственное место, откуда данные уходят ИИ. Проверяет предел до запроса и записывает расход после. */
export async function askAi(sql: Sql, ask: Ask, place: Place): Promise<Answer> {
  await needOn(sql);
  const s = await loadAi(sql);
  if (!isReady(s)) throw bad('ИИ ещё не подключён: администратор делает это в «Настройках», «ИИ»');
  needOutside();
  const call = await reserve(sql, s, place, sizeOf(ask));
  const began = Date.now();
  const signal = AbortSignal.timeout(MINUTES * 60_000);
  const net = openNet();
  try {
    const r = s.provider === 'claude' ? await askClaude(s, ask, signal, net.fetch) : await askOther(s, ask, signal);
    await sql`update ai_calls set status = ${'json' in r.answer ? 'done' : 'failed'}, input_tokens = ${r.input}, output_tokens = ${r.output}, cost = ${r.cost ?? 0}, ms = ${Date.now() - began} where id = ${call}`;
    return r.answer;
  } catch (e) {
    // Отказ с кодом поставщик не считает. Если связь оборвалась на середине, деньги могли уйти, поэтому остаётся запас.
    const free = !signal.aborted && !(e instanceof Anthropic.APIConnectionTimeoutError);
    await sql`update ai_calls set status = 'failed', cost = case when ${free} then 0 else cost end, ms = ${Date.now() - began} where id = ${call}`;
    throw explain(e, s, net.problem(), signal.aborted);
  }
}

/** Проверка ключа и модели: бесплатный запрос, который ничего не читает и не пишет. */
export async function checkAi(s: AiConfig): Promise<void> {
  const signal = AbortSignal.timeout(20_000);
  const net = openNet();
  try {
    if (s.provider === 'claude') return void (await claude(s, net.fetch).models.retrieve(s.model, {}, { signal, maxRetries: 0 }));
    const res = await safeFetch(at(s, '/models'), { headers: headers(s), signal });
    if (!res.ok) throw refused(res.status, await res.text().catch(() => ''), s);
    const body = (await res.json().catch(() => null)) as { data?: { id?: string }[] } | null;
    if (!Array.isArray(body?.data)) throw bad('По адресу поставщика ИИ отвечает что-то другое. Проверьте адрес: обычно он заканчивается на /v1');
    if (!body.data.some((m) => m.id === s.model)) throw bad(tr('Модели «{model}» у поставщика нет. Есть: {list}', { model: s.model, list: body.data.slice(0, 10).map((m) => m.id).join(', ') }));
  } catch (e) {
    throw explain(e, s, net.problem(), signal.aborted);
  }
}
