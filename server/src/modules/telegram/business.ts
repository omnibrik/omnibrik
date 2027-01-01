// Телеграм с обычного аккаунта компании, официально: владелец аккаунта подключает к нему нашего бота, и бот передаёт личную переписку сюда, а ответы туда.
// Клиент видит обычный аккаунт. https://core.telegram.org/bots/features#business-bots
//   Подключиться к боту может ЛЮБОЙ человек в Телеграме. Поэтому чужая переписка не записывается никуда, пока администратор не сказал, что аккаунт свой.
//   Служебные чаты Телеграма (в них приходят коды входа в аккаунт компании), группы и переписка с ботами отсеиваются до записи в базу: sift.
import type { FastifyInstance } from 'fastify';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { setTimeout as sleep } from 'node:timers/promises';
import { mark, phrase, tr } from '@crm/shared/i18n';
import type { AccountAsk, GuideStep } from '@crm/shared/talk';
import { BRIDGE_NEVER } from '@crm/shared/upgrade/bridges';
import { accountFailed, accountsChanged, accountWorks, freeName, tellAdmins, wakeQueue, type Account } from '../../core/accounts.ts';
import { receiveAct, type Act } from '../../core/channel-acts.ts';
import { hiddenWay } from '../../core/channel-rules.ts';
import { ChannelError, outOfTime, receive, registerChannel, timeFor, type Outgoing, type OutgoingFile, type Sent } from '../../core/channels.ts';
import { conflict, missing } from '../../core/errors.ts';
import { inLang } from '../../core/lang.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { findBot, tokenOf, type Bot } from './bots.ts';
import { fileOf, keepFile, mapLink } from './files.ts';
import { freshHook } from './hook.ts';
import { callApi, MAX_OUT, MAX_TEXT, pace, postParams, send, TelegramError, type TgConnection, type TgMessage, type TgRights, type TgUpdate } from './net.ts';
import { nameOfUser, wayOf } from './talk.ts';

export const BUSINESS = 'telegram_business';
/** Бот отвечает только там, где клиент писал за последние сутки: https://core.telegram.org/bots/api#businessbotrights, can_reply. */
const HOURS = 24;
/** Чаты самого Телеграма: служебные сообщения и коды входа, коды других сервисов, BotFather с ключами ботов и остальные. Перечень один на оба способа подключить аккаунт. */
const SERVICE = BRIDGE_NEVER.tg!.map((chat) => Number(chat.slice('user:'.length)));

interface Link {
  id: string;
  bot_id: string;
  tg_id: number;
  connection: string;
  name: string;
  username: string;
  rights: TgRights;
  enabled: boolean;
  account_id: string | null;
  refused_at: Date | null;
}
const at = (username: string): string => (username ? `@${username}` : '');
const plain = (nick: string | undefined): string => (nick ?? '').trim().replace(/^@/, '').toLowerCase();
/** Почему через этот аккаунт сейчас не ответить. null: всё в порядке. */
const trouble = (l: Pick<Link, 'enabled' | 'rights'>): string | null =>
  !l.enabled ? tr('В Телеграме бота отключили от этого аккаунта. Подключите его снова: «Настройки», раздел Chat Automation')
    : !l.rights.can_reply ? tr('Аккаунт не разрешил боту отвечать на сообщения. Разрешите в Телеграме: «Настройки», раздел Chat Automation') : null;

// ——— Кто подключился ———

/** Этот аккаунт уже вошёл сюда по QR, через мост: каждое сообщение пришло бы дважды. null: не вошёл. Обратный случай закрывает сам вход, Net.taken в messengers/nets. */
async function twice(db: Db, tgId: number): Promise<string | null> {
  const [a] = await db<{ name: string }[]>`select a.name from messenger_accounts m join channel_accounts a on a.id = m.account_id where m.net = 'tg' and m.own = ${String(tgId)} and m.state <> 'new' and a.archived_at is null limit 1`;
  return a ? tr('Этот аккаунт уже подключён по QR, здесь он называется «{name}». Каждое сообщение пришло бы дважды: отключите то подключение и повторите', { name: a.name }) : null;
}

