// Общее для WhatsApp и Instagram: что CRM помнит о подключении, проверка приложения Meta, срок ключа, приём файлов, отправка частями.
import { Readable } from 'node:stream';
import { dateText, mark, phrase, tr } from '@crm/shared/i18n';
import type { AccountFact, ConnectField, GuideStep } from '@crm/shared/talk';
import { config } from '../../config.ts';
import { accountFailed, tellAdmins, type Account } from '../../core/accounts.ts';
import { ChannelError, outOfTime } from '../../core/channels.ts';
import { companyZone } from '../../core/lang.ts';
import type { Db, Sql } from '../../db.ts';
import { storeFile } from '../bases/files.ts';
import { explain, graph, isMeta, MetaError, type Reason } from './graph.ts';
import { hookUrl, type MetaChannel } from './hooks.ts';

export interface Known {
  account_id: string;
  channel: MetaChannel;
  key: string;
  info: Record<string, string>;
  expires_at: Date | null;
  warned: number | null;
  seen_at: Date | null;
  bad_sign_at: Date | null;
  login: 'instagram' | 'unified' | null;
  renewed_at: Date | null;
}
export const known = async (db: Db, accountId: string): Promise<Known | null> => (await db<Known[]>`select * from meta_accounts where account_id::text = ${accountId}`)[0] ?? null;
export async function remember(db: Db, a: Account, k: Partial<Omit<Known, 'account_id' | 'channel' | 'info'>> & { key: string; info?: Record<string, string> }): Promise<void> {
  const row = { ...k, ...(k.info ? { info: db.json(k.info) } : {}) };
  // Ключ заменили: о новом сроке предупредим заново.
  await db`insert into meta_accounts ${db({ account_id: a.id, channel: a.channel, ...row } as never)} on conflict (account_id) do update set ${db(row as never)}${'expires_at' in k ? db`, warned = case when meta_accounts.expires_at is distinct from excluded.expires_at then null else meta_accounts.warned end` : db``}`;
}

export const DIGITS = '\\d{5,20}';
export const APP_FIELDS = {
  secret: { id: 'appSecret', name: mark('App secret'), hint: mark('Там же, рядом с App ID: кнопка Show. По нему CRM узнаёт, что сообщение прислала Meta'), secret: true, required: true } satisfies ConnectField,
};

// ——— Проверка ———

