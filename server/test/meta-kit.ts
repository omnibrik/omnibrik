// Местная замена серверов Meta: отвечает на те же запросы, что Graph API, помнит всё, что ей прислали, и умеет присылать подписанные события.
import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { config } from '../src/config.ts';
import { channelsIdle } from '../src/core/channels.ts';
import { hookUrl, hookWord, metaIdle, type MetaChannel } from '../src/modules/meta/hooks.ts';
import { answering } from './fake-http.ts';
import type { TestApp } from './talk-kit.ts';

export interface MetaCall {
  method: string;
  path: string;
  query: Record<string, string>;
  token: string;
  body: any;
}
interface Refusal {
  /** Начало адреса без номера версии. */
  path: string;
  method?: string;
  /** Только для сообщения этого вида: отметка «прочитано» идёт на тот же адрес. */
  type?: string;
  status?: number;
  error?: { code: number; error_subcode?: number; message?: string };
  /** Соединение рвётся после того, как запрос дошёл. */
  hang?: boolean;
}
export const APP = { id: '900100200', secret: 'a1b2c3d4e5f6a7b8' };
export const TOKEN = 'EAAtesttoken0123456789';
export class FakeMeta {
  calls: MetaCall[] = [];
  refuse: Refusal[] = [];
  url = '';
  scopes = ['whatsapp_business_messaging', 'whatsapp_business_management', 'instagram_basic', 'instagram_manage_messages'];
  tokens = new Set([TOKEN]);
  expires = 0;
  phones: Record<string, Record<string, unknown>> = { 1112223334: { id: '1112223334', display_phone_number: '+1 202-555-0100', verified_name: 'Магазин', quality_rating: 'GREEN', status: 'CONNECTED', code_verification_status: 'VERIFIED' } };
  pin = '';
  templates: Record<string, unknown>[] = [];
  /** object → что вписано в панели приложения. */
  hooks: Record<string, { callback_url: string; fields: string[] }> = {};
  files = new Map<string, { body: Buffer; mime: string }>();
  /** Instagram: кто хозяин ключа и какие аккаунты открыл Unified Login. */
  instagram = new Map<string, { user_id: string; username: string }>();
  assigned: { id: string; username: string }[] = [];
  people: Record<string, { name?: string; username?: string }> = {};
  private n = 0;
  close = async (): Promise<void> => {};
  sent = (path = '/messages'): MetaCall[] => this.calls.filter((c) => c.method === 'POST' && c.path.endsWith(path));
  /** Только сообщения: без отметок «прочитано» и «печатает». */
  get messages(): any[] {
    return this.sent().map((c) => c.body).filter((b) => !b.status && !b.sender_action);
  }
  answer(c: MetaCall): { status?: number; body: unknown; raw?: { body: Buffer; mime: string } } {
    const no = (code: number, message: string, status = 400) => ({ status, body: { error: { code, message } } });
    const app = c.token === `${APP.id}|${APP.secret}`;
    if (c.path === 'debug_token') {
      if (!app) return no(190, 'Invalid OAuth access token signature.');
      const ok = this.tokens.has(c.query.input_token);
      return { body: { data: { app_id: APP.id, is_valid: ok, expires_at: this.expires, scopes: this.scopes } } };
    }
    if (c.path === `${APP.id}/subscriptions`) return app ? { body: { data: Object.entries(this.hooks).map(([object, h]) => ({ object, callback_url: h.callback_url, active: true, fields: h.fields.map((name) => ({ name })) })) } } : no(190, 'Invalid OAuth access token signature.');
    if (c.path.startsWith('file/')) { const f = this.files.get(c.path.slice(5)); return f ? { body: null, raw: f } : no(100, 'gone', 404); }
    // Ключ Instagram Login живёт на своём сервере, а здесь он один и тот же.
    if (c.path === 'me' && c.query.fields?.includes('user_id')) { const me = this.instagram.get(c.token); return me ? { body: { ...me, id: `app-${me.user_id}` } } : no(190, 'Invalid OAuth access token.'); }
    if (c.path === 'refresh_access_token') {
      const me = this.instagram.get(c.query.access_token);
      if (!me) return no(190, 'Session has expired');
      const fresh = `IGAAfresh${++this.n}0123456789`;
      this.instagram.set(fresh, me);
      return { body: { access_token: fresh, token_type: 'bearer', expires_in: 5_184_000 } };
    }
    if (!this.tokens.has(c.token) && !this.instagram.has(c.token)) return no(190, `Error validating access token: ${c.token}`, 401);
    if (c.path === 'me/assigned_instagram_accounts') return { body: { data: this.assigned } };
    const [id, tail = ''] = c.path.split('/');
    if (tail === 'phone_numbers') return id === '5556667778' ? { body: { data: Object.values(this.phones) } } : no(100, 'Unsupported get request. Object does not exist');
    if (tail === 'message_templates') return { body: { data: this.templates } };
    if (tail === 'subscribed_apps') return { body: { success: true } };
    if (tail === 'register') {
      if (this.pin && c.body.pin !== this.pin) return no(133005, 'Two step verification PIN mismatch');
      this.phones[id].status = 'CONNECTED';
      return { body: { success: true } };
    }
    if (tail === 'media') return { body: { id: `media-${++this.n}` } };
    if (tail === 'messages') {
      if (c.body.status || c.body.sender_action) return { body: { success: true } };
      if (c.body.recipient?.id) return { body: { recipient_id: c.body.recipient.id, message_id: `ig-out-${++this.n}` } };
      return { body: { messaging_product: 'whatsapp', contacts: [c.body.recipient ? { input: c.body.recipient, user_id: c.body.recipient } : { input: c.body.to, wa_id: String(c.body.to).replace('+', '') }], messages: [{ id: `wamid.out${++this.n}` }] } };
    }
    if (this.phones[id]) return { body: this.phones[id] };
    if (this.files.has(id)) return { body: { id, url: `${this.url}/file/${id}`, mime_type: this.files.get(id)!.mime } };
    if (this.people[id]) return { body: { ...this.people[id], id } };
    return no(100, 'Unsupported get request');
  }
  /** Событие с подписью, как его присылает Meta. */
  async hook(t: TestApp, channel: MetaChannel, body: unknown, o: { secret?: string; sign?: string } = {}): Promise<number> {
    const raw = JSON.stringify(body);
    const r = await t.app.inject({ method: 'POST', url: channel === 'whatsapp' ? '/api/whatsapp/hook' : '/api/instagram/hook', payload: raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': o.sign ?? `sha256=${createHmac('sha256', o.secret ?? APP.secret).update(raw).digest('hex')}` } });
    return r.statusCode;
  }
  /** Адрес и слово, вписанные в панели приложения. */
  subscribe(channel: MetaChannel, fields = ['messages']): void {
    this.hooks[channel === 'whatsapp' ? 'whatsapp_business_account' : 'instagram'] = { callback_url: hookUrl(channel), fields };
  }
}
const bodyOf = async (req: IncomingMessage): Promise<any> => {
  const parts: Buffer[] = [];
  for await (const p of req) parts.push(p as Buffer);
  const raw = Buffer.concat(parts);
  const type = String(req.headers['content-type'] ?? '');
  if (!type.startsWith('multipart/')) return raw.length ? JSON.parse(raw.toString()) : {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of await new Response(new Uint8Array(raw), { headers: { 'content-type': type } }).formData()) out[k] = typeof v === 'string' ? v : { name: v.name, type: v.type, size: v.size };
  return out;
};
export async function fakeMeta(): Promise<FakeMeta> {
  const meta = new FakeMeta();
  const server = createServer(answering(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const call: MetaCall = { method: req.method ?? 'GET', path: u.pathname.replace(/^\/(v\d+\.\d+\/)?/, ''), query: Object.fromEntries(u.searchParams), token: String(req.headers.authorization ?? '').replace('Bearer ', ''), body: await bodyOf(req) };
    meta.calls.push(call);
    const i = meta.refuse.findIndex((r) => call.path.startsWith(r.path) && (!r.method || r.method === call.method) && (!r.type || r.type === call.body?.type));
    if (i >= 0) {
      const [r] = meta.refuse.splice(i, 1);
      return r.hang ? void req.socket.destroy() : void res.writeHead(r.status ?? 400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Отказ', ...r.error } }));
    }
    const a = meta.answer(call);
    if (a.raw) return void res.writeHead(200, { 'content-type': a.raw.mime }).end(a.raw.body);
    res.writeHead(a.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(a.body));
  }));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  meta.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const was = { metaApi: config.metaApi, instagramApi: config.instagramApi, publicUrl: config.publicUrl };
  Object.assign(config, { metaApi: meta.url, instagramApi: meta.url, publicUrl: 'https://crm.example.com' });
  meta.close = async () => {
    Object.assign(config, was);
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
  };
  return meta;
}
export { hookUrl, hookWord };
/** Ждёт, пока события разобраны, а сообщения отправлены. */
export async function calm(t: TestApp): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await t.settle();
    await metaIdle();
    await channelsIdle();
  }
}
