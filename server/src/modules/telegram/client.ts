// Клиент в Телеграме: заявки по открытым формам и переписка через «Входящие».
// Ему видно только то, что видно по открытой ссылке на форму, и сообщения, которые написали ему сотрудники и процессы.
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { setTimeout as sleep } from 'node:timers/promises';
import { isCovered } from '@crm/shared/fields';
import { mark, tr } from '@crm/shared/i18n';
import type { FormField } from '@crm/shared/process';
import type { BotMenuItem } from '@crm/shared/telegram';
import { config } from '../../config.ts';
import { keepsNames } from '../../core/accounts.ts';
import { nthTime } from '../../core/bus.ts';
import { receiveAct, type Act } from '../../core/channel-acts.ts';
import { ChannelError, outOfTime, receive, registerChannel, timeFor, type Outgoing, type OutgoingFile, type Sent } from '../../core/channels.ts';
import { choiceOf } from '../../core/choices.ts';
import { AppError } from '../../core/errors.ts';
import { inLang } from '../../core/lang.ts';
import type { Sql } from '../../db.ts';
import type { Published } from '../engine/defs.ts';
import { linkTeam, openLink, outer } from '../engine/public.ts';
import { atomic } from '../engine/run.ts';
import { forClient } from '../engine/sight.ts';
import { startRequest } from '../engine/start.ts';
import { outerForm } from '../engine/tasks.ts';
import { botFailed, crmUrl, findBot, type Bot } from './bots.ts';
import { fileOf, keepFile } from './files.ts';
import { answerFile, answerText, pressForm, reopen, simpleForm, startForm, wantsFile, type FormState } from './form.ts';
import { chosen, rowsOf } from './menu.ts';
import { MAX_OUT, MAX_TEXT, pace, postParams, send, TelegramError, type TgMessage } from './net.ts';
import { nameOfUser, readState, takeState, wayOf, type Talk } from './talk.ts';

// ——— Как часто ———

const MINUTE = 60_000;
const PER_MINUTE = 30;
const PER_HOUR = 300;
/** За час четверть того, что можно за сутки, но не меньше пяти. */
const hourly = (day: number) => Math.min(day, Math.max(5, Math.ceil(day / 4)));

let era = 0;
/** Который это раз за отведённое время. Счёт общий: сообщения одного человека разбирают разные процессы. */
const count = (sql: Sql, key: string, ms: number): Promise<number> => nthTime(sql, `telegram${era || ''}:${key}`, ms / 1000);
/** Начать счёт заново. Нужно тестам. */
export const forgetClients = (): void => void era++;
/** true: слишком часто. Предупреждаем один раз, дальше молчим. */
async function tooOften(t: Talk): Promise<boolean> {
  const key = `${t.bot.id}:${t.from.id}`;
  const [minute, hour] = await Promise.all([count(t.sql, `m:${key}`, MINUTE), count(t.sql, `h:${key}`, 60 * MINUTE)]);
  if (minute <= PER_MINUTE && hour <= PER_HOUR) return false;
  if (minute === PER_MINUTE + 1 || hour === PER_HOUR + 1) await t.say(tr('Слишком много сообщений подряд. Последнее не дошло, повторите позже.'));
  return true;
}

// ——— Меню и формы ———

const menuOf = (bot: Bot): BotMenuItem[] => bot.menu.filter((x) => x.kind === 'start' || x.kind === 'text');
async function hello(t: Talk): Promise<void> {
  await t.say(t.bot.greeting.trim() || tr('Здравствуйте! Напишите, чем помочь.'), { keyboard: rowsOf(menuOf(t.bot)) });
}
/** Форма, как её видит человек со ссылкой. Личные поля помечены: в переписке их значения не повторяются. */
const formOf = (p: Published): FormField[] => {
  const personal = new Set(p.def.form.filter((f) => f.personal).map((f) => f.id));
  return outer(p.def.form).map((f) => (personal.has(f.id) ? { ...f, personal: true } : f));
};
async function openForm(t: Talk, x: BotMenuItem): Promise<void> {
  const [l] = await t.sql<{ token: string }[]>`select token from process_links where process_id = ${x.processId} and active`;
  // Процесс сняли с публикации или закрыли ему ссылку: внутренний процесс из этого бота не запустить никак.
  const p = l && (await openLink(t.sql, l.token, 'link').catch((e) => { if (e instanceof AppError) return null; throw e; }));
  if (!p) return void (await t.say(tr('Эта форма сейчас закрыта. Напишите нам сообщением.')));
  const form = formOf(p);
  // Закрытое от самого клиента переписка повторила бы ему в ответ, поэтому такая форма открывается только страницей.
  if (!simpleForm(form, true) || outerForm(p.def.form).some((f) => { const seen = forClient(f); return !seen || isCovered(seen); })) return void (await t.say(`${tr('Заполните форму «{name}» по ссылке:', { name: x.name })}\n${crmUrl(`/start/${l.token}`)}`));
  const base = Object.fromEntries(p.def.form.flatMap((f) => (f.default && 'value' in f.default && form.some((y) => y.id === f.id) ? [[f.id, f.default.value]] : [])));
  await startForm(t, { goal: { do: 'client', token: l.token }, title: x.name, form, base, shown: true });
}