/** Владелец аккаунта подключил бота, отключил его или поменял ему права. */
async function takeConnection(sql: Sql, bot: Bot, c: TgConnection): Promise<void> {
  await atomic(sql, async (tx) => {
    const [old] = await tx<Link[]>`select * from telegram_business where bot_id = ${bot.id} and tg_id = ${c.user.id} for update`;
    // Отключился аккаунт, который не наш: забываем его вместе с отказом. Подключится снова, спросим снова.
    if (!c.is_enabled && !(old && (await ownerOf(tx, old)))) return void (await tx`delete from telegram_business where bot_id = ${bot.id} and tg_id = ${c.user.id}`);
    await tx`delete from telegram_business where bot_id = ${bot.id} and connection = ${c.id} and tg_id <> ${c.user.id}`;
    const facts = { connection: c.id, name: nameOfUser(c.user), username: c.user.username ?? '', rights: tx.json((c.rights ?? {}) as never), enabled: c.is_enabled, updated_at: new Date() };
    const [now] = old ? await tx<Link[]>`update telegram_business set ${tx(facts)} where id = ${old.id} returning *` : await tx<Link[]>`insert into telegram_business ${tx({ bot_id: bot.id, tg_id: c.user.id, ...facts })} returning *`;
    let account = await ownerOf(tx, now);
    // Администратор назвал этот аккаунт заранее: подтверждать нечего.
    const named = !account && now.username ? await waitingFor(tx, bot, now.username) : null;
    const no = named && (await twice(tx, now.tg_id));
    if (no) await accountFailed(tx, named, no, 'connect');
    else if (named) {
      await tx`update telegram_business set account_id = ${named.id}, refused_at = null where id = ${now.id}`;
      account = named;
    }
    if (account) await tellState(tx, account, now);
    // Официальные способы компания не показывает: подтвердить такой аккаунт негде. Просьба дождётся, пока их покажут.
    else if (!old && (await hiddenWay(tx, BUSINESS)) === null && (await tx`select 1 from telegram_business where account_id is null and refused_at is null limit 6`).length < 6) {
      await tellAdmins(tx, phrase('Аккаунт Телеграма «{name}» подключил вашего бота. Если это аккаунт компании, подтвердите его', { name: [now.name, at(now.username)].filter(Boolean).join(', ') }));
    }
    await accountsChanged(tx);
  });
}
async function tellState(tx: Db, account: Account, l: Link): Promise<void> {
  const why = trouble(l);
  if (why) return accountFailed(tx, account, why, 'connect');
  await accountWorks(tx, account);
  await wakeQueue(tx, account);
}
const ownerOf = async (db: Db, l: Pick<Link, 'account_id'>): Promise<Account | null> => (l.account_id ? ((await db<Account[]>`select * from channel_accounts where id = ${l.account_id} and archived_at is null`)[0] ?? null) : null);
/** Подключение, которое завели в CRM или принёс файл настройки, а аккаунт к нему ещё не пришёл. username пустой: подойдёт только то, где ник не назвали. */
async function waitingFor(tx: Db, bot: Bot, username: string): Promise<Account | null> {
  const list = await tx<Account[]>`select a.* from channel_accounts a where channel = ${BUSINESS} and archived_at is null and not exists (select 1 from telegram_business b where b.account_id = a.id) order by created_at`;
  return list.find((a) => plain(a.data.bot) === plain(bot.username) && plain(a.data.user) === plain(username)) ?? null;
}
const linkOf = async (db: Db, botId: string, connection: string): Promise<{ link: Link; account: Account | null } | null> => {
  const [link] = await db<Link[]>`select * from telegram_business where bot_id = ${botId} and connection = ${connection}`;
  return link ? { link, account: await ownerOf(db, link) } : null;
};

/** Личный чат с живым человеком. Имя бота в Телеграме кончается на bot, а слова бота помечены. */
const isClient = (chat: TgMessage['chat'], me: number, from?: TgMessage['from']): boolean => chat.type === 'private' && chat.id !== me && !SERVICE.includes(chat.id) && !/bot$/i.test(chat.username ?? '') && !from?.is_bot;
/**
 * Что из прочитанного можно записать. Вызывать до записи: чужое и служебное не должно побывать в базе ни строкой.
 * Подключения разбираются здесь же, сразу: сообщение с новым номером подключения может прийти в той же пачке.
 */
