// Instagram официально: личные сообщения своего профессионального аккаунта, напрямую с Meta. https://developers.facebook.com/documentation/instagram-platform/overview
//   Ключ бывает двух видов, и CRM узнаёт вид сама. Instagram Login: graph.instagram.com, ключ на 60 дней, CRM его продлевает. Unified Login: graph.facebook.com, срок зависит от настроек приложения.
//   Новым приложениям Meta предлагает только Unified Login: …/instagram-api-with-instagram-login/migration-guide
//   Файлы Instagram забирает сам по ссылке, поэтому CRM открывает ему временный адрес: link.ts.
import type { FastifyInstance } from 'fastify';
import { mark, tr } from '@crm/shared/i18n';
import type { AccountFact, GuideStep } from '@crm/shared/talk';
import { accountFailed, accountWorks, secretsOf, takeOver, type Account } from '../../core/accounts.ts';
import { receiveAct, type Act } from '../../core/channel-acts.ts';
import { ChannelError, receive, registerChannel, setStatus, type Outgoing, type OutgoingFile, type Sent } from '../../core/channels.ts';
import { inLang } from '../../core/lang.ts';
import { sealSecret } from '../../core/security.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { APP_FIELDS, buried, checkHook, checkSign, checkToken, deadKey, DIGITS, expiryFact, forgetSign, hookStep, httpsLack, known, needHttps, partsOf, remember, said, seenFact, strayFact, takeFile, toChannelError, warnExpiry, wholeOf, type Known } from './common.ts';
import { graph, MetaError, type Ask, type Host } from './graph.ts';
import { hookCopy, hookText, serve, type Item } from './hooks.ts';
import { fileLink } from './link.ts';

export const INSTAGRAM = 'instagram';
const HOURS = 24;
const MB = 1024 * 1024;
/** Одно сообщение Instagram: 1000 байт, это 500 русских букв. Длинный текст уходит несколькими. */
const BYTES = 1000;
const FIELDS = 'messages,message_reactions,messaging_postbacks,messaging_seen';
const UNIFIED = ['instagram_basic', 'instagram_manage_messages'];
const DAY = 86_400_000;

const hostOf = (k: Pick<Known, 'login'> | null): Host => (k?.login === 'instagram' ? 'instagram' : 'meta');

// ——— Приём ———

interface Attachment { type?: string; payload?: { url?: string; title?: string } }
interface IgEvent {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number | string;
  message?: { mid?: string; text?: string; attachments?: Attachment[]; is_echo?: boolean; is_self?: boolean; is_deleted?: boolean; is_unsupported?: boolean; reply_to?: { mid?: string; story?: { url?: string } } };
  message_edit?: { mid?: string; text?: string };
  reaction?: { mid?: string; action?: string; emoji?: string; reaction?: string };
  postback?: { mid?: string; title?: string };
  read?: { mid?: string };
}
function split(body: Record<string, unknown>): Item[] {
  const out: Item[] = [];
  for (const entry of (body.entry as { id?: string; messaging?: IgEvent[]; changes?: { field?: string; value?: IgEvent }[] }[]) ?? []) {
    const key = String(entry.id ?? '');
    // Проверочное событие из панели Meta приходит в changes, настоящие сообщения в messaging.
    for (const e of [...(entry.messaging ?? []), ...(entry.changes ?? []).filter((c) => /^messag/.test(c.field ?? '')).map((c) => c.value!)]) {
      const [from, to] = [e?.sender?.id, e?.recipient?.id];
      if (!from || !to || e.message?.is_self || from === to) continue;
      const out1 = from === key;
      out.push({ key, chat: out1 ? to : from, body: { event: e, client: out1 ? to : from, out: out1 } });
    }
  }
  return out;
}
/** Что Instagram отдаёт файлом. Остальное это ссылка на чужую публикацию. */
const FILES: Record<string, string> = { image: mark('Фото'), video: mark('Видео'), audio: mark('Голосовое'), file: mark('Файл'), media: mark('Файл'), story_mention: mark('История с упоминанием') };
const timeOf = (e: IgEvent): Date | undefined => (Number(e.timestamp) > 0 ? new Date(Number(e.timestamp)) : undefined);