async function submit(t: Talk, s: FormState): Promise<void> {
  if (s.goal.do !== 'client') return;
  const { token } = s.goal;
  const { sql } = t;
  const address = String(t.from.id);
  try {
    const [{ hour, day }] = await sql<{ hour: number; day: number }[]>`select count(*) filter (where m.at > now() - interval '1 hour') as hour, count(*) as day from contacts c join client_messages m on m.contact_id = c.id
      where c.channel = 'telegram' and c.account = ${t.bot.id} and c.address = ${address} and m.external_id like 'form-%' and m.at > now() - interval '1 day'`;
    const most = await choiceOf(sql, 'botForms');
    if (hour >= hourly(most) || day >= most || (await count(sql, `f:${t.bot.id}`, 60 * MINUTE)) > config.limits.botForms) throw new AppError(429, 'wait', 'Заявок слишком много. Попробуйте позже или напишите нам сообщением');
    const p = await openLink(sql, token, 'link');
    const files = s.form.filter((f) => f.type === 'file').flatMap((f) => (s.data[f.id] as string[] | undefined) ?? []);
    const said = await atomic(sql, async (tx) => {
      // Номер формы не даёт одной и той же заявке появиться дважды.
      const text = inLang(null, () => tr('Заявка из бота: «{name}»', { name: p.name }));
      const r = await receive(tx, { channel: 'telegram', account: t.bot.id, address, name: nameOfUser(t.from), externalId: `form-${s.id}`, text, auto: true });
      if (r.repeated) return null;
      for (const id of files) await tx`insert into link_files (file_id, token) values (${id}, ${token}) on conflict do nothing`;
      return (await startRequest(tx, p, { data: s.data, strict: true, doer: { link: token }, starterId: null, teamId: linkTeam(p), dialogId: r.dialogId, how: tr('Заявка создана через Телеграм-бота') })).said;
    });
    await t.settle(s.messageId);
    await t.say(said ?? tr('Заявка отправлена.'), { keyboard: rowsOf(menuOf(t.bot)) });
  } catch (e) {
    if (!(e instanceof AppError) || e.status >= 500) throw e;
    if ([403, 404, 409].includes(e.status)) {
      await t.settle(s.messageId);
      return void (await t.say(e.message));
    }
    await reopen(t, s, e.message, e.fields);
  }
}

// ——— Входящее ———

