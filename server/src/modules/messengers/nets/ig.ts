// Instagram с обычного аккаунта. Мост входит именем и паролем, как приложение на телефоне, и зовёт и наш аккаунт, и собеседника внутренним номером. Телефонов здесь нет, людей знают по @имени.
// Слова и виды сообщений взяты из исходников mautrix-instagram v0.2612.0: pkg/messagix/bloks (вход), pkg/msgconv/igconv (сообщения), pkg/igconnector/errors.go и handlemeta.go (отказы и связь). Вышла новая версия: сверить их заново.
// Вживую проверены вход без дополнительных шагов, текст, файлы, звонок и ответ на историю. Остальное отсюда проверено только поддельным мостом: server/test/messengers-ig-kit.ts.
import { createHash } from 'node:crypto';
import { mark, phrase, tr, type Phrase } from '@crm/shared/i18n';
import { BRIDGES } from '@crm/shared/upgrade/bridges';
import type { Db } from '../../../db.ts';
import { clock, DOMAIN, tail, type Wire } from '../kit.ts';
import type { Asked, Between, Code, Link, Moved, Net, Notice, Plain, Refused, Ring, Self } from './index.ts';

const IDS = 'com.beeper.bridge.identifiers';
const idOf = (chat: string): string => /^\d{1,20}$/.exec(chat)?.[0] ?? '';

// ——— Вход ———

const WEB = phrase('Instagram просит проверку, которую из CRM не пройти. Войдите в приложение на телефоне, выполните, что оно попросит, и попробуйте через сутки');
const PROVE = phrase('Instagram просит подтвердить, что это вы. Откройте приложение на телефоне, выполните, что оно попросит, и войдите снова');
const TOO_OFTEN = phrase('Слишком много попыток. Instagram просит подождать, обычно это несколько часов');
const NEW_PASSWORD = phrase('Instagram требует сменить пароль. Сделайте это в приложении на телефоне и войдите снова');
/** Вписали название магазина, телефон или ссылку. */
const NOT_NAME = phrase('Это не похоже ни на @имя, ни на почту. Впишите имя, как в адресе вашей страницы, латинскими буквами');
const BLOCKED = phrase('Instagram заблокировал этот аккаунт, или его удаляют. Откройте приложение на телефоне: там написано, что делать');
const NO_INBOX = phrase('Instagram впустил, но переписку не открыл. Проверьте на телефоне «Где вы вошли» и попробуйте через час');
/** Код отказа после FI.MAU. → что это значит для человека. Слов моста здесь нет: они английские, и в них бывает личное. */
const DENIED: Record<string, Phrase> = {
  META_RATE_LIMITED: TOO_OFTEN, M_LIMIT_EXCEEDED: TOO_OFTEN,
  META_CHALLENGE_ERROR: PROVE, META_CHECKPOINT_ERROR: PROVE, META_CONSENT_ERROR: PROVE, META_NO_CHALLENGE: PROVE, META_AFAD_STOPPED: PROVE, META_UNSUPPORTED_WEB_CHECKPOINT: PROVE, META_WEB_CHECKPOINT_CAPTCHA: PROVE, META_WEB_CHECKPOINT_FAILED: PROVE,
  META_GOOGLE_RECAPTCHA: WEB, META_UNSUPPORTED_CAA_STEP: WEB, META_UNSUPPORTED_LOGIN_STEP: WEB, META_RISKY_CONTACT_POINT: WEB, META_PASSKEY_MANDATORY: WEB, META_OAUTH_MANDATORY: WEB, META_NO_SUPPORTED_MFA: WEB,
  META_PASSWORD_RESET_REQUIRED: NEW_PASSWORD, META_ACCOUNT_RECOVERY_REQUIRED: NEW_PASSWORD,
  META_ACCOUNT_SUSPENDED: BLOCKED, META_ACCOUNT_PENDING_DELETION: BLOCKED,
  META_NO_SMS_AVAILABLE: phrase('Instagram сейчас не может прислать SMS. Войдите снова и выберите другой способ'),
  META_PHONE_NUMBER: NOT_NAME, META_MATRIX_ID: NOT_NAME,
  META_INBOX_LOAD_FAILED: NO_INBOX,
  META_CAA_REQUEST_FAILED: phrase('До Instagram не достучались. Проверьте, что с сервера открыт интернет, и попробуйте ещё раз'),
};
/** Сразу после этих слов пробовать незачем: сначала нужно подождать или сделать что-то в телефоне. */
const LATER = [WEB, PROVE, TOO_OFTEN, NEW_PASSWORD, BLOCKED, NO_INBOX];
function refused(said: string): { why: Phrase; retry?: 'later' } {
  const code = said.replace(/^FI\.MAU\.(BRIDGE\.)?/, '');
  const why = Object.hasOwn(DENIED, code) ? DENIED[code] : phrase('Instagram отказал. Код: {code}', { code: code || '-' });
  return { why, ...(LATER.includes(why) ? { retry: 'later' } : {}) };
}

