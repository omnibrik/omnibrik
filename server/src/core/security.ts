import { argon2, createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { tr } from '@crm/shared/i18n';
import { config } from '../config.ts';
import { AppError } from './errors.ts';

const derive = promisify(argon2) as unknown as (kind: 'argon2id', o: object) => Promise<Buffer>;
const COST = { memory: 19_456, passes: 2, parallelism: 1 };

export async function hashPassword(password: string): Promise<string> {
  const nonce = randomBytes(16);
  const tag = await derive('argon2id', { message: Buffer.from(password.normalize('NFC')), nonce, tagLength: 32, ...COST });
  return ['argon2id', COST.memory, COST.passes, COST.parallelism, nonce.toString('base64url'), tag.toString('base64url')].join('$');
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [kind, memory, passes, parallelism, nonce, tag] = stored.split('$');
  if (kind !== 'argon2id' || !tag) return false;
  const expected = Buffer.from(tag, 'base64url');
  const actual = await derive('argon2id', {
    message: Buffer.from(password.normalize('NFC')),
    nonce: Buffer.from(nonce, 'base64url'),
    tagLength: expected.length,
    memory: Number(memory),
    passes: Number(passes),
    parallelism: Number(parallelism),
  });
  return timingSafeEqual(actual, expected);
}

export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (token: string) => createHash('sha256').update(token).digest();

const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
const pick = (n: number) => Array.from({ length: n }, () => LETTERS[randomInt(LETTERS.length)]).join('');
/** Временный пароль, который удобно продиктовать: xxxx-xxxx-xxxx. */
export const temporaryPassword = () => `${pick(4)}-${pick(4)}-${pick(4)}`;
/** Код из шести цифр: его присылают в SMS, письме или Телеграме. */
export const sixDigits = () => String(randomInt(1_000_000)).padStart(6, '0');
/** Запасной код: xxxxx-xxxxx. */
export const backupCode = () => `${pick(5)}-${pick(5)}`;
/** Короткий id для полей, шагов и вариантов списка. */
export const shortId = (prefix = '') => `${prefix}${pick(8)}`;

export function passwordProblem(password: string, login: string): string | null {
  if (password.length < 10) return tr('Пароль должен быть не короче 10 символов');
  if (password.toLowerCase().includes(login)) return tr('Пароль не должен содержать логин');
  if (/^(.)\1+$/.test(password)) return tr('Слишком простой пароль');
  return null;
}

// ——— Секреты для запросов в другие сервисы ———

let secretKey: Buffer | undefined;
/** Процессов бывает несколько. Файл появляется сразу целиком: иначе сосед успел бы прочитать его ещё пустым. */
function makeSecretKey(file: string): void {
  const temp = `${file}.${randomBytes(6).toString('hex')}`;
  writeFileSync(temp, randomBytes(32), { flag: 'wx', mode: 0o600 });
  try {
    linkSync(temp, file);
  } catch {
    // Файл уже есть: сосед успел раньше, берём его ключ. Нет: диск не умеет жёстких ссылок, поэтому файл просто переезжает.
    if (!existsSync(file)) renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}
/** Ключ лежит отдельно от базы: по одной её копии секреты не прочитать. */
function loadSecretKey(): Buffer {
  if (secretKey) return secretKey;
  const file = resolve(config.dataDir, 'secret.key');
  mkdirSync(config.dataDir, { recursive: true });
  if (!existsSync(file)) makeSecretKey(file);
  const key = readFileSync(file);
  if (key.length !== 32) throw new Error('Файл data/secret.key повреждён');
  return (secretKey = key);
}
let codeKey: Buffer | undefined;
/**
 * Хеш короткого кода. Шесть цифр перебираются за миг, поэтому хеш берётся с ключом, которого в базе нет.
 * scope: для чего код выдан. Код, выданный для другого, не подойдёт.
 */
export function codeHash(scope: string, code: string): Buffer {
  codeKey ??= Buffer.from(hkdfSync('sha256', loadSecretKey(), '', 'crm signin codes', 32));
  return createHmac('sha256', codeKey).update(JSON.stringify([scope, code])).digest();
}
export const sameHash = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && timingSafeEqual(a, b);

let printKey: Buffer | undefined;
/** Отпечаток секрета: одинаковые значения дают одинаковый отпечаток, а подобрать значение по нему без ключа нельзя. */
export function secretPrint(text: string): Buffer {
  printKey ??= Buffer.from(hkdfSync('sha256', loadSecretKey(), '', 'crm secret prints', 32));
  return createHmac('sha256', printKey).update(text).digest();
}

export function sealSecret(text: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', loadSecretKey(), iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}
/**
 * Правила для страниц самой системы. Браузер выполняет только скрипты с её адреса: код, который кто-то сумел вписать в страницу, не запустится.
 * frames: внутри чьих страниц её можно открыть. У страниц модулей и писем правила свои и строже: они живут в отдельной рамке.
 */
export const pagePolicy = (frames: string): string => `script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors ${frames}`;

/** Записано другим ключом: файл secret.key потеряли, заменили или перенесли базу без него. Это не поломка программы, и человеку нужно знать, что делать. */
export const lostSecret = () => new AppError(409, 'lost', 'Сохранённый пароль или ключ не прочитать: на сервере уже другой файл secret.key. Верните прежний из резервной копии или впишите пароль заново');
export function openSecret(sealed: Uint8Array): string {
  const key = loadSecretKey();
  try {
    const all = Buffer.from(sealed);
    const decipher = createDecipheriv('aes-256-gcm', key, all.subarray(0, 12));
    decipher.setAuthTag(all.subarray(12, 28));
    return Buffer.concat([decipher.update(all.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    throw lostSecret();
  }
}
/** Прочитается ли: страницы настроек открываются и тогда, когда прочитать нечем. */
export function readable(sealed: Uint8Array): boolean {
  try {
    openSecret(sealed);
    return true;
  } catch {
    return false;
  }
}