/** Ошибка Meta простыми словами. other: что CRM в это время проверяла. at: какое поле или шаг исправлять. */
export const said = (e: unknown, other: string, at?: string): never => {
  // retryAfter: виновата связь, а не ключи.
  if (e instanceof MetaError && (e.unsure || !e.status)) throw new ChannelError(tr('Нет связи с сервером Meta. Проверьте интернет на сервере и попробуйте ещё раз'), { retryAfter: 60 });
  if (e instanceof MetaError) throw new ChannelError(`${other} ${tr('Meta ответила: {text}', { text: e.message })}`.trim(), { at });
  throw e;
};
const unknownApp = (): string => tr('Meta не узнаёт приложение. Проверьте App ID и App secret: они лежат в панели приложения, App settings, Basic.');
export class DeadKey extends ChannelError {}
/** Ключ проверили у Meta, и она его не признала: это должно быть видно и на карточке подключения. */
export const buried = (db: Db, a: Pick<Account, 'id'>) => async (e: unknown): Promise<never> => {
  if (e instanceof DeadKey) await deadKey(db, a);
  throw e;
};
export interface TokenFacts {
  expires: Date | null;
  scopes: string[];
}
/** Meta больше не принимает ключ: срок тут ни при чём, и «Действует до» на карточке было бы неправдой. Отметка уходит вместе с новым ключом или удачной проверкой. */
export const deadKey = async (db: Db, a: Pick<Account, 'id'>): Promise<void> => void (await db`update meta_accounts set info = info || '{"dead": "1"}' where account_id = ${a.id}`);
const liveKey = async (db: Db, a: Pick<Account, 'id'>): Promise<void> => void (await db`update meta_accounts set info = info - 'dead' where account_id = ${a.id}`);
/** https://developers.facebook.com/docs/graph-api/reference/debug_token Заодно узнаём, что App ID и App secret от одного приложения. */
export async function checkToken(o: { appId: string; appSecret: string; token: string; scopes: string[] }): Promise<TokenFacts> {
  const r = await graph<{ data?: { app_id?: string; is_valid?: boolean; expires_at?: number; data_access_expires_at?: number; scopes?: string[]; error?: { message?: string } } }>('debug_token', { token: `${o.appId}|${o.appSecret}`, query: { input_token: o.token } })
    .catch((e: unknown) => said(e, unknownApp(), 'appSecret'));
  const d = r.data ?? {};
  if (!d.is_valid) throw new DeadKey(tr('Ключ доступа не действует: он истёк, отозван или скопирован не целиком. Создайте новый и впишите его'), { at: 'token' });
  if (d.app_id && d.app_id !== o.appId) throw new ChannelError(tr('Ключ доступа выдан другому приложению Meta (App ID {id}). Создайте ключ для того приложения, которое вписано здесь', { id: d.app_id }), { at: 'token' });
  const lacks = o.scopes.filter((s) => !(d.scopes ?? []).includes(s));
  if (lacks.length) throw new ChannelError(tr('Ключу не хватает прав: {list}. Создайте новый и отметьте их', { list: lacks.join(', ') }), { at: 'token' });
  return { expires: d.expires_at ? new Date(d.expires_at * 1000) : null, scopes: d.scopes ?? [] };
}
/** Без https сообщения клиентов не придут, и сказать об этом нужно до подключения, а не после шести шагов. */
export const httpsLack = (): string | null => (config.publicUrl.startsWith('https://') ? null : tr('Meta присылает сообщения только на адрес https. Откройте CRM наружу по https и впишите этот адрес в настройку сервера CRM_URL'));
export function needHttps(): void {
  const lack = httpsLack();
  if (lack !== null) throw new ChannelError(lack);
}
/** Номер шага инструкции, где вписывают веб-хук. */
export const hookStep = (guide: GuideStep[]): number => guide.findIndex((s) => s.id === 'hook') + 1;
/** Куда Meta отправляет сообщения этого приложения. Менять это через API нельзя: адрес вписывает человек в панели. */
export async function checkHook(channel: MetaChannel, o: { appId: string; appSecret: string; object: string; field: string; /** Номер шага про веб-хук. */ step: number }): Promise<void> {
  const list = await graph<{ data?: { object: string; callback_url?: string; active?: boolean; fields?: { name: string }[] }[] }>(`${o.appId}/subscriptions`, { token: `${o.appId}|${o.appSecret}` }).catch((e: unknown) => said(e, unknownApp(), 'appSecret'));
  const mine = (list.data ?? []).find((x) => x.object === o.object);
  const url = hookUrl(channel);
  if (!mine?.callback_url) throw new ChannelError(tr('Ключи подошли. Осталось вписать в панели Meta адрес и слово проверки: они в шаге {n}', { n: o.step }), { at: 'hook' });
  if (mine.callback_url.replace(/\/+$/, '') !== url) throw new ChannelError(tr('Meta отправляет сообщения на другой адрес: {url}. Если их должна получать CRM, впишите в панели Meta адрес {own}', { url: mine.callback_url, own: url }), { at: 'hook' });
  if (mine.active === false || !mine.fields?.some((f) => f.name === o.field)) throw new ChannelError(tr('Адрес в панели Meta вписан, но сообщения не включены. В разделе Webhooks включите поле {field}', { field: o.field }), { at: 'hook' });
}
/** App secret вписали заново: прежние неудачи с подписью о нём ничего не говорят. */
export async function forgetSign(tx: Db, a: Account): Promise<void> {
  await tx`update meta_accounts set bad_sign_at = null where account_id = ${a.id}`;
  await liveKey(tx, a);
}
export async function checkSign(db: Db, a: Account): Promise<void> {
  const k = await known(db, a.id);
  if (k?.bad_sign_at && (!k.seen_at || k.bad_sign_at > k.seen_at)) throw new ChannelError(tr('Meta присылает сообщения, но подпись не сходится: вписан App secret другого приложения. Скопируйте его из того приложения, где стоит веб-хук') + (a.channel === 'instagram' ? ` ${tr('Если он верный, впишите ещё и Instagram app secret')}` : ''), { at: 'appSecret' });
}

// ——— Срок ключа ———

const day = (): Intl.DateTimeFormatOptions => ({ day: 'numeric', month: 'long', timeZone: companyZone() });
const DAY = 86_400_000;
const WARN = [14, 7, 3, 1];
/** Администраторы узнают заранее, а не когда сообщения уже не уходят. */
export async function warnExpiry(db: Db, a: Account): Promise<void> {
  const k = await known(db, a.id);
  if (!k?.expires_at) return;
  const left = k.expires_at.getTime() - Date.now();
  if (left <= 0) return accountFailed(db, a, tr('Срок ключа доступа вышел. Создайте новый и впишите его в «Настройках», «Каналы»'), 'token');
  const step = WARN.filter((d) => left < d * DAY).at(-1);
  if (step === undefined || (k.warned !== null && k.warned <= step)) return;
  await db`update meta_accounts set warned = ${step} where account_id = ${a.id}`;
  await tellAdmins(db, phrase('Ключ подключения «{name}» закончится {date}. Создайте новый и впишите его в «Настройках», «Каналы», иначе сообщения перестанут приходить и уходить', { name: a.name, date: { text: '', at: k.expires_at.toISOString(), format: day() } }));
}
/** itself: такой ключ CRM продлевает без человека. */
export function expiryFact(k: Known | null, itself = false): AccountFact[] {
  if (!k) return [];
  if (k.info.dead) return [{ name: tr('Ключ доступа'), text: tr('Не действует'), tone: 'bad' }];
  const left = k.expires_at && k.expires_at.getTime() - Date.now();
  const soon = left !== null && left < 14 * DAY;
  const until = k.expires_at && dateText(k.expires_at, day());
  return [{ name: tr('Ключ доступа'), text: !until || left === null ? tr('Без срока') : left <= 0 ? tr('Срок вышел') : soon && !itself ? tr('Действует до {date}. Создайте новый заранее и впишите его', { date: until }) : tr('Действует до {date}', { date: until }), ...(soon ? { tone: left <= 0 ? ('bad' as const) : ('warn' as const) } : {}) }];
}
export const seenFact = (k: Known | null): AccountFact[] => (k && !k.seen_at ? [{ name: tr('Сообщения от Meta'), text: tr('Ещё не приходили. Напишите на этот номер или аккаунт с другого телефона'), tone: 'warn' }] : []);

