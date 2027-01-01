// Веб-хуки Meta: один адрес на WhatsApp и один на Instagram, сколько бы номеров ни подключили. https://developers.facebook.com/documentation/graph-api/webhooks/getting-started
// Событие с верной подписью сначала записывается, потом разбирается: обрыв ничего не теряет, а повтор Meta (до семи дней) узнаётся по отпечатку.
import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { tr } from '@crm/shared/i18n';
import type { GuideStep } from '@crm/shared/talk';
import { config } from '../../config.ts';
import { accountsChanged, secretsOf, type Account } from '../../core/accounts.ts';
import { ChannelError } from '../../core/channels.ts';
import { AppError, missing } from '../../core/errors.ts';
import { codeHash, sameHash } from '../../core/security.ts';
import type { Sql } from '../../db.ts';
import { limit } from '../engine/public.ts';
import { MetaError, withoutKeys } from './graph.ts';

export type MetaChannel = 'whatsapp' | 'instagram';
/** Одно событие из пакета. key: номер или аккаунт, которому оно пришло. waba: событие касается всего аккаунта WhatsApp Business. */
export interface Item {
  key?: string;
  waba?: string;
  /** Как показать key людям: телефон номера. */
  label?: string;
  /** Такое событие можно разбирать сколько угодно раз, и на повтор оно не проверяется: «список шаблонов изменился». */
  again?: boolean;
  chat: string;
  body: Record<string, unknown>;
}
export interface Service {
  channel: MetaChannel;
  /** Поле object в теле веб-хука. */
  object: string;
  split: (body: Record<string, unknown>) => Item[];
  /** last: больше попыток не будет, и сохранить нужно то, что есть. */
  handle: (sql: Sql, account: Account, body: Record<string, unknown>, last: boolean) => Promise<void>;
  /** Раз в несколько часов: срок ключа, шаблоны. */
  care: (sql: Sql, account: Account) => Promise<void>;
}
const services = new Map<MetaChannel, Service>();
export const serve = (s: Service): void => void services.set(s.channel, s);

// ——— Адрес и слово проверки ———

export const hookUrl = (channel: MetaChannel): string => new URL(`/api/${channel}/hook`, config.publicUrl).href;
/** Слово, по которому Meta узнаёт CRM. Нигде не хранится: считается из ключа сервера и доступа к переписке не даёт. */
export const hookWord = (channel: MetaChannel): string => codeHash('meta-hook', channel).toString('base64url').slice(0, 32);
/** Адрес без https Meta не примет: копировать его незачем. */
export const hookCopy = (channel: MetaChannel): NonNullable<GuideStep['copy']> => [...(config.publicUrl.startsWith('https://') ? [{ name: 'Callback URL', value: hookUrl(channel) }] : []), { name: 'Verify token', value: hookWord(channel) }];
export const hookText = (): string[] => (config.publicUrl.startsWith('https://') ? [] : [tr('Адрес появится здесь, когда CRM откроется по https.')]);

/** Нулевой символ и половинку эмодзи база не хранит. Из-за одного такого сообщения потерялась бы вся пачка. */
const clean = (v: unknown): unknown => typeof v === 'string' ? v.replaceAll('\0', '').toWellFormed() : Array.isArray(v) ? v.map(clean)
  : typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), clean(x)])) : v;

const live = (sql: Sql, channel: MetaChannel) => sql<Account[]>`select * from channel_accounts where channel = ${channel} and archived_at is null and secret is not null order by created_at`;
const signed = (raw: Buffer, header: string, secret: string): boolean => !!secret && /^sha256=[0-9a-f]{64}$/i.test(header) && sameHash(Buffer.from(header.slice(7), 'hex'), createHmac('sha256', secret).update(raw).digest());

