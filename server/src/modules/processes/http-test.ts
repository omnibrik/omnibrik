// Кнопка «Проверить» у шага «Запрос в сервис»: настоящий запрос на вымышленных значениях, без заявки.
import { z } from 'zod';
import type { Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { HttpStep } from '@crm/shared/process';
import { bad, missing } from '../../core/errors.ts';
import { outside } from '../../core/outside.ts';
import { openSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { asksOf, fakeAnswer, sendHttp } from '../engine/http.ts';

export const testBody = z.object({ step: z.unknown(), values: z.record(z.string().max(200), z.union([z.string().max(5000), z.number(), z.boolean(), z.null()])) });
type Sample = string | number | boolean | null;

const TOKEN = /\{\{([^{}]+)\}\}/g;
const fill = (text: string, get: (ref: string) => Sample, wrap: (s: string) => string) => text.replace(TOKEN, (_, ref: string) => wrap(String(get(ref.trim()) ?? '')));
/** В JSON значение в кавычках вставляется как часть строки, без кавычек как готовое значение. */
const fillJson = (text: string, get: (ref: string) => Sample) =>
  text.replace(/"(?:[^"\\]|\\.)*"|\{\{([^{}]+)\}\}/g, (part, ref?: string) => (ref === undefined ? fill(part, get, (s) => JSON.stringify(s).slice(1, -1)) : JSON.stringify(get(ref.trim()))));

function pick(json: unknown, path: string): Json {
  let at: unknown = json;
  for (const key of path.trim().split('.')) at = typeof at === 'object' && at !== null && Object.hasOwn(at, key) ? (at as Record<string, unknown>)[key] : undefined;
  return (at ?? null) as Json;
}

export async function testHttp(db: Db, step: HttpStep, values: Record<string, Sample>) {
  let secret = '';
  if (step.secret) {
    const [s] = await db<{ value: Uint8Array }[]>`select value from secrets where name = ${step.secret}`;
    if (!s) throw missing(tr('Секрета «{secret}» нет в настройках', { secret: step.secret }));
    secret = openSecret(s.value);
    if (/^https?:\/\/[^/?#]*\{\{/.test(step.url)) throw bad('Секрет нельзя отправлять на адрес, который берётся из заявки. Напишите адрес сервиса полностью');
  }
  const get = (ref: string): Sample => (ref === 'secret' ? secret : (values[ref] ?? null));
  // Сервис может вернуть присланный ключ: человеку его не показываем.
  const hide = (text: string) => (secret ? [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)].reduce((t, s) => t.replaceAll(s, '•••'), text) : text);
  const call = {
    method: step.method, url: fill(step.url, get, encodeURIComponent), headers: step.headers.map((h) => ({ name: h.name, value: fill(h.value, get, (s) => s.replace(/[\r\n]+/g, ' ')) })),
    body: /^\s*[[{]/.test(step.body) ? fillJson(step.body, get) : fill(step.body, get, (s) => s),
  };
  const reply = await outside(db, { kind: 'http', to: `${call.method} ${hide(call.url)}`, title: step.title ?? '', body: hide(call.body), ask: asksOf(step.save) }, () => sendHttp(call), fakeAnswer);
  let json: unknown = null;
  try {
    json = JSON.parse(hide(reply.text));
  } catch {
    // Ответ не JSON: сохранить из него нечего, но показать его можно.
  }
  return { status: reply.status, text: hide(reply.text).slice(0, 5000), saved: step.save.map((s) => ({ name: s.field.name, path: s.path, value: pick(json, s.path) })) };
}
