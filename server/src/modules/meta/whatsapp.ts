// WhatsApp Business официально: Cloud API напрямую с Meta, без посредников. https://developers.facebook.com/documentation/business-messaging/whatsapp/overview
//   Клиент известен по внутреннему номеру Meta (BSUID): телефон он может скрыть. Пока внутреннего номера нет, адрес это phone:<цифры>.
//   Обычный ответ Meta принимает 24 часа после слов клиента, дальше и первыми только одобренный шаблон. За окном следит channel-rules.ts.
import type { FastifyInstance } from 'fastify';
import { mark, tr } from '@crm/shared/i18n';
import type { AccountFact, GuideStep } from '@crm/shared/talk';
import { accountFailed, accountWorks, secretsOf, type Account } from '../../core/accounts.ts';
import { receiveAct, type Act } from '../../core/channel-acts.ts';
import { changeAddress, ChannelError, outOfTime, receive, registerChannel, setStatus, timeFor, type Outgoing, type OutgoingFile, type Sent } from '../../core/channels.ts';
import { inLang } from '../../core/lang.ts';
import type { Db, Sql } from '../../db.ts';
import { atomic } from '../engine/run.ts';
import { mapLink } from '../telegram/files.ts';
import { APP_FIELDS, buried, checkHook, checkSign, checkToken, DIGITS, expiryFact, forgetSign, hookStep, httpsLack, known, needHttps, partsOf, remember, said, seenFact, strayFact, takeFile, toChannelError, warnExpiry, wholeOf } from './common.ts';
import { expectParts, partsIn, takeFate, wholeState } from './fate.ts';
import { explain, graph, MetaError } from './graph.ts';
import { hookCopy, hookText, hookUrl, serve, type Item } from './hooks.ts';
import { componentsOf, syncTemplates, templateOf, templatesOf } from './templates.ts';

export const WHATSAPP = 'whatsapp';
const HOURS = 24;
const REACT = 30 * 24 * 60;
const MB = 1024 * 1024;
const CAPTION = 1024;
const SCOPES = ['whatsapp_business_messaging', 'whatsapp_business_management'];

// ——— Приём ———

interface Media { id: string; mime_type?: string; caption?: string; filename?: string; voice?: boolean }
interface WaContact { profile?: { name?: string; username?: string }; wa_id?: string; user_id?: string }
interface WaMessage {
  id: string;
  from?: string;
  from_user_id?: string;
  group_id?: string;
  timestamp?: string;
  type: string;
  context?: { id?: string };
  text?: { body?: string };
  image?: Media; video?: Media; audio?: Media; document?: Media; sticker?: Media;
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  contacts?: { name?: { formatted_name?: string }; phones?: { phone?: string }[] }[];
  button?: { text?: string };
  interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string; description?: string }; nfm_reply?: { body?: string } };
  order?: { text?: string; product_items?: { product_retailer_id?: string; quantity?: number | string; item_price?: number | string; currency?: string }[] };
  reaction?: { message_id?: string; emoji?: string };
  edit?: { original_message_id?: string; message?: WaMessage };
  revoke?: { original_message_id?: string };
  system?: { type?: string; wa_id?: string; user_id?: string; previous_user_id?: string };
  unsupported?: { type?: string };
}
interface WaStatus {
  id: string;
  status: string;
  timestamp?: string;
  recipient_id?: string;
  recipient_user_id?: string;
  biz_opaque_callback_data?: string;
  errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[];
}
interface Value { metadata?: { phone_number_id?: string; display_phone_number?: string }; contacts?: WaContact[]; messages?: WaMessage[]; statuses?: WaStatus[] }

const phoneOf = (digits: string | undefined): string => (digits && /^\d{5,20}$/.test(digits) ? `+${digits}` : '');
const addressOf = (userId: string | undefined, digits: string | undefined): string => userId || (phoneOf(digits) && `phone:${digits}`);