/** Meta проверяет адрес, когда его вписали в панели приложения: вернуть нужно её же число. */
function hello(channel: MetaChannel, req: FastifyRequest, res: FastifyReply): FastifyReply {
  const q = req.query as Record<string, unknown>;
  const word = String(q['hub.verify_token'] ?? '');
  if (q['hub.mode'] !== 'subscribe' || !sameHash(createHash('sha256').update(word).digest(), createHash('sha256').update(hookWord(channel)).digest())) throw new AppError(403, 'forbidden', 'Слово проверки не подошло');
  return res.type('text/plain; charset=utf-8').header('x-content-type-options', 'nosniff').send(String(q['hub.challenge'] ?? '').replace(/[^\w.-]/g, '').slice(0, 200));
}
async function take(sql: Sql, s: Service, req: FastifyRequest): Promise<{ ok: boolean }> {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const header = String(req.headers['x-hub-signature-256'] ?? '');
  let body: Record<string, unknown> | null = null;
  try {
    body = clean(JSON.parse(raw.toString('utf8'))) as Record<string, unknown>;
  } catch {
    // Чья это посылка, скажет подпись ниже.
  }
  const accounts = await live(sql, s.channel);
  const mine = accounts.filter((a) => { const { appSecret = '', igSecret = '' } = secretsOf(a); return signed(raw, header, appSecret) || signed(raw, header, igSecret); });
  const list = body && typeof body === 'object' && body.object === s.object ? safely(() => s.split(body!)) : [];
  const keys = new Map((await sql<{ account_id: string; key: string }[]>`select account_id, key from meta_accounts where account_id = any(${accounts.map((a) => a.id)}::uuid[])`).map((x) => [x.account_id, x.key]));
  // Номер WhatsApp вписан в самом подключении, а id аккаунта Instagram CRM узнаёт при проверке.
  const owns = (a: Account, i: Item) => (i.waba !== undefined ? a.data.wabaId === i.waba : (a.data.phoneId ?? keys.get(a.id)) === i.key);
  if (!mine.length) {
    // Подпись чужая: событие не берём, но подсказываем администратору, что App secret не тот.
    const hit = accounts.filter((a) => list.some((i) => owns(a, i))).map((a) => a.id);
    if (hit.length) await sql`update meta_accounts set bad_sign_at = now() where account_id = any(${hit}::uuid[]) and (bad_sign_at is null or bad_sign_at < now() - interval '1 minute')`;
    throw new AppError(401, 'sign', 'Подпись не подошла');
  }
  // Повторять такую посылку Meta незачем, она снова будет такой же, но след остаться должен.
  if (!body) console.error(tr('Веб-хук Meta:'), tr('событие с верной подписью не разобрать, {n} {n|байт|байта|байт}', { n: raw.length }));
  await noteStray(sql, mine, list.filter((i) => i.key !== undefined && !accounts.some((a) => owns(a, i))));
  for (const a of mine) {
    // Одного разбора хватит на все такие события, которые ждут очереди.
    if (list.some((i) => i.again && owns(a, i))) await sql`insert into meta_events (account_id, key, chat, body) select ${a.id}, ${randomUUID()}, 'templates', ${sql.json({ templates: true })} where not exists (select 1 from meta_events where account_id = ${a.id} and chat = 'templates' and done_at is null and attempts = 0)`;
  }
  const rows = list.filter((i) => !i.again).flatMap((i) => mine.filter((a) => owns(a, i)).map((a) => ({ account_id: a.id, key: createHash('sha256').update(JSON.stringify(i.body)).digest('hex'), chat: i.chat.slice(0, 200), body: sql.json(i.body as never) })));
  if (rows.length) {
    await sql`insert into meta_events ${sql(rows)} on conflict do nothing`;
    await sql`update meta_accounts set seen_at = now() where account_id = any(${[...new Set(rows.map((r) => r.account_id))]}::uuid[]) and (seen_at is null or seen_at < now() - interval '1 minute' or bad_sign_at > seen_at)`;
  }
  if (list.length) handleEvents(sql);
  return { ok: true };
}
/** Событие настоящее, а номера такого в CRM нет: Meta получит «принято» и больше его не пришлёт. Человек увидит об этом на странице «Каналы». */
async function noteStray(sql: Sql, mine: Account[], list: Item[]): Promise<void> {
  const i = list.at(-1);
  if (!i) return;
  const info = sql.json({ stray: i.key!, strayName: i.label ?? '', strayAt: String(Date.now()) });
  for (const a of mine) {
    const fresh = sql`(meta_accounts.info ->> 'stray' is distinct from ${i.key!} or (meta_accounts.info ->> 'strayAt')::bigint < ${Date.now() - 60_000})`;
    // Номер ещё не проверяли: записи о нём нет. Проверять его без человека тоже пока незачем.
    const got = a.data.phoneId ? await sql`insert into meta_accounts (account_id, channel, key, info, care_at) values (${a.id}, ${a.channel}, ${a.data.phoneId}, ${info}, now() + interval '6 hours') on conflict (account_id) do update set info = meta_accounts.info || excluded.info where ${fresh} returning 1`
      : await sql`update meta_accounts set info = info || ${info} where account_id = ${a.id} and ${fresh} returning 1`;
    if (got.length) await accountsChanged(sql);
  }
}
function safely(work: () => Item[]): Item[] {
  try {
    return work();
  } catch (e) {
    // Незнакомый вид пакета. Повторять его бесполезно, поэтому Meta получит «принято».
    console.error(tr('Веб-хук Meta:'), e instanceof Error ? e.message : e);
    return [];
  }
}

