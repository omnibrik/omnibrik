// Свои источники курсов: цена одной валюты в другой из JSON по адресу. Подходит любая биржа, с которой у компании есть договор.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { read } from '../../core/read.ts';
import { parseNumber } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { can } from '@crm/shared/rights';
import { need, type SessionUser } from '../../core/access.ts';
import { bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit } from '../../core/events.ts';
import { openSecret } from '../../core/security.ts';
import type { Db } from '../../db.ts';
import { pickPath, sendHttp } from '../engine/http.ts';
import { changed, code, idParam, title } from './common.ts';

export interface Source {
  id: string;
  name: string;
  /** Чья цена и в какой валюте. */
  base: string;
  quote: string;
  url: string;
  path: string;
  everyMinutes: number;
  /** Заголовок с секретом: имя, вид значения с {{secret}} и имя секрета из настроек. */
  header: string | null;
  headerValue: string | null;
  secret: string | null;
}
const toSource = (s: any): Source => ({ id: s.id, name: s.name, base: s.base, quote: s.quote, url: s.url, path: s.path, everyMinutes: s.every_minutes, header: s.header, headerValue: s.header_value, secret: s.secret });
export const loadSources = async (db: Db, ids?: string[]): Promise<Source[]> =>
  (await db`select * from rate_sources where archived_at is null ${ids ? db`and id::text = any(${ids})` : db``} order by created_at, id`).map(toSource);

const SECRET = /\{\{\s*secret\s*\}\}/g;
/** Опрашивает источник. Ничего не пишет. Секрет из ответа вычищается: его показывают человеку. */
export async function askSource(db: Db, s: Pick<Source, 'url' | 'path' | 'header' | 'headerValue' | 'secret'>): Promise<{ status: number; text: string; value: number | null; problem: string | null }> {
  let secret = '';
  if (s.secret) {
    const [found] = await db<{ value: Uint8Array }[]>`select value from secrets where name = ${s.secret}`;
    if (!found) throw missing(tr('Секрета «{name}» нет в настройках', { name: s.secret }));
    secret = openSecret(found.value);
  }
  const reply = await sendHttp({ method: 'GET', url: s.url, headers: s.header && s.headerValue ? [{ name: s.header, value: s.headerValue.replace(SECRET, () => secret) }] : [] });
  const text = secret ? [...new Set([secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)])].reduce((t, x) => t.replaceAll(x, '•••'), reply.text) : reply.text;
  const answer = (problem: string | null, value: number | null = null) => ({ status: reply.status, text, value, problem });
  if (reply.status === 429) return answer(tr('Источник просит обращаться реже'));
  if (reply.status >= 300 && reply.status < 400) return answer(tr('Источник перенаправляет на другой адрес. Укажите конечный'));
  if (reply.status !== 200) return answer(tr('Источник ответил ошибкой {status}', { status: String(reply.status) }));
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return answer(tr('Ответ источника не похож на JSON'));
  }
  const raw = pickPath(json, s.path);
  if (raw === undefined) return answer(lost(json, s.path));
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? parseNumber(raw) : null;
  if (value === null || !(value > 0) || !Number.isFinite(value)) return answer(tr('По пути «{path}» лежит не курс: {found}', { path: s.path, found: JSON.stringify(raw).slice(0, 80) }));
  return answer(null, value);
}
/** Подсказывает, где путь оборвался и что там есть. */
function lost(json: unknown, path: string): string {
  const keys = path.split('.');
  let n = 0;
  while (n < keys.length && pickPath(json, keys.slice(0, n + 1).join('.')) !== undefined) n++;
  const at = n ? pickPath(json, keys.slice(0, n).join('.')) : json;
  const has = typeof at === 'object' && at !== null ? Object.keys(at).slice(0, 12).join(', ') : '';
  if (!has) return tr('Пути «{path}» в ответе нет', { path });
  return n ? tr('Пути «{path}» в ответе нет. Внутри «{at}» есть: {has}', { path, at: keys.slice(0, n).join('.'), has }) : tr('Пути «{path}» в ответе нет. В начале ответа есть: {has}', { path, has });
}

const request = z.object({
  url: z.string().trim().max(2000, 'Слишком длинный адрес').regex(/^https?:\/\/[^\s/]+/i, 'Адрес начинается с https://'),
  path: z.string().trim().min(1, 'Напишите путь к числу, например data.price').max(300),
  header: z.string().trim().max(100).nullable(), headerValue: z.string().trim().max(500).nullable(), secret: z.string().trim().max(60).nullable(),
});
const body = request.extend({ name: title(60), base: code, quote: code, everyMinutes: z.number().int().min(1, 'Не чаще раза в минуту').max(1440, 'Не реже раза в день') });
type Body = z.infer<typeof body>;