async function handle(sql: Sql, a: Account, body: Record<string, unknown>, last: boolean): Promise<void> {
  const { event: e, client, out } = body as { event: IgEvent; client: string; out: boolean };
  const place = { channel: INSTAGRAM, account: a.account, address: client };
  const at = timeOf(e);
  if (e.read?.mid) {
    const mid = await wholeOf(sql, a, e.read.mid);
    return atomic(sql, async (tx) => void (await setStatus(tx, { ...place, externalId: mid, status: 'read', before: true })));
  }
  if (e.reaction?.mid) {
    const mid = await wholeOf(sql, a, e.reaction.mid);
    const emoji = e.reaction.action === 'unreact' ? '' : (e.reaction.emoji ?? (e.reaction.reaction ? '❤' : ''));
    return atomic(sql, async (tx) => void (await receiveAct(tx, { ...place, kind: 'react', externalId: mid, text: emoji, at, out })));
  }
  if (e.message_edit?.mid) return atomic(sql, async (tx) => void (await receiveAct(tx, { ...place, kind: 'edit', externalId: e.message_edit!.mid!, text: e.message_edit!.text ?? '', at, out })));
  const m = e.message;
  const id = m?.mid ?? e.postback?.mid;
  if (!id) return;
  if (m?.is_deleted) return atomic(sql, async (tx) => void (await receiveAct(tx, { ...place, kind: 'remove', externalId: id, at, out })));
  if (out && (await ours(sql, a, client, id, last))) return;

  const files: string[] = [];
  const lines: string[] = [e.postback?.title ?? '', m?.reply_to?.story?.url ? inLang(null, () => tr('Ответ на вашу историю: {url}', { url: m.reply_to!.story!.url! })) : '', m?.text ?? ''];
  for (const x of m?.attachments ?? []) {
    const url = x.payload?.url;
    const name = FILES[x.type ?? ''];
    if (url && name) {
      try {
        files.push(await takeFile(sql, { url, name: inLang(null, () => tr(name)) }));
        if (x.type === 'story_mention') lines.push(inLang(null, () => tr('Клиент упомянул вас в своей истории')));
      } catch (problem) {
        if (!last && !(problem instanceof MetaError && [403, 404, 410].includes(problem.status))) throw problem;
        lines.push(inLang(null, () => tr('Файл из сообщения не скачался. Посмотрите его в Instagram.')));
      }
    } else if (url) lines.push(inLang(null, () => tr('Публикация в Instagram: {url}', { url: [x.payload?.title, url].filter(Boolean).join(' ') })));
    else lines.push(inLang(null, () => tr('Сообщение, которое видно только в Instagram')));
  }
  if (m?.is_unsupported) lines.push(inLang(null, () => tr('Сообщение, которое видно только в Instagram')));
  const text = lines.map((x) => x.trim()).filter(Boolean).join('\n');
  if (!text && !files.length) return;
  const who = await profile(sql, a, client);
  const reply = m?.reply_to?.mid ? [await wholeOf(sql, a, m.reply_to.mid)] : undefined;
  await atomic(sql, async (tx) => void (await receive(tx, { ...place, name: who.name, label: who.label, text, files, externalId: id, at, ...(out ? { out: true } : {}), ...(reply ? { replyTo: reply } : {}), meta: who.label ? { nick: who.label } : {} })));
}
/** Instagram возвращает и то, что ушло из CRM. Наше сообщение ещё отправляется: подождём, пока его номер запишется, иначе в переписке их станет два. */
async function ours(sql: Sql, a: Account, client: string, mid: string, last: boolean): Promise<boolean> {
  const [x] = await sql<{ mine: boolean; flying: boolean }[]>`select exists (select 1 from channel_parts where external_id = ${mid}) as mine,
    exists (select 1 from client_messages m join contacts c on c.id = m.contact_id where c.channel = ${INSTAGRAM} and c.account = ${a.account} and c.address = ${client} and m.status = 'sending') as flying`;
  if (x.mine) return true;
  if (x.flying && !last) throw new MetaError(tr('Сообщение ещё отправляется'));
  return false;
}
/** Имя и ник Instagram называет, только если человек писал сам. Спрашиваем один раз. */
async function profile(sql: Sql, a: Account, client: string): Promise<{ name: string; label: string }> {
  const [c] = await sql<{ name: string; label: string }[]>`select name, label from contacts where channel = ${INSTAGRAM} and account = ${a.account} and address = ${client} and label <> ''`;
  if (c) return c;
  const p = await graph<{ name?: string; username?: string }>(client, { host: hostOf(await known(sql, a.id)), token: secretsOf(a).token ?? '', query: { fields: 'name,username' }, seconds: 15 }).catch(() => null);
  return { name: p?.name || p?.username || '', label: p?.username ? `@${p.username}` : '' };
}

