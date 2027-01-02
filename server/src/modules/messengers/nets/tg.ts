// Телеграм с обычного аккаунта. Мост зовёт и наш аккаунт, и собеседника внутренним номером: телефон человек открывает не всем, а @имя есть не у всех.
// Слова и виды сообщений взяты из исходников моста v0.2612.0: pkg/connector/tomatrix.go, handletelegram.go, login.go. Вышла новая версия: сверить их заново.
import { createHash } from 'node:crypto';
import { dateText, mark, phrase, tr, type Phrase } from '@crm/shared/i18n';
import { formatInZone } from '@crm/shared/slots';
import { BRIDGE_NEVER, BRIDGES } from '@crm/shared/upgrade/bridges';
import { zoned } from '@crm/shared/zone';
import { companyToday, companyZone } from '../../../core/lang.ts';
import type { Db } from '../../../db.ts';
import { DOMAIN, MAX_FILE, minuteUp, tail, type Wire } from '../kit.ts';
import type { Moved, Net, Notice, Plain, Refused, Self } from './index.ts';

const IDS = 'com.beeper.bridge.identifiers';
const idOf = (chat: string): string => /^user:(\d{1,20})$/.exec(chat)?.[1] ?? '';
const digits = (x: unknown): string => String(x ?? '').replace(/\D/g, '');

// ——— Отказы отправки ———