function split(body: Record<string, unknown>): Item[] {
  const out: Item[] = [];
  for (const entry of (body.entry as { id?: string; changes?: { field?: string; value?: Value }[] }[]) ?? []) {
    for (const { field, value: v } of entry.changes ?? []) {
      if (field === 'message_template_status_update') out.push({ waba: String(entry.id ?? ''), chat: 'templates', body: { templates: true }, again: true });
      if (field !== 'messages' || !v?.metadata?.phone_number_id) continue;
      const key = String(v.metadata.phone_number_id);
      const label = phoneOf(String(v.metadata.display_phone_number ?? '').replace(/\D/g, ''));
      for (const m of v.messages ?? []) {
        // Группы в CRM не берём: там чужие люди и чужие разговоры.
        if (m.group_id) continue;
        const contact = v.contacts?.find((c) => (m.from_user_id && c.user_id === m.from_user_id) || (m.from && c.wa_id === m.from)) ?? null;
        out.push({ key, label, chat: m.from_user_id ?? m.from ?? m.id, body: { message: m, contact } });
      }
      for (const s of v.statuses ?? []) out.push({ key, label, chat: `status:${s.id}`, body: { status: s } });
    }
  }
  return out;
}

const FILES = ['image', 'video', 'audio', 'document', 'sticker'] as const;
const fileOf = (m: WaMessage): Media | undefined => FILES.map((k) => m[k]).find((x) => x?.id);
function nameOf(m: WaMessage, f: Media): string {
  return f.filename || (m.image ? tr('Фото') : m.video ? tr('Видео') : m.sticker ? tr('Стикер') : m.audio ? (f.voice ? tr('Голосовое') : tr('Аудио')) : tr('Файл'));
}
/** То, что клиент написал, выбрал или показал, обычным текстом. */
function wordsOf(m: WaMessage): string {
  const { location: place, order } = m;
  const lines = [
    m.text?.body ?? fileOf(m)?.caption ?? '',
    m.button?.text ?? '',
    m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m.interactive?.nfm_reply?.body ?? '',
    place ? [[place.name, place.address].filter(Boolean).join(', '), mapLink(place)].filter(Boolean).join('\n') : '',
    ...(m.contacts ?? []).map((c) => tr('Контакт: {name}', { name: [c.name?.formatted_name, ...(c.phones ?? []).map((p) => p.phone)].filter(Boolean).join(', ') })),
    ...(order ? [tr('Заказ из каталога WhatsApp'), ...(order.product_items ?? []).map((p) => `${p.product_retailer_id ?? ''} × ${p.quantity ?? 1}${p.item_price === undefined ? '' : `, ${p.item_price} ${p.currency ?? ''}`}`.trim()), order.text ?? ''] : []),
    m.type === 'unsupported' ? (m.unsupported?.type === 'edit' ? tr('Клиент исправил своё сообщение. Как оно выглядит теперь, видно только в WhatsApp') : tr('Сообщение, которое видно только в WhatsApp')) : '',
  ];
  return lines.map((x) => x.trim()).filter(Boolean).join('\n');
}
const timeOf = (x: { timestamp?: string }): Date | undefined => (Number(x.timestamp) > 0 ? new Date(Number(x.timestamp) * 1000) : undefined);