/** Пакет Meta бывает до 3 МБ. */
const LIMIT = 4 * 1024 * 1024;
export async function openHooks(app: FastifyInstance): Promise<void> {
  await app.register(async (own) => {
    // Подпись считают от исходных байтов, поэтому тело не разбираем.
    own.removeAllContentTypeParsers();
    own.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: LIMIT }, (_req, body, done) => done(null, body));
    for (const channel of ['whatsapp', 'instagram'] as const) {
      const guard = async (req: FastifyRequest, reply: FastifyReply) => {
        limit(`meta-hook:${channel}:${req.ip}`, 3000);
        reply.header('cache-control', 'no-store');
        // Пробная копия чужие сообщения не забирает: их должна получить настоящая.
        if (config.sandbox) throw missing('Этот адрес не работает');
      };
      own.get(`/${channel}/hook`, { config: { public: true }, preHandler: guard, exposeHeadRoute: false }, async (req, res) => hello(channel, req, res));
      own.post(`/${channel}/hook`, { config: { public: true }, preHandler: guard, bodyLimit: LIMIT }, async (req) => take(app.sql, services.get(channel)!, req));
    }
  });
}

// ——— Разбор ———

const AT_ONCE = 6;
/** Паузы после сбоя, в секундах. Следующие сообщения этого клиента ждут, поэтому недолго: лучше показать сообщение без файла, чем задержать разговор. */
const AGAIN = [5, 20, 60];
const busy = new Set<Promise<void>>();
const closed = new WeakSet<Sql>();
interface Row {
  id: string;
  account_id: string;
  body: Record<string, unknown>;
  attempts: number;
}
/** Начинает разбор и сразу возвращается. События одного чата идут по очереди, разных: одновременно. */
export function handleEvents(sql: Sql): void {
  if (busy.size >= AT_ONCE || closed.has(sql)) return;
  const work = handleAll(sql).catch((e) => console.error(tr('Веб-хук Meta:'), safe(e))).finally(() => busy.delete(work));
  busy.add(work);
}
const safe = (e: unknown): string => withoutKeys(e instanceof Error ? (e.stack ?? e.message) : String(e));
async function handleAll(sql: Sql): Promise<void> {
  while (!closed.has(sql)) {
    const [row] = await sql<Row[]>`with x as (select id from meta_events e where done_at is null and (busy_until is null or busy_until < now())
        and not exists (select 1 from meta_events y where y.account_id = e.account_id and y.chat = e.chat and y.done_at is null and y.id < e.id) order by id limit 1 for update skip locked)
      update meta_events e set busy_until = now() + interval '5 minutes', attempts = attempts + 1 from x where e.id = x.id returning e.id, e.account_id, e.body, e.attempts`;
    if (!row) return;
    // Пока разбирается это событие, другой чат ждать не должен.
    handleEvents(sql);
    const last = row.attempts > AGAIN.length;
    const problem = await one(sql, row, last).then(() => null, (e: unknown) => e);
    if (problem) console.error(tr('Веб-хук Meta:'), safe(problem));
    if (problem && !last) await sql`update meta_events set busy_until = now() + make_interval(secs => ${AGAIN[row.attempts - 1]}) where id = ${row.id}`;
    // То, что разобрать так и не вышло, остаётся до общей уборки: по нему можно найти причину.
    else await sql`update meta_events set done_at = now(), busy_until = null, body = ${problem ? sql`body` : null} where id = ${row.id}`;
  }
}
async function one(sql: Sql, row: Row, last: boolean): Promise<void> {
  const [a] = await sql<Account[]>`select * from channel_accounts where id = ${row.account_id} and archived_at is null`;
  if (a) await services.get(a.channel as MetaChannel)?.handle(sql, a, row.body, last);
}

let cleaned = 0;
/** Каждую секунду: доделать отложенное, а раз в несколько часов проверить ключи. */
export async function metaTick(sql: Sql): Promise<void> {
  if (config.sandbox) return;
  handleEvents(sql);
  const [due] = await sql<{ account_id: string }[]>`update meta_accounts m set care_at = now() + interval '6 hours' where account_id = (select x.account_id from meta_accounts x join channel_accounts a on a.id = x.account_id and a.archived_at is null and a.secret is not null
    where x.care_at <= now() order by x.care_at limit 1 for update of x skip locked) returning account_id`;
  if (due) {
    const [a] = await sql<Account[]>`select * from channel_accounts where id = ${due.account_id}`;
    const work: Promise<void> = Promise.resolve(services.get(a.channel as MetaChannel)?.care(sql, a)).catch((e: unknown) => { if (!(e instanceof MetaError || e instanceof ChannelError)) console.error(tr('Канал {channel}:', { channel: a.channel }), safe(e)); }).finally(() => busy.delete(work));
    busy.add(work);
  }
  if (cleaned > Date.now() - 3_600_000) return;
  cleaned = Date.now();
  await sql`delete from meta_events where done_at < now() - interval '8 days'`;
}
/** Ждёт начатый разбор: нужно тестам и остановке сервера. */
export const metaIdle = async (): Promise<void> => { while (busy.size) await Promise.all(busy); };
export async function closeHooks(sql: Sql): Promise<void> {
  closed.add(sql);
  await metaIdle();
}