const PASSWORD = phrase('Пароль');
/** @имя или почта. Одни цифры, кириллицу и пробелы мост принимает за телефон и до Instagram не доносит (messagix/bloks/selenium.go): в имени должна быть хоть одна латинская буква. */
const NAME = String.raw`\s*(@?(?=[0-9._]*[A-Za-z])[A-Za-z0-9._]{1,30}|[^\s@]+@[^\s@]+\.[^\s@]+)\s*`;
const WRONG_PASSWORD = phrase('Instagram не принял имя или пароль. Забыли пароль: сбросьте его в приложении на телефоне. Частые попытки Instagram считает взломом');
const WRONG_CODE = phrase('Код не подошёл, или его срок вышел. Впишите новый или выберите другой способ');
const SIX = phrase('Шесть цифр');
interface Step {
  title: Phrase;
  text?: Phrase;
  /** id поля → как его назвать. */
  fields: Record<string, { name: Phrase; hint?: Phrase; fits?: string; odd?: Phrase }>;
  wrong?: Phrase;
}
const ENTRY: Step = {
  title: phrase('Войдите в Instagram'), text: phrase('Пароль уходит в Instagram и нигде не сохраняется. Ошиблись: не пробуйте много раз подряд, Instagram примет это за взлом'),
  fields: { username: { name: phrase('@имя или почта'), hint: phrase('@имя как в адресе вашей страницы, например romashka_shop. Название и телефон не подойдут'), fits: NAME, odd: NOT_NAME }, password: { name: PASSWORD } }, wrong: WRONG_PASSWORD,
};
const code = (title: string, id: string, name = mark('Код'), hint?: Phrase): Step => ({ title: phrase(title), fields: { [id]: { name: phrase(name), ...(hint ? { hint } : {}) } }, wrong: WRONG_CODE });
const choice = (title: string, id: string, name: string, text?: Phrase): Step => ({ title: phrase(title), ...(text ? { text } : {}), fields: { [id]: { name: phrase(name) } } });
/** Шаг моста без «fi.mau.meta.instagram.» → что спросить. Какой шаг придёт, решает Instagram. */
const STEPS: Record<string, Step> = {
  credentials: ENTRY, 'caa.email_password': ENTRY,
  'caa.password': { title: phrase('Введите пароль ещё раз'), text: phrase('Это пароль от Instagram. CRM его не сохраняет'), fields: { password: { name: PASSWORD } }, wrong: WRONG_PASSWORD },
  'caa.otp_code': code(mark('Введите код, который прислал Instagram'), 'otp_code', mark('Код из письма или SMS')),
  'caa.sms': code(mark('Введите код из SMS'), 'sms_code', mark('Код из SMS'), SIX),
  'caa.whatsapp': code(mark('Введите код из WhatsApp'), 'whatsapp_code', mark('Код из WhatsApp'), SIX),
  'caa.totp': code(mark('Введите код из приложения для кодов'), 'totp_code', mark('Код из приложения'), SIX),
  'caa.backup_code': code(mark('Введите резервный код'), 'backup_code', mark('Резервный код'), phrase('Один из тех, что Instagram выдал, когда включали двухфакторную защиту')),
  'caa.code_action': choice(mark('Instagram прислал код'), 'code_action', mark('Что сделать')),
  'caa.mfa_type': choice(mark('Как подтвердить, что это вы'), 'mfatype', mark('Способ')),
  'caa.choose_contact_point': choice(mark('Куда прислать код'), 'contact_point', mark('Телефон или почта')),
  'caa.account_selection': choice(mark('Какой аккаунт подключить'), 'account', mark('Аккаунт Instagram')),
  'caa.confirmation_action': choice(mark('Instagram прислал в SMS ссылку для входа'), 'confirmation_action', mark('Что сделать'), phrase('Открыть такую ссылку из CRM нельзя. Выберите другой способ')),
  'caa.dialog': choice(mark('Instagram просит подтверждения'), 'dialog_action', mark('Что ответить')),
  'caa.captcha': { title: phrase('Введите знаки с картинки'), fields: { captcha_code: { name: phrase('Знаки с картинки') } }, wrong: phrase('Знаки не подошли. Вот новая картинка') },
};
const FORGOT = 'Forgot password?';
/** Слова Instagram на кнопках. Обратно уходит то же значение, что прислал мост. */
const CHOICES: Record<string, Phrase> = {
  'Enter code': phrase('Ввести код'), 'Get a new code': phrase('Прислать новый код'), 'Try another way': phrase('Другой способ'),
  'Notification on another device': phrase('Подтвердить на другом устройстве'), 'Authentication app': phrase('Код из приложения для кодов'), Email: phrase('Код на почту'), 'Text message': phrase('Код в SMS'), 'Backup code': phrase('Резервный код'), WhatsApp: phrase('Код в WhatsApp'),
  'Verify with Google': phrase('Подтвердить через Google'), 'Re-enter password': phrase('Ввести пароль ещё раз'), OK: phrase('Хорошо⟨согласие⟩'), Continue: phrase('Продолжить'), Cancel: phrase('Отмена'), [FORGOT]: phrase('Пароль забыт'),
};
/** Имена аккаунтов, почту и телефоны под звёздочками показываем как есть: это не слова Instagram. */
const OWN_NAMES = ['account', 'contact_point'];
/** Мост вписывает прошлую ошибку в пояснение к шагу. Самих слов не показываем: бывают и от Instagram. */
const WRONG = /incorrect|invalid|rejected|not connected to|was not sent|did(n't| not) (confirm|offer|advance)/i;
function form(x: Wire, base: Asked): Asked {
  const id = String(x.step_id ?? '').replace(/^fi\.mau\.meta\.instagram\./, '');
  const s = Object.hasOwn(STEPS, id) ? STEPS[id] : null;
  const said = String(x.instructions ?? '');
  const fields = base.fields.map((f) => ({
    ...f, ...(s?.fields[f.id] ?? {}),
    ...(f.options ? { options: f.options.map((o) => (Object.hasOwn(CHOICES, o.id) ? { id: o.id, name: CHOICES[o.id] } : { id: o.id, name: o.id.slice(0, 200), ...(OWN_NAMES.includes(f.id) ? {} : { theirs: true as const }) })) } : {}),
  }));
  // На неверный пароль Instagram отвечает и окном с двумя кнопками, а что пароль не подошёл, в нём не сказано.
  if (id === 'caa.dialog' && base.fields.some((f) => f.options?.some((o) => o.id === FORGOT))) return { ...base, title: phrase('Пароль не подошёл'), text: WRONG_PASSWORD, fields: fields.map((f) => ({ ...f, ...(f.options ? { options: f.options.map((o) => (o.id === 'OK' ? { ...o, name: CHOICES['Re-enter password'] } : o)) } : {}) })) };
  const text = /is sending a new code/.test(said) ? phrase('Instagram отправил новый код') : s?.text;
  return { ...base, ...(s ? { title: s.title } : {}), ...(text ? { text } : {}), fields, ...(WRONG.test(said) ? { wrong: s?.wrong ?? phrase('Instagram этого не принял. Попробуйте ещё раз или выберите другой способ') } : {}) };
}

// ——— Отказы отправки ———

// По словам «неизвестно, дошло ли» переписка показывает «могло и дойти»: UNSURE в core/channels.ts.
const MAYBE = () => tr('Instagram не ответил, и неизвестно, дошло ли сообщение. Посмотрите на телефоне. Не дошло: нажмите «Повторить»');
const AWAY = () => tr('Аккаунт в эту минуту был не на связи. Нажмите «Повторить»');
const OUT = () => tr('Instagram завершил сеанс CRM, и сообщение не ушло. Когда в аккаунт войдут заново, нажмите «Повторить»');
const CHECK = () => tr('Instagram просит подтвердить аккаунт, и сообщение не ушло. Когда подтвердят, нажмите «Повторить»');
const LIMIT = () => tr('Instagram ограничил аккаунт, и сообщение не ушло');
const BAD_FILE = () => tr('Instagram не принимает такой файл. Отправьте его в другом виде, например PDF или JPEG');
/** Instagram просит реже: аккаунт молчит четверть часа, а если просьба повторилась, час. Сроков он не называет. */
const OFTEN = { quiet: 15 * 60, worse: 60 * 60 };
/**
 * Мост передаёт внутренний текст ошибки, а не слова для человека: bridgev2/messagestatus.go, ToCheckpoint. Порядок тот же, что в igconnector/errors.go: первая подошедшая строка решает.
 * Что не узнали, то могло и уйти: мост сам повторяет сорванный запрос.
 */
const SAYS: [RegExp, () => Refused][] = [
  // До отправки: файл не скачался, не подошёл, слишком большой.
  [/media too large/i, () => ({ why: tr('Файл слишком большой для Instagram: больше 25 МБ он не берёт') })],
  [/unsupported (media|message|view-limited) type|media duration too long|voice message too long|failed to (download|convert|reupload) media|captions are not supported/i, () => ({ why: BAD_FILE() })],
  [/too many times/i, () => ({ why: tr('Больше пяти раз Instagram исправить сообщение не даёт') })],
  [/too old to be edited/i, () => ({ why: tr('Прошло больше 15 минут: Instagram уже не даёт исправить это сообщение') })],
  [/target message not found/i, () => ({ why: tr('Этого сообщения в Instagram уже нет') })],
  [/client is nil|socket is not open|not logged in/i, () => ({ why: AWAY(), again: 20 })],
  [/timed out|stream closed before ack|deadline exceeded/i, () => ({ why: MAYBE(), unsure: true })],
  [/unexpected HTTP status 429/i, () => ({ why: tr('Instagram просит писать реже, и неизвестно, дошло ли сообщение. Посмотрите на телефоне. Не дошло: нажмите «Повторить» позже'), unsure: true, ...OFTEN })],
  [/access token is no longer valid/i, () => ({ why: OUT(), code: 'meta-not-logged-in' })],
  [/challenge required/i, () => ({ why: CHECK(), code: 'ig-challenge-required' })],
  [/checkpoint required/i, () => ({ why: CHECK(), code: 'fb-checkpoint-required' })],
  [/consent required/i, () => ({ why: CHECK(), code: 'ig-consent-required' })],
  [/account suspended/i, () => ({ why: LIMIT(), code: 'ig-account-suspended' })],
  [/\b1357031\b/, () => ({ why: tr('Instagram не принял сообщение. Возможно, аккаунт временно ограничен: посмотрите, нет ли уведомления в приложении на телефоне') })],
  [/instagram thread not found|IGID of (thread|DM recipient) not/i, () => ({ why: tr('Этот чат в Instagram закрыт') })],
];
const fail = (info: string): Refused => SAYS.find(([x]) => x.test(info))?.[1]() ?? { why: MAYBE(), unsure: true };

// ——— Сообщения ———

const ONLY = phrase('Сообщение, которое видно только в Instagram на телефоне');
const LOST = phrase('Файл, который остался только в телефоне: в CRM он не загрузился');
/** Мост так помечает то, чего сам не понял. */
const KEYS = ['fi.mau.meta.unsupported_slide_content', 'fi.mau.meta.unsupported_slide_content_too_long', 'fi.mau.bridge.internal_error', 'com.beeper.action_message'];
const TITLE = 'com.beeper.meta.full_post_title';
/** Всё, что мост пишет в m.notice сам. Список сверяют с исходниками вместе с версией моста: чего здесь нет, CRM сочтёт звонком. */
export const BRIDGE_SAYS: [RegExp, Phrase][] = [
  [/^This (image|video) can only be (viewed|replayed) once\. Use the Instagram app to view\.$/, phrase('Одноразовое вложение: открыть его можно только в телефоне')],
  [/^Unrecognized .{1,60} attachment message\. Use the Instagram app to view\.$/, ONLY],
  [/^Unrecognized .{1,60} attachment type$/, ONLY],
  [/^Unsupported message\. Use the Instagram app to view\.$/, ONLY],
  [/^Failed to transfer attachment$/, LOST],
  [/^Too large attachment$/, phrase('Файл слишком большой для CRM. Откройте его в телефоне')],
  [/^An error occurred while processing an incoming /, ONLY],
];
const says = (c: Wire) => BRIDGE_SAYS.find(([x]) => x.test(String(c.body ?? '')));
function notice(type: string, c: Wire): Notice | null | undefined {
  if (type === 'm.sticker') return undefined;
  // Карточка без картинки и заглушка: это слова Instagram, а не клиента.
  if (c.msgtype === 'm.text' && c[TITLE] !== undefined) return { hidden: ONLY };
  if (c.msgtype !== 'm.notice') return undefined;
  return { hidden: says(c)?.[1] ?? ONLY };
}
/**
 * О звонке мост пишет обычной строкой от самого Instagram, без всякого признака (igconv/from-instagram.go, IG_VIDEO_CALL_XMAT), поэтому узнаём его исключением: это m.notice, и слова не из перечня моста.
 * Сообщение клиента всегда m.text или файл: звонок словами не подделать. Сами слова только уточняют, чем он кончился, и вживую не проверены.
 */
function rings(type: string, c: Wire): Ring | null {
  if (type !== 'm.room.message' || c.msgtype !== 'm.notice' || KEYS.some((k) => c[k] !== undefined) || says(c)) return null;
  const body = String(c.body ?? '');
  // В строке о начале стоит имя клиента, а зваться он может как угодно: «Missed Call Studio». Поэтому начало проверяем раньше.
  return /\bstarted\b/i.test(body) ? 'start' : /\bmissed\b/i.test(body) ? 'missed' : /\bended\b/i.test(body) ? 'end' : 'odd';
}

const OPEN = phrase('Открыть в Instagram');
const SEEN = phrase('Автор может увидеть, что вы её открыли');
const pathOf = (url: string): string[] => { try { const u = new URL(url); return /(^|\.)instagram\.com$/i.test(u.hostname) ? u.pathname.split('/').filter(Boolean) : []; } catch { return []; } };
/** Чья история: /stories/<имя>/<номер>/. null: это не история. Имени в ссылке может и не быть. */
function storyOf(url: string): string | null {
  const [first, owner = ''] = pathOf(url);
  return first !== 'stories' ? null : /^\d+$/.test(owner) ? '' : owner.toLowerCase();
}
/** Чужую ссылку Instagram подменяет своей, которая на неё и ведёт: https://l.instagram.com/?u=… */
const DETOUR = /^l\.(instagram|facebook)\.com$/i;
function goal(url: string): string {
  let to = url;
  for (let n = 0; n < 5; n++) {
    const at = URL.parse(to);
    const next = at && DETOUR.test(at.hostname) ? at.searchParams.get('u') : null;
    if (!next || !/^https?:\/\//i.test(next)) break;
    to = next;
  }
  return to;
}
/** Адрес прислал клиент, а кнопку рисует CRM, поэтому Instagram она называет только сам Instagram: иначе сотрудник ввёл бы пароль на поддельной странице. */
function linkTo(given: string): { link?: Link } {
  const url = goal(given);
  const site = URL.parse(url)?.hostname;
  if (!site) return {};
  const own = /(^|\.)instagram\.com$/i.test(site) && !DETOUR.test(site);
  return { link: { url, name: own ? OPEN : phrase('Открыть {site}', { site }), ...(storyOf(url) === null ? {} : { note: SEEN }) } };
}
/** Чужая публикация, пересланная без слов: мост показывает её снимком со своей подписью. */
function sharedAs(c: Wire, url: string, who: Between): { tag: Phrase; file: string } {
  const owner = storyOf(url);
  if (owner !== null) {
    const sender = who.out ? who.mine : who.theirs;
    return { tag: !owner ? phrase('История⟨в Instagram⟩') : owner !== sender ? phrase('Пересланная история') : who.out ? phrase('Отметка клиента в вашей истории') : phrase('Клиент упомянул вас в своей истории'), file: tr('История⟨в Instagram⟩') };
  }
  const parts = pathOf(url);
  if (c['com.beeper.unresolved_media']?.media_type === 'video' || (/^(reel|reels|tv)$/.test(parts[0] ?? '') && parts[1] !== 'audio')) return { tag: phrase('Ролик'), file: tr('Ролик') };
  if (parts[0] === 'p') return { tag: phrase('Публикация⟨в Instagram⟩'), file: tr('Публикация⟨в Instagram⟩') };
  return parts.length === 1 ? { tag: phrase('Профиль'), file: tr('Профиль') } : { tag: phrase('Вложение из Instagram'), file: tr('Вложение из Instagram') };
}
const MEDIA: Record<string, string> = { 'm.image': 'image', 'm.video': 'video', 'm.audio': 'audio' };
/** Слова клиента отделяем от слов Instagram: подписей, цитат и имён файлов, которые к сообщению добавил он. */
function plain(type: string, given: Wire, who: Between): Plain {
  const c: Wire = { ...given };
  const shared = typeof c.external_url === 'string' ? c.external_url : '';
  if (c.url !== undefined && type !== 'm.sticker' && MEDIA[c.msgtype]) {
    // Подписи к файлу у Instagram не бывает, а имя файла это кусок адреса.
    c.filename = c.body = `${MEDIA[c.msgtype]}${/\.[a-z0-9]{1,5}$/i.exec(String(given.body ?? ''))?.[0] ?? ''}`;
    if (shared || c[TITLE] !== undefined) return { c, ...sharedAs(c, shared, who), ...linkTo(shared) };
    // Голосовое приходит под видом видео.
    return c['org.matrix.msc3245.voice'] && /^video\/mp4/.test(String(c.info?.mimetype ?? '')) ? { c: { ...c, filename: 'audio.m4a', body: 'audio.m4a' }, mime: 'audio/mp4' } : { c };
  }
  if (c.msgtype !== 'm.text') return { c };
  const title = c[TITLE] !== undefined;
  const href = title ? /<a href="(https?:\/\/[^"]+)"/.exec(String(c.formatted_body ?? ''))?.[1]?.replaceAll('&amp;', '&') : undefined;
  if (title) return { c, ...linkTo(href ?? '') };
  const url = goal(String((Array.isArray(c['com.beeper.linkpreviews']) ? (c['com.beeper.linkpreviews'] as Wire[]) : [])[0]?.matched_url ?? ''));
  const owner = url ? storyOf(url) : null;
  // Цитата в разметке это слова Instagram, в body их нет.
  delete c.formatted_body;
  if (owner === null) return { c, ...(String(c.body ?? '').includes(url) ? {} : linkTo(url)) };
  const [self, writer, answer] = who.out ? [who.theirs, who.mine, mark('Ответ на историю клиента')] : [who.mine, who.theirs, mark('Ответ на вашу историю')];
  // Своего имени ещё не знаем: чужой считаем только историю самого пишущего.
  return { c, tag: !owner || owner === self || (!self && owner !== writer) ? phrase(answer) : phrase('Пересланная история'), ...linkTo(url) };
}

