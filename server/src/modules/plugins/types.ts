// Типы объекта crm для автора модуля. Собираются из тех же операций, что и API, поэтому не отстают от системы.
import { tr } from '@crm/shared/i18n';
import type { OperationView } from '@crm/shared/operations';
import { listOperations, scopesOf, viewOf } from '../../core/operations.ts';
import { closed } from './host.ts';
import { modulesScopes } from './schema.ts';

type Schema = Record<string, any>;
const key = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k));
function typeOf(s: Schema | undefined, defs: Record<string, Schema>, depth = 0): string {
  if (!s || depth > 12) return 'any';
  if (typeof s.$ref === 'string') return typeOf(defs[s.$ref.split('/').at(-1)!], defs, depth + 1);
  if ('const' in s) return JSON.stringify(s.const);
  if (Array.isArray(s.enum)) return s.enum.map((x) => JSON.stringify(x)).join(' | ');
  const union = (s.anyOf ?? s.oneOf) as Schema[] | undefined;
  if (union) return [...new Set(union.map((x) => typeOf(x, defs, depth + 1)))].join(' | ');
  if (Array.isArray(s.allOf)) return s.allOf.map((x: Schema) => typeOf(x, defs, depth + 1)).join(' & ');
  if (Array.isArray(s.type)) return s.type.map((t: string) => typeOf({ ...s, type: t }, defs, depth + 1)).join(' | ');
  switch (s.type) {
    case 'string': return 'string';
    case 'number': case 'integer': return 'number';
    case 'boolean': return 'boolean';
    case 'null': return 'null';
    case 'array': {
      const item = typeOf(s.items, defs, depth + 1);
      return /[|&]/.test(item) ? `(${item})[]` : `${item}[]`;
    }
    case 'object': {
      if (!s.properties) return typeof s.additionalProperties === 'object' && Object.keys(s.additionalProperties).length ? `Record<string, ${typeOf(s.additionalProperties, defs, depth + 1)}>` : 'Record<string, any>';
      const must = (s.required ?? []) as string[];
      return `{ ${Object.entries(s.properties as Record<string, Schema>).map(([k, v]) => `${key(k)}${must.includes(k) ? '' : '?'}: ${typeOf(v, defs, depth + 1)}`).join('; ')} }`;
    }
    default: return 'any';
  }
}
const note = (text: string) => text.replaceAll('*/', '* /').replace(/\s+/g, ' ').trim();
const operation = (v: OperationView): string => {
  // Значения полей у каждой базы свои, поэтому их содержимое не описать заранее.
  const side = (s: Schema) => typeOf(s, (s.$defs ?? {}) as Record<string, Schema>);
  const own = (v.scopes.length ? v.scopes.map((s) => tr(modulesScopes().find((x) => x.id === s)?.name ?? s)).join(', ') : tr('права не нужны'));
  return `    /** ${note(v.title)}. ${note(v.about)} ${tr('Право')}: ${note(own)}, ${v.kind}. */\n    ${JSON.stringify(v.id)}: { input: ${side(v.input)}; output: ${side(v.output)} };`;
};