export async function sift(sql: Sql, bot: Bot, list: TgUpdate[]): Promise<TgUpdate[]> {
  const out: TgUpdate[] = [];
  for (const u of list) {
    if (u.business_connection) {
      await takeConnection(sql, bot, u.business_connection);
      continue;
    }
    const m = u.business_message ?? u.edited_business_message;
    const connection = m?.business_connection_id ?? u.deleted_business_messages?.business_connection_id;
    if (!connection) {
      if (!m) out.push(u);
      continue;
    }
    let known = await linkOf(sql, bot.id, connection);
    if (!known) {
      // О подключении рассказали раньше, чем бот попал в CRM: Телеграм повторит по просьбе.
      const c = await callApi<TgConnection>(tokenOf(bot), 'getBusinessConnection', { business_connection_id: connection }, { seconds: 15 }).catch((e: unknown) => { if (e instanceof TelegramError && e.code === 400) return null; throw e; });
      if (c) await takeConnection(sql, bot, c);
      known = c && (await linkOf(sql, bot.id, connection));
    }
    if (known?.account && isClient(m?.chat ?? u.deleted_business_messages!.chat, known.link.tg_id, m && !m.sender_business_bot ? m.from : undefined)) out.push(u);
  }
  return out;
}

// ——— Приём ———

/** То, что в Телеграме видно, а текстом не является. */
const ONLY_THERE = ['poll', 'dice', 'story', 'paid_media', 'checklist', 'gift', 'unique_gift', 'giveaway', 'invoice', 'game'];
function said(m: TgMessage): string {
  const { contact, location, venue, sticker } = m;
  const place = venue?.title ? [venue.title, venue.address].filter(Boolean).join(', ') : '';
  const lines = [
    (m.text ?? m.caption ?? '').trim(),
    contact ? tr('Контакт: {name}', { name: [[contact.first_name, contact.last_name].filter(Boolean).join(' '), contact.phone_number].filter(Boolean).join(', ') }) : '',
    location ? [place, mapLink(location)].filter(Boolean).join('\n') : '',
    sticker ? tr('Стикер {emoji}', { emoji: sticker.emoji ?? '' }).trim() : '',
    ONLY_THERE.some((k) => k in m) ? tr('Сообщение, которое видно только в Телеграме') : '',
  ];
  return lines.filter(Boolean).join('\n');
}

export async function businessMessage(sql: Sql, bot: Bot, m: TgMessage): Promise<void> {
  const known = await linkOf(sql, bot.id, m.business_connection_id!);
  // Пока сообщение ждало очереди, подключение могли убрать. А своё же сообщение, отправленное из CRM, уже записано.
  if (!known?.account || m.sender_business_bot?.id === bot.tg_id) return;
  const { link, account } = known;
  const out = m.from?.id === link.tg_id;
  const file = fileOf(m) ? await keepFile(sql, bot, m, null) : null;
  const text = inLang(null, () => [said(m), file && 'problem' in file ? tr('Файл из сообщения не скачался. Посмотрите его в Телеграме.') : ''].filter(Boolean).join('\n'));
  if (!text && !(file && 'id' in file)) return;
  const phone = m.contact && m.contact.user_id === m.chat.id ? m.contact.phone_number : undefined;
  await atomic(sql, async (tx) => {
    const reply = m.reply_to_message && (await wholeOf(tx, account.id, m.chat.id, m.reply_to_message.message_id));
    await receive(tx, {
      channel: BUSINESS, account: account.id, address: String(m.chat.id), name: nameOfUser(m.chat), label: at(m.chat.username ?? ''), text, files: file && 'id' in file ? [file.id] : [], externalId: String(m.message_id), at: new Date(m.date * 1000),
      ...(out ? { out: true, auto: !!m.is_from_offline || !!m.sender_business_bot } : {}), ...(reply ? { replyTo: [reply] } : {}), ...(phone ? { confirmed: { phone } } : {}), meta: m.chat.username ? { nick: at(m.chat.username) } : {},
    });
  });
}
/** Наше сообщение с файлами уходит частями, а в переписке у него один номер. */
async function wholeOf(db: Db, account: string, chat: number, messageId: number): Promise<string> {
  const [x] = await db<{ external_id: string | null }[]>`select m.external_id from telegram_parts p join client_messages m on m.id = p.message_id join contacts c on c.id = m.contact_id
    where p.external_id = ${String(messageId)} and c.channel = ${BUSINESS} and c.account = ${account} and c.address = ${String(chat)} limit 1`;
  return x?.external_id ?? String(messageId);
}
export async function businessEdited(sql: Sql, bot: Bot, m: TgMessage): Promise<void> {
  const known = await linkOf(sql, bot.id, m.business_connection_id!);
  if (!known?.account) return;
  const text = inLang(null, () => said(m));
  await atomic(sql, async (tx) => void (await receiveAct(tx, { channel: BUSINESS, account: known.account!.id, address: String(m.chat.id), kind: 'edit', externalId: String(m.message_id), text, out: m.from?.id === known.link.tg_id, ...(m.edit_date ? { at: new Date(m.edit_date * 1000) } : {}) })));
}
/** Кто удалил, Телеграм не говорит: сначала ищем среди слов клиента, потом среди наших. */
export async function businessDeleted(sql: Sql, bot: Bot, d: NonNullable<TgUpdate['deleted_business_messages']>): Promise<void> {
  const known = await linkOf(sql, bot.id, d.business_connection_id);
  if (!known?.account) return;
  await atomic(sql, async (tx) => {
    for (const id of d.message_ids.slice(0, 1000)) {
      const act = { channel: BUSINESS, account: known.account!.id, address: String(d.chat.id), kind: 'remove' as const, externalId: String(id) };
      (await receiveAct(tx, act)) || (await receiveAct(tx, { ...act, out: true }));
    }
  });
}