export async function clientMessage(t: Talk, m: TgMessage): Promise<void> {
  if (await tooOften(t)) return;
  const { sql, bot, from } = t;
  const text = (m.text ?? m.caption ?? '').trim();
  if (/^\/start(@\w+)?(\s|$)/.test(text)) return hello(t);
  const s = await readState<FormState>(sql, bot, from.id);
  if (/^\/cancel(@\w+)?$/.test(text)) {
    if (s && (await takeState(sql, bot, from.id))) await t.settle(s.messageId);
    return void (await t.say(s ? tr('Отменено. Ничего не отправлено.') : tr('Отменять нечего.')));
  }
  const item = chosen(menuOf(bot), text);
  if (item) return item.kind === 'text' ? void (await t.say(item.text || item.name)) : openForm(t, item);
  const has = fileOf(m);
  if (s?.kind === 'form') {
    if (!has) return answerText(t, s, m.contact?.phone_number ?? text);
    if (!wantsFile(s)) return answerText(t, s, text);
    const file = await keepFile(sql, bot, m, null);
    return 'problem' in file ? void (await t.say(file.problem)) : answerFile(t, s, file);
  }

  const file = has && (await keepFile(sql, bot, m, null));
  const problem = file && 'problem' in file ? file.problem : null;
  // Чужой контакт это не телефон того, кто пишет: по нему диалог к строке базы не привязываем.
  const phone = m.contact && m.contact.user_id === from.id ? m.contact.phone_number : undefined;
  const said = [text, m.contact ? inLang(null, () => tr('Телефон: {phone}', { phone: m.contact!.phone_number })) : ''].filter(Boolean).join('\n');
  if (problem) await t.say(problem);
  if (!said && !(file && 'id' in file)) return void (problem || (await t.say(tr('Такое сообщение бот передать не может. Напишите текстом или пришлите файл.'))));
  await atomic(sql, async (tx) => {
    const reply = m.reply_to_message && (await quoted(tx, bot.id, from.id, m.reply_to_message.message_id));
    await receive(tx, {
      channel: 'telegram', account: bot.id, address: String(from.id), name: nameOfUser(from), text: said, files: file && 'id' in file ? [file.id] : [], externalId: String(m.message_id), at: new Date(m.date * 1000),
      ...(reply ? { replyTo: [reply] } : {}), ...(phone ? { confirmed: { phone } } : {}), meta: from.username ? { nick: `@${from.username}` } : {},
    });
  });
}
/** Клиент исправил своё сообщение. Старое, которого в переписке нет, пропускаем. */
export async function clientEdited(sql: Sql, bot: Bot, m: TgMessage): Promise<void> {
  if (!m.from || m.from.is_bot) return;
  await atomic(sql, async (tx) => void (await receiveAct(tx, { channel: 'telegram', account: bot.id, address: String(m.from!.id), kind: 'edit', externalId: String(m.message_id), text: m.text ?? m.caption ?? '', ...(m.edit_date ? { at: new Date(m.edit_date * 1000) } : {}) })));
}
/** Наше сообщение могло уйти частями, а в переписке у него один номер. */
async function quoted(db: Sql | Parameters<typeof receive>[0], botId: string, tgId: number, messageId: number): Promise<string> {
  const [x] = await db<{ external_id: string | null }[]>`select m.external_id from telegram_parts p join client_messages m on m.id = p.message_id join contacts c on c.id = m.contact_id
    where p.external_id = ${String(messageId)} and c.channel = 'telegram' and c.account = ${botId} and c.address = ${String(tgId)} limit 1`;
  return x?.external_id ?? String(messageId);
}

export async function clientPress(t: Talk, data: string): Promise<void> {
  if (await tooOften(t)) return;
  if (data.startsWith('f:')) return pressForm(t, data, (s) => submit(t, s));
  await t.toast(tr('Эта кнопка больше не действует.'));
}

// ——— Канал ———


const PHOTO = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_PHOTO = 10 * 1024 * 1024;

async function explain(sql: Sql, bot: Bot, m: Outgoing, e: TelegramError): Promise<ChannelError> {
  if (e.retryAfter !== null) return new ChannelError(e.message, { retryAfter: e.retryAfter });
  if (e.badToken) {
    await botFailed(sql, bot, e.message);
    const [old] = await sql`select 1 from client_messages where id = ${m.id} and at < ${new Date(Date.now() - (await choiceOf(sql, 'holdHours')) * 3_600_000)}`;
    return new ChannelError(e.message, old ? { fatal: true } : { retryAfter: 600 });
  }
  if (e.unsure) return new ChannelError(tr('Связь прервалась во время отправки, и неизвестно, дошло ли сообщение. Проверьте и нажмите «Повторить»'), { fatal: true });
  return new ChannelError(e.code === 403 ? tr('Клиент остановил бота, и написать ему сюда нельзя') : e.message, { fatal: e.code === 400 || e.code === 403 });
}
async function fileForm(chat: number, key: 'photo' | 'voice' | 'document', f: OutgoingFile): Promise<FormData> {
  const form = new FormData();
  form.set('chat_id', String(chat));
  form.set(key, await new Response(Readable.toWeb(f.open()) as unknown as ReadableStream<Uint8Array> as never).blob().then((b) => new Blob([b], { type: f.mime })), f.name);
  return form;
}

/**
 * Правка: editMessageText, своё сообщение бот правит без срока. Удаление: deleteMessage, не позже 48 часов. Отклик: setMessageReaction, один на сообщение.
 * Откликов клиента боту не присылают: message_reaction приходит только администратору чата. https://core.telegram.org/bots/api#available-methods
 */