// ——— Слова ———

/** Кому теперь открыта переписка, говорим прямо: прежние права сильнее тех, что выбрали в мастере. */
const WHO: Record<Moved, string> = {
  same: mark('Открыта она тем же, кому и раньше'),
  kept: mark('Открыта она по-прежнему тем, кому была открыта раньше, а не тем, кого вы выбрали сейчас. Поменять это можно кнопкой «Изменить» на карточке аккаунта'),
  less: mark('Раньше её видели все, у кого есть «Входящие», а теперь только те, кого вы выбрали'),
  all: mark('Открыта она, как и раньше, всем, у кого есть «Входящие»'),
};
const shown = (x: Self): string => (x.nick ? `@${x.nick}` : x.name || `…${tail(x.own)}`);
const out: Code = { state: 'out' };
const limited: Code = { state: 'limited' };
function why(state: string, error: string | null): string | null {
  switch (state) {
    case 'wait': return tr('Связь с Instagram пропала и восстанавливается сама. Ответы сотрудников ждут и уйдут сами. Кто написал впервые, может остаться в «Запросах»: когда связь вернётся, проверьте их на телефоне');
    case 'out': return tr('Instagram завершил сеанс CRM. Войдите заново');
    case 'limited': return /challenge|checkpoint|consent/.test(error ?? '') ? tr('Instagram просит подтвердить аккаунт. Сделайте это в приложении на телефоне: заново входить не нужно, CRM проверит сама') : tr('Instagram ограничил аккаунт. Откройте приложение на телефоне: там написано, на какой срок и что делать');
    case 'failed': return tr('Мост не может соединиться с Instagram. Подождите четверть часа, а если связи не будет, перезапустите его программу на странице «Каналы». Код: {code}', { code: error ?? '-' });
    default: return null;
  }
}
/** Тот же аккаунт уже передаёт сюда переписку через Meta: каждое сообщение пришло бы дважды. Внутренний номер у Meta другой, поэтому сверяем @имя. Обратный случай закрывает meta/instagram.ts. */
async function taken(tx: Db, _own: string, nick: string): Promise<Phrase | null> {
  const [a] = nick ? await tx<{ name: string }[]>`select a.name from meta_accounts m join channel_accounts a on a.id = m.account_id where m.channel = 'instagram' and lower(m.info ->> 'username') = ${nick.toLowerCase()} and a.archived_at is null limit 1` : [];
  return a ? phrase('Этот аккаунт уже подключён официально, здесь он называется «{name}». Каждое сообщение пришло бы дважды. Отключите то подключение: на его карточке кнопка «Изменить», внизу окна «Отключить». Потом войдите снова', { name: a.name }) : null;
}