// ——— Отправка ———

async function load(sql: Sql, account: string): Promise<{ a: Account; ask: Pick<Ask, 'host' | 'token'>; key: string }> {
  const [a] = await sql<Account[]>`select * from channel_accounts where channel = ${INSTAGRAM} and account = ${account} and archived_at is null`;
  const token = a && secretsOf(a).token;
  const k = a && (await known(sql, a.id));
  if (!token || !k) throw new ChannelError(tr('Аккаунт Instagram ещё не проверен. Откройте «Настройки», «Каналы» и нажмите «Проверить»'), { fatal: true });
  return { a, ask: { host: hostOf(k), token }, key: k.key };
}
/** Режет по словам так, чтобы в каждом куске было не больше 1000 байт. */
export function pieces(text: string, max = BYTES): string[] {
  const size = (s: string) => Buffer.byteLength(s);
  const out: string[] = [];
  let now = '';
  for (const word of text.split(/(?<=\s)/)) {
    if (size(now + word) <= max) { now += word; continue; }
    if (now.trim()) out.push(now.trim());
    now = '';
    for (const ch of word) {
      if (size(now + ch) > max) { out.push(now); now = ''; }
      now += ch;
    }
  }
  if (now.trim()) out.push(now.trim());
  return out;
}
/** Виды и размеры: https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/send-message */
const KINDS: { type: string; mimes: string[]; max: number }[] = [
  { type: 'image', mimes: ['image/png', 'image/jpeg'], max: 8 * MB }, { type: 'audio', mimes: ['audio/aac', 'audio/mp4', 'audio/x-m4a', 'audio/wav', 'audio/x-wav'], max: 25 * MB },
  { type: 'video', mimes: ['video/mp4', 'video/ogg', 'video/x-msvideo', 'video/quicktime', 'video/webm'], max: 25 * MB }, { type: 'file', mimes: ['application/pdf'], max: 25 * MB },
];
function kindOf(f: OutgoingFile): string {
  const kind = KINDS.find((k) => k.mimes.includes(f.mime));
  if (!kind) throw new ChannelError(tr('Instagram не примет файл «{file}»: подходят картинки JPEG и PNG, видео MP4, звук M4A, AAC и WAV, а из документов только PDF', { file: f.name }), { fatal: true });
  if (f.size > kind.max) throw new ChannelError(tr('Файл «{file}» слишком большой для Instagram: картинка до 8 МБ, остальное до 25 МБ', { file: f.name }), { fatal: true });
  return kind.type;
}
async function send(sql: Sql, m: Outgoing): Promise<Sent> {
  const { a, ask, key } = await load(sql, m.account);
  const kinds = m.files.map(kindOf);
  if (m.files.length) needHttps();
  const parts = await partsOf(sql, m.id, m.signal);
  let part = 0;
  const post = (message: Record<string, unknown>) => {
    const n = part++;
    return parts.put(n, async () => {
      const r = await graph<{ message_id?: string }>(`${key}/messages`, { ...ask, body: { recipient: { id: m.address }, message, ...(!n && m.replyTo ? { reply_to: { mid: m.replyTo } } : {}) }, seconds: 80 });
      if (!r.message_id) throw new MetaError(tr('Meta не вернула номер сообщения'), { unsure: true });
      return r.message_id;
    });
  };
  try {
    for (const text of pieces(m.text)) await post({ text });
    for (const [i, f] of m.files.entries()) await post({ attachment: { type: kinds[i], payload: { url: fileLink(f.id) } } });
  } catch (e) {
    if (e instanceof MetaError) throw await toChannelError(sql, a, INSTAGRAM, e);
    throw e;
  }
  await accountWorks(sql, a);
  return { externalId: parts.first() };
}
async function act(sql: Sql, x: Act): Promise<void> {
  const { a, ask, key } = await load(sql, x.account);
  const body = x.kind === 'react' ? { sender_action: x.text ? 'react' : 'unreact', payload: { message_id: x.externalId, ...(x.text ? { reaction: x.text } : {}) } } : { sender_action: x.kind === 'read' ? 'mark_seen' : 'typing_on' };
  try {
    await graph(`${key}/messages`, { ...ask, body: { recipient: { id: x.address }, ...body } });
  } catch (e) {
    if (e instanceof MetaError) throw await toChannelError(sql, a, INSTAGRAM, e);
    throw e;
  }
}