// ——— Отправка ———

async function needWay(sql: Sql, accountId: string): Promise<{ bot: Bot; link: Link; account: Account }> {
  const [link] = await sql<Link[]>`select * from telegram_business where account_id::text = ${accountId}`;
  const account = link && (await ownerOf(sql, link));
  const bot = link && (await findBot(sql, link.bot_id));
  if (!link || !account || !bot?.secret) throw new ChannelError(tr('Аккаунт Телеграма, через который шла переписка, больше не подключён'), { fatal: true });
  return { bot, link, account };
}
async function explain(sql: Sql, account: Account, e: TelegramError): Promise<ChannelError> {
  if (e.retryAfter !== null) return new ChannelError(e.message, { retryAfter: e.retryAfter });
  if (/PEER_USAGE_MISSING/i.test(e.message)) return new ChannelError(tr('Клиент не писал больше суток, и Телеграм не даёт боту ответить. Напишите с телефона или дождитесь его сообщения'), { fatal: true });
  if (e.badToken || /BUSINESS_CONNECTION_(INVALID|NOT_ALLOWED)|business connection/i.test(e.message)) {
    const text = e.badToken ? e.message : tr('Телеграм больше не признаёт подключение этого аккаунта. Отключите и снова подключите бота в Телеграме');
    await accountFailed(sql, account, text, e.badToken ? 'bot' : 'connect');
    return new ChannelError(text, { retryAfter: 600 });
  }
  if (e.unsure) return new ChannelError(tr('Связь прервалась во время отправки, и неизвестно, дошло ли сообщение. Проверьте и нажмите «Повторить»'), { fatal: true });
  return new ChannelError(e.code === 403 ? tr('Телеграм не разрешает боту это действие: проверьте его права в аккаунте, раздел Chat Automation') : e.message, { fatal: e.code === 400 || e.code === 403 });
}
/** https://core.telegram.org/bots/api#sendvoice: OGG с OPUS или M4A. */
const VOICE = ['audio/ogg', 'audio/mp4'];
const KINDS: [method: string, key: string, fits: (f: OutgoingFile) => boolean][] = [
  ['sendPhoto', 'photo', (f) => ['image/jpeg', 'image/png', 'image/webp'].includes(f.mime) && f.size <= 10 * 1024 * 1024],
  ['sendVoice', 'voice', (f) => VOICE.includes(f.mime)],
  ['sendVideo', 'video', (f) => f.mime === 'video/mp4'],
];
async function form(chat: number, connection: string, key: string, f: OutgoingFile): Promise<FormData> {
  const out = new FormData();
  out.set('business_connection_id', connection);
  out.set('chat_id', String(chat));
  out.set(key, await new Response(Readable.toWeb(f.open()) as unknown as ReadableStream<Uint8Array> as never).blob().then((b) => new Blob([b], { type: f.mime })), f.name);
  return out;
}
async function deliver(sql: Sql, m: Outgoing): Promise<Sent> {
  const { bot, link, account } = await needWay(sql, m.account);
  const chat = Number(m.address);
  const way = wayOf(bot, m.name || m.address, { requestId: m.requestId });
  const done = new Map((await sql<{ part: number; external_id: string }[]>`select part, external_id from telegram_parts where message_id = ${m.id}`).map((x) => [x.part, x.external_id]));
  const put = async (part: number, work: () => Promise<{ message_id: number }>) => {
    if (done.has(part)) return;
    await sleep(pace(bot.id, chat));
    // Начатое не обрываем: Телеграм мог уже принять его. А новую часть не начинаем, её отправит повтор.
    if (m.signal?.aborted) throw outOfTime();
    const id = String((await work()).message_id);
    await sql`insert into telegram_parts (message_id, part, external_id) select id, ${part}, ${id} from client_messages where id = ${m.id}`;
    done.set(part, id);
  };
  try {
    if (m.text) await put(0, () => send(sql, way, 'sendMessage', { business_connection_id: link.connection, ...postParams(chat, { text: m.text, replyTo: Number(m.replyTo) || null }) }));
    for (const [i, f] of m.files.entries()) {
      const slow = { ...way, seconds: timeFor([f]) / 1000 };
      await put(i + 1, async () => {
        const kind = KINDS.find(([, , fits]) => fits(f));
        try {
          if (kind) return await send(sql, slow, kind[0], await form(chat, link.connection, kind[1], f));
        } catch (e) {
          // Вытянутую картинку или чужой вид звука Телеграм так не берёт, а файлом берёт. Закрытое окно ответа файл не откроет.
          if (!(e instanceof TelegramError) || e.code !== 400 || /BUSINESS|PEER/i.test(e.message)) throw e;
        }
        return send(sql, slow, 'sendDocument', await form(chat, link.connection, 'document', f));
      });
    }
  } catch (e) {
    if (e instanceof TelegramError) throw await explain(sql, account, e);
    throw e;
  }
  return { externalId: done.get(0) ?? done.get(1) ?? null };
}
/** Правка и «печатает»: https://core.telegram.org/bots/api#editmessagetext, удаление: #deletebusinessmessages, прочтение: #readbusinessmessage. Ставить отклики от имени аккаунта Телеграм боту не даёт. */
async function change(sql: Sql, a: Act): Promise<void> {
  const { bot, link, account } = await needWay(sql, a.account);
  const chat = Number(a.address);
  if (a.kind === 'read' && !link.rights.can_read_messages) return;
  if (a.kind === 'remove' && !link.rights.can_delete_sent_messages && !link.rights.can_delete_all_messages) throw new ChannelError(tr('Аккаунт не разрешил боту удалять сообщения. Удалите с телефона или дайте это право в Телеграме, раздел Chat Automation'), { fatal: true });
  const call = async (method: string, params: Record<string, unknown>) => {
    if (a.kind !== 'typing') await sleep(pace(bot.id, chat));
    try {
      await send(sql, wayOf(bot, a.address), method, { business_connection_id: link.connection, ...params });
    } catch (e) {
      if (!(e instanceof TelegramError)) throw e;
      if (/message is not modified|message to delete not found/i.test(e.message)) return;
      throw await explain(sql, account, e);
    }
  };
  const id = Number(a.externalId);
  if (a.kind === 'typing') return call('sendChatAction', { chat_id: chat, action: 'typing' });
  if (a.kind === 'read') return call('readBusinessMessage', { chat_id: chat, message_id: id });
  if (a.kind === 'edit') return call('editMessageText', { chat_id: chat, message_id: id, text: a.text, link_preview_options: { is_disabled: true } });
  const parts = (await sql<{ external_id: string }[]>`select external_id from telegram_parts where message_id = ${a.messageId}`).map((x) => Number(x.external_id));
  await call('deleteBusinessMessages', { message_ids: parts.length ? parts : [id] });
}