export const ig: Net = {
  // В выражении для имён нет \d: его же понимает и база. «ig-» мост ставит, пока не узнал второй номер человека.
  id: 'ig', channel: BRIDGES.ig.channel, bot: `@instagrambot:${DOMAIN}`, ghost: /^@instagram_(ig-)?[0-9]+:crm\.local$/,
  face: {
    name: BRIDGES.ig.name, icon: 'camera', first: true, firstBy: 'nick', limits: { text: 1000, files: 10, fileSize: 25_000_000 }, voice: ['audio/mp4', 'audio/wav'], voiceAsFile: ['audio/wav'],
    atOnce: 1, acts: { edit: 15, remove: 0, react: 0, read: 0, typing: 0 }, edits: 5,
  },

  // Чат с человеком носит номер самого человека. У группы номер такой же на вид, и отличает её только is_direct.
  peerOf: (chat) => `@instagram_${idOf(chat) || chat.replace(/[^a-z0-9]/gi, '-')}:${DOMAIN}`,
  chatOf: (peer) => /^@instagram_(\d+):/.exec(peer)?.[1] ?? '',
  chatOfPhone: () => '',
  phoneOf: () => '',
  whom: (address) => { const nick = /^nick:(.+)$/.exec(address)?.[1]; return nick ? `@${nick}` : idOf(address); },
  unwanted: (x) => (!x.direct ? 'group' : !idOf(x.chat) ? 'service' : x.chat === x.own ? 'self' : x.bot ? 'service' : null),
  nicks: 'only',
  person: (p) => {
    const ids = (Array.isArray(p?.[IDS]) ? (p[IDS] as unknown[]) : []).filter((x): x is string => typeof x === 'string');
    // Мост пишет «-», когда не знает ни имени, ни @имени.
    const name = String(p?.displayname ?? '').trim();
    return { name: name === '-' ? '' : name, phone: '', nick: ids.find((x) => /^instagram:[a-z0-9_.]{1,30}$/i.test(x))?.slice(10) ?? '', bot: p?.['com.beeper.bridge.is_network_bot'] === true };
  },
  unnamed: 'name',
  contacts: 'none',
  search: OFTEN,

  // Вход как сайт (instagram-password) не предлагаем: он представляется браузером, не шлёт документов и при отказе сам пробует второй раз.
  flow: 'android',
  lives: [],
  // Мост держит вход полчаса.
  loginLife: 25 * 60_000,
  // Вживую вход занял 19 секунд, но сорванный запрос мост сам повторяет до пяти раз.
  answerWait: 4 * 60_000,
  reask: true,
  caution: { row: 3, minutes: 60, now: ['FI.MAU.META_RATE_LIMITED', 'FI.MAU.META_CHECKPOINT_ERROR', 'FI.MAU.META_CHALLENGE_ERROR', 'M_LIMIT_EXCEEDED'], free: ['FI.MAU.META_CAA_REQUEST_FAILED', 'FI.MAU.META_PHONE_NUMBER', 'FI.MAU.META_MATRIX_ID'] },
  strange: 'unsupported',
  form,
  wait: (_x, base) => ({ ...base, text: phrase('Откройте Instagram на телефоне и подтвердите вход. Там будет назван телефон Google Pixel 8 Pro, а город может быть незнакомым. Это ваша CRM: подтвердите, что это вы') }),
  self: (l) => ({ phone: '', name: String(l.profile?.name ?? l.name ?? '').slice(0, 200), nick: String(l.profile?.username ?? '').replace(/^@/, '').slice(0, 64) }),
  nickLater: true,
  taken,
  codes: {
    'ig-dgw-connection-error': { state: 'wait' }, 'meta-connect-error': { state: 'wait' },
    'meta-cookie-removed': out, 'meta-user-id-is-zero': out, 'meta-redirected-to-login': out, 'meta-not-logged-in': out, 'ig-connect-missing-user-id': out, 'dgw-connection-unauthorized': out, 'ig-dgw-main-stream-rejected': out,
    'ig-challenge-required': limited, 'fb-checkpoint-required': limited, 'ig-consent-required': limited, 'ig-account-suspended': limited, 'ig-account-restricted': limited,
  },

  past: true,
  requests: true,

  // Мост ждёт положительное число в 63 бита: сверху время в миллисекундах, снизу 22 бита, по которым Instagram отличает сообщения одного мгновения. Время берём из номера сообщения CRM, оно в нём первое: при повторе число то же.
  txn: (outId, part) => {
    const ms = BigInt(`0x${outId.replaceAll('-', '').slice(0, 12)}`);
    return String(((ms << 22n) | BigInt(createHash('sha256').update(`${outId}:${part}`).digest().readUInt32BE() >>> 10)) & ((1n << 63n) - 1n) || 1n);
  },
  blind: true, bare: true, voiceMime: 'audio/mp4', shows: { image: /^image\/(jpeg|png|gif|webp)$/, video: /^video\/(mp4|quicktime|webm|ogg)$/ }, pace: 1000,
  fail, plain, rings, notice,
  choices: () => [],
  given: /^(image|video|audio|file)(\.[a-z0-9]{1,5})?$/i,

  words: {
    empty: () => tr('Аккаунт ещё не подключён'),
    enterFirst: () => tr('Аккаунт ещё не подключён. Войдите в него на странице «Каналы»'),
    neverIn: () => tr('В этот аккаунт ещё не входили'),
    own: () => tr('Аккаунт'),
    away: () => tr('Этот аккаунт здесь не работает. Напишите с телефона или спросите администратора'),
    waits: () => tr('Связь с аккаунтом восстанавливается'),
    slow: () => tr('Связь с Instagram не возвращается уже больше 15 минут. Проверьте, что сервер в сети'),
    absent: () => tr('Программа моста на этом сервере не стоит. Поставьте её ниже и войдите в аккаунт заново. Сообщения, которые пришли раньше, смотрите в телефоне'),
    stands: () => tr('Программа моста не работает. Ответы сотрудников ждут и уйдут сами. Кто написал впервые, может остаться в «Запросах»: когда программа запустится, проверьте их на телефоне'),
    why,
    busy: (name) => tr('Этот аккаунт уже подключает {name}', { name }),
    already: () => tr('Аккаунт уже подключён'),
    noBridge: () => tr('Программа моста не отвечает. Запустите её на этой странице и войдите ещё раз'),
    silent: (_code, begun) => (begun ? { why: phrase('Instagram не ответил вовремя, и вошла ли CRM, неизвестно. Подождите минуту. Если аккаунт не подключится сам, посмотрите на телефоне «Где вы вошли» и только потом пробуйте снова'), retry: 'later' } : { why: phrase('Программа моста не ответила. Подождите минуту и войдите ещё раз') }),
    refused,
    cut: phrase('Вход прервался: программу моста в это время перезапустили или остановили. Подождите минуту и войдите снова'),
    other: (old, now) => phrase('В этом подключении раньше был другой аккаунт: {old}, а вошли в {now}. Войдите в прежний, а этот подключите отдельно', { old: shown(old), now: shown(now) }),
    moved: (name, how) => phrase('Этот аккаунт уже был здесь под названием «{name}». Его переписка теперь в этом подключении. {who}', { name, who: phrase(WHO[how]) }),
    left: () => tr('Аккаунт отключён от CRM. Проверьте на телефоне «Где вы вошли»: устройства Google Pixel 8 Pro там быть не должно'),
    unsure: () => tr('CRM не смогла убедиться, что вышла из аккаунта. Завершите её сеанс сами: в Instagram на телефоне откройте «Где вы вошли» и удалите Google Pixel 8 Pro'),
    noChat: () => tr('Этого чата у аккаунта больше нет'),
    noPerson: () => tr('Не нашли: такого @имени в Instagram нет. Проверьте, как оно написано: человек мог его сменить'),
    notOpened: () => tr('Instagram не открыл новый чат. Напишите этому человеку с телефона'),
    mute: () => tr('Instagram не ответил. CRM попробует ещё раз'),
    quiet: {
      why: (at) => tr('Instagram просит подождать до {time}', { time: clock(at) }), tell: (name) => phrase('«{name}»: Instagram просит писать реже. CRM сделала паузу, сообщения ждут и уйдут сами', { name }),
      card: (at) => tr('Instagram просит писать реже, и до {time} отсюда ничего не уходит. Сообщения ждут и уйдут сами', { time: clock(at) }),
    },
    rest: (at, code) => (refused(code ?? '').why === TOO_OFTEN ? tr('CRM снова пустит в {time}, но лучше подождать несколько часов', { time: clock(at) }) : tr('Вход закрыт до {time}: новую попытку сразу после отказа Instagram может принять за взлом', { time: clock(at) })),
    last: phrase('Ещё одна ошибка, и CRM закроет вход на час'),
    requests: {
      lost: (name) => (name ? phrase('«{name}»: похоже, в Instagram написал новый человек, но сообщение не пришло. Откройте «Запросы» на телефоне, где открыт этот аккаунт', { name }) : phrase('Похоже, в один из аккаунтов Instagram написал новый человек, но сообщение не пришло. Откройте «Запросы» на телефоне, где открыты эти аккаунты')),
      pause: (name) => phrase('«{name}»: связи с Instagram не было, и сообщения новых людей могли не прийти. Проверьте «Запросы» на телефоне, где открыт этот аккаунт', { name }),
      card: (at) => tr('Похоже, в Instagram написал новый человек ({time}), но сообщение не пришло. Откройте «Запросы» на телефоне, где открыт этот аккаунт', { time: clock(at) }),
    },
    odd: () => phrase('Instagram изменил подписи звонков. Звонки видны по-прежнему, но чем они кончились, CRM может не понять. Обновите CRM, когда выйдет новая версия'),
    only: ONLY,
    lost: LOST,
  },
};