export function crmTypes(): string {
  const scopes = new Set(modulesScopes().map((s) => s.id));
  const list = listOperations().filter((op) => !closed(op) && (op.scope === null || scopesOf(op).some((s) => scopes.has(s)))).map(viewOf);
  return `// ${tr('Собрано командой npm run module. Не правьте: файл перезапишется.')}
export {};
declare global {
  /** ${note(tr('Операции CRM. Модуль вызывает только те, на которые есть право в module.json.'))} */
  interface CrmOperations {
${list.map(operation).join('\n')}
  }
  interface CrmReply { status: number; ok: boolean; headers: Record<string, string>; text: string; json(): any }
  const crm: {
    call<K extends keyof CrmOperations>(operation: K, input?: CrmOperations[K]['input']): Promise<CrmOperations[K]['output']>;
    /** ${note(tr('Запрос в другой сервис. Адрес должен быть в hosts. json: тело объектом. base64 и as: для картинок и записей.'))} */
    fetch(url: string, options?: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; headers?: Record<string, string>; body?: string; json?: unknown; base64?: boolean; as?: 'text' | 'base64' }): Promise<CrmReply>;
    /** ${note(tr('Настройки, которые заполнил администратор. База, процесс и поле приходят как id. Секретов здесь нет.'))} */
    settings: Record<string, any>;
    /** ${note(tr('Свои базы и процессы под именами из module.json: crm.bases.goods.id, crm.bases.goods.fields.left.'))} */
    bases: Record<string, { id: string; fields: Record<string, string> }>;
    processes: Record<string, { id: string }>;
    secrets: {
      /** ${note(tr('Метка вместо секрета. Её ставят в заголовок, адрес или тело crm.fetch, а значение подставляет сервер.'))} */
      use(name: string): string;
      /** ${note(tr('Подпись HMAC этим секретом.'))} */
      sign(name: string, data: string, options?: { algo?: 'sha256' | 'sha512' | 'sha1' | 'md5'; as?: 'hex' | 'base64' }): Promise<string>;
    };
    hash(data: string, options?: { algo?: 'sha256' | 'sha512' | 'sha1' | 'md5'; as?: 'hex' | 'base64' }): Promise<string>;
    /** ${note(tr('Память модуля между запусками. Одно значение до 64 КБ, всё вместе обычно до 5 МБ: предел задаёт администратор.'))} */
    store: { get<T = any>(key: string): Promise<T | null>; set(key: string, value: unknown): Promise<null>; remove(key: string): Promise<null>; list(prefix?: string): Promise<string[]> };
    /** ${note(tr('Продолжить позже отдельным запуском: так делят долгую работу на части. after: через сколько секунд.'))} */
    later(fn: string, input?: unknown, options?: { after?: number }): Promise<null>;
    /** ${note(tr('Строка в журнал модуля.'))} */
    log(...values: unknown[]): void;
    module: { id: string; version: string };
    run: { id: string; kind: 'step' | 'event' | 'schedule' | 'hook' | 'later' | 'channel' | 'button' | 'page' | 'check' };
    /** ${note(tr('Кто нажал кнопку или открыл страницу. null: работа идёт сама.'))} */
    user: { id: string; name: string } | null;
    /** ${note(tr('Язык того, кто смотрит: ru, en. На нём отвечают кнопка и страница. Когда работа идёт сама, это язык компании.'))} */
    lang: string;
    /** ${note(tr('Язык компании: на нём называются базы модуля и пишется то, что останется в них.'))} */
    companyLang: string;
    url: string;
    /** ${note(tr('Пробная копия: наружу ничего не уходит.'))} */
    sandbox: boolean;
  };
  /** ${note(tr('Событие. Значений строки в нём нет: спросите их через crm.call.'))} */
  interface EventInput { event: string; id: string; base?: string; process?: string; by?: string; at: string; changed?: string[]; status?: string; dialog?: string }
  /** ${note(tr('values приходит только кнопке в форме: { id поля: значение }. id null: строку ещё не сохранили.'))} */
  interface ButtonInput { button: string; kind: 'row' | 'request' | 'form'; id: string | null; baseId?: string; values?: Record<string, any> }
  interface PageInput { panel: string; kind: 'row' | 'request' | 'section'; id: string | null; baseId?: string; data?: any }
  interface HookInput { hook: string; method: string; query: Record<string, string>; headers: Record<string, string>; body: any; raw: string }
  /** ${note(tr('Канал отправляет сообщение клиенту. Верните { externalId }. Судьба станет известна позже: { later: минут }. Писали первыми по телефону: ещё { address, label }.'))} */
  interface SendInput { channel: string; id: string; address: string; account: string; name: string; text: string; files: { id: string; name: string; mime: string; size: number }[]; replyTo: string | null; last: { externalId: string; meta: Record<string, any> } | null }
  /** ${note(tr('Функция act канала: правка, удаление, отклик, «прочитано», «печатает». message это номер сообщения в канале, у «печатает» его нет. text: новый текст или отклик, пусто значит снять.'))} */
  interface ActInput { channel: string; act: 'edit' | 'remove' | 'react' | 'read' | 'typing'; id: string; message: string | null; incoming: boolean; address: string; account: string; text: string }
  type PageTone = 'good' | 'bad' | 'warn';
  /** ${note(tr('run: функция из actions этой панели, data придёт ей во входе.'))} */
  interface PageButton { label: string; run: string; data?: unknown; confirm?: string; main?: boolean }
  type PageBlock =
    | { kind: 'text'; text: string }
    | { kind: 'numbers'; items: { label: string; value: string | number; hint?: string; tone?: PageTone }[] }
    | { kind: 'table'; title?: string; columns: { id: string; name: string; type?: 'text' | 'number' | 'date' }[]; rows: { cells: Record<string, string | number | boolean | null>; link?: string; tone?: PageTone; buttons?: PageButton[] }[]; empty?: string }
    | { kind: 'form'; title?: string; fields: { id: string; name: string; type: 'text' | 'long' | 'number' | 'money' | 'date' | 'datetime' | 'bool' | 'list' | 'multi' | 'phone' | 'email' | 'url' | 'user' | 'team'; required?: boolean; hint?: string; options?: { id: string; label: string }[] }[]; values?: Record<string, unknown>; button: string; run: string; data?: unknown }
    | { kind: 'buttons'; items: PageButton[] };
  /** ${note(tr('set: только для кнопки в форме, { id поля или название: значение }. open: страница внутри CRM.'))} */
  interface PageAnswer { blocks?: PageBlock[]; message?: string; set?: Record<string, unknown>; open?: string }
}
`;
}