// ——— Подключение ———

interface Me { key: string; username: string; login: 'instagram' | 'unified'; expires: Date | null }
/** Чей это ключ. Сначала спрашиваем сервер Instagram, потом Facebook: своего вида ключ не называет. */
async function whose(sql: Sql, a: Account): Promise<Me> {
  const { appId } = a.data;
  const wanted = (a.data.username ?? '').replace(/^@/, '').toLowerCase();
  const { token = '', appSecret = '' } = secretsOf(a);
  const me = await graph<{ user_id?: string; username?: string }>('me', { host: 'instagram', token, query: { fields: 'user_id,username' } }).catch((e: unknown) => {
    if (e instanceof MetaError && e.status && !e.unsure) return null;
    return said(e, '');
  });
  if (me?.user_id) {
    if (wanted && me.username?.toLowerCase() !== wanted) throw new ChannelError(tr('Ключ выдан аккаунту @{name}, а вписан другой. Создайте ключ для нужного аккаунта', { name: me.username ?? '' }), { at: 'username' });
    return { key: String(me.user_id), username: me.username ?? '', login: 'instagram', expires: null };
  }
  const { expires } = await checkToken({ appId, appSecret, token, scopes: UNIFIED }).catch(buried(sql, a));
  const { data: list = [] } = await graph<{ data?: { id: string; username?: string }[] }>('me/assigned_instagram_accounts', { token, query: { fields: 'id,username', limit: '100' } }).catch((e: unknown) => said(e, tr('Список аккаунтов Instagram не открывается.'), 'token'));
  if (!list.length) throw new ChannelError(tr('Ключу не открыт ни один аккаунт Instagram. Создайте ключ заново и выберите аккаунт, когда Meta спросит'), { at: 'token' });
  const mine = wanted ? list.find((x) => x.username?.toLowerCase() === wanted) : list.length === 1 ? list[0] : undefined;
  if (!mine) throw new ChannelError(wanted ? tr('Ключу не открыт аккаунт @{name}. Открыты: {list}', { name: wanted, list: list.map((x) => `@${x.username}`).join(', ') }) : tr('Ключу открыто несколько аккаунтов: {list}. Впишите ник нужного', { list: list.map((x) => `@${x.username}`).join(', ') }), { at: 'username' });
  return { key: mine.id, username: mine.username ?? '', login: 'unified', expires };
}
/** Этот аккаунт уже вошёл сюда именем и паролем, через мост: каждое сообщение пришло бы дважды. Внутренний номер у Meta другой, поэтому сверяем @имя. Обратный случай закрывает сам вход, Net.taken в messengers/nets. */
async function twice(sql: Sql, username: string): Promise<void> {
  const [a] = username ? await sql<{ name: string }[]>`select a.name from messenger_accounts m join channel_accounts a on a.id = m.account_id where m.net = 'ig' and lower(m.nick) = ${username.toLowerCase()} and m.own <> '' and m.state <> 'new' and a.archived_at is null limit 1` : [];
  if (a) throw new ChannelError(tr('Этот аккаунт уже подключён именем и паролем, здесь он называется «{name}». Каждое сообщение пришло бы дважды: отключите то подключение и повторите', { name: a.name }));
}
async function check(sql: Sql, a: Account): Promise<void> {
  const { appId } = a.data;
  const { token = '', appSecret = '' } = secretsOf(a);
  const me = await whose(sql, a);
  await twice(sql, me.username);
  const [other] = await sql<{ name: string }[]>`select a.name from meta_accounts m join channel_accounts a on a.id = m.account_id and a.archived_at is null where m.channel = ${INSTAGRAM} and m.key = ${me.key} and a.id <> ${a.id}`;
  if (other) throw new ChannelError(tr('Это уже подключено: «{name}»', { name: other.name }));
  for (const was of await sql<Account[]>`select a.* from meta_accounts m join channel_accounts a on a.id = m.account_id and a.archived_at is not null where m.channel = ${INSTAGRAM} and m.key = ${me.key} and a.id <> ${a.id} order by a.archived_at desc`) await atomic(sql, (tx) => takeOver(tx, a, was));
  const old = await known(sql, a.id);
  // Срок ключа Instagram Login Meta называет только при продлении.
  await remember(sql, a, { key: me.key, login: me.login, info: { username: me.username }, ...(me.login === 'unified' ? { expires_at: me.expires } : old?.key === me.key && old.login === me.login ? {} : { expires_at: null, renewed_at: null }) });
  needHttps();
  await checkHook(INSTAGRAM, { appId, appSecret, object: 'instagram', field: 'messages', step: hookStep(guide()) });
  await graph(`${me.key}/subscribed_apps`, { host: me.login === 'instagram' ? 'instagram' : 'meta', token, method: 'POST', query: { subscribed_fields: FIELDS } }).catch((e: unknown) => said(e, tr('Аккаунт не подписался на сообщения. Проверьте, что в приложении Instagram включён доступ к сообщениям.')));
  await checkSign(sql, a);
}
/** Ключ Instagram Login живёт 60 дней. Продлить его можно через сутки после выдачи, поэтому CRM делает это раз в неделю. https://developers.facebook.com/documentation/instagram-platform/reference/refresh_access_token */
async function renew(sql: Sql, a: Account): Promise<void> {
  const { token = '' } = secretsOf(a);
  let fresh: { access_token?: string; expires_in?: number };
  try {
    fresh = await graph('refresh_access_token', { host: 'instagram', plain: true, token, query: { grant_type: 'ig_refresh_token', access_token: token } });
  } catch (e) {
    // Ключу ещё нет суток или Meta не ответила: попробуем позже. Недействительный ключ покажет проверка.
    if (!(e instanceof MetaError)) throw e;
    if (e.code !== 190) return;
    await graph('me', { host: 'instagram', token, query: { fields: 'user_id' } }).catch(async (again: unknown) => { if (again instanceof MetaError && again.code === 190) { await deadKey(sql, a); await accountFailed(sql, a, tr('Ключ доступа больше не действует. Создайте новый и впишите его в «Настройках», «Каналы»'), 'token'); } });
    return;
  }
  if (!fresh.access_token) return;
  await atomic(sql, async (tx) => {
    const [now] = await tx<Account[]>`select * from channel_accounts where id = ${a.id} and archived_at is null for update`;
    // Пока Meta отвечала, человек вписал другой ключ: его не трогаем.
    if (!now || secretsOf(now).token !== token) return;
    await tx`update channel_accounts set secret = ${sealSecret(JSON.stringify({ ...secretsOf(now), token: fresh.access_token }))} where id = ${a.id}`;
    await tx`update meta_accounts set renewed_at = now(), warned = null, expires_at = ${fresh.expires_in ? new Date(Date.now() + fresh.expires_in * 1000) : null} where account_id = ${a.id}`;
  });
}
async function care(sql: Sql, a: Account): Promise<void> {
  const k = await known(sql, a.id);
  if (k?.login === 'instagram' && (!k.renewed_at || k.renewed_at.getTime() < Date.now() - 7 * DAY)) await renew(sql, a);
  if (k?.login === 'unified') {
    const facts = await checkToken({ appId: a.data.appId, appSecret: secretsOf(a).appSecret ?? '', token: secretsOf(a).token ?? '', scopes: UNIFIED }).catch(buried(sql, a)).catch(async (e: unknown) => {
      if (!(e instanceof ChannelError)) throw e;
      if (e.retryAfter === null) await accountFailed(sql, a, e.message, e.at);
      return null;
    });
    if (facts) await remember(sql, a, { key: k.key, expires_at: facts.expires });
  }
  await warnExpiry(sql, a);
}
/** Вписали другой аккаунт: прежний больше не принимаем, а нового до проверки не знаем. */
async function changed(tx: Db, a: Account, was: Record<string, string>, keys: boolean): Promise<void> {
  if (keys) await forgetSign(tx, a);
  const nick = (x: string | undefined) => (x ?? '').replace(/^@/, '').toLowerCase();
  const k = nick(a.data.username) === nick(was.username) ? null : await known(tx, a.id);
  if (k && nick(a.data.username) && nick(a.data.username) !== nick(k.info.username)) await tx`delete from meta_accounts where account_id = ${a.id}`;
}
async function facts(db: Db, a: Account): Promise<AccountFact[]> {
  const k = await known(db, a.id);
  if (!k) return [];
  const key = k.login === 'instagram' && !k.info.dead ? [{ name: tr('Ключ доступа'), text: k.expires_at ? tr('{until}, CRM продлит его сама', { until: expiryFact(k, true)[0].text }) : tr('CRM продлит его сама через сутки после подключения') }] : expiryFact(k);
  return [{ name: tr('Аккаунт'), text: k.info.username ? `@${k.info.username}` : k.key }, ...key, ...seenFact(k), ...strayFact(k)];
}