/** Дольше этого за человека не ждём: говорим, до какого времени просили подождать. */
const SOON = 60;
const FROZEN = 'tg-frozen';
const COLD = (at: Date) => tr('Телеграм временно не даёт этому аккаунту писать незнакомым. Попробуйте после {time}. Тем, кто уже писал, отвечать можно', { time: clock(at) });
const NOT_ALL = () => tr('Этот человек принимает сообщения не от всех. Дождитесь, пока он напишет, или позвоните ему');
const BAD_FILE = () => tr('Телеграм не принял этот файл. Отправьте его в другом виде, например PDF или JPEG');
const GONE = () => tr('Этого сообщения в Телеграме уже нет');
const LONG = () => tr('Текст слишком длинный для Телеграма. Разделите его на два сообщения');
const AWAY = () => tr('Аккаунт в эту минуту был не на связи. Нажмите «Повторить»');
const MUTE = () => tr('Телеграм не ответил, и неизвестно, дошло ли сообщение. Нажмите «Повторить»: если оно дошло, второго у клиента не будет');
/** Мост передаёт отказ кодом самого Телеграма, словами его говорим мы. */
const REFUSALS: Record<string, () => string> = {
  USER_PRIVACY_RESTRICTED: NOT_ALL, PRIVACY_PREMIUM_REQUIRED: NOT_ALL, ALLOW_PAYMENT_REQUIRED: NOT_ALL,
  INPUT_USER_DEACTIVATED: () => tr('Клиент удалил свой аккаунт в Телеграме'),
  USER_IS_BLOCKED: () => tr('Клиент заблокировал ваш аккаунт: отсюда ему не написать'),
  YOU_BLOCKED_USER: () => tr('Этот человек заблокирован в вашем Телеграме. Разблокируйте его на телефоне и нажмите «Повторить»'),
  VOICE_MESSAGES_FORBIDDEN: () => tr('Клиент не принимает голосовые. Напишите ему текстом'),
  MESSAGE_EDIT_TIME_EXPIRED: () => tr('Прошло больше двух суток: Телеграм уже не даёт исправить это сообщение'),
  MESSAGE_ID_INVALID: GONE, MESSAGE_DELETE_FORBIDDEN: GONE, MSG_ID_INVALID: GONE,
  REACTION_INVALID: () => tr('Телеграм не принимает такой отклик. Выберите другой'),
  MESSAGE_TOO_LONG: LONG, MEDIA_CAPTION_TOO_LONG: LONG,
  PHOTO_INVALID_DIMENSIONS: BAD_FILE, PHOTO_EXT_INVALID: BAD_FILE, PHOTO_SAVE_FILE_INVALID: BAD_FILE, IMAGE_PROCESS_FAILED: BAD_FILE, MEDIA_INVALID: BAD_FILE, MEDIA_EMPTY: BAD_FILE, FILE_PARTS_INVALID: BAD_FILE,
  AUTH_KEY_UNREGISTERED: AWAY, AUTH_KEY_INVALID: AWAY, SESSION_REVOKED: AWAY, SESSION_EXPIRED: AWAY,
};
/** Прошлая попытка дошла, или правка ничего не меняет: делать больше нечего. */
const DONE = ['RANDOM_ID_DUPLICATE', 'MESSAGE_NOT_MODIFIED'];
/** До какого времени просили подождать: часы компании, а если это уже не сегодня, то и день. */
function clock(until: Date): string {
  const at = minuteUp(until);
  return zoned(at, companyZone()).date === companyToday() ? formatInZone(at.toISOString(), companyZone()) : dateText(at, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: companyZone() });
}
function fail(info: string): Refused {
  const [, code = '', n = ''] = /rpc error code \d+: ([A-Z][A-Z0-9_]+)(?: \((\d+)\))?/.exec(info) ?? [];
  if (!code) {
    const why = /connect|engine|not logged in/i.test(info) ? AWAY() : /time.?out|deadline/i.test(info) ? MUTE() : /too large/i.test(info) ? tr('Файл слишком большой для Телеграма') : /convert|unsupported|media|image/i.test(info) ? BAD_FILE() : tr('Телеграм не принял сообщение. Подождите минуту и нажмите «Повторить»');
    // Это мост сказал ещё до отправки: вход пропал, или файл не скачался, не подошёл, не загрузился. Остальное значит, что ответа Телеграма он не дождался.
    return { why, ...(/not logged in|too large|convert|unsupported|failed to (download|upload)/i.test(info) ? {} : { unsure: true }) };
  }
  if (DONE.includes(code)) return { why: '', done: true };
  if (/^(FLOOD(_PREMIUM)?|SLOWMODE)_WAIT$/.test(code)) {
    const seconds = Number(n) || 1;
    // Медленный режим бывает у одного чата, остальное Телеграм просит у всего аккаунта.
    const whole = code === 'SLOWMODE_WAIT' ? {} : { quiet: seconds };
    return seconds <= SOON ? { why: tr('Телеграм просит писать реже. Подождите минуту и нажмите «Повторить»'), again: seconds, ...whole } : { why: tr('Телеграм просит подождать до {time}. Потом нажмите «Повторить»', { time: clock(new Date(Date.now() + seconds * 1000)) }), ...whole };
  }
  if (code === 'PEER_FLOOD') return { why: COLD(new Date(Date.now() + 86_400_000)), cold: true };
  if (code.startsWith('FROZEN_')) return { why: tr('Телеграм заморозил этот аккаунт: писать с него сейчас нельзя'), code: FROZEN };
  return { why: REFUSALS[code]?.() ?? tr('Телеграм отказал. Код: {code}', { code }) };
}

// ——— Слова моста в сообщениях ———

