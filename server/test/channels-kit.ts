// Поддельные каналы для проверок договора: свой аккаунт «по одному», официальный с окном ответа, обычный без подключений.
import assert from 'node:assert/strict';
import { receiveAct, type Act, type IncomingAct } from '../src/core/channel-acts.ts';
import { ChannelError, channelsIdle, receive, registerChannel, type Incoming, type Outgoing, type Sent } from '../src/core/channels.ts';
import { testApp, type Client, type TestApp } from './talk-kit.ts';

export const LIMITS = { text: 1000, files: 3, fileSize: 10_000_000 };
/** Что получили «сервисы» и что они отвечают. */
export const net = {
  sent: [] as (Outgoing & { channel: string })[],
  acts: [] as Act[],
  answer: null as ((m: Outgoing) => Sent | Promise<Sent>) | null,
  act: null as ((a: Act) => void | Promise<void>) | null,
  alive: {} as Record<string, string>,
  check: null as string | null,
  off: [] as string[],
};
let n = 0;
const put = (channel: string) => async (m: Outgoing): Promise<Sent> => {
  net.sent.push({ ...m, channel });
  return net.answer ? net.answer(m) : { externalId: `out-${++n}` };
};
const change = async (a: Act): Promise<void> => {
  net.acts.push(a);
  await net.act?.(a);
};
export function openFakes(): void {
  const connect = {
    fields: [{ id: 'server', name: 'Адрес сервера', required: true, server: true }, { id: 'token', name: 'Ключ', secret: true, required: true }],
    check: async () => { if (net.check) throw new ChannelError(net.check); },
    off: async (_sql: unknown, a: { id: string }) => void net.off.push(a.id),
  };
  registerChannel({ id: 'own', name: 'Свой аккаунт', note: 'неофициально', icon: 'message-circle', address: 'id', firstBy: 'phone', first: true, oneByOne: true, limits: LIMITS, connect, send: put('own'), act: change, acts: { edit: 15, remove: 0, react: 0, read: 0, typing: 0 }, alive: async (_db, account) => net.alive[account] ?? true });
  registerChannel({
    id: 'cloud', name: 'Официальный', icon: 'badge-check', address: 'phone', first: true, limits: LIMITS, connect, replyHours: 24, send: put('cloud'),
    templates: async () => [{ id: 'ready', name: 'Заказ готов', lang: 'ru', text: 'Здравствуйте, {{1}}! Заказ {{2}} готов.', fields: ['Имя', 'Номер заказа'] }],
  });
  registerChannel({ id: 'plain', name: 'Обычный', icon: 'message-circle', address: 'id', limits: LIMITS, send: put('plain') });
}
export interface World {
  t: TestApp;
  /** Роли «Продажи»: видит все диалоги. */
  seller: Client;
  other: Client;
  sales: string;
  clients: string;
  F: Record<string, string>;
}
export async function ok<T = any>(r: Promise<{ status: number; body: T }>): Promise<T> {
  const x = await r;
  assert.equal(x.status, 200, JSON.stringify(x.body));
  return x.body;
}
export async function world(): Promise<World> {
  const t = await testApp();
  openFakes();
  const seller = await t.user({ roles: ['lead'], team: 'Команда 1', name: 'Анна' });
  const other = await t.user({ roles: ['junior'], team: 'Команда 2', name: 'Борис' });
  const [sales, junior] = [await t.id('roles', 'lead'), await t.id('roles', 'junior')];
  const clients = (await ok(t.admin.post('/bases', { name: 'Покупатели', fields: [{ name: 'Имя', type: 'text' }] }))).id;
  const F: Record<string, string> = { name: (await t.sql`select id from fields where base_id = ${clients}`)[0].id };
  for (const [k, name, type] of [['phone', 'Телефон', 'phone'], ['email', 'Почта', 'email']]) F[k] = (await ok(t.admin.post(`/bases/${clients}/fields`, { name, type }))).id;
  for (const roleId of [sales, junior]) {
    await ok(t.admin.put('/grants', { roleId, object: 'inbox', objectId: '*', rights: { scope: 'all' } }));
    await ok(t.admin.put('/grants', { roleId, object: 'base', objectId: clients, rights: { view: 'all', create: true, edit: 'all', remove: 'none', import: false, export: false, hidden: [], readonly: [] } }));
  }
  await ok(t.admin.put('/inbox/settings', { baseId: clients, phoneField: F.phone, emailField: F.email, assign: { mode: 'manual' } }));
  return { t, seller, other, sales, clients, F };
}
export const says = (t: TestApp, m: Partial<Incoming> & { channel: string; externalId: string }) => t.sql.begin((tx) => receive(tx, { address: 'c-1', name: 'Клиент', text: 'Здравствуйте', ...m })) as unknown as ReturnType<typeof receive>;
export const does = (t: TestApp, a: IncomingAct) => t.sql.begin((tx) => receiveAct(tx, a)) as unknown as Promise<boolean>;
export const settle = async (t: TestApp) => {
  for (let i = 0; i < 3; i++) {
    await t.settle();
    await channelsIdle();
  }
};
/** Подключение с ключом, уже проверенное. */
export async function connectOne(t: TestApp, channel: string, name: string, more: Record<string, unknown> = {}): Promise<string> {
  const { id } = await ok(t.admin.post('/channels/accounts', { channel, name, data: { server: 'https://one.example.com' }, secrets: { token: 'ключ-один' }, ...more }));
  await ok(t.admin.post(`/channels/accounts/${id}/check`));
  return id;
}
