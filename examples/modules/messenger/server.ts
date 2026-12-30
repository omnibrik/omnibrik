// Программа модуля «Свой мессенджер». Она стоит на вашем сервере между мессенджером и CRM и ничего о CRM не знает, кроме трёх значений из окружения:
//   CRM_URL      адрес CRM
//   CRM_KEY      ключ со страницы модуля, кнопка «Ключ для программы»
//   CRM_SECRET   секрет подписи с той же страницы
//   MESSENGER_URL, MESSENGER_TOKEN: куда отправлять сообщения и чем мессенджер подтверждает, что это он
// Запуск: node server.ts. Других зависимостей нет, на другом языке будет то же самое.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';

const WORDS = {
  ru: {
    env: 'Не заданы переменные', started: 'Программа модуля работает', sign: 'Подпись не подошла', ticket: 'Билет не подошёл', late: 'Срок билета вышел', stranger: 'Чужой запрос', path: 'Нет такого адреса', large: 'Слишком большой запрос', broken: 'Ошибка программы',
    crm: 'CRM не выполнила запрос', gone: 'Такого чата нет или клиент его удалил', refused: 'Мессенджер не принял сообщение', fine: 'Программа отвечает, ключ CRM подходит', empty: 'Переписки ещё нет',
  },
  en: {
    env: 'These variables are not set', started: 'The module service is running', sign: 'The signature does not match', ticket: 'The ticket does not match', late: 'The ticket has expired', stranger: 'Unknown sender', path: 'No such address', large: 'The request is too large', broken: 'Service error',
    crm: 'The CRM did not complete the request', gone: 'This chat does not exist or the client deleted it', refused: 'The messenger did not accept the message', fine: 'The service is responding and the CRM key works', empty: 'No messages yet',
  },
};
type Word = keyof typeof WORDS.ru;
const words = (lang: unknown) => (lang === 'ru' ? WORDS.ru : WORDS.en);
/** Язык компьютера, на котором программу запускают. Людям в CRM отвечаем на языке из их запроса. */
const own = words(Intl.DateTimeFormat().resolvedOptions().locale.slice(0, 2));

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${own.env}: ${name}`);
  return value;
};
const [CRM_URL, CRM_KEY, MESSENGER_URL, MESSENGER_TOKEN] = ['CRM_URL', 'CRM_KEY', 'MESSENGER_URL', 'MESSENGER_TOKEN'].map(env);
const SECRET = Buffer.from(env('CRM_SECRET').replace(/^whsec_/, ''), 'base64');

const same = (a: string, b: string) => Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** Отказ с причиной. detail: что ответила сама CRM, она уже говорит на языке компании. */
class Refuse extends Error {
  status: number;
  word: Word;
  detail?: string;
  constructor(status: number, word: Word, detail?: string) {
    super(word);
    this.status = status;
    this.word = word;
    this.detail = detail;
  }
}
/** На каком языке отвечать: CRM пишет его и в запрос, и в билет страницы. Мессенджер прочитает по-английски. */
function langOf(body: string, ticket: string): unknown {
  try {
    return JSON.parse(ticket ? Buffer.from(ticket.split('.')[1], 'base64url').toString() : body).lang;
  } catch {
    return null;
  }
}

/** Подпись по правилам standardwebhooks.com: номер, время и тело. Старый запрос не подходит, даже если подпись верна. */
function fromCrm(req: IncomingMessage, body: string) {
  const [id, at] = [String(req.headers['webhook-id']), String(req.headers['webhook-timestamp'])];
  const good = `v1,${createHmac('sha256', SECRET).update(`${id}.${at}.${body}`).digest('base64')}`;
  if (Math.abs(Date.now() / 1000 - Number(at)) > 300 || !String(req.headers['webhook-signature']).split(' ').some((x) => same(x, good))) throw new Refuse(401, 'sign');
  return JSON.parse(body) as { id: string; lang: string; data: Record<string, any> };
}
/** Билет страницы: кто смотрит и какая строка открыта. Обычный JWT HS256. */
function fromTicket(ticket: string) {
  const [head, claims, sign = ''] = ticket.split('.');
  if (!same(sign, createHmac('sha256', SECRET).update(`${head}.${claims}`).digest('base64url'))) throw new Refuse(401, 'ticket');
  const t = JSON.parse(Buffer.from(claims, 'base64url').toString()) as { exp: number; aud: string; object: string; name: string; lang: string };
  if (t.exp * 1000 < Date.now() || t.aud !== 'example.messenger') throw new Refuse(401, 'late');
  return t;
}
async function crm(operation: string, input: object) {
  const r = await fetch(`${CRM_URL}/api/v1/${operation}`, { method: 'POST', headers: { authorization: `Bearer ${CRM_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(input) });
  const reply = await r.json() as any;
  if (!r.ok) throw new Refuse(502, 'crm', reply.error?.message);
  return reply;
}

