// Коды из приложения: RFC 6238 поверх RFC 4226. SHA-1, шесть цифр и 30 секунд понимают все приложения.
import { createHmac, randomBytes } from 'node:crypto';

const STEP = 30;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(bytes: Uint8Array): string {
  const bits = [...bytes].map((b) => b.toString(2).padStart(8, '0')).join('');
  return (bits.match(/.{1,5}/g) ?? []).map((x) => ALPHABET[parseInt(x.padEnd(5, '0'), 2)]).join('');
}
export function fromBase32(text: string): Buffer {
  const bits = [...text].map((c) => ALPHABET.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((x) => parseInt(x, 2)));
}
export const newSecret = (): string => base32(randomBytes(20));

export const stepAt = (ms: number): number => Math.floor(ms / 1000 / STEP);
export function codeAt(key: Uint8Array, step: number, digits = 6): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', key).update(counter).digest();
  const at = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}
/** Окно, которому принадлежит код; null: не подошёл. Соседние окна нужны, если часы телефона спешат или отстают. after: окна до него уже использованы. */
export function findStep(secret: string, code: string, after: number, now = Date.now()): number | null {
  const key = fromBase32(secret);
  const step = stepAt(now);
  for (const s of [step, step - 1, step + 1]) if (s > after && codeAt(key, s) === code) return s;
  return null;
}
/** Ссылка для QR-кода. */
export function totpUri(secret: string, company: string, login: string): string {
  const name = (t: string) => encodeURIComponent(t.replaceAll(':', ' '));
  return `otpauth://totp/${name(company)}:${name(login)}?secret=${secret}&issuer=${name(company)}&algorithm=SHA1&digits=6&period=${STEP}`;
}
