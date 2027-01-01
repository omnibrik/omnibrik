// Проверка отправителя: подпись HMAC, время с подписью в одном заголовке, Standard Webhooks или секретное слово.
//   Standard Webhooks: https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
//   t=…,v1=…: https://docs.stripe.com/webhooks#verify-manually
//   sha256=<hex>: https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries, base64: https://shopify.dev/docs/apps/build/webhooks/verify-deliveries
//   v0:{time}:{body}: https://docs.slack.dev/authentication/verifying-requests-from-slack
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Json } from '@crm/shared/fields';
import { phrase, type Phrase } from '@crm/shared/i18n';
import type { HookSign } from '@crm/shared/process';

/** Старше пяти минут: кто-то повторяет подслушанное сообщение. Столько же советуют Stripe и Slack. */
const FRESH = 300;
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && timingSafeEqual(a, b);
/** Длина слов не выдаётся: сравниваются их отпечатки. */
export const sameWord = (a: string, b: string): boolean => same(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
const one = (v: unknown): string | null => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : typeof v === 'number' ? String(v) : null);
const late = (at: string): boolean => !/^\d{9,13}(\.\d+)?$/.test(at) || Math.abs(Date.now() / 1000 - Number(at) / (at.length > 11 && !at.includes('.') ? 1000 : 1)) > FRESH;
/** Подпись приходит то шестнадцатеричной записью, то base64, иногда с приставкой «sha256=» или «v0=». */
function fits(sent: string, real: Buffer): boolean {
  const bare = sent.trim().replace(/^(sha-?\d+|v\d+)=/i, '');
  return same(Buffer.from(bare, /^[0-9a-f]+$/i.test(bare) && bare.length === real.length * 2 ? 'hex' : 'base64'), real);
}

/** Секрет Standard Webhooks это base64: whsec_… Сам ключ по их правилам от 24 байт, берём от 16: короче подбирают. null: вписано не то. */
export function standardKey(secret: string): Buffer | null {
  const bare = secret.trim().replace(/^(v1,)?whsec_/, '');
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(bare) || bare.replace(/=+$/, '').length % 4 === 1) return null;
  const key = Buffer.from(bare, 'base64');
  return key.length >= 16 ? key : null;
}
/** Секрет не подходит способу подписи: что вписать вместо него. null: подходит. */
export const badKey = (way: HookSign['way'], secret: string): Phrase | null =>
  way === 'standard' && !standardKey(secret) ? phrase('Секрет для Standard Webhooks вписан неверно: нужна длинная строка латиницей, обычно она начинается с whsec_. Скопируйте её в сервисе целиком') : null;

const NONE = (header: string): Phrase => phrase('Подписи нет: заголовок «{header}» не пришёл', { header });
const WRONG = (): Phrase => phrase('Подпись не сошлась: проверьте секрет и способ подписи');
const LATE = (): Phrase => phrase('Время в подписи расходится с нашим больше чем на пять минут');

export interface Came {
  raw: Buffer;
  headers: Record<string, unknown>;
  query: Record<string, unknown>;
  body: Json | undefined;
}
/** null: отправитель настоящий. */
export function wrongSender(s: HookSign, secret: string, m: Came): Phrase | null {
  const header = (name: string) => one(m.headers[name.trim().toLowerCase()]);
  if (s.way === 'word') {
    const body = typeof m.body === 'object' && m.body !== null && !Array.isArray(m.body) ? m.body : {};
    const sent = s.in === 'header' ? header(s.name) : one((s.in === 'query' ? m.query : (body as Record<string, unknown>))[s.name.trim()]);
    if (sent === null) return phrase('Секретного слова нет: «{name}» не пришло', { name: s.name });
    // «Bearer …» и «Basic …» это обёртки: во второй логин и пароль записаны через двоеточие.
    const basic = s.in === 'header' && /^basic\s+(\S+)$/i.exec(sent);
    const bare = basic ? Buffer.from(basic[1], 'base64').toString('utf8') : s.in === 'header' ? sent.replace(/^(bearer|token)\s+/i, '') : sent;
    return sameWord(bare, secret) || sameWord(sent, secret) ? null : phrase('Секретное слово не подошло');
  }
  if (s.way === 'standard') {
    const key = standardKey(secret);
    if (!key) return badKey(s.way, secret);
    const [id, at, list] = ['webhook-id', 'webhook-timestamp', 'webhook-signature'].map(header);
    if (!id || !at || !list) return NONE(!list ? 'webhook-signature' : !at ? 'webhook-timestamp' : 'webhook-id');
    const real = createHmac('sha256', key).update(`${id}.${at}.`).update(m.raw).digest();
    // Пока секрет меняют, подписей несколько, через пробел.
    if (!list.split(' ').some((x) => x.startsWith('v1,') && same(Buffer.from(x.slice(3), 'base64'), real))) return WRONG();
    return late(at) ? LATE() : null;
  }
  const sent = header(s.header);
  if (!sent) return NONE(s.header);
  if (s.way === 'timed') {
    const parts = sent.split(/[,;]/).map((x) => x.trim().split('=')).map(([k, ...v]) => [k, v.join('=')]);
    const at = parts.find(([k]) => k === 't' || k === 'ts')?.[1];
    if (!at) return WRONG();
    const real = createHmac('sha256', secret).update(`${at}.`).update(m.raw).digest();
    if (!parts.some(([k, v]) => /^(v1|h1)$/.test(k) && fits(v, real))) return WRONG();
    return late(at) ? LATE() : null;
  }
  const at = s.time ? header(s.time) : null;
  if (s.time && !at) return NONE(s.time);
  const mac = createHmac(s.algo, secret);
  for (const part of (s.over || '{body}').split(/(\{body\}|\{time\})/)) mac.update(part === '{body}' ? m.raw : part === '{time}' ? (at ?? '') : part);
  if (!fits(sent, mac.digest())) return WRONG();
  return at && late(at) ? LATE() : null;
}
/** В каких именах приходит слово или подпись: их значения никому не показываются. */
export const signNames = (s: HookSign | null | undefined): string[] => (!s ? [] : s.way === 'word' ? [s.name] : s.way === 'standard' ? ['webhook-signature'] : [s.header]);