async function handle(sql: Sql, a: Account, body: Record<string, unknown>, last: boolean): Promise<void> {
  const { token = '' } = secretsOf(a);
  if (body.templates) return void (await syncTemplates(sql, a, token));
  if (body.status) return takeStatus(sql, a, body.status as WaStatus);
  const m = body.message as WaMessage;
  const contact = body.contact as WaContact | null;
  const place = { channel: WHATSAPP, account: a.account };
  if (m.type === 'system') return moved(sql, a, m);
  const address = addressOf(m.from_user_id, m.from);
  if (!address) return;
  const act = { ...place, address, at: timeOf(m) };
  const other = m.reaction?.message_id ?? m.edit?.original_message_id ?? m.revoke?.original_message_id;
  const target = other === undefined ? '' : await wholeOf(sql, a, other);
  if (m.type === 'reaction') return atomic(sql, async (tx) => void (await receiveAct(tx, { ...act, kind: 'react', externalId: target, text: m.reaction?.emoji ?? '' })));
  if (m.type === 'revoke') return atomic(sql, async (tx) => void (await receiveAct(tx, { ...act, kind: 'remove', externalId: target })));
  if (m.type === 'edit') return atomic(sql, async (tx) => void (await receiveAct(tx, { ...act, kind: 'edit', externalId: target, text: inLang(null, () => (m.edit?.message ? wordsOf(m.edit.message) : '')) })));
  const media = fileOf(m);
  let file: string | null = null;
  let lost = '';
  if (media) {
    try {
      const at = await graph<{ url: string; mime_type?: string }>(media.id, { token, query: { phone_number_id: a.data.phoneId } });
      file = await takeFile(sql, { url: at.url, token, name: inLang(null, () => nameOf(m, media)), mime: media.mime_type ?? at.mime_type });
    } catch (e) {
      // Файл у Meta лежит месяц: пробуем снова, а сообщение без файла показываем, только когда попытки кончились.
      if (!last && !(e instanceof MetaError && e.code === 100)) throw e;
      lost = inLang(null, () => tr('Файл из сообщения не скачался. Попросите клиента прислать его ещё раз.'));
    }
  }
  const text = [inLang(null, () => wordsOf(m)), lost].filter(Boolean).join('\n');
  if (!text && !file) return;
  const phone = phoneOf(m.from ?? contact?.wa_id);
  const nick = contact?.profile?.username ? `@${contact.profile.username.replace(/^@/, '')}` : '';
  const reply = m.context?.id ? [await wholeOf(sql, a, m.context.id)] : undefined;
  await atomic(sql, async (tx) => {
    // Раньше клиент был известен только по телефону: переписка остаётся той же.
    if (m.from_user_id && phone) await changeAddress(tx, { ...place, from: `phone:${phone.slice(1)}`, to: m.from_user_id });
    await receive(tx, { ...place, address, name: contact?.profile?.name, label: phone || nick, text, files: file ? [file] : [], externalId: m.id, at: timeOf(m), ...(reply ? { replyTo: reply } : {}), ...(phone ? { confirmed: { phone } } : {}), meta: nick ? { nick } : {} });
  });
}
/** Клиент сменил номер, и вместе с ним сменился его внутренний номер. */
async function moved(sql: Sql, a: Account, m: WaMessage): Promise<void> {
  const s = m.system;
  const to = addressOf(s?.user_id, s?.wa_id);
  if (!s || !to) return;
  const phone = phoneOf(s.wa_id);
  await atomic(sql, async (tx) => {
    for (const from of [addressOf(s.previous_user_id ?? m.from_user_id, undefined), addressOf(undefined, m.from)]) if (from && from !== to) await changeAddress(tx, { channel: WHATSAPP, account: a.account, from, to, ...(phone ? { label: phone, phone } : {}) });
  });
}
const STATES: Record<string, 'sent' | 'delivered' | 'read' | 'failed'> = { sent: 'sent', delivered: 'delivered', read: 'read', played: 'read', failed: 'failed' };
/** Наша отметка у сообщения: его id, а у второй и следующих частей ещё и номер. Чужую отметку мог поставить другой сервис на том же номере. */
const OUR = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?::(\d{1,3}))?$/i;
async function takeStatus(sql: Sql, a: Account, s: WaStatus): Promise<void> {
  const status = STATES[s.status];
  if (!status) return;
  const [, id, part = '0'] = OUR.exec(s.biz_opaque_callback_data ?? '') ?? [];
  const e = s.errors?.[0];
  const why = e && inLang(null, () => explain(new MetaError([e.title ?? e.message, e.error_data?.details].filter(Boolean).join('. '), { code: e.code ?? 100, status: 400 }), WHATSAPP));
  if (status === 'failed' && why?.broken) await toChannelError(sql, a, WHATSAPP, new MetaError(why.text, { code: e?.code, status: 400 }));
  await atomic(sql, async (tx) => {
    // Писали по телефону, и теперь известен внутренний номер: ответ со скрытым телефоном попадёт в этот же диалог.
    if (s.recipient_user_id && phoneOf(s.recipient_id)) await changeAddress(tx, { channel: WHATSAPP, account: a.account, from: `phone:${s.recipient_id}`, to: s.recipient_user_id });
    const place = { channel: WHATSAPP, account: a.account };
    const n = id ? await partsIn(tx, WHATSAPP, a.account, id) : null;
    if (id && n !== null && n > 1) {
      const text = why && inLang(null, () => (part === '0' ? tr('Часть сообщения не дошла. {text}', { text: why.text }) : tr('Один из файлов не дошёл. {text}', { text: why.text })));
      const all = await takeFate(tx, { messageId: id, part: Number(part), externalId: s.id, status, why: text });
      if (all) await setStatus(tx, { ...place, id, part: true, ...(part === '0' && status !== 'failed' ? { externalId: s.id } : {}), ...all });
      return;
    }
    if (status === 'failed') {
      // Сообщение можно отправить заново. А если его уже отправили снова, прежний отказ ничего не значит.
      const [gone] = await tx`delete from channel_parts where external_id = ${s.id} returning 1 as ok`;
      if (n !== null && !gone && (await tx`select 1 from channel_parts where message_id = ${id}`).length) return;
    }
    await setStatus(tx, { ...place, ...(n === null ? {} : { id }), externalId: s.id, status, ...(why ? { error: why.text } : {}) });
  });
}

