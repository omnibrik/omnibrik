// Запросы к серверам Meta: https://developers.facebook.com/documentation/graph-api. Ключ уходит только в заголовке и только на свой сервер, а в ошибки не попадает.
import { mark, tr } from '@crm/shared/i18n';
import { config } from '../../config.ts';

const VERSION = 'v27.0';
export type Host = 'meta' | 'instagram';
export const hostOf = (h: Host): string => (h === 'meta' ? config.metaApi : config.instagramApi);

export class MetaError extends Error {
  /** Код Meta. 0: до ответа не дошло. */
  code: number;
  subcode: number;
  status: number;
  /** Соединение оборвалось, и неизвестно, выполнен ли запрос. */
  unsure: boolean;
  constructor(message: string, o: { code?: number; subcode?: number; status?: number; unsure?: boolean } = {}) {
    super(message);
    [this.code, this.subcode, this.status, this.unsure] = [o.code ?? 0, o.subcode ?? 0, o.status ?? 0, o.unsure ?? false];
  }
}
/** Ключи Meta начинаются с EAA и IGAA: в чужом тексте ошибки им не место. */
export const withoutKeys = (text: string, token = ''): string => (token.length > 5 ? text.replaceAll(token, '•••') : text).replace(/\b(EAA|IGAA|IGQ)[\w-]{10,}/g, '•••').replace(/\b\d{6,}\|[\w-]{6,}/g, '•••');