export default async function rateSources(app: FastifyInstance) {
  const { sql } = app;

  /** Приводит заголовок к одному виду и проверяет, вправе ли человек отправить секрет на этот адрес. */
  const settle = <T extends z.infer<typeof request>>(u: SessionUser, b: T, old?: Source): T => {
    if (!b.secret) {
      if (b.headerValue?.match(SECRET)) throw bad('В заголовок вставлен секрет, но какой именно, не выбрано', { secret: 'Выберите секрет' });
      return b.header && b.headerValue ? b : { ...b, header: null, headerValue: null };
    }
    const next = { ...b, header: b.header || 'Authorization', headerValue: b.headerValue || '{{secret}}' };
    if (!next.headerValue.match(SECRET)) throw bad('Покажите в значении заголовка место секрета: {{secret}}', { headerValue: 'Например: Bearer {{secret}}' });
    // Иначе настройщик финансов выведал бы чужой ключ, отправив его на свой адрес.
    const same = old && (['url', 'header', 'headerValue', 'secret'] as const).every((k) => old[k] === next[k]);
    if (!same && !can(u.access, 'settings')) throw forbidden('Подключить к источнику секрет может сотрудник с правом «Менять настройки системы, секреты и копии»');
    return next;
  };
  const check = async (tx: Db, b: Body, id: string | null) => {
    if (b.base === b.quote) throw bad('Выберите две разные валюты', { quote: 'Не та же, что первая' });
    const [twin] = await tx`select 1 from rate_sources where archived_at is null and lower(name) = lower(${b.name}) and id is distinct from ${id}`;
    if (twin) throw conflict(tr('Источник «{name}» уже есть', { name: b.name }));
  };
  const columns = (b: Body) => ({ name: b.name, base: b.base, quote: b.quote, url: b.url, path: b.path, every_minutes: b.everyMinutes, header: b.header, header_value: b.headerValue, secret: b.secret });
  /** Наборы с этим источником сразу спрашивают его заново. */
  const wake = (tx: Db, id: string) => tx`update rate_sets set next_at = now() where ${id} = any(sources) and archived_at is null`;
  /** Адрес может содержать ключ, поэтому в журнал уходит только хост. */
  const trace = (b: Body) => ({ ...columns(b), url: new URL(b.url).host });

  app.get('/finance/rate-sources', async (req) => {
    const u = need(req, 'finance_settings');
    const list = await sql`select s.*, array(select name from rate_sets r where s.id::text = any(r.sources) and r.archived_at is null) as used from rate_sources s order by s.archived_at nulls first, s.created_at`;
    return {
      sources: list.map((s) => ({ ...toSource(s), usedBy: s.used, archived: !!s.archived_at })),
      /** Имена секретов видит тот, кто ими управляет. */
      secrets: can(u.access, 'settings') ? (await sql`select name from secrets order by name`).map((s) => s.name) : null,
    };
  });
  app.post('/finance/rate-sources', async (req) => {
    const u = need(req, 'finance_settings');
    const b = settle(u, read(body.partial({ header: true, headerValue: true, secret: true, everyMinutes: true }).transform((x): Body => ({ ...x, header: x.header ?? null, headerValue: x.headerValue ?? null, secret: x.secret ?? null, everyMinutes: x.everyMinutes ?? 5 })), req.body));
    return sql.begin(async (tx) => {
      await check(tx, b, null);
      const [r] = await tx<{ id: string }[]>`insert into rate_sources ${tx(columns(b))} returning id`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'rate_source', entityId: r.id, title: b.name, data: trace(b) });
      await changed(tx);
      return { id: r.id };
    });
  });
  app.patch('/finance/rate-sources/:id', async (req) => {
    const u = need(req, 'finance_settings');
    const { id } = read(idParam, req.params);
    const b = read(body.partial(), req.body);
    await sql.begin(async (tx) => {
      const [row] = await tx`select * from rate_sources where id = ${id} and archived_at is null for update`;
      if (!row) throw missing('Такого источника нет');
      const { id: _, ...old } = toSource(row);
      const next = settle(u, { ...old, ...b }, toSource(row));
      await check(tx, next, id);
      await tx`update rate_sources set ${tx(columns(next))} where id = ${id}`;
      await wake(tx, id);
      await audit(tx, { userId: u.id, action: 'change', entity: 'rate_source', entityId: id, title: next.name, data: { before: trace(old), after: trace(next) } });
      await changed(tx);
    });
    return { ok: true };
  });
  for (const act of ['archive', 'restore'] as const) {
    app.post(`/finance/rate-sources/:id/${act}`, async (req) => {
      const u = need(req, 'finance_settings');
      const { id } = read(idParam, req.params);
      await sql.begin(async (tx) => {
        const [s] = await tx`select name from rate_sources where id = ${id} for update`;
        if (!s) throw missing('Такого источника нет');
        if (act === 'archive') {
          const [used] = await tx`select name from rate_sets where ${id} = any(sources) and archived_at is null limit 1`;
          if (used) throw conflict(tr('Из этого источника берёт курс набор «{name}». Сначала уберите источник из него', { name: used.name }));
        } else {
          const [twin] = await tx`select 1 from rate_sources where archived_at is null and lower(name) = lower(${s.name}) and id <> ${id}`;
          if (twin) throw conflict(tr('Источник «{name}» уже есть', { name: s.name }));
        }
        await tx`update rate_sources set archived_at = ${act === 'archive' ? tx`now()` : null} where id = ${id}`;
        await audit(tx, { userId: u.id, action: act, entity: 'rate_source', entityId: id, title: s.name });
        await changed(tx);
      });
      return { ok: true };
    });
  }
  /** Кнопка «Проверить»: настоящий запрос по ещё не сохранённым настройкам. id: сохранённый источник, чей секрет уже подключён. */
  app.post('/finance/rate-sources/test', async (req) => {
    const u = need(req, 'finance_settings');
    const b = read(request.partial({ header: true, headerValue: true, secret: true }).extend({ id: z.guid().optional() }), req.body);
    const [old] = b.id ? await loadSources(sql, [b.id]) : [];
    const r = await askSource(sql, settle(u, { ...b, header: b.header ?? null, headerValue: b.headerValue ?? null, secret: b.secret ?? null }, old));
    return { ...r, text: r.text.slice(0, 5000) };
  });
}
