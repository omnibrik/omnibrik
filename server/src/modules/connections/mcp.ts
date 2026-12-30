// Разговор с сервером MCP: узнать инструменты и вызвать один из них. На каждый вызов своё короткое соединение.
import { Client, InsufficientScopeError, OAuthError, ProtocolError, SdkError, SdkErrorCode, SdkHttpError, StreamableHTTPClientTransport, UnauthorizedError, type jsonSchemaValidator } from '@modelcontextprotocol/client';
import { isObj, type Obj } from '@crm/shared/config/doc';
import type { Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { PROJECT } from '@crm/shared/project';
import { AppError, bad } from '../../core/errors.ts';
import type { Sql } from '../../db.ts';
import { clean, needUrl, openNet } from './net.ts';
import { tokenOf } from './oauth.ts';
import { secretsOf, type Connection, type FoundTool } from './store.ts';

const LIST_SECONDS = 30;
const MAX_TOOLS = 300;
const MAX_SCHEMA = 200_000;

/** Схемы пишет чужой сервис: проверка по ним выполняла бы его регулярные выражения у нас. Нужные поля проверяет сам шаг. */
const noValidator = { getValidator: <T>() => (input: unknown) => ({ valid: true, data: input as T, errorMessage: undefined }) } as jsonSchemaValidator;

const keyHeader = (c: Connection): Record<string, string> => {
  if (c.auth !== 'key' || !c.secret) return {};
  return { [c.header]: c.header.toLowerCase() === 'authorization' && !/\s/.test(c.secret) ? `Bearer ${c.secret}` : c.secret };
};

/** Что сказать человеку. Чужой текст ошибки показывается без наших ключей. */
function explain(e: unknown, c: Connection, seconds: number, late: boolean): AppError {
  if (e instanceof AppError) return e;
  if (late || (e instanceof SdkError && e.code === SdkErrorCode.RequestTimeout)) return bad(tr('Сервис «{name}» не ответил за {n} секунд', { name: c.name, n: seconds }));
  const status = e instanceof SdkHttpError ? e.status : null;
  // OAuthError: сервис отказался обновить токен.
  if (e instanceof UnauthorizedError || e instanceof OAuthError || status === 401) {
    return c.auth === 'oauth' ? new AppError(400, 'login', tr('В сервис «{name}» нужно войти: «Настройки», «Сервисы»', { name: c.name })) : bad(c.auth === 'key' ? tr('Сервис «{name}» не принял ключ', { name: c.name }) : tr('Сервис «{name}» просит ключ или вход', { name: c.name }));
  }
  if (e instanceof InsufficientScopeError || status === 403) return bad(tr('Сервис «{name}» отказал: у ключа или входа не хватает прав', { name: c.name }));
  if (status) return bad(tr('Сервис «{name}» ответил ошибкой {status}', { name: c.name, status }));
  if (e instanceof ProtocolError) return bad(tr('Сервис «{name}» ответил ошибкой: {text}', { name: c.name, text: clean(e.message, secretsOf(c)) }));
  if (e instanceof SdkError) return bad(tr('По адресу сервиса «{name}» отвечает не сервер MCP. Проверьте адрес: обычно он заканчивается на /mcp', { name: c.name }));
  console.error(tr('Подключённый сервис:'), (e as Error)?.name);
  return bad(tr('Сервис «{name}» ответил непонятно', { name: c.name }));
}

async function talk<T>(sql: Sql, c: Connection, seconds: number, work: (client: Client, options: { signal: AbortSignal; timeout: number }) => Promise<T>): Promise<T> {
  const net = openNet();
  const signal = AbortSignal.timeout(seconds * 1000);
  // Срок общий на соединение и ответ, поэтому свой срок библиотеки чуть длиннее и первым не срабатывает.
  const options = { signal, timeout: seconds * 1000 + 1000 };
  const client = new Client({ name: PROJECT, version: '1' }, { versionNegotiation: { mode: 'auto' }, jsonSchemaValidator: noValidator, listMaxPages: 20, logger: {} });
  try {
    const transport = new StreamableHTTPClientTransport(needUrl(c.url), { fetch: net.fetch, requestInit: { headers: keyHeader(c) }, ...(c.auth === 'oauth' ? { authProvider: tokenOf(sql, c) } : {}) });
    await client.connect(transport, options);
    try {
      return await work(client, options);
    } finally {
      if (transport.sessionId && !signal.aborted) await Promise.race([transport.terminateSession().catch(() => {}), new Promise((r) => setTimeout(r, 1000).unref())]);
    }
  } catch (e) {
    throw explain(e instanceof AppError ? e : (net.problem() ?? e), c, seconds, signal.aborted);
  } finally {
    await client.close().catch(() => {});
  }
}

const line = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export async function askTools(sql: Sql, c: Connection): Promise<FoundTool[]> {
  const { tools } = await talk(sql, c, LIST_SECONDS, (client, options) => client.listTools(undefined, options));
  if (tools.length > MAX_TOOLS) throw bad(tr('У сервиса «{name}» больше {n} инструментов. Попросите у него адрес с нужной частью', { name: c.name, n: MAX_TOOLS }));
  const seen = new Set<string>();
  return tools.filter((t) => t.name.length <= 200 && !seen.has(t.name) && seen.add(t.name)).map((t) => {
    const input = isObj(t.inputSchema) ? (t.inputSchema as Obj) : {};
    const output = isObj(t.outputSchema) ? (t.outputSchema as Obj) : null;
    if (JSON.stringify([input, output]).length > MAX_SCHEMA) throw bad(tr('Описание инструмента «{name}» слишком большое', { name: t.name }));
    const a = t.annotations ?? {};
    // Молчание сервиса считается худшим случаем: инструмент меняет данные.
    const changes = a.readOnlyHint !== true;
    return { name: t.name, title: line(t.title ?? a.title, 200), about: line(t.description, 4000), input, output, changes, destroys: changes && a.destructiveHint === true };
  });
}

/** Ответ инструмента: данные для полей заявки и текст как есть. */
export interface ToolAnswer {
  data: Json;
  text: string;
}
export async function callTool(sql: Sql, c: Connection, name: string, args: Obj, seconds: number): Promise<ToolAnswer> {
  const result = await talk(sql, c, seconds, (client, options) => client.callTool({ name, arguments: args }, options));
  const hide = secretsOf(c);
  const text = (result.content ?? []).flatMap((x) => (x.type === 'text' ? [x.text] : x.type === 'resource' && 'text' in x.resource ? [String(x.resource.text)] : [])).join('\n');
  if (result.isError) throw bad(tr('Сервис «{name}» ответил ошибкой: {text}', { name: c.name, text: clean(text, hide) || tr('без объяснения') }));
  // Сервис может прислать наш же ключ обратно, а ответ попадёт в поля заявки.
  const scrub = (s: string) => hide.reduce((t, x) => (x.length > 3 ? t.replaceAll(JSON.stringify(x).slice(1, -1), '•••').replaceAll(x, '•••') : t), s);
  let data: Json | undefined = result.structuredContent === undefined ? undefined : (JSON.parse(scrub(JSON.stringify(result.structuredContent))) as Json);
  if (data === undefined && /^\s*[[{]/.test(text)) {
    try {
      data = JSON.parse(scrub(text)) as Json;
    } catch {
      // Обычный текст, который только начинается со скобки.
    }
  }
  const plain = scrub(text);
  return { data: data ?? { text: plain }, text: plain };
}