/** Подпись верная, а номер или аккаунт в CRM не вписан: сообщения идут мимо, и заметить это иначе негде. */
export const strayFact = (k: Known | null): AccountFact[] => (k?.info.stray && Number(k.info.strayAt) > Date.now() - 7 * DAY
  ? [{ name: tr('Сообщения мимо CRM'), text: k.channel === 'whatsapp' ? tr('Meta присылает сообщения номера {name}, а он сюда не подключён, и они не сохраняются. Если это ваш новый номер, впишите его Phone number ID: {id}', { name: k.info.strayName || k.info.stray, id: k.info.stray })
    : tr('Meta присылает сообщения другого аккаунта Instagram (ID {id}), и они не сохраняются. Если аккаунт сменился, впишите его ключ и нажмите «Проверить»', { id: k.info.stray }), tone: 'warn' }] : []);

// ——— Сбой ———

/** Превращает ошибку Meta в понятную и, если виновато подключение, говорит о нём администраторам. */
export async function toChannelError(sql: Sql, a: Account, channel: MetaChannel, e: MetaError): Promise<ChannelError> {
  const r: Reason = explain(e, channel);
  if (r.broken) await accountFailed(sql, a, r.text, r.at);
  if (e.code === 190) await deadKey(sql, a);
  return new ChannelError(r.text, r.fatal ? { fatal: true } : r.retry !== undefined ? { retryAfter: r.retry } : {});
}

// ——— Файлы ———

const MAX_IN = 100 * 1024 * 1024;
async function* limited(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  let size = 0;
  for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > MAX_IN) throw new MetaError(tr('Файл слишком большой'));
    yield part;
  }
}
/** Скачивает файл клиента. Ключ уходит только серверам Meta. */
export async function takeFile(sql: Sql, o: { url: string; token?: string; name: string; mime?: string }): Promise<string> {
  if (!isMeta(o.url)) throw new MetaError(tr('Файл лежит на чужом сервере'));
  const res = await fetch(o.url, { signal: AbortSignal.timeout(120_000), headers: o.token ? { authorization: `Bearer ${o.token}` } : {} }).catch(() => null);
  if (!res?.ok || !res.body) throw new MetaError(tr('Файл не скачался'), { status: res?.status ?? 0 });
  // Адрес мог перенаправить куда угодно.
  if (res.url && !isMeta(res.url)) throw new MetaError(tr('Файл лежит на чужом сервере'));
  const mime = (o.mime || res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim();
  return (await storeFile(sql, { name: o.name.includes('.') ? o.name : `${o.name}${EXT[mime] ?? ''}`, mime, body: Readable.from(limited(res.body as unknown as ReadableStream<Uint8Array>)) }, null)).id;
}
const EXT: Record<string, string> = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/3gpp': '.3gp', 'audio/ogg': '.ogg', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/amr': '.amr', 'application/pdf': '.pdf',
};

// ——— Отправка частями ———

export interface Parts {
  /** Отправляет часть, если она ещё не ушла и время не вышло. Файл загружайте внутри work: уже отправленный второй раз загружать незачем. */
  put: (part: number, work: () => Promise<string>) => Promise<void>;
  /** Номер всего сообщения: номер первой части. */
  first: () => string | null;
}
export async function partsOf(sql: Sql, messageId: string, signal?: AbortSignal): Promise<Parts> {
  const load = async () => new Map((await sql<{ part: number; external_id: string }[]>`select part, external_id from channel_parts where message_id = ${messageId}`).map((x) => [x.part, x.external_id]));
  let done = new Map<number, string>();
  return {
    async put(part, work) {
      // Пока шла прошлая часть, Meta могла рассказать, что и эта уже дошла.
      done = new Map([...done, ...(await load())]);
      if (done.has(part)) return;
      if (signal?.aborted) throw outOfTime();
      const id = await work();
      await sql`insert into channel_parts (message_id, part, external_id) select id, ${part}, ${id} from client_messages where id = ${messageId} on conflict do nothing`;
      done.set(part, id);
    },
    first: () => (done.size ? done.get(Math.min(...done.keys()))! : null),
  };
}
/** Клиент отвечает на вторую картинку из нашего сообщения: в переписке у него один номер. */
export async function wholeOf(db: Db, a: Account, externalId: string): Promise<string> {
  const [x] = await db<{ external_id: string | null }[]>`select m.external_id from channel_parts p join client_messages m on m.id = p.message_id join contacts c on c.id = m.contact_id where p.external_id = ${externalId} and c.channel = ${a.channel} and c.account = ${a.account} limit 1`;
  return x?.external_id ?? externalId;
}
