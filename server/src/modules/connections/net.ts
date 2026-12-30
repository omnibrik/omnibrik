// Единственный выход этой части в сеть. Им пользуются клиент MCP, вход через сервис и поставщик ИИ, поэтому правила у всех одни:
// внутренние адреса закрыты, адрес проверяется до соединения и на каждом перенаправлении, ответ не бесконечный.
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { Readable, Transform } from 'node:stream';
import { live, tr } from '@crm/shared/i18n';
import { config } from '../../config.ts';
import { AppError, bad } from '../../core/errors.ts';
import { needOutside } from '../../core/outside.ts';
import { network } from '../engine/http.ts';

const MAX_ANSWER = 8 * 1024 * 1024;
const MAX_TIME = 10 * 60_000;

const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
/** Адрес разрешён файлом настроек сервера. */
export function isInner(url: URL): boolean {
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return config.innerHosts.includes(url.host.toLowerCase()) || config.innerHosts.includes(`${hostOf(url)}:${port}`) || (!url.port && config.innerHosts.includes(hostOf(url)));
}
/** Проверяет адрес, который вписал человек или прислал сервис. */
export function needUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw bad('Неверный адрес сервиса', { url: 'Адрес начинается с https://' });
  }
  if (url.username || url.password) throw bad('Логин и пароль в адресе не поддерживаются', { url: 'Уберите логин и пароль' });
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isInner(url))) {
    // По открытому http ключ прочитал бы любой, кто стоит между серверами.
    throw bad('Адрес сервиса должен начинаться с https://. Для сервера внутри своей сети его адрес добавляют в файл настроек сервера, CRM_INNER_HOSTS', { url: 'Нужен адрес с https://' });
  }
  return url;
}

/** Куда можно подключиться. Возвращает проверенный адрес: второй ответ DNS мог бы увести внутрь сети. */
async function place(url: URL): Promise<{ address: string; family: number }> {
  const host = hostOf(url);
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await network.resolve(host);
  // Имя с несколькими адресами отклоняется, если хотя бы один из них внутренний.
  if (!found.length || (!isInner(url) && found.some((x) => network.isInternal(x.address)))) throw bad('Адрес ведёт во внутреннюю сеть, запросы туда запрещены', { url: 'Этот адрес закрыт' });
  return found.find((x) => x.family === 4) ?? found[0];
}

const CODES: Record<string, string> = live({
  ENOTFOUND: 'адрес не найден', EAI_AGAIN: 'адрес не найден', ECONNREFUSED: 'сервис не принимает соединения', ECONNRESET: 'сервис оборвал соединение', ETIMEDOUT: 'сервис не отвечает',
  EHOSTUNREACH: 'сервис недоступен', ENETUNREACH: 'сервис недоступен', CERT_HAS_EXPIRED: 'у сервиса просрочен сертификат', DEPTH_ZERO_SELF_SIGNED_CERT: 'у сервиса недоверенный сертификат',
});

/** Замена fetch. Перенаправлений сама не выполняет: каждый новый адрес проходит те же проверки. max: сколько байт принять. */
export async function safeFetch(input: string | URL | Request, init?: RequestInit, max = MAX_ANSWER): Promise<Response> {
  needOutside();
  const req = new Request(input, { ...init, redirect: 'manual' });
  const url = needUrl(req.url);
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(MAX_TIME)]);
  const body = req.method === 'GET' || req.method === 'HEAD' ? null : Buffer.from(await req.arrayBuffer());
  const headers: Record<string, string> = { ...Object.fromEntries(req.headers), 'accept-encoding': 'identity', host: url.host, ...(body?.length ? { 'content-length': String(body.length) } : {}) };
  delete headers.connection;
  delete headers['transfer-encoding'];
  try {
    const { address, family } = await place(url);
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const secure = url.protocol === 'https:';
      const out = (secure ? https : http).request({
        host: address, family, port: url.port || (secure ? 443 : 80), path: url.pathname + url.search, method: req.method, headers, agent: false, signal, ...(secure && !isIP(hostOf(url)) ? { servername: hostOf(url) } : {}),
      });
      out.on('error', reject);
      out.on('response', resolve);
      out.end(body?.length ? body : undefined);
    });
    const status = res.statusCode ?? 502;
    const got = new Headers();
    for (let i = 0; i < res.rawHeaders.length; i += 2) got.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
    if (status === 204 || status === 205 || status === 304 || req.method === 'HEAD') {
      res.resume();
      return new Response(null, { status, headers: got });
    }
    let size = 0;
    const limited = res.pipe(new Transform({
      transform(part: Buffer, _enc, done) {
        size += part.length;
        if (size <= max) return done(null, part);
        res.destroy();
        done(bad(tr('Ответ сервиса больше {n} МБ', { n: Math.round(max / 1024 / 1024) })));
      },
    }));
    res.on('error', (e) => limited.destroy(e));
    return new Response(Readable.toWeb(limited) as ReadableStream<Uint8Array>, { status, headers: got });
  } catch (e) {
    if (e instanceof AppError || signal.aborted) throw e;
    const code = String((e as { code?: string }).code ?? '');
    throw bad(tr('Не удалось связаться с сервисом: {why}', { why: tr(CODES[code] ?? (code ? 'ошибка сети' : 'неизвестная ошибка')) }));
  }
}

/**
 * Готовый fetch для чужой библиотеки: она оборачивает ошибки в свои, а человеку нужна первая причина.
 * problem: что помешало; null, если до сервиса дошли.
 */
export function openNet(): { fetch: typeof fetch; problem: () => AppError | null } {
  let problem: AppError | null = null;
  return {
    problem: () => problem,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      try {
        return await safeFetch(input, init);
      } catch (e) {
        if (e instanceof AppError) problem = e;
        throw e;
      }
    }) as typeof fetch,
  };
}

/** Чужой текст в ответе человеку: без наших ключей и не длиннее разумного. */
export function clean(text: string, secrets: (string | null | undefined)[], max = 300): string {
  let out = text;
  for (const s of secrets) if (s && s.length > 3) for (const x of new Set([s, encodeURIComponent(s), JSON.stringify(s).slice(1, -1)])) out = out.replaceAll(x, '•••');
  out = out.replace(/\s+/g, ' ').trim();
  return out.length > max ? `${out.slice(0, max)}…` : out;
}