// ——— Отправка ———

const load = async (sql: Sql, account: string): Promise<{ a: Account; token: string }> => {
  const [a] = await sql<Account[]>`select * from channel_accounts where channel = ${WHATSAPP} and account = ${account} and archived_at is null`;
  const token = a && secretsOf(a).token;
  if (!token) throw new ChannelError(tr('У подключения нет ключей. Впишите их в «Настройках», «Каналы»'), { fatal: true });
  return { a, token };
};
const whom = (address: string): Record<string, string> => (address.startsWith('phone:') ? { to: `+${address.slice(6)}` } : { recipient: address });
interface Kind { type: 'image' | 'video' | 'audio' | 'document'; mimes: string[]; max: number }
/** Виды и размеры: https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media */
const KINDS: Kind[] = [
  { type: 'image', mimes: ['image/jpeg', 'image/png'], max: 5 * MB },
  { type: 'video', mimes: ['video/mp4', 'video/3gpp'], max: 16 * MB },
  { type: 'audio', mimes: ['audio/aac', 'audio/amr', 'audio/mpeg', 'audio/mp4', 'audio/ogg'], max: 16 * MB },
];
const PAPERS = ['text/plain', 'application/pdf', 'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'];
function kindOf(f: OutgoingFile): { type: Kind['type']; mime: string } {
  const kind = KINDS.find((k) => k.mimes.includes(f.mime));
  if (kind && f.size <= kind.max) return { type: kind.type, mime: f.mime };
  const mime = f.mime.startsWith('text/') ? 'text/plain' : f.mime;
  if (PAPERS.includes(mime)) return { type: 'document', mime };
  throw new ChannelError(kind ? tr('Файл «{file}» слишком большой для WhatsApp: картинка до 5 МБ, видео и звук до 16 МБ', { file: f.name }) : tr('WhatsApp не примет файл «{file}»: подходят картинки JPEG и PNG, видео MP4, звук, PDF, текст, документы Word, Excel и PowerPoint', { file: f.name }), { fatal: true });
}
async function upload(a: Account, token: string, f: OutgoingFile, mime: string, signal?: AbortSignal): Promise<string> {
  const form = new FormData();
  form.set('messaging_product', 'whatsapp');
  form.set('type', mime);
  const parts: Buffer[] = [];
  for await (const p of f.open()) parts.push(p as Buffer);
  form.set('file', new Blob([Buffer.concat(parts)], { type: mime }), f.name);
  try {
    return (await graph<{ id: string }>(`${a.data.phoneId}/media`, { token, body: form, seconds: timeFor([f]) / 1000, signal })).id;
  } catch (e) {
    if (signal?.aborted) throw outOfTime();
    // Файл только загружался, клиенту ещё ничего не ушло: пробовать снова безопасно.
    if (e instanceof MetaError && e.unsure) throw new ChannelError(e.message);
    throw e;
  }
}