// ——— Подключение ———

const botBy = async (db: Db, username: string | undefined): Promise<Bot | null> => (await db<Bot[]>`select * from telegram_bots where archived_at is null and username <> '' and lower(username) = ${plain(username)}`)[0] ?? null;
async function check(sql: Sql, a: Account): Promise<void> {
  const bot = await botBy(sql, a.data.bot);
  if (!bot?.secret) throw new ChannelError(tr('Бота {bot} в CRM нет. Подключите его в «Настройках», «Телеграм», и проверьте снова', { bot: at(plain(a.data.bot)) }), { at: 'bot' });
  try {
    const me = await callApi<{ can_connect_to_business?: boolean }>(tokenOf(bot), 'getMe', {}, { seconds: 15 });
    if (!me.can_connect_to_business) throw new ChannelError(tr('У бота {bot} выключен Secretary Mode, и подключить его к аккаунту нельзя. Включите этот режим в @BotFather, в настройках бота', { bot: at(bot.username) }), { at: 'mode' });
    await freshHook(sql, bot);
    const link = await adopt(sql, bot, a);
    if (!link && (await pending(sql)).some((l) => l.bot_id === bot.id)) throw new ChannelError(tr('Бот подключён к аккаунту, который вы ещё не подтвердили. Он наверху страницы «Каналы»: проверьте, что аккаунт ваш, и нажмите «Это наш аккаунт»'));
    const [was] = link ? [] : await sql<{ name: string }[]>`select a.name from telegram_business l join channel_accounts a on a.id = l.account_id and a.archived_at is not null where l.bot_id = ${bot.id} and l.enabled order by a.archived_at desc limit 1`;
    if (was) throw new ChannelError(tr('Бот подключён к аккаунту, который вы раньше отключили в CRM: «{name}». Верните его внизу страницы «Каналы», а это подключение уберите', { name: was.name }));
    if (!link) throw new ChannelError(tr('Бот готов. Осталось подключить его в Телеграме: в аккаунте компании откройте «Настройки», раздел Chat Automation, и впишите {bot}', { bot: at(bot.username) }), { at: 'connect' });
    const c = await callApi<TgConnection>(tokenOf(bot), 'getBusinessConnection', { business_connection_id: link.connection }, { seconds: 15 });
    await takeConnection(sql, bot, c);
    const why = trouble({ enabled: c.is_enabled, rights: c.rights ?? {} });
    if (why) throw new ChannelError(why, { at: 'connect' });
  } catch (e) {
    if (!(e instanceof TelegramError)) throw e;
    throw new ChannelError(/business connection|BUSINESS_CONNECTION/i.test(e.message) ? tr('Телеграм больше не признаёт подключение этого аккаунта. Отключите и снова подключите бота в Телеграме') : e.message, { at: e.badToken ? 'bot' : 'connect' });
  }
}
/** Подключение, которое из CRM убрали: этот же ник или, если ника нет, единственный аккаунт, который всё ещё держит этого бота у себя. */
async function same(tx: Db, data: Record<string, string>): Promise<string | null> {
  const list = (await tx<{ id: string; data: Record<string, string>; username: string | null; enabled: boolean | null }[]>`select a.id, a.data, b.username, b.enabled from channel_accounts a left join telegram_business b on b.account_id = a.id where a.channel = ${BUSINESS} and a.archived_at is not null order by a.archived_at desc`).filter((x) => plain(x.data.bot) === plain(data.bot));
  const user = plain(data.user);
  const fits = user ? list.filter((x) => [plain(x.data.user), plain(x.username ?? '')].includes(user)) : list.filter((x) => x.enabled);
  return fits.length === 1 || (user && fits.length) ? fits[0].id : null;
}
/** Назвали другого бота или другой аккаунт: чаты прежнего здесь больше ни к чему. */
async function changed(tx: Db, a: Account): Promise<void> {
  const [l] = await tx<(Link & { bot: string })[]>`select l.*, b.username as bot from telegram_business l join telegram_bots b on b.id = l.bot_id where l.account_id = ${a.id}`;
  if (l && (plain(l.bot) !== plain(a.data.bot) || (a.data.user && l.username && plain(l.username) !== plain(a.data.user)))) await tx`update telegram_business set account_id = null, refused_at = now() where id = ${l.id}`;
}
/** Аккаунт пришёл раньше, чем его назвали здесь, или от него отказались, а теперь назвали снова. */
async function adopt(sql: Sql, bot: Bot, a: Account): Promise<Link | undefined> {
  const [link] = await sql<Link[]>`update telegram_business set refused_at = null where account_id = ${a.id} returning *`;
  if (link || !a.data.user) return link;
  const [named] = await sql<Link[]>`select * from telegram_business where bot_id = ${bot.id} and enabled and lower(username) = ${plain(a.data.user)}`;
  const no = named && (await twice(sql, named.tg_id));
  if (no) throw new ChannelError(no, { at: 'connect' });
  const [found] = await sql<Link[]>`update telegram_business l set account_id = ${a.id}, refused_at = null where bot_id = ${bot.id} and enabled and lower(username) = ${plain(a.data.user)}
    and not exists (select 1 from channel_accounts x where x.id = l.account_id and x.archived_at is null) returning *`;
  return found;
}
/** Кого ещё не подтвердили. Аккаунт, который из CRM убрали, а в Телеграме оставили, заново не спрашивает. */
const pending = (db: Db) => db<(Link & { bot: string })[]>`select l.*, b.username as bot from telegram_business l join telegram_bots b on b.id = l.bot_id and b.archived_at is null left join channel_accounts a on a.id = l.account_id
  where l.enabled and l.refused_at is null and (a.id is null or a.archived_at is not null) order by l.created_at limit 20`;