const ONLY = phrase('Сообщение, которое видно только в Телеграме на телефоне');
/** Это Телеграм сказал о самом чате, а не человек: диалог от такого не заводится и не поднимается. */
const ABOUT_CHAT = /^(Joined Telegram|Took a screenshot|Pinned a message|Changed the chat theme|Disabled the chat theme|Set a new wallpaper|Sent a gift|Sent a unique|Unique collectible|Turned the gift|Transferred a gift|Boosted the group|Created the group|Created topic|Upgraded this group|Started a video chat|Ended the video chat|Invited |Video chat scheduled)/;
const LOST = phrase('Файл, который остался только в телефоне: в CRM он не загрузился');
/** Английских слов моста человек не видит: вместо них то, что из них следует. */
function notice(_type: string, c: Wire): Notice | null | undefined {
  const body = String(c.body ?? '');
  // Движущийся стикер CRM показать не умеет, а эмодзи, к которому он привязан, понятен и так.
  if (c.info?.mimetype === 'video/lottie+json') return { words: phrase('Анимированный стикер {emoji}', { emoji: String(c.filename ?? body).slice(0, 20) }) };
  const card = c['fi.mau.telegram.contact'] as Wire | undefined;
  if (card) {
    const phone = digits(card.phone_number);
    return { words: phrase('Контакт: {name}', { name: [card.first_name, card.last_name].filter(Boolean).join(' ').slice(0, 200) || '-' }), ...(phone ? { more: `+${phone}` } : {}) };
  }
  const dice = c['fi.mau.telegram.dice'] as Wire | undefined;
  if (dice) return { words: phrase('{emoji} Выпало: {n}', { emoji: String(dice.emoticon ?? '').slice(0, 20), n: Number(dice.value) || 0 }) };
  if (c.msgtype === 'm.text') {
    const game = /^Game: (.+)\. Open the Telegram app to play\.$/s.exec(body)?.[1];
    return game ? { words: phrase('Игра: {name}', { name: game.slice(0, 200) }) } : undefined;
  }
  if (c.msgtype !== 'm.notice') return undefined;
  const [first, ...rest] = body.split('\n\n');
  const caption = rest.join('\n\n').trim();
  if (/^You received a view once /.test(first)) return { hidden: phrase('Одноразовое вложение: открыть его можно только в телефоне'), caption };
  if (/^Failed to transfer /.test(first)) return { hidden: LOST, caption };
  if (/^Too large file /.test(first)) return { hidden: phrase('Файл слишком большой для CRM. Откройте его в телефоне'), caption };
  return ABOUT_CHAT.test(first) ? null : { hidden: ONLY };
}

/** Своё имя и имя без имени: на их месте мост пишет служебный адрес или английскую заглушку. */
const nobody = (name: string): boolean => !name || /^@n[0-9a-f]{32}:|^unknown (user|chat|channel|source)$/.test(name);
const quote = (words: string, bare: string, name: string): Phrase => (nobody(name) ? phrase(bare) : phrase(words, { name: name.slice(0, 200) }));
/**
 * «Переслано» и «в ответ на» мост вписывает в само сообщение, английскими словами. Написать то же самое может и человек, поэтому верим только разметке: её ставит мост.
 * Ответ на сообщение из этого же чата приходит обычной цитатой и сюда не попадает.
 */