async function send(sql: Sql, m: Outgoing): Promise<Sent> {
  const { a, token } = await load(sql, m.account);
  // Вид файлов проверяем до отправки: половина сообщения хуже, чем понятный отказ.
  const kinds = m.files.map(kindOf);
  // Короткий текст едет подписью к первому файлу: клиент видит одно сообщение, и Meta считает его за одно.
  const caption = !m.template && m.text && m.text.length <= CAPTION && kinds[0] && kinds[0].type !== 'audio' ? m.text : '';
  const total = m.template ? 1 : m.files.length + (m.text && !caption ? 1 : 0);
  if (total > 1) await expectParts(sql, m.id, total);
  const parts = await partsOf(sql, m.id, m.signal);
  let found: { wa_id?: string; user_id?: string } | undefined;
  const post = (part: number, make: () => Record<string, unknown> | Promise<Record<string, unknown>>) => parts.put(part, async () => {
    const body = await make();
    if (m.signal?.aborted) throw outOfTime();
    const r = await graph<{ contacts?: { wa_id?: string; user_id?: string }[]; messages?: { id: string }[] }>(`${a.data.phoneId}/messages`, {
      token, body: { messaging_product: 'whatsapp', recipient_type: 'individual', ...whom(m.address), biz_opaque_callback_data: part ? `${m.id}:${part}` : m.id, ...(!part && m.replyTo ? { context: { message_id: m.replyTo } } : {}), ...body },
    });
    found = r.contacts?.[0] ?? found;
    const id = r.messages?.[0]?.id;
    if (!id) throw new MetaError(tr('Meta не вернула номер сообщения'), { unsure: true });
    return id;
  });
  try {
    if (m.template) {
      const t = await templateOf(sql, m.account, m.template.id);
      if (!t) throw new ChannelError(tr('Такого одобренного шаблона у Meta больше нет'), { fatal: true });
      const template = { name: t.name, language: { code: m.template.lang }, components: componentsOf(t.slots, m.template.values) };
      await post(0, () => ({ type: 'template', template }));
    } else {
      let part = 0;
      if (m.text && !caption) await post(part++, () => ({ type: 'text', text: { body: m.text, preview_url: true } }));
      for (const [i, f] of m.files.entries()) {
        const { type, mime } = kinds[i];
        const n = part++;
        await post(n, async () => ({ type, [type]: { id: await upload(a, token, f, mime, m.signal), ...(i === 0 && caption ? { caption } : {}), ...(type === 'document' ? { filename: f.name } : {}), ...(mime === 'audio/ogg' ? { voice: true } : {}) } }));
      }
    }
  } catch (e) {
    if (e instanceof MetaError) throw await toChannelError(sql, a, WHATSAPP, e);
    throw e;
  }
  await accountWorks(sql, a);
  // Пока уходили последние части, о первых Meta уже рассказала.
  const all = total > 1 ? await atomic(sql, (tx) => wholeState(tx, m.id)) : null;
  if (all?.status === 'failed') throw new ChannelError(all.error ?? tr('Канал не доставил сообщение'), { fatal: true });
  // Писали по телефону: Meta называет номер так, как его знает WhatsApp. В Бразилии и Мексике он отличается от набранного, и ответ придёт уже с него.
  const real = m.address.startsWith('phone:') ? addressOf(found?.user_id, found?.wa_id) : '';
  return { externalId: parts.first(), ...(all ? { status: all.status as 'sent' | 'delivered' | 'read' } : {}), ...(real && real !== m.address ? { address: real, label: phoneOf(found?.wa_id) } : {}) };
}
/** Отклик, «прочитано» и «печатает». Правки и удаления отправленного у Cloud API нет. */
async function act(sql: Sql, x: Act): Promise<void> {
  const { a, token } = await load(sql, x.account);
  const post = (body: Record<string, unknown>) => graph(`${a.data.phoneId}/messages`, { token, body: { messaging_product: 'whatsapp', ...body } });
  try {
    if (x.kind === 'react') await post({ recipient_type: 'individual', ...whom(x.address), type: 'reaction', reaction: { message_id: x.externalId, emoji: x.text } });
    else if (x.kind === 'read') await post({ status: 'read', message_id: x.externalId });
    else if (x.kind === 'typing') {
      // Вместе с «печатает» Meta ставит и «прочитано». Поэтому только там, где прочтение клиенту уже показали.
      const [last] = await sql<{ external_id: string; seen: boolean }[]>`select m.external_id, m.id = c.read_id as seen from client_messages m join contacts c on c.id = m.contact_id
        where c.channel = ${WHATSAPP} and c.account = ${x.account} and c.address = ${x.address} and m.incoming and m.external_id is not null order by m.at desc, m.id desc limit 1`;
      if (last && (last.seen || a.reads === 'open')) await post({ status: 'read', message_id: last.external_id, typing_indicator: { type: 'text' } });
    }
  } catch (e) {
    if (e instanceof MetaError) throw await toChannelError(sql, a, WHATSAPP, e);
    throw e;
  }
}