const asks = async (db: Db): Promise<AccountAsk[]> => (await pending(db)).map((l) => ({
  id: l.id, channel: BUSINESS, name: [l.name, at(l.username)].filter(Boolean).join(', ') || String(l.tg_id),
  text: tr('К аккаунту подключён бот {bot}. Подключить его к себе может любой человек, поэтому проверьте, что это аккаунт компании. Пока вы не подтвердили, сообщения отсюда не сохраняются', { bot: at(l.bot) }),
}));
async function accept(tx: Db, id: string, o: { userId: string }): Promise<string> {
  const [l] = await tx<Link[]>`select * from telegram_business where id::text = ${id} for update`;
  if (!l || (await ownerOf(tx, l))) throw missing('Эта просьба о подключении больше не ждёт ответа');
  const no = await twice(tx, l.tg_id);
  if (no) throw conflict(no);
  const bot = await findBot(tx, l.bot_id);
  if (!bot) throw missing('Такого бота больше нет');
  const data = { bot: at(bot.username), ...(l.username ? { user: at(l.username) } : {}) };
  // Прежнее подключение этого же аккаунта возвращается вместе с перепиской, а заведённое заранее без ника получает своего хозяина.
  const [was] = l.account_id ? await tx<Account[]>`select * from channel_accounts where id = ${l.account_id}` : [];
  const own = was ?? (await waitingFor(tx, bot, ''));
  let accountId = own?.id;
  if (own) await tx`update channel_accounts set archived_at = null, data = ${tx.json(data)}, name = ${own.archived_at ? await freeName(tx, own.name) : own.name} where id = ${own.id}`;
  else {
    [{ id: accountId }] = await tx<{ id: string }[]>`insert into channel_accounts ${tx({ channel: BUSINESS, account: l.id, name: await freeName(tx, l.name || at(l.username) || tr('Аккаунт Телеграма')), data: tx.json(data), created_by: o.userId })} returning id`;
    await tx`update channel_accounts set account = id::text where id = ${accountId}`;
  }
  await tx`update telegram_business set account_id = ${accountId!}, refused_at = null where id = ${l.id}`;
  await tellState(tx, (await ownerOf(tx, { account_id: accountId! }))!, l);
  return accountId!;
}
const refuse = async (tx: Db, id: string): Promise<void> => void (await tx`update telegram_business set refused_at = now(), account_id = null where id::text = ${id}`);