function plain(type: string, given: Wire): Plain {
  const c: Wire = { ...given };
  const html = String(c.formatted_body ?? '');
  // У документа со своим именем есть только оно, без поля filename.
  if (c.url !== undefined && type !== 'm.sticker' && c.filename === undefined) c.filename = String(c.body ?? '');
  let body = String(c.body ?? '');
  let tag: Phrase | undefined;
  const reply = /^<blockquote(?: data-telegram-partial-reply)?>In reply to /.test(html) ? /^In reply to (a story by )?([^\n]*)(?:\n\n|$)/.exec(body) : null;
  if (reply) {
    tag = reply[1] ? quote(mark('Ответ на историю: {name}'), mark('Ответ на историю'), reply[2]) : quote(mark('Ответ на сообщение из другого чата: {name}'), mark('Ответ на сообщение из другого чата'), reply[2]);
    body = body.slice(reply[0].length);
  }
  const from = /(^|<\/blockquote>)Forwarded message from /.test(html) ? /^Forwarded message from ([^\n]*)(?:\n\n|$)/.exec(body) : null;
  const lines = from ? body.slice(from[0].length).split('\n') : [];
  if (from && lines.every((x) => !x || x.startsWith('>'))) {
    const sent = quote(mark('Переслано: {name}'), mark('Переслано'), from[1]);
    tag = tag ? phrase('{a}. {b}', { a: tag, b: sent }) : sent;
    body = lines.map((x) => x.replace(/^> ?/, '')).join('\n');
  }
  if (tag) {
    c.body = body;
    delete c.formatted_body;
  }
  if (c.msgtype === 'm.location') {
    const note = String((c['org.matrix.msc3488.location'] as Wire | undefined)?.description ?? '');
    c.body = /^(Location$|Live Location)/.test(note) ? '' : [note, c['fi.mau.telegram.venue_id'] !== undefined && body.slice(note.length + 2).split('\n')[0].replace(/ \(-?[\d.]+° [NS], -?[\d.]+° [EW]\)$/, '')].filter(Boolean).join(', ');
  }
  // Разметка опроса у моста своя, а показываем его так же, как у остальных сетей.
  const poll = /<strong>Poll<\/strong>: /.test(html) ? /^Poll: ([\s\S]*?)\n((?:\d+\. [\s\S]*)?)\nOpen the Telegram app to vote\.$/.exec(body) : null;
  if (poll) c['org.matrix.msc3381.poll.start'] = { question: { 'org.matrix.msc1767.text': poll[1] }, answers: poll[2].split(/\n(?=\d+\. )/).map((x) => x.replace(/^\d+\. /, '')).filter(Boolean) };
  const round = c.info?.['fi.mau.telegram.round_message'] === true;
  // Пересланный стикер приходит снимком, и вместо имени у него одно эмодзи.
  const sticker = c.info?.['fi.mau.telegram.animated_sticker'] === true || (c.msgtype === 'm.image' && /^[^\p{L}\p{N}.]+$/u.test(String(c.filename ?? '')));
  return { c, ...(tag ? { tag } : {}), ...(round ? { file: tr('Видеосообщение') } : sticker ? { file: tr('Стикер') } : {}) };
}
const PARTS: Record<string, number> = { day: 86_400, hour: 3600, minute: 60, second: 1 };
/** О принятом и непринятом звонке говорит обычная строка: «Call ended (1 minute and 5 seconds)». Длины нет: не ответили. */
function hangup(c: Wire): { seconds: number } | null {
  const m = c.msgtype === 'm.notice' && !c['com.beeper.action_message'] ? /^(?:Video call|Call)(?: (?:missed|disconnected|ended|rejected))?\s*(?:\(([^)]*)\))?$/.exec(String(c.body ?? '').trim()) : null;
  return m && { seconds: [...(m[1] ?? '').matchAll(/(\d+) (day|hour|minute|second)/g)].reduce((n, x) => n + Number(x[1]) * PARTS[x[2]], 0) };
}

// ——— Слова ———

