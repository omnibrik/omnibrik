// Подпись файла модуля: Ed25519 по содержимому без самой подписи. По ключу автора узнают, что обновление прислал он же.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { isObj } from '@crm/shared/config/doc';
import { tr } from '@crm/shared/i18n';
import type { PluginFile } from '@crm/shared/plugin';
import { bad } from '../../core/errors.ts';

/** Один и тот же текст для одного и того же содержимого, как бы ни стояли ключи. */
const canon = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canon).join(',')}]` : isObj(v) ? `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v ?? null);
const bodyOf = (file: object): Buffer => {
  const { sign: _, ...rest } = file as { sign?: unknown };
  return Buffer.from(`crm-module\n${canon(rest)}`, 'utf8');
};
export const digest = (file: unknown): string => createHash('sha256').update(canon(file)).digest('base64url');

const PUBLIC = Buffer.from('302a300506032b6570032100', 'hex');
const SECRET = Buffer.from('302e020100300506032b657004220420', 'hex');
/** Пара ключей автора, обе части в base64. */
export function newAuthor(): { key: string; secret: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { key: publicKey.export({ type: 'spki', format: 'der' }).subarray(PUBLIC.length).toString('base64'), secret: privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(SECRET.length).toString('base64') };
}
export function signFile<T extends object>(file: T, author: { key: string; secret: string }): T & { sign: { key: string; value: string } } {
  const secret = createPrivateKey({ key: Buffer.concat([SECRET, Buffer.from(author.secret, 'base64')]), format: 'der', type: 'pkcs8' });
  return { ...file, sign: { key: author.key, value: sign(null, bodyOf(file), secret).toString('base64') } };
}
/** Ключ автора; null: файл без подписи. Подпись, которая не сходится, это ошибка: файл меняли после автора. raw: файл, как его прислали, до обычных значений. */
export function authorOf(raw: object): string | null {
  const s = (raw as Partial<PluginFile>).sign;
  if (!s) return null;
  let ok = false;
  try {
    const key = Buffer.from(s.key, 'base64');
    if (key.length === 32) ok = verify(null, bodyOf(raw), createPublicKey({ key: Buffer.concat([PUBLIC, key]), format: 'der', type: 'spki' }), Buffer.from(s.value, 'base64'));
  } catch {
    ok = false;
  }
  if (!ok) throw bad(tr('Подпись не сходится: файл изменили после того, как автор его подписал. Возьмите файл у автора'));
  return s.key;
}