const guide = (): GuideStep[] => [
  {
    title: tr('Что нужно заранее'),
    text: [
      tr('Аккаунт Instagram должен быть профессиональным: для компании или автора. Переключить его можно бесплатно в настройках Instagram. CRM должна открываться по https.'),
      tr('В приложении Instagram включите доступ к сообщениям: настройки, раздел о сообщениях, связанные инструменты, «Разрешить доступ к сообщениям» (Allow access to messages).'),
      tr('Пока Meta не проверила ваше приложение (App Review), сообщения могут приходить только от людей, которых вы в него добавили. Для проверки понадобятся подтверждённая компания и видео о том, как вы отвечаете клиентам.'),
    ],
  },
  {
    title: tr('Создайте приложение Meta'),
    text: [tr('На странице разработчиков Meta нажмите Create App и выберите сценарий Manage messaging & content on Instagram. Приложение должно принадлежать портфелю вашей компании.'), tr('Откройте App settings, Basic. Оттуда нужны два значения.')],
    link: { name: tr('Приложения Meta'), url: 'https://developers.facebook.com/apps' }, fields: ['appId', 'appSecret'],
  },
  {
    title: tr('Создайте ключ доступа'),
    text: [
      tr('В приложении откройте Use cases, Customize, раздел API setup, Generate access tokens. Добавьте свой аккаунт Instagram, примите приглашение в настройках Instagram на сайте и нажмите Generate token. Meta покажет ключ один раз.'),
      tr('У новых приложений раздел называется API setup with Unified login, у прежних API setup with Instagram login. Подойдёт любой: CRM сама узнает, какой это ключ.'),
    ],
    fields: ['token', 'username'],
  },
  {
    id: 'hook', title: tr('Включите приём сообщений'),
    text: [...hookText(), tr('Там же откройте Configure webhooks. Впишите адрес и слово проверки, нажмите Verify and save.'), tr('Включите поля messages, message_reactions, messaging_postbacks и messaging_seen. Потом опубликуйте приложение: до публикации Meta настоящие сообщения не присылает.')], copy: hookCopy(INSTAGRAM), fields: ['igSecret'],
  },
  { title: tr('Проверьте связь'), text: [tr('Нажмите «Сохранить и проверить». Потом напишите аккаунту с другого аккаунта, который добавлен в приложение.'), tr('Отвечать обычным сообщением Instagram даёт 24 часа после слов клиента. Писать первыми нельзя.')] },
];