/** Переписка для панели. В настоящей программе здесь база данных. */
const talks = new Map<string, { at: string; text: string; ours: boolean }[]>();
const keep = (chat: string, text: string, ours: boolean) => void talks.set(chat, [...(talks.get(chat) ?? []), { at: new Date().toISOString(), text, ours }].slice(-100));
/** Уже отправленное: повтор того же запроса не отправит сообщение второй раз. */
const sent = new Map<string, string>();

const routes: Record<string, (req: IncomingMessage, body: string, url: URL) => Promise<object | string>> = {
  // CRM просит отправить сообщение клиенту.
  async 'POST /crm/send'(req, body) {
    const { id, data } = fromCrm(req, body);
    const old = sent.get(id);
    if (old) return { externalId: old };
    const r = await fetch(`${MESSENGER_URL}/send`, { method: 'POST', headers: { authorization: `Bearer ${MESSENGER_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ chat: data.address, text: data.text }) });
    // Ответ 4xx с полем error сотрудник увидит под сообщением, и CRM не станет повторять отправку. Ответ 5xx она повторит.
    if (r.status === 404) throw new Refuse(422, 'gone');
    if (!r.ok) throw new Refuse(503, 'refused');
    const { id: message } = await r.json() as { id: string };
    sent.set(id, message);
    keep(data.address, data.text, true);
    return { externalId: message };
  },
  async 'POST /crm/check'(req, body) {
    const { lang } = fromCrm(req, body);
    await crm('me.get', {});
    return { ok: true, text: words(lang).fine };
  },
  // Мессенджер сообщает, что клиент написал или прочитал. Его адрес: https://ваш-сервер/messenger
  async 'POST /messenger'(req, body) {
    if (!same(String(req.headers['x-token']), MESSENGER_TOKEN)) throw new Refuse(401, 'stranger');
    const m = JSON.parse(body) as { type: 'message' | 'read'; id: string; chat: string; name?: string; text?: string; phone?: string };
    if (m.type === 'read') return crm('channels.status', { channel: 'chat', id: m.id, status: 'read' });
    keep(m.chat, m.text ?? '', false);
    // Повтор с тем же id CRM узнает сама. Подтверждённый телефон связывает диалог с карточкой клиента.
    return crm('channels.receive', { channel: 'chat', address: m.chat, id: m.id, name: m.name ?? '', text: m.text ?? '', ...(m.phone ? { confirmed: { phone: m.phone } } : {}) });
  },
  // Панель в карточке клиента. Страница спрашивает переписку сама, каждый раз со свежим билетом.
  async 'GET /panel'(_req, _body, url) {
    const { lang } = fromTicket(url.searchParams.get('ticket') ?? '');
    return `<!doctype html><meta charset="utf-8"><script src="${CRM_URL}/api/modules/crm-page.js"></script>
<style>body{margin:0;font:15px/1.45 system-ui;color:var(--ink)}p{margin:6px 0;padding:8px 12px;border:1px solid var(--line);border-radius:10px;width:fit-content;max-width:80%;overflow-wrap:anywhere}.ours{margin-left:auto;background:var(--surface)}</style>
<div id="talk"></div><script type="module">
await crm.ready;
const row = await crm.call('rows.get', { row: crm.subject.id });
const chat = Object.values(row.fields).find((v) => typeof v === 'string' && v.startsWith('chat-')) ?? '';
const r = await fetch('/panel/talk?chat=' + encodeURIComponent(chat), { headers: { authorization: 'Ticket ' + await crm.ticket() } });
const list = r.ok ? await r.json() : [];
document.getElementById('talk').replaceChildren(...(list.length ? list.map((m) => Object.assign(document.createElement('p'), { textContent: m.text, className: m.ours ? 'ours' : '' })) : [${JSON.stringify(words(lang).empty)}]));
</script>`;
  },
  async 'GET /panel/talk'(req, _body, url) {
    fromTicket(String(req.headers.authorization).replace(/^Ticket /, ''));
    return talks.get(url.searchParams.get('chat') ?? '') ?? [];
  },
};

export const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  let body = '';
  try {
    const route = routes[`${req.method} ${url.pathname}`];
    if (!route) throw new Refuse(404, 'path');
    for await (const part of req) if ((body += part).length > 1_000_000) throw new Refuse(413, 'large');
    const out = await route(req, body, url);
    // Открывать панель можно только внутри своей CRM.
    if (typeof out === 'string') res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `frame-ancestors ${new URL(CRM_URL).origin}`, 'referrer-policy': 'no-referrer' }).end(out);
    else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  } catch (e) {
    if (!(e instanceof Refuse)) console.error(e);
    const t = words(langOf(body, url.searchParams.get('ticket') ?? String(req.headers.authorization ?? '').replace(/^Ticket /, '')));
    res.writeHead(e instanceof Refuse ? e.status : 500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: e instanceof Refuse ? (e.detail ?? t[e.word]) : t.broken }));
  }
});
server.listen(Number(process.env.PORT ?? 8080), () => console.log(own.started));