async function change(sql: Sql, a: Act): Promise<void> {
  const bot = await findBot(sql, /^[0-9a-f-]{36}$/.test(a.account) ? a.account : null);
  if (!bot?.secret) throw new ChannelError(tr('Бота, через которого шла переписка, больше нет'), { fatal: true });
  const chat = Number(a.address);
  const way = wayOf(bot, a.address);
  const call = async (method: string, params: Record<string, unknown>) => {
    if (a.kind !== 'typing') await sleep(pace(bot.id, chat));
    try {
      await send(sql, way, method, { chat_id: chat, ...params });
    } catch (e) {
      if (!(e instanceof TelegramError)) throw e;
      // Повтор того, что уже сделано: у клиента всё как надо.
      if (/message is not modified|message to delete not found/i.test(e.message)) return;
      throw new ChannelError(e.message, e.retryAfter !== null ? { retryAfter: e.retryAfter } : { fatal: e.code === 400 || e.code === 403 });
    }
  };
  if (a.kind === 'typing') return call('sendChatAction', { action: 'typing' });
  const id = Number(a.externalId);
  if (a.kind === 'edit') return call('editMessageText', { message_id: id, text: a.text, link_preview_options: { is_disabled: true } });
  if (a.kind === 'react') return call('setMessageReaction', { message_id: id, reaction: a.text ? [{ type: 'emoji', emoji: a.text }] : [] });
  // Текст и файлы уходили отдельными сообщениями: исчезнуть должны все.
  const parts = (await sql<{ external_id: string }[]>`select external_id from telegram_parts where message_id = ${a.messageId}`).map((x) => Number(x.external_id));
  for (const x of parts.length ? parts : [id]) await call('deleteMessage', { message_id: x });
}

const VOICE = ['audio/ogg', 'audio/mp4'];
keepsNames('telegram', 'telegram_bots');
export function openChannel(sql: Sql): void {
  registerChannel({
    id: 'telegram', name: mark('Телеграм'), icon: 'send', address: 'id', limits: { text: MAX_TEXT, files: 10, fileSize: MAX_OUT }, page: '/settings/telegram', voice: VOICE,
    acts: { edit: 0, remove: 48 * 60, react: 0, typing: 0 }, act: (a) => change(sql, a),
    async state(db) {
      const [x] = await db<{ n: number; bad: number; error: string | null }[]>`select count(*) as n, count(*) filter (where status = 'error') as bad, max(error) filter (where status = 'error') as error from telegram_bots where archived_at is null and kind = 'client'`;
      if (!x.n) return { tone: 'off', text: tr('Бота для клиентов ещё нет') };
      return x.bad ? { tone: 'bad', text: x.error ?? tr('Не работает⟨подключение⟩') } : { tone: 'ok', text: tr('Подключено: {n} {n|бот|бота|ботов}', { n: x.n }) };
    },
    async send(m): Promise<Sent> {
      const bot = await findBot(sql, /^[0-9a-f-]{36}$/.test(m.account) ? m.account : null);
      if (!bot?.secret) throw new ChannelError(tr('Бота, через которого шла переписка, больше нет'), { fatal: true });
      const chat = Number(m.address);
      const way = wayOf(bot, m.name || m.address, { requestId: m.requestId });
      const done = new Map((await sql<{ part: number; external_id: string }[]>`select part, external_id from telegram_parts where message_id = ${m.id}`).map((x) => [x.part, x.external_id]));
      const put = async (part: number, work: () => Promise<{ message_id: number }>) => {
        if (done.has(part)) return;
        await sleep(pace(bot.id, chat));
        // Начатое не обрываем: Телеграм мог уже принять его. А новую часть не начинаем, её отправит повтор.
        if (m.signal?.aborted) throw outOfTime();
        const id = String((await work()).message_id);
        // Коды входа и согласия идут мимо переписки: сообщения с таким id в ней нет, и досылать по частям нечего.
        await sql`insert into telegram_parts (message_id, part, external_id) select id, ${part}, ${id} from client_messages where id = ${m.id}`;
        done.set(part, id);
      };
      try {
        if (m.text) await put(0, () => send(sql, way, 'sendMessage', postParams(chat, { text: m.text, replyTo: Number(m.replyTo) || null })));
        for (const [i, f] of m.files.entries()) {
          const slow = { ...way, seconds: timeFor([f]) / 1000 };
          await put(i + 1, async () => {
            // Голосовое: https://core.telegram.org/bots/api#sendvoice, OGG с OPUS или M4A.
            const kind = PHOTO.includes(f.mime) && f.size <= MAX_PHOTO ? (['sendPhoto', 'photo'] as const) : VOICE.includes(f.mime) ? (['sendVoice', 'voice'] as const) : null;
            if (kind) {
              try {
                return await send(sql, slow, kind[0], await fileForm(chat, kind[1], f));
              } catch (e) {
                // Слишком вытянутую картинку или чужой вид звука Телеграм так не берёт, а файлом берёт.
                if (!(e instanceof TelegramError) || e.code !== 400) throw e;
              }
            }
            return send(sql, slow, 'sendDocument', await fileForm(chat, 'document', f));
          });
        }
      } catch (e) {
        if (e instanceof TelegramError) throw await explain(sql, bot, m, e);
        throw e;
      }
      return { externalId: done.get(0) ?? done.get(1) ?? null };
    },
  });
}