// ——— Подключение ———

interface PhoneInfo { id: string; display_phone_number?: string; verified_name?: string; quality_rating?: string; status?: string; code_verification_status?: string; webhook_configuration?: { phone_number?: string; whatsapp_business_account?: string; application?: string } }
const QUALITY: Record<string, string> = { GREEN: mark('Хорошее'), YELLOW: mark('Среднее: на сообщения начали жаловаться'), RED: mark('Плохое: Meta может ограничить номер') };

async function check(sql: Sql, a: Account): Promise<void> {
  const { appId, phoneId, wabaId } = a.data;
  const { token = '', appSecret = '', pin = '' } = secretsOf(a);
  if (phoneId === wabaId) throw new ChannelError(tr('ID номера и ID аккаунта WhatsApp Business вписаны одинаковые, а это разные числа. Оба видны в панели Meta, WhatsApp, API Setup'), { at: 'wabaId' });
  const facts = await checkToken({ appId, appSecret, token, scopes: SCOPES }).catch(buried(sql, a));
  const fields = 'display_phone_number,verified_name,quality_rating,status,code_verification_status,webhook_configuration';
  const phones = await graph<{ data?: PhoneInfo[] }>(`${wabaId}/phone_numbers`, { token, query: { fields: 'id,display_phone_number', limit: '100' } }).catch((e: unknown) => said(e, tr('Аккаунт WhatsApp Business с таким ID не открывается. Проверьте число и дайте доступ к этому аккаунту системному пользователю, которому выдан ключ.'), 'wabaId'));
  if (!phones.data?.some((p) => p.id === phoneId)) throw new ChannelError(tr('В этом аккаунте WhatsApp Business нет номера с ID {id}. Скопируйте Phone number ID: это не сам телефон, а число рядом с ним', { id: phoneId }), { at: 'phoneId' });
  let phone = await graph<PhoneInfo>(phoneId, { token, query: { fields } }).catch((e: unknown) => said(e, tr('Номер не открывается.'), 'phoneId'));
  if (phone.status !== 'CONNECTED') {
    if (phone.code_verification_status && phone.code_verification_status !== 'VERIFIED' && !pin) throw new ChannelError(tr('Номер {phone} ещё не подтверждён кодом. Подтвердите его в WhatsApp Manager, раздел Phone numbers', { phone: phone.display_phone_number ?? '' }), { at: 'phoneId' });
    if (!pin) throw new ChannelError(tr('Номер {phone} ещё не работает через Cloud API. Впишите PIN из шести цифр: CRM зарегистрирует номер. Если PIN у номера уже есть, нужен он', { phone: phone.display_phone_number ?? '' }), { at: 'pin' });
    await graph(`${phoneId}/register`, { token, body: { messaging_product: 'whatsapp', pin } }).catch((e: unknown) => {
      const code = e instanceof MetaError ? e.code : 0;
      if (code === 133005) throw new ChannelError(tr('PIN не подошёл: у номера уже есть другой. Сменить его можно в WhatsApp Manager, Phone numbers, Two-step verification'), { at: 'pin' });
      if (code === 133006) throw new ChannelError(tr('Номер {phone} ещё не подтверждён кодом. Подтвердите его в WhatsApp Manager, раздел Phone numbers', { phone: phone.display_phone_number ?? '' }), { at: 'phoneId' });
      if (code === 133016) throw new ChannelError(tr('Номер пытались зарегистрировать слишком много раз. Meta разрешит снова через трое суток'));
      return said(e, tr('Номер не зарегистрировался.'), 'pin');
    });
    phone = await graph<PhoneInfo>(phoneId, { token, query: { fields } }).catch((e: unknown) => said(e, tr('Номер не открывается.')));
  }
  await remember(sql, a, { key: phoneId, expires_at: facts.expires, info: { phone: phone.display_phone_number ?? '', name: phone.verified_name ?? '', quality: phone.quality_rating ?? '' } });
  await syncTemplates(sql, a, token).catch((e: unknown) => said(e, tr('Список шаблонов не открывается.')));
  // Дальше только сообщения клиентов: отправлять уже можно.
  needHttps();
  await graph(`${wabaId}/subscribed_apps`, { token, method: 'POST' }).catch((e: unknown) => said(e, tr('Приложение не подписалось на сообщения аккаунта.')));
  const { phone_number: own, whatsapp_business_account: shared } = phone.webhook_configuration ?? {};
  const away = [own, shared].find((x) => x && x.replace(/\/+$/, '') !== hookUrl(WHATSAPP));
  if (away) throw new ChannelError(tr('Сообщения этого номера Meta отправляет другой программе: {url}. Отключите номер там и проверьте снова', { url: away }), { at: 'hook' });
  if (!own && !shared) await checkHook(WHATSAPP, { appId, appSecret, object: 'whatsapp_business_account', field: 'messages', step: hookStep(guide()) });
  await checkSign(sql, a);
}
async function care(sql: Sql, a: Account): Promise<void> {
  const { token = '', appSecret = '' } = secretsOf(a);
  await warnExpiry(sql, a);
  const facts = await checkToken({ appId: a.data.appId, appSecret, token, scopes: SCOPES }).catch(buried(sql, a)).catch(async (e: unknown) => {
    if (!(e instanceof ChannelError)) throw e;
    if (e.retryAfter === null) await accountFailed(sql, a, e.message, e.at);
    return null;
  });
  if (!facts) return;
  await remember(sql, a, { key: a.data.phoneId, expires_at: facts.expires });
  await syncTemplates(sql, a, token);
}
/** Номер в подключении сменили: всё, что известно о прежнем, больше не верно, а сообщения с этой минуты берутся у нового. */
async function changed(tx: Db, a: Account, was: Record<string, string>, keys: boolean): Promise<void> {
  if (keys) await forgetSign(tx, a);
  if (a.data.wabaId !== was.wabaId) await tx`delete from whatsapp_templates where account_id = ${a.id}`;
  if (a.data.phoneId !== was.phoneId) await tx`update meta_accounts set key = ${a.data.phoneId}, info = '{}', seen_at = null, bad_sign_at = null, care_at = now() where account_id = ${a.id}`;
}
async function facts(db: Db, a: Account): Promise<AccountFact[]> {
  const k = await known(db, a.id);
  if (!k) return [];
  const [{ n }] = await db<{ n: number }[]>`select count(*) as n from whatsapp_templates where account_id = ${a.id}`;
  return [
    { name: tr('Номер'), text: [k.info.phone, k.info.name].filter(Boolean).join(', ') }, ...expiryFact(k), ...seenFact(k),
    { name: tr('Одобренные шаблоны'), text: n ? String(n) : tr('Нет. Создайте шаблон в WhatsApp Manager: без него не написать первыми и после 24 часов'), ...(n ? {} : { tone: 'warn' as const }) },
    ...strayFact(k),
    ...(QUALITY[k.info.quality] ? [{ name: tr('Качество номера'), text: tr(QUALITY[k.info.quality]), ...(k.info.quality === 'GREEN' ? {} : { tone: k.info.quality === 'RED' ? ('bad' as const) : ('warn' as const) }) }] : []),
  ];
}