export function openInstagram(app: FastifyInstance): void {
  const { sql } = app;
  serve({ channel: INSTAGRAM, object: 'instagram', split, handle, care });
  registerChannel({
    id: INSTAGRAM, name: mark('Instagram'), icon: 'camera', address: 'id', limits: { text: 4000, files: 10, fileSize: 25 * MB }, replyHours: HOURS, lateReply: mark('Напишите из приложения Instagram или дождитесь его сообщения'), voice: ['audio/wav', 'audio/mp4'],
    acts: { react: 0, read: 0, typing: 0 }, act: (x) => act(sql, x), send: (m) => send(sql, m),
    connect: {
      fields: [
        { id: 'appId', name: 'App ID', hint: mark('Число в панели приложения Meta, App settings, Basic'), required: true, pattern: DIGITS, wrong: mark('Здесь только цифры') },
        APP_FIELDS.secret,
        { id: 'token', name: mark('Ключ доступа'), hint: mark('Длинная строка, начинается с IGAA или EAA'), secret: true, required: true },
        { id: 'username', name: mark('Ник аккаунта'), hint: mark('Нужен, если ключу открыто несколько аккаунтов'), pattern: '@?[A-Za-z0-9._]{1,30}', wrong: mark('Нужен ник, например @company') },
        { id: 'igSecret', name: 'Instagram app secret', hint: mark('Только если CRM скажет, что подпись не сходится. Он в разделе API setup with Instagram login'), secret: true },
      ],
      obstacle: httpsLack, guide, check, facts, changed,
      // Свежий ключ этого аккаунта мог продлиться сам: забываем и срок, и вид ключа.
      off: async (_sql, a) => void (await sql`update meta_accounts set expires_at = null, renewed_at = null, warned = null where account_id = ${a.id}`),
    },
  });
}