/** Кому теперь открыта переписка, говорим прямо: прежние права сильнее тех, что выбрали в мастере. */
const WHO: Record<Moved, string> = {
  same: mark('Открыта она тем же, кому и раньше'),
  kept: mark('Открыта она по-прежнему тем, кому была открыта раньше, а не тем, кого вы выбрали сейчас. Поменять это можно кнопкой «Изменить» на карточке аккаунта'),
  less: mark('Раньше её видели все, у кого есть «Входящие», а теперь только те, кого вы выбрали'),
  all: mark('Открыта она, как и раньше, всем, у кого есть «Входящие»'),
};
/** Как человек узнаёт свой аккаунт: @имя видно в самом Телеграме, внутренний номер не видно нигде. */
const shown = (x: Self): string => (x.nick ? `@${x.nick}` : x.phone ? `+${x.phone}` : x.name || `…${tail(x.own)}`);
const KEYS = phrase('Телеграм не прислал код. Чаще всего дело в ключах: сверьте api_id и api_hash. Если они верны, значит, с этого сервера Телеграм недоступен');
const TOO_OFTEN = phrase('Слишком много попыток. Подождите и начните с кода');
const BLOCKED = phrase('Телеграм заблокировал этот аккаунт. Откройте Телеграм на телефоне: там написано, что делать');
function refused(said: string): { why: Phrase; fix?: 'keys' } {
  const code = said.replace(/^FI\.MAU\.(TELEGRAM|BRIDGE)\./, '');
  if (code === 'M_LIMIT_EXCEEDED' || /FLOOD_WAIT/.test(code)) return { why: TOO_OFTEN };
  if (/^API_ID_|^API_HASH_/.test(code)) return { why: phrase('Телеграм не принял ключи приложения. Сверьте api_id и api_hash'), fix: 'keys' };
  if (/^(PHONE_NUMBER_BANNED|USER_DEACTIVATED)/.test(code)) return { why: BLOCKED };
  return { why: phrase('Телеграм отказал. Код: {code}', { code: code || '-' }) };
}
function why(state: string, code: string | null): string | null {
  switch (state) {
    case 'wait': return tr('Связь с Телеграмом пропала и восстанавливается сама. Сообщения ждут и не потеряются');
    case 'out': return tr('Сеанс CRM завершён в «Устройствах» на телефоне, или Телеграм закрыл доступ. Войдите заново');
    case 'limited': return code === FROZEN ? tr('Телеграм заморозил этот аккаунт: читать можно, писать нельзя. Откройте Телеграм на телефоне, там написано, на какой срок и как это оспорить') : tr('Аккаунт удалён или заблокирован. Откройте Телеграм на телефоне: там написано, что делать');
    case 'failed': return tr('Мост не может соединиться с Телеграмом. Перезапустите его программу на странице «Каналы», а если не поможет, войдите заново. Код: {code}', { code: code ?? '-' });
    default: return null;
  }
}
/** Тот же аккаунт уже передаёт сюда переписку через бота: каждое сообщение пришло бы дважды. Обратный случай закрывает telegram/business.ts. */
async function taken(tx: Db, own: string): Promise<Phrase | null> {
  const [a] = await tx<{ name: string }[]>`select a.name from telegram_business l join channel_accounts a on a.id = l.account_id where l.tg_id::text = ${own} and l.enabled and a.archived_at is null limit 1`;
  return a ? phrase('Этот аккаунт уже подключён официально, здесь он называется «{name}». Каждое сообщение пришло бы дважды. Отключите то подключение: на его карточке кнопка «Изменить», внизу окна «Отключить». Потом войдите снова', { name: a.name }) : null;
}