const guide = (): GuideStep[] => [
  {
    title: tr('Что нужно заранее'),
    text: [
      tr('Аккаунт Facebook, портфель компании в Meta Business Suite и номер телефона, на который придёт код. CRM должна открываться по https.'),
      tr('Номер, который сейчас работает в WhatsApp на телефоне, сначала придётся оттуда удалить: сразу и в приложении, и здесь он может работать только через партнёра Meta, а CRM им пока не является. Проще взять новый номер.'),
      tr('Meta берёт деньги: за шаблоны и, с 1 октября 2026 года, за ответы. Первые 1000 ответов за месяц с каждого номера бесплатны. Способ оплаты указывают у Meta, CRM ничего не добавляет.'),
    ],
    link: { name: tr('Цены Meta'), url: 'https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing' },
  },
  {
    title: tr('Создайте приложение Meta'),
    text: [tr('На странице разработчиков Meta нажмите Create App и выберите сценарий для WhatsApp (Connect with customers through WhatsApp). Выберите портфель своей компании.'), tr('Откройте App settings, Basic. Оттуда нужны два значения.')],
    link: { name: tr('Приложения Meta'), url: 'https://developers.facebook.com/apps' }, fields: ['appId', 'appSecret'],
  },
  {
    title: tr('Добавьте номер'),
    text: [tr('В приложении откройте WhatsApp, API Setup. Добавьте свой номер и подтвердите его кодом. Для пробы подойдёт тестовый номер Meta: он пишет только людям из списка получателей.'), tr('Рядом с номером Meta показывает два числа: Phone number ID и WhatsApp Business Account ID.')],
    fields: ['phoneId', 'wabaId', 'pin'],
  },
  {
    title: tr('Создайте ключ доступа'),
    text: [
      tr('Ключ со страницы API Setup живёт меньше суток. Нужен постоянный: Meta Business Suite, Settings, Users, System users. Добавьте системного пользователя и откройте ему приложение и аккаунт WhatsApp.'),
      tr('Нажмите Generate token, выберите приложение, срок Never и права whatsapp_business_messaging и whatsapp_business_management.'),
    ],
    link: { name: tr('Системные пользователи'), url: 'https://business.facebook.com/settings/system-users' }, fields: ['token'],
  },
  {
    id: 'hook', title: tr('Включите приём сообщений'),
    text: [...hookText(), tr('В приложении откройте WhatsApp, Configuration, раздел Webhook. Впишите адрес и слово проверки, нажмите Verify and save.'), tr('Ниже в списке полей включите messages и message_template_status_update. Потом переключите приложение в режим Live.')], copy: hookCopy(WHATSAPP),
  },
  { title: tr('Проверьте связь'), text: [tr('Нажмите «Сохранить и проверить»: CRM проверит каждое значение и скажет, какое не подошло. Потом напишите на номер с другого телефона.'), tr('Шаблоны создают в WhatsApp Manager. Одобренные появятся в CRM сами.')], link: { name: 'WhatsApp Manager', url: 'https://business.facebook.com/latest/whatsapp_manager/' } },
];