export interface Ask {
  host?: Host;
  token: string;
  method?: 'GET' | 'POST' | 'DELETE';
  query?: Record<string, string>;
  body?: Record<string, unknown> | FormData;
  seconds?: number;
  /** Остановить запрос раньше. */
  signal?: AbortSignal;
  /** Адрес без номера версии. */
  plain?: boolean;
}
interface Reply {
  error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string; error_data?: { details?: string } };
}
export async function graph<T = Record<string, unknown>>(path: string, o: Ask): Promise<T> {
  const url = new URL(`${hostOf(o.host ?? 'meta')}/${o.plain ? '' : `${VERSION}/`}${path.replace(/^\//, '')}`);
  for (const [k, v] of Object.entries(o.query ?? {})) url.searchParams.set(k, v);
  const form = o.body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(url, {
      method: o.method ?? (o.body ? 'POST' : 'GET'), redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(Math.ceil((o.seconds ?? 30) * 1000)), ...(o.signal ? [o.signal] : [])]),
      headers: { authorization: `Bearer ${o.token}`, ...(o.body && !form ? { 'content-type': 'application/json' } : {}) }, ...(o.body ? { body: form ? (o.body as FormData) : JSON.stringify(o.body) } : {}),
    });
  } catch (e) {
    // До сервера не достучались вовсе: повторить безопасно. Во всех остальных случаях запрос мог дойти.
    const why = (e as { cause?: { code?: string } }).cause?.code ?? '';
    throw new MetaError(tr('Нет связи с сервером Meta'), { unsure: !['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(why) });
  }
  const text = await res.text().catch(() => '');
  let body: (T & Reply) | null = null;
  try {
    body = JSON.parse(text) as T & Reply;
  } catch {
    // Не JSON: сбой на стороне сервиса, разбирать нечего.
  }
  if (res.ok && body && !body.error) return body;
  const e = body?.error;
  const said = [e?.error_user_msg ?? e?.message, e?.error_data?.details].filter(Boolean).join('. ');
  throw new MetaError(withoutKeys(said || tr('Meta ответила ошибкой {n}', { n: res.status }), o.token).slice(0, 400), { code: e?.code, subcode: e?.error_subcode, status: res.status, unsure: !e && res.status >= 500 });
}
/** Списки Meta отдаёт страницами. */
export async function graphAll<T>(path: string, o: Ask, pages = 10): Promise<T[]> {
  const out: T[] = [];
  let after: string | undefined;
  for (let i = 0; i < pages; i++) {
    const r = await graph<{ data?: T[]; paging?: { next?: string; cursors?: { after?: string } } }>(path, { ...o, query: { ...o.query, ...(after ? { after } : {}) } });
    out.push(...(r.data ?? []));
    after = r.paging?.cursors?.after;
    if (!r.paging?.next || !after) break;
  }
  return out;
}

/** Файлы Meta отдаёт с отдельных адресов. Ключ туда уходит, только если это её сервер. */
export function isMeta(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  if ([config.metaApi, config.instagramApi].some((x) => u.origin === new URL(x).origin)) return true;
  return u.protocol === 'https:' && /(^|\.)(facebook\.com|fbcdn\.net|fbsbx\.com|instagram\.com|cdninstagram\.com|whatsapp\.net)$/i.test(u.hostname);
}

// ——— Что ответить человеку ———

export interface Reason {
  text: string;
  /** Секунд до новой попытки. */
  retry?: number;
  /** Виновато подключение, а не это сообщение: остальные тоже подождут. */
  broken?: boolean;
  /** Повторять это сообщение бесполезно. */
  fatal?: boolean;
  /** Какое поле подключения исправлять. */
  at?: string;
}
type Rule = Omit<Reason, 'text'> & { codes: (number | string)[]; text: string };
/** «код» или «код:подкод». https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes и …/messenger-platform/error-codes */
const COMMON: Rule[] = [
  { codes: [190], broken: true, retry: 600, at: 'token', text: mark('Ключ доступа больше не действует. Создайте новый и впишите его в «Настройках», «Каналы»') },
  { codes: [368], broken: true, retry: 1800, text: mark('Meta временно ограничила этот аккаунт. Посмотрите в Meta Business Suite, что она просит исправить') },
  { codes: [4, 17, 32, 613, 80007, 130429], retry: 60, text: mark('Meta просит отправлять реже. CRM продолжит через минуту') },
  { codes: [1, 2, 131000, 131016, 133004], text: mark('У Meta временный сбой. CRM попробует ещё раз') },
];
const WHATSAPP: Rule[] = [
  { codes: [0, 3, 10, 131005], broken: true, retry: 600, at: 'token', text: mark('Ключу не хватает прав. Создайте новый с правами whatsapp_business_messaging и whatsapp_business_management и впишите его') },
  { codes: [131031], broken: true, retry: 1800, text: mark('Meta заблокировала этот аккаунт WhatsApp Business. Откройте WhatsApp Manager и посмотрите, что она просит исправить') },
  { codes: [131042], broken: true, retry: 1800, text: mark('Meta не может взять оплату. Проверьте способ оплаты у аккаунта WhatsApp Business в Meta') },
  { codes: [131045, 133010], broken: true, retry: 1800, at: 'pin', text: mark('Номер не зарегистрирован для отправки. Впишите PIN из шести цифр и нажмите «Проверить»: CRM зарегистрирует его') },
  { codes: [131026], fatal: true, text: mark('Сообщение не доставить: у человека нет WhatsApp, стоит старая версия или он не принял новые условия') },
  { codes: [131021], fatal: true, text: mark('Это ваш же номер: написать самому себе нельзя') },
  { codes: [131030], fatal: true, text: mark('Это тестовый номер Meta, и он пишет только людям из списка получателей. Добавьте человека в список в панели Meta или подключите свой номер') },
  { codes: [131047], fatal: true, text: mark('Прошло больше 24 часов с сообщения клиента. Отправьте одобренный шаблон') },
  { codes: [131049, 130472], fatal: true, text: mark('Meta не доставила этот рекламный шаблон: человек уже получил их достаточно. Через день можно попробовать снова') },
  { codes: [131050], fatal: true, text: mark('Клиент отказался от рекламных сообщений вашей компании') },
  { codes: [131037], broken: true, retry: 1800, text: mark('Meta ещё не одобрила имя, под которым пишет этот номер. Проверьте его в WhatsApp Manager') },
  { codes: [131051, 131052, 131053], fatal: true, text: mark('Meta не приняла файл: такой вид или размер не подходит WhatsApp') },
  { codes: [131048], retry: 1800, text: mark('Meta ограничила отправку с этого номера: на его сообщения жалуются. Сообщение подождёт') },
  { codes: [131056], retry: 10, text: mark('Этому человеку пишут слишком часто. Сообщение уйдёт чуть позже') },
  { codes: [132000, 132012, 132018], fatal: true, text: mark('Шаблон изменился, и подстановки к нему не подошли. Нажмите у подключения «Проверить»: список шаблонов обновится') },
  { codes: [132001], fatal: true, text: mark('Такого одобренного шаблона у Meta больше нет') },
  { codes: [132005, 132007], fatal: true, text: mark('Meta не приняла текст шаблона с этими подстановками. Сократите их') },
  { codes: [132015, 132016], fatal: true, text: mark('Meta остановила этот шаблон: на него жаловались или его редко открывают') },
];
const INSTAGRAM: Rule[] = [
  { codes: ['10:2534022', '10:2018278', '10:2018065'], fatal: true, text: mark('Прошло больше 24 часов с сообщения клиента, и Instagram ответ не примет. Напишите из приложения или дождитесь его сообщения') },
  { codes: ['10:2534037', '100:2534037', '10:2018300'], fatal: true, text: mark('Этот разговор сейчас ведёт другое приложение Meta. Отключите его в Meta Business Suite или ответьте там') },
  { codes: ['200:2534041'], broken: true, retry: 600, text: mark('В аккаунте Instagram выключен доступ к сообщениям. Включите его в приложении: настройки, сообщения, «Разрешить доступ к сообщениям»') },
  { codes: ['100:2534029', '10:1893063'], broken: true, retry: 1800, text: mark('Meta ограничила отправку сообщений этому аккаунту. Посмотрите в Meta Business Suite, что она просит исправить') },
  { codes: [551, '200:1545041', '10:2018108'], fatal: true, text: mark('Этот человек сейчас не принимает сообщения от вас') },
  { codes: ['100:2534014', '100:2018001'], fatal: true, text: mark('Instagram не находит этого человека: он удалил аккаунт или закрыл переписку') },
  { codes: ['100:2018008', '100:2018047', '100:2018109', '100:2018294', '100:2534015'], fatal: true, text: mark('Instagram не смог забрать файл. Проверьте, что CRM открыта по https и файл подходит: картинка, видео, звук или PDF') },
  { codes: [3, 10, 200], broken: true, retry: 600, at: 'token', text: mark('Ключу не хватает прав на сообщения, или Meta ещё не проверила приложение. До проверки отвечать можно только людям, добавленным в приложение') },
];
export function explain(e: MetaError, channel: 'whatsapp' | 'instagram'): Reason {
  const rules = [...(channel === 'whatsapp' ? WHATSAPP : INSTAGRAM), ...COMMON];
  const rule = e.status || e.code ? (rules.find((r) => r.codes.includes(`${e.code}:${e.subcode}`)) ?? rules.find((r) => r.codes.includes(e.code) && !(e.code === 0 && !e.status))) : undefined;
  if (rule) return { ...rule, text: tr(rule.text) };
  if (e.unsure) return { fatal: true, text: tr('Связь прервалась во время отправки, и неизвестно, дошло ли сообщение. Проверьте и нажмите «Повторить»') };
  // Прав не хватает и у кодов от 200 до 299.
  if (channel === 'whatsapp' && e.code >= 200 && e.code < 300) return explain(new MetaError(e.message, { code: 10, status: e.status }), channel);
  // Незнакомую ошибку показываем словами Meta. Телефон клиента в ней увидели бы и те, от кого он скрыт.
  return { text: e.message.replace(/\+?\d[\d\s().-]{6,}\d/g, '•••'), fatal: !!e.code && e.status < 500 };
}
