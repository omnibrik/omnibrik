// Ключи входа (WebAuthn): Face ID, отпечаток, аппаратный ключ. Проверку подписи делает библиотека @simplewebauthn/server.
import { isIP } from 'node:net';
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse, type AuthenticationResponseJSON, type RegistrationResponseJSON } from '@simplewebauthn/server';
import { z } from 'zod';
import { config } from '../../config.ts';
import { issueCode, takeCode } from '../../core/codes.ts';
import type { Db, Sql } from '../../db.ts';

/** Ключ действует только на том адресе, где его создали. */
const place = () => {
  const { origin, hostname } = new URL(config.publicUrl);
  return { origin, id: hostname };
};
export function keysWork(): boolean {
  const { origin, id } = place();
  return !isIP(id.replace(/^\[|\]$/g, '')) && (origin.startsWith('https://') || id === 'localhost' || id.endsWith('.localhost'));
}

/** ES256, EdDSA и RS256: их понимают все телефоны, браузеры и аппаратные ключи. */
const ALGORITHMS = [-7, -8, -257];
const text = z.string().max(20_000);
/** Ответ браузера. Лишнего не храним и не передаём дальше. */
export const createdSchema = z.object({
  id: text, rawId: text, type: z.literal('public-key'), clientExtensionResults: z.looseObject({}).default({}), authenticatorAttachment: z.string().max(40).optional(),
  response: z.object({ clientDataJSON: text, attestationObject: text, transports: z.array(z.string().max(40)).max(10).optional() }),
}).transform((x) => x as unknown as RegistrationResponseJSON);
export const signedSchema = z.object({
  id: text, rawId: text, type: z.literal('public-key'), clientExtensionResults: z.looseObject({}).default({}), authenticatorAttachment: z.string().max(40).optional(),
  response: z.object({ clientDataJSON: text, authenticatorData: text, signature: text, userHandle: text.nullish().transform((x) => x ?? undefined) }),
}).transform((x) => x as unknown as AuthenticationResponseJSON);

const challengeOf = (r: { response: { clientDataJSON: string } }): string => {
  try {
    return String(JSON.parse(Buffer.from(r.response.clientDataJSON, 'base64url').toString('utf8')).challenge ?? '');
  } catch {
    return '';
  }
};
/** Задание одноразовое: повтор перехваченного ответа не пройдёт. */
const ours = async (sql: Sql, scope: string, r: { response: { clientDataJSON: string } }) => !!(await takeCode(sql, scope, challengeOf(r)));

export async function askNewKey(sql: Sql, scope: string, o: { company: string; userId: string; login: string; name: string }) {
  const { id } = place();
  const known = await sql<{ credential: string; transports: string[] | null }[]>`select credential, transports from signin_ways where user_id = ${o.userId} and kind = 'key'`;
  const options = await generateRegistrationOptions({
    rpName: o.company, rpID: id, userID: new Uint8Array(Buffer.from(o.userId)), userName: o.login, userDisplayName: o.name, attestationType: 'none', supportedAlgorithmIDs: ALGORITHMS,
    excludeCredentials: known.map((k) => ({ id: k.credential, ...(k.transports ? { transports: k.transports } : {}) })), authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
  });
  await issueCode(sql, scope, null, options.challenge);
  return options;
}
export async function readNewKey(sql: Sql, scope: string, response: RegistrationResponseJSON): Promise<{ credential: string; publicKey: Buffer; counter: number; transports: string[] | null } | null> {
  if (!(await ours(sql, scope, response))) return null;
  const { origin, id } = place();
  const r = await verifyRegistrationResponse({ response, expectedChallenge: challengeOf(response), expectedOrigin: origin, expectedRPID: id, requireUserVerification: false, supportedAlgorithmIDs: ALGORITHMS }).catch(() => null);
  if (!r?.verified) return null;
  const c = r.registrationInfo.credential;
  return { credential: c.id, publicKey: Buffer.from(c.publicKey), counter: c.counter, transports: c.transports ?? null };
}

/**
 * userId: ключи этого человека. null: вход без логина, ключ выбирает сам браузер.
 * verify: ключ заменяет и пароль, поэтому устройство обязано само проверить человека: лицо, палец или код.
 */
export async function askKey(sql: Sql, scope: string, { userId, verify }: { userId: string | null; verify: boolean }) {
  const known = userId ? await sql<{ credential: string; transports: string[] | null }[]>`select credential, transports from signin_ways where user_id = ${userId} and kind = 'key'` : [];
  const options = await generateAuthenticationOptions({
    rpID: place().id, userVerification: verify ? 'required' : 'preferred', ...(userId ? { allowCredentials: known.map((k) => ({ id: k.credential, ...(k.transports ? { transports: k.transports } : {}) })) } : {}),
  });
  await issueCode(sql, scope, null, options.challenge);
  return options;
}
/** Чей это ключ. null: не подошёл. Счётчик, который не вырос, значит, что ключ скопировали: такой ответ отклоняется. */
export async function readKey(sql: Sql, scope: string, response: AuthenticationResponseJSON, o: { userId: string | null; verify: boolean }): Promise<{ userId: string } | null> {
  if (!(await ours(sql, scope, response))) return null;
  const [k] = await sql<{ id: string; user_id: string; public_key: Buffer; counter: number }[]>`select id, user_id, public_key, counter from signin_ways where kind = 'key' and credential = ${response.id}`;
  if (!k || (o.userId && k.user_id !== o.userId)) return null;
  const { origin, id } = place();
  const r = await verifyAuthenticationResponse({
    response, expectedChallenge: challengeOf(response), expectedOrigin: origin, expectedRPID: id, requireUserVerification: o.verify, credential: { id: response.id, publicKey: new Uint8Array(k.public_key), counter: k.counter },
  }).catch(() => null);
  if (!r?.verified) return null;
  const handle = response.response.userHandle;
  if (handle && Buffer.from(handle, 'base64url').toString('utf8') !== k.user_id) return null;
  const next = r.authenticationInfo.newCounter;
  const [mine] = await sql`update signin_ways set counter = ${next}, seen_at = now() where id = ${k.id} and (counter < ${next} or (counter = 0 and ${next} = 0)) returning 1 as ok`;
  return mine ? { userId: k.user_id } : null;
}

export async function saveKey(tx: Db, userId: string, name: string, k: { credential: string; publicKey: Buffer; counter: number; transports: string[] | null }): Promise<void> {
  await tx`insert into signin_ways (user_id, kind, name, credential, public_key, counter, transports, confirmed_at) values (${userId}, 'key', ${name}, ${k.credential}, ${k.publicKey}, ${k.counter}, ${k.transports}, now())`;
}