export function openWhatsapp(app: FastifyInstance): void {
  const { sql } = app;
  serve({ channel: WHATSAPP, object: 'whatsapp_business_account', split, handle, care });
  registerChannel({
    id: WHATSAPP, name: mark('WhatsApp'), note: mark('платно'), price: mark('Платно: Meta берёт деньги за каждый шаблон, а за ответы после первых 1000 в месяц с номера'), icon: 'message-circle', address: 'id', firstBy: 'phone', first: true, limits: { text: 4096, files: 10, fileSize: 100 * MB }, replyHours: HOURS,
    // Голосовым становится только OGG с OPUS и одним каналом: https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/audio-messages
    voice: ['audio/ogg', 'audio/mp4'],
    acts: { react: REACT, read: 0, typing: 0 }, act: (x) => act(sql, x), send: (m) => send(sql, m), templates: templatesOf,
    connect: {
      fields: [
        { id: 'appId', name: 'App ID', hint: mark('Число в панели приложения Meta, App settings, Basic'), required: true, pattern: DIGITS, wrong: mark('Здесь только цифры') },
        APP_FIELDS.secret,
        { id: 'phoneId', name: 'Phone number ID', hint: mark('Не сам телефон, а число под ним: WhatsApp, API Setup'), required: true, pattern: DIGITS, wrong: mark('Здесь только цифры, без плюса и пробелов') },
        { id: 'wabaId', name: 'WhatsApp Business Account ID', hint: mark('Там же, рядом с номером'), required: true, pattern: DIGITS, wrong: mark('Здесь только цифры') },
        { id: 'token', name: mark('Ключ доступа'), hint: mark('Access token системного пользователя: длинная строка, начинается с EAA'), secret: true, required: true },
        { id: 'pin', name: mark('PIN номера'), hint: mark('Шесть цифр. Нужен, если номер новый: придумайте и запомните. Если PIN у номера уже есть, впишите его'), secret: true, pattern: '\\d{6}', wrong: mark('Ровно шесть цифр') },
      ],
      unique: 'phoneId', obstacle: httpsLack, guide, check, facts, changed,
    },
  });
}