const guide = (): GuideStep[] => [
  { title: tr('Выберите бота'), text: [tr('Бот только передаёт сообщения: писать ему клиентам не нужно. Подойдёт любой, и для сотрудников, и для клиентов.')], fields: ['bot'] },
  { id: 'mode', title: tr('Включите у бота Secretary Mode'), text: [tr('Откройте в Телеграме @BotFather, выберите своего бота и в его настройках включите Secretary Mode. Без него подключить бота к аккаунту Телеграм не даст.')], link: { name: '@BotFather', url: 'https://t.me/BotFather' } },
  {
    id: 'connect', title: tr('Подключите бота к аккаунту компании'),
    text: [
      tr('Возьмите телефон с аккаунтом компании. В Телеграме откройте «Настройки», раздел Chat Automation, и впишите имя бота.'),
      tr('Выберите, какие чаты открыть боту, и разрешите ему отвечать. Личные чаты, которым в CRM не место, там же добавьте в исключения.'),
    ],
  },
  { title: tr('Подтвердите аккаунт'), text: [tr('Когда бот подключится, аккаунт появится на странице «Каналы» сверху. Проверьте, что он ваш, и нажмите «Это наш аккаунт». До этого ни одно сообщение в CRM не попадёт.'), tr('Если вписать здесь ник аккаунта, подтверждать не придётся.')], fields: ['user'] },
  { title: tr('Что попадёт в CRM'), text: [tr('Личные чаты с этой минуты. Старая переписка, группы, чаты с ботами, служебные сообщения Телеграма и коды входа не берутся.'), tr('Решите, кому открыть этот аккаунт: в нём бывает и не только работа.')] },
];