export const tg: Net = {
  // В выражении для имён нет \d: его же понимает и база.
  id: 'tg', channel: BRIDGES.tg.channel, bot: `@telegrambot:${DOMAIN}`, ghost: /^@telegram_[0-9]+:crm\.local$/, crowd: /^@telegram_channel-[0-9]+:crm\.local$/,
  // Первым @имя: поиск по телефону люди часто закрывают.
  face: { name: BRIDGES.tg.name, icon: 'send', first: true, firstBy: ['nick', 'phone'], limits: { text: 4096, files: 10, fileSize: MAX_FILE }, voice: ['audio/ogg'], atOnce: 4, acts: { edit: 48 * 60, remove: 0, react: 0, read: 0, typing: 0 } },

  peerOf: (chat) => `@telegram_${idOf(chat) || chat.replace(/[^a-z0-9]/gi, '-')}:${DOMAIN}`,
  chatOf: (peer) => { const m = /^@telegram_(\d+):/.exec(peer); return m ? `user:${m[1]}` : ''; },
  chatOfPhone: () => '',
  phoneOf: () => '',
  whom: (address) => { const [, by, who = ''] = /^(phone|nick):(.+)$/.exec(address) ?? []; return by === 'phone' ? `+${who}` : by === 'nick' ? `@${who}` : idOf(address); },
  also: (who) => [who.nick && `@${who.nick}`, who.phone && `+${who.phone}`].filter(Boolean),
  unwanted: (x) => {
    const id = idOf(x.chat);
    if (!id || !x.direct) return 'group';
    if (id === x.own) return 'self';
    // Круглые номера меньше миллиона Телеграм держит за своими службами: новая может появиться раньше, чем её впишут в перечень.
    return BRIDGE_NEVER.tg!.includes(x.chat) || (Number(id) < 1_000_000 && Number(id) % 1000 === 0) || x.bot ? 'service' : null;
  },
  nicks: true,
  botNick: /bot$/i,
  person: (p) => {
    const ids = (Array.isArray(p?.[IDS]) ? (p[IDS] as unknown[]) : []).filter((x): x is string => typeof x === 'string');
    // Мост пишет «-», когда имени нет или аккаунт удалён: прежнее имя клиента остаётся.
    const name = String(p?.displayname ?? '').trim();
    const nick = ids.find((x) => /^telegram:[a-z][a-z0-9_]{2,31}$/i.test(x));
    return { name: name === '-' ? '' : name, phone: digits(ids.find((x) => /^tel:\+?\d{5,20}$/.test(x))), nick: nick?.slice(9) ?? '', bot: p?.['com.beeper.bridge.is_network_bot'] === true };
  },
  contacts: 'bridge',

  never: {
    chats: BRIDGE_NEVER.tg!,
    open: phrase('Настройка моста неполная: чаты, куда приходят коды входа, в ней не закрыты. Перезапустите программу на странице «Каналы» и войдите снова. Не помогло: уберите её и поставьте заново'),
    silent: phrase('Мост не подтвердил, что чаты с кодами входа закрыты, и вход не начался. Подождите минуту и покажите код ещё раз'),
  },
  flow: 'qr',
  lives: [],
  // В десять минут мост бросает вход сам и на поздний пароль отвечает безымянной ошибкой.
  loginLife: 9.5 * 60_000,
  strange: 'unsupported',
  form: (x, base) => {
    const id = String(x.step_id ?? '');
    if (!id.startsWith('fi.mau.telegram.login.password')) return base;
    return {
      ...base, title: phrase('Введите облачный пароль'), text: phrase('В этом аккаунте включена двухэтапная проверка. Нужен пароль из настроек Телеграма, а не код из сообщения. CRM его не хранит'),
      fields: base.fields.map((f) => ({ ...f, name: phrase('Облачный пароль') })),
      ...(id.endsWith('.incorrect') ? { wrong: phrase('Пароль не подошёл. Это облачный пароль из настроек Телеграма, не код из сообщения. Забыли: сбросьте его в телефоне') } : {}),
    };
  },
  self: (l) => ({ phone: digits(l.profile?.phone), name: String(l.profile?.name ?? '').slice(0, 200), nick: String(l.profile?.username ?? '').replace(/^@/, '').slice(0, 64) }),
  taken,
  codes: {
    'tg-client-dead': { state: 'wait' }, 'tg-connectivity-error': { state: 'wait' },
    'tg-logged-out': { state: 'out' }, 'tg-not-logged-in': { state: 'out' },
    'tg-user-deactivated': { state: 'limited' }, [FROZEN]: { state: 'limited', holds: true },
    'tg-unknown-error': { state: 'failed' }, 'tg-update-handler-stuck': { state: 'failed' }, 'tg-get-difference-stuck': { state: 'failed' },
  },

  // Мост ждёт здесь положительное число в 63 бита: с ним сам Телеграм узнаёт повтор.
  txn: (outId, part) => String(createHash('sha256').update(`${outId}:${part}`).digest().readBigUInt64BE() >> 1n || 1n),
  blind: true, timed: true, whole: true,
  fail, plain, hangup, notice,
  choices: (c) => ((c['org.matrix.msc3381.poll.start']?.answers ?? []) as unknown[]).filter((x) => typeof x === 'string'),
  given: /^(disappearing_)?(image|live_photo|video|audio|file|gif|sticker|voice message)(_document)?(\.[a-z0-9]{1,5})?$/i,

  words: {
    empty: () => tr('Аккаунт ещё не подключён'),
    enterFirst: () => tr('Аккаунт ещё не подключён. Войдите в него на странице «Каналы»'),
    neverIn: () => tr('В этот аккаунт ещё не входили'),
    own: () => tr('Аккаунт'),
    away: () => tr('Этот аккаунт здесь не работает. Напишите с телефона или спросите администратора'),
    waits: () => tr('Связь с аккаунтом восстанавливается'),
    slow: () => tr('Связь с Телеграмом не возвращается уже больше 15 минут. Проверьте, что сервер в сети'),
    absent: () => tr('Программа моста на этом сервере не стоит. Поставьте её ниже и войдите в аккаунт заново. Сообщения, которые пришли раньше, смотрите в телефоне'),
    why,
    busy: (name) => tr('Этот аккаунт уже подключает {name}', { name }),
    already: () => tr('Аккаунт уже подключён'),
    noBridge: () => tr('Программа моста не отвечает. Запустите её на этой странице и покажите код ещё раз'),
    silent: (code, begun) => (begun ? { why: phrase('Телеграм не ответил вовремя. Подождите минуту и начните с кода') } : code === 'TIMEOUT' ? { why: KEYS, fix: 'keys' } : { why: phrase('Программа моста не ответила. Подождите минуту и покажите код ещё раз') }),
    refused,
    other: (old, now) => phrase('В этом подключении раньше был другой аккаунт: {old}, а вошли в {now}. Войдите в прежний, а этот подключите отдельно', { old: shown(old), now: shown(now) }),
    gap: (from, to) => phrase('Связи не было с {from} до {to}. Сообщения за это время Телеграм сюда не отдаст: посмотрите их в телефоне', { from, to }),
    moved: (name, how) => phrase('Этот аккаунт уже был здесь под названием «{name}». Его переписка теперь в этом подключении. {who}', { name, who: phrase(WHO[how]) }),
    left: () => tr('Аккаунт отключён от CRM'),
    unsure: () => tr('CRM не смогла убедиться, что вышла из аккаунта. Завершите её сеанс сами: в Телеграме на телефоне, «Настройки», «Устройства»'),
    noChat: () => tr('Этого чата у аккаунта больше нет'),
    noPerson: (by) => (by === 'nick' ? tr('Не нашли: такого @имени в Телеграме нет. Проверьте, как оно написано: человек мог его сменить') : tr('Не нашли: такого человека в Телеграме нет, или его поиск по телефону закрыт')),
    notOpened: () => tr('Телеграм не открыл новый чат. Напишите этому человеку с телефона'),
    closed: () => tr('Программу моста поставили заново, и этот чат она ещё не знает. Напишите с телефона: чат откроется и здесь'),
    mute: () => tr('Телеграм не ответил. CRM попробует ещё раз'),
    cold: { tell: (name) => phrase('«{name}»: Телеграм временно не даёт писать незнакомым. Ответы идут, а новых чатов CRM сутки не открывает. Срок показывает @SpamBot в телефоне', { name }), why: COLD, card: (at) => tr('Новые чаты приостановлены до {time}: Телеграм не даёт писать незнакомым. Тем, кто уже писал, отвечать можно', { time: clock(at) }) },
    quiet: { why: (at) => tr('Телеграм просит подождать до {time}', { time: clock(at) }), card: (at) => tr('Телеграм просит подождать до {time}: обращений было слишком много. До этого времени отсюда ничего не уходит, а сообщения ждут и уйдут сами', { time: clock(at) }) },
    only: ONLY,
    behind: phrase('Этот человек написал, пока CRM была не на связи. Само сообщение посмотрите в телефоне'),
    lost: LOST,
  },
};
