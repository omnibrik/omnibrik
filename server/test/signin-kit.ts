// Для тестов входа: браузер со своими куками и адресом, программный ключ входа, отправитель кодов.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import type { CodeKind, ContactKind, SigninSettings } from '@crm/shared/signin';
import { config } from '../src/config.ts';
import { codesIdle, contactOf, registerCodeSender } from '../src/core/codes.ts';
import { codeAt, fromBase32, stepAt } from '../src/modules/auth/totp.ts';
import type { Client, Reply, TestApp } from './helpers.ts';

export const PASSWORD = 'проверка-2026';

export class Browser {
  jar = new Map<string, string>();
  t: TestApp;
  ip: string;
  agent: string;
  constructor(t: TestApp, o: { ip?: string; agent?: string } = {}) {
    this.t = t;
    this.ip = o.ip ?? '198.51.100.1';
    this.agent = o.agent ?? 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0';
  }
  async send(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const r = await this.t.app.inject({
      method, url: `/api${url}`, remoteAddress: this.ip, headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '), 'x-crm': '1', 'user-agent': this.agent, ...headers }, ...(body === undefined ? {} : { payload: body as object }),
    });
    for (const c of r.cookies) {
      if (!c.value || (c.expires && c.expires <= new Date())) this.jar.delete(c.name);
      else this.jar.set(c.name, c.value);
    }
    return { status: r.statusCode, body: String(r.headers['content-type']).includes('json') ? r.json() : r.body };
  }
  get = (url: string) => this.send('GET', url);
  post = (url: string, body: unknown = {}) => this.send('POST', url, body);
  login = (login: string, password = PASSWORD) => this.post('/login', { login, password });
  /** Вошёл ли браузер по-настоящему. */
  inside = async () => (await this.get('/directory')).status === 200;
}

export const ok = async <T = any>(r: Promise<Reply<T>>): Promise<T> => {
  const x = await r;
  assert.ok(x.status < 300, `${x.status} ${JSON.stringify(x.body)}`);
  return x.body;
};
export const fails = async (r: Promise<Reply>, status: number, code?: string): Promise<Reply> => {
  const x = await r;
  assert.equal(x.status, status, JSON.stringify(x.body));
  if (code) assert.equal(x.body.error.code, code);
  return x;
};
export const setup = (admin: Client, patch: Partial<SigninSettings>) => ok(admin.put('/settings/signin', patch));
export const loginOf = async (t: TestApp, id: string): Promise<string> => (await t.sql`select login from users where id = ${id}`)[0].login;

/** Код, который показало бы приложение. shift: на сколько окон спешат часы телефона. */
export const appCode = (secret: string, shift = 0) => codeAt(fromBase32(secret), stepAt(Date.now()) + shift);
/** Настраивает приложение и возвращает его секрет с запасными кодами. */
export async function addApp(b: Browser): Promise<{ secret: string; codes: string[] | null }> {
  const { id, secret, qr, uri } = await ok(b.post('/signin/ways/app'));
  assert.match(qr, /^<svg/);
  assert.match(uri, new RegExp(`^otpauth://totp/.+secret=${secret}`));
  // Прошлое окно: тогда следующий код из приложения сразу годится для входа.
  const { codes } = await ok(b.post(`/signin/ways/app/${id}`, { code: appCode(secret, -1) }));
  return { secret, codes };
}

/** Что пришло людям: последний код на каждый адрес. */
export const inbox = new Map<string, string>();
export const sent: string[] = [];
export function fakeSender(id: CodeKind, contact: ContactKind | undefined, o: { addressOf?: (userId: string) => string | null; before?: () => Promise<void> } = {}): void {
  registerCodeSender({
    id, name: id, contact, ready: async () => true, addressOf: async (db, u) => (contact ? contactOf(db, u.id, contact) : (o.addressOf?.(u.id) ?? null)),
    async send(_sql, { address, code, text }) {
      await o.before?.();
      assert.ok(text.includes(code));
      inbox.set(address, code);
      sent.push(address);
    },
  });
}
export const codeFor = async (address: string): Promise<string> => {
  await codesIdle();
  const code = inbox.get(address);
  assert.ok(code, `на ${address} ничего не пришло`);
  return code;
};
export const wrongFor = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
export async function confirmContact(b: Browser, kind: ContactKind, value: string): Promise<void> {
  await ok(b.post('/signin/contacts', { kind, value }));
  await ok(b.post('/signin/contacts/confirm', { kind, code: await codeFor(value) }));
}

/** Программный ключ входа. Подписывает так же, как телефон или аппаратный ключ. */
export class SoftKey {
  id = randomBytes(32);
  counter = 0;
  privateKey: KeyObject;
  cose: Uint8Array;
  user = '';
  constructor() {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.privateKey = pair.privateKey;
    const { x, y } = pair.publicKey.export({ format: 'jwk' });
    this.cose = isoCBOR.encode(new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(x!, 'base64url'))], [-3, new Uint8Array(Buffer.from(y!, 'base64url'))]]) as never);
  }
  private data(type: string, challenge: string, origin: string) {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }
  private auth(rpId: string, flags: number, extra: Uint8Array = new Uint8Array()) {
    const n = Buffer.alloc(4);
    n.writeUInt32BE(this.counter);
    return Buffer.concat([createHash('sha256').update(rpId).digest(), Buffer.from([flags]), n, extra]);
  }
  create(options: any, origin = new URL(config.publicUrl).origin) {
    this.user = options.user.id;
    const size = Buffer.alloc(2);
    size.writeUInt16BE(this.id.length);
    const authData = this.auth(options.rp.id, 0x45, Buffer.concat([Buffer.alloc(16), size, this.id, this.cose]));
    const attestation = isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]]) as never);
    const id = this.id.toString('base64url');
    return { id, rawId: id, type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: this.data('webauthn.create', options.challenge, origin).toString('base64url'), attestationObject: Buffer.from(attestation).toString('base64url'), transports: ['internal'] } };
  }
  /** verified: устройство само проверило лицо, палец или код. */
  sign(options: any, o: { origin?: string; verified?: boolean; counter?: number } = {}) {
    this.counter = o.counter ?? this.counter + 1;
    const client = this.data('webauthn.get', options.challenge, o.origin ?? new URL(config.publicUrl).origin);
    const auth = this.auth(options.rpId, o.verified === false ? 0x01 : 0x05);
    const signature = sign('sha256', Buffer.concat([auth, createHash('sha256').update(client).digest()]), this.privateKey);
    const id = this.id.toString('base64url');
    return { id, rawId: id, type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: client.toString('base64url'), authenticatorData: auth.toString('base64url'), signature: signature.toString('base64url'), userHandle: this.user } };
  }
}
export async function addKey(b: Browser): Promise<SoftKey> {
  const key = new SoftKey();
  await ok(b.post('/signin/ways/key', { key: key.create(await ok(b.post('/signin/ways/key/ask'))) }));
  return key;
}