export function openBusiness(app: FastifyInstance): void {
  const { sql } = app;
  registerChannel({
    id: BUSINESS, name: mark('Телеграм, свой аккаунт'), icon: 'send', address: 'id', limits: { text: MAX_TEXT, files: 10, fileSize: MAX_OUT }, replyHours: HOURS, lateReply: mark('Напишите с телефона или дождитесь его сообщения'), voice: VOICE,
    // Бот правит и удаляет то, что отправил сам, пока чат живой: писали за сутки, а удалять можно двое суток.
    acts: { edit: 24 * 60, remove: 48 * 60, read: 0, typing: 0 }, act: (a) => change(sql, a), send: (m) => deliver(sql, m),
    async alive(db, accountId) {
      const [link] = await db<Link[]>`select * from telegram_business where account_id::text = ${accountId}`;
      if (!link) return tr('Аккаунт Телеграма ещё не подключён');
      const bot = await findBot(db, link.bot_id);
      if (!bot?.secret) return tr('Бота, который передавал сообщения, больше нет');
      return trouble(link) ?? (bot.status === 'error' ? tr('Бот {bot} не работает. {error}', { bot: at(bot.username), error: bot.error ?? '' }).trim() : true);
    },
    connect: {
      fields: [
        { id: 'bot', name: mark('Бот'), required: true, options: [], make: 'bot', pattern: '@?[A-Za-z][A-Za-z0-9_]{3,31}', wrong: mark('Нужно имя бота, например @shop_bot') },
        { id: 'user', name: mark('Ник аккаунта компании'), hint: mark('Например, @company. Ника нет: оставьте пустым и подтвердите аккаунт, когда он появится'), pattern: '@?[A-Za-z][A-Za-z0-9_]{3,31}', wrong: mark('Нужен ник, например @company') },
      ],
      guide, check, asks, accept, refuse, same, changed,
      // Отключить бота от аккаунта может только сам аккаунт. С этой минуты его сообщения не сохраняются.
      off: async (_sql, a) => void (await sql`update telegram_business set refused_at = now() where account_id = ${a.id}`),
      options: async (db) => ({ bot: (await db<{ name: string; username: string }[]>`select name, username from telegram_bots where archived_at is null and secret is not null and username <> '' order by created_at`).map((b) => ({ value: at(b.username), label: tr('{name} ({nick})', { name: b.name, nick: at(b.username) }) })) }),
      async facts(db, a) {
        const [l] = await db<Link[]>`select * from telegram_business where account_id = ${a.id}`;
        if (!l) return [{ name: tr('Бот'), text: a.data.bot ?? '' }, { name: tr('Аккаунт'), text: tr('Ждём, когда его подключат в Телеграме'), tone: 'warn' }];
        const lacks = [!l.rights.can_delete_sent_messages && !l.rights.can_delete_all_messages && tr('удалять отправленное'), !l.rights.can_read_messages && tr('отмечать прочитанным')].filter(Boolean).join(', ');
        return [{ name: tr('Аккаунт'), text: [l.name, at(l.username)].filter(Boolean).join(', ') }, { name: tr('Бот'), text: a.data.bot ?? '' }, ...(lacks ? [{ name: tr('Не разрешено боту'), text: lacks }] : [])];
      },
    },
  });
}
