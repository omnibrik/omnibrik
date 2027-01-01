// Тело чужого сообщения: JSON, обычная форма a=1&b=2 или multipart. Файлы из него не берутся, от них остаётся только имя.
import type { Json } from '@crm/shared/fields';
import { secretKey, type HookMessage } from '@crm/shared/hook';
import { tr } from '@crm/shared/i18n';
import { bad } from '../../../core/errors.ts';
import { tooNested } from '../../../core/read.ts';

const MAX_PAIRS = 3000;
const NEVER = new Set(['__proto__', 'constructor', 'prototype']);
/** Заголовки доставки. О самом событии они ничего не говорят. */
const ROAD = /^(host|connection|accept(-.*)?|content-length|transfer-encoding|te|trailer|upgrade|via|forwarded|x-forwarded-.*|x-real-ip|cf-.*|cdn-loop|cookie|origin|referer|sec-.*|priority|pragma|cache-control|expect|keep-alive|x-crm|traceparent|tracestate|x-amzn-.*|x-cloud-trace-context|dnt)$/;

/** Большой номер число в JavaScript округлило бы, поэтому он остаётся текстом. Нулевой символ база не хранит. */
function readJson(text: string): Json {
  return JSON.parse(text, function (_key, v: unknown, c?: { source?: string }) {
    if (typeof v === 'number' && !Number.isSafeInteger(v) && c?.source && /^-?\d+$/.test(c.source)) return c.source;
    return typeof v === 'string' && v.includes('\0') ? v.replaceAll('\0', '') : v;
  } as (key: string, v: unknown) => unknown) as Json;
}
const clean = (s: string): string => s.replaceAll('\0', '');
const TOKEN = /\s*(?:([{[])|([}\]])|(,)|(:)|("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[\da-f]{4}))*")|((?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?)(?![\w.])))/iy;
const SPACE = /\s*/y;
/** С какого знака текст перестал быть JSON. Браузер и Node называют это место не всегда, а искать ошибку глазами в длинном сообщении тяжело. */
export function faultAt(text: string): number {
  const open: string[] = [];
  /** Чего ждём: значения, имени, двоеточия или конца элемента. empty: сразу после скобки, и элементов может не быть. */
  let want: 'value' | 'name' | 'colon' | 'end' = 'value';
  let empty = false;
  let at = 0;
  for (;;) {
    TOKEN.lastIndex = SPACE.lastIndex = at;
    const m = TOKEN.exec(text);
    const start = at + SPACE.exec(text)![0].length;
    if (!m || (want === 'end' && !open.length)) return start;
    const [, begins, ends, comma, colon, string, plain] = m;
    const inObject = open.at(-1) === '{';
    if (begins && want === 'value') [want, empty] = [open[open.push(begins) - 1] === '{' ? 'name' : 'value', true];
    else {
      if (ends && (want === 'end' || empty) && (ends === '}') === inObject && open.length) [want] = [open.pop() && 'end'] as ['end'];
      else if (comma && want === 'end') want = inObject ? 'name' : 'value';
      else if (colon && want === 'colon') want = 'value';
      else if (string && want === 'name') want = 'colon';
      else if ((string || plain) && want === 'value') want = 'end';
      else return start;
      empty = false;
    }
    at = TOKEN.lastIndex;
  }
}
/** Место для человека: строка и знак в ней, с единицы. */
export const placeIn = (text: string, at: number): { line: number; n: number } => { const before = text.slice(0, at).split('\n'); return { line: before.length, n: before.at(-1)!.length + 1 }; };
/** Столько знаков испорченного сообщения хранится: хватит, чтобы понять, что не так. */
const RAW = 2000;
/** Тело, которое не разобралось, как есть. Пароли и ключи в нём закрыты: в журнале им не место. */
export const rawOf = (raw: Buffer): string => clean(raw.subarray(0, RAW * 4).toString('utf8').replace(/^\uFEFF/, '').replace(/\uFFFD+$/, '')).slice(0, RAW)
  .replace(/(["']?)([\p{L}\w-]+)\1(\s*[:=]\s*)("(?:[^"\\]|\\.)*"?|'[^']*'?|[^\s,;}&{["']+)/gu, (all, q: string, name: string, mark: string) => (secretKey(name) ? `${q}${name}${q}${mark}•••` : all));
/** GitHub, Slack и другие кладут JSON внутрь одного поля формы: payload={…}. */
function inner(s: string): Json {
  const t = s.trim();
  if (!/^(\{[\s\S]*\}|\[[\s\S]*\])$/.test(t)) return clean(s);
  try {
    return readJson(t);
  } catch {
    return clean(s);
  }
}
type Tree = { [key: string]: Json };
/** «0», «1», «2» подряд это список. */
function lists(v: Json): Json {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return v;
  const keys = Object.keys(v);
  const out = Object.fromEntries(keys.map((k) => [k, lists(v[k])]));
  return keys.length && keys.every((k, i) => k === String(i)) ? Object.values(out) : out;
}
/** Поля формы: customer[name]=Анна становится { customer: { name: "Анна" } }, tags[]=a и повторы списком. */
export function expandForm(pairs: [string, Json][]): Tree {
  if (pairs.length > MAX_PAIRS) throw bad('В сообщении слишком много полей');
  const root: Tree = {};
  for (const [name, value] of pairs) {
    const m = /^([^[\]]+)((?:\[[^[\]]*\])+)$/.exec(name);
    const keys = m ? [m[1], ...[...m[2].matchAll(/\[([^[\]]*)\]/g)].map((x) => x[1])] : [clean(name)];
    if (keys.some((k) => NEVER.has(k)) || keys.length > 10) continue;
    let at = root;
    keys.forEach((raw, i) => {
      // «tags[]»: следующий по порядку.
      const key = raw === '' ? String(Object.keys(at).length) : raw;
      const old = Object.hasOwn(at, key) ? at[key] : undefined;
      if (i === keys.length - 1) at[key] = old === undefined ? value : Array.isArray(old) ? [...old, value] : [old, value];
      else at = (at[key] = typeof old === 'object' && old !== null && !Array.isArray(old) ? old : {}) as Tree;
    });
  }
  return lists(root) as Tree;
}
const formOf = (text: string): Json => expandForm([...new URLSearchParams(text)].map(([k, v]) => [k, inner(v)]));

/** Разбирает тело. type: заголовок content-type маленькими буквами, у вставленного примера его нет. */
export async function parseBody(raw: Buffer, type: string): Promise<Json> {
  if (type.startsWith('multipart/')) {
    try {
      const form = await new Response(new Uint8Array(raw), { headers: { 'content-type': type } }).formData();
      return expandForm([...form].map(([k, v]) => [k, typeof v === 'string' ? inner(v) : v.name]));
    } catch (e) {
      if ((e as { status?: number }).status) throw e;
      throw bad('Сообщение пришло формой, но разобрать её не получилось');
    }
  }
  const text = raw.toString('utf8').replace(/^\uFEFF/, '').trim();
  if (!text) return {};
  if (!type.includes('form-urlencoded')) {
    try {
      const body = readJson(text);
      if (tooNested(body)) throw bad('В сообщении слишком много вложенных объектов');
      if (typeof body === 'object' && body !== null) return body;
    } catch (e) {
      if ((e as { status?: number }).status) throw e;
      if (type.includes('json') || /^[[{]/.test(text)) throw bad(tr('Сообщение начинается как JSON, но записано с ошибкой: строка {line}, знак {n}', placeIn(text, faultAt(text))));
    }
    if (/^</.test(text)) throw bad('Сервис прислал XML. CRM понимает JSON и обычные формы: поищите в сервисе такую настройку');
    if (!/^[^\s=&]+=/.test(text)) throw bad('Пришлите JSON с полями формы');
  }
  return formOf(text);
}

/** closed: имена значений, в которых приходит секретное слово или подпись. Их не видит никто, и нигде они не хранятся. */
export function messageOf(body: Json, headers: Record<string, unknown>, query: Record<string, unknown>, closed: string[] = []): HookMessage {
  const hide = new Set(closed.map((x) => x.trim().toLowerCase()));
  const text = (v: unknown) => clean(Array.isArray(v) ? v.join(', ') : String(v)).slice(0, 2000);
  const seen = Object.entries(headers).filter(([k, v]) => v !== undefined && !ROAD.test(k));
  const secret = (k: string) => hide.has(k) || secretKey(k);
  const hidden = seen.map(([k]) => k).filter(secret).slice(0, 20);
  return {
    body, ...(hidden.length ? { hidden } : {}),
    query: Object.fromEntries(Object.entries(query).filter(([k]) => !hide.has(k.toLowerCase()) && !secretKey(k) && !NEVER.has(k)).slice(0, 100).map(([k, v]) => [clean(k), Array.isArray(v) ? v.map(text) : text(v)])),
    headers: Object.fromEntries(seen.filter(([k]) => !secret(k)).slice(0, 60).map(([k, v]) => [k, text(v)])),
  };
}
const MANY = 3;
/** Сообщение, слишком большое для примера: от длинных списков и текстов остаётся начало. */
export function shorten(v: Json): Json {
  if (typeof v === 'string') return v.length > 500 ? `${v.slice(0, 500)}…` : v;
  if (Array.isArray(v)) return v.slice(0, MANY).map(shorten);
  return typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v).slice(0, 200).map(([k, x]) => [k, shorten(x)])) : v;
}
