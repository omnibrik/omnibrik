// Адрес /api/hook/<токен>: сюда пишет чужой сервис. Входа у него нет, поэтому открывает адрес случайная часть, а частота и размер ограничены.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Json } from '@crm/shared/fields';
import type { HookMessage } from '@crm/shared/hook';
import { phrase, type Phrase, tr } from '@crm/shared/i18n';
import type { HookStart } from '@crm/shared/process';
import { AppError, bad, missing } from '../../../core/errors.ts';
import { openSecret, readable, secretPrint } from '../../../core/security.ts';
import type { Sql } from '../../../db.ts';
import { published, type Published } from '../defs.ts';
import { guard, linkTeam, tokenOf } from '../public.ts';
import { writeLog } from './log.ts';
import { messageOf, parseBody, rawOf } from './parse.ts';
import { keepProbe, keepSample } from './sample.ts';
import { sameWord, signNames, wrongSender } from './sign.ts';
import { acceptMessage, hookStart, whyFailed } from './take.ts';

/** Столько же принимал этот адрес всегда. */
const LIMIT = 4 * 1024 * 1024;

interface Door {
  processId: string;
  /** Работающий процесс. null: адрес пока только ловит пробное сообщение. */
  p: Published | null;
  waits: boolean;
}
async function find(sql: Sql, link: string): Promise<Door> {
  const [l] = await sql<{ process_id: string; active: boolean; waits: boolean | null; draft: string }[]>`select l.process_id, l.active, s.waits_until > now() as waits, p.draft -> 'start' ->> 'kind' as draft from process_links l join processes p on p.id = l.process_id
    left join hook_samples s on s.process_id = l.process_id where l.token = ${link} and p.archived_at is null`;
  const live = l?.active ? await published(sql, l.process_id) : null;
  const p = live && !live.isBlock && live.def.start.kind === 'webhook' ? live : null;
  const waits = !!l?.waits && l.draft === 'webhook';
  if (!p && !waits) throw missing('Эта ссылка больше не работает');
  return { processId: l.process_id, p, waits };
}
async function secretOf(sql: Sql, name: string): Promise<string | null> {
  const [s] = await sql<{ value: Buffer }[]>`select value from secrets where name = ${name}`;
  return s && readable(s.value) ? openSecret(s.value) : null;
}
const NO_SECRET = (name: string): Phrase => phrase('Проверить отправителя нельзя: секрета «{name}» нет в настройках', { name });

/** Ответ на проверку адреса. Страницей он не станет: браузер в нём ничего не выполнит. */
const say = (res: FastifyReply, text: string): FastifyReply => res.header('content-security-policy', "sandbox; default-src 'none'").type('text/plain; charset=utf-8').send(text.slice(0, 2000));
const first = (v: unknown): string | null => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : null);

export default async function hookDoor(app: FastifyInstance): Promise<void> {
  const sql = app.sql;
  /** Отказ в журнале. Само сообщение не хранится: неизвестно, кто его прислал. */
  const refuse = (p: Published, why: Phrase, size: number) => writeLog(sql, p, { state: 'refused', why, detail: null, message: null, digest: secretPrint(`refused\n${JSON.stringify(why)}`), size });

  async function come(req: FastifyRequest, res: FastifyReply): Promise<unknown> {
    const link = tokenOf(req);
    const door = await find(sql, link);
    const { p } = door;
    const start: HookStart = p ? hookStart(p.def) : { kind: 'webhook' };
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const query = (req.query ?? {}) as Record<string, unknown>;
    let body: Json | undefined;
    let broken: unknown;
    try {
      body = await parseBody(raw, String(req.headers['content-type'] ?? '').toLowerCase().trim() || '');
      if (!raw.length && !(start.take?.length && Object.keys(query).length)) throw bad('Сообщение пришло пустым. Пришлите JSON с полями формы');
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      broken = e;
    }
    let wrong: Phrase | null = null;
    if (start.sign) {
      const secret = await secretOf(sql, start.sign.secret);
      wrong = secret === null ? NO_SECRET(start.sign.secret) : wrongSender(start.sign, secret, { raw, headers: req.headers, query, body });
    }
    const whole = withoutWord(body ?? {}, start);
    const m: HookMessage = { ...messageOf(whole, req.headers, query, signNames(start.sign)), ...(broken ? { raw: rawOf(raw) } : {}) };
    if (door.waits && body !== undefined && raw.length + Object.keys(query).length > 0) await keepSample(sql, door.processId, m, { own: !p, signed: start.sign ? (wrong ? 'wrong' : 'ok') : null });
    if (!p) {
      if (broken) throw broken;
      return { ok: true, result: 'sample' };
    }
    if (wrong) {
      await refuse(p, wrong, raw.length);
      throw new AppError(401, 'signature', 'Подпись не подходит');
    }
    // Slack проверяет адрес таким же POST: https://docs.slack.dev/reference/events/url_verification
    const own = typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {};
    if (start.check?.echo && own.type === 'url_verification' && typeof own[start.check.echo] === 'string') return say(res, own[start.check.echo] as string);

    const entry = { message: m, digest: secretPrint(`${JSON.stringify(m.query)}\n${raw.toString('base64')}`), size: raw.length };
    try {
      if (broken) throw broken;
      const done = await acceptMessage(sql, p, m, { link, entry, teamId: linkTeam(p) });
      return done.state === 'taken' ? { ok: true } : { ok: true, result: done.state };
    } catch (e) {
      await writeLog(sql, p, { ...entry, state: 'failed', ...whyFailed(p.def, e) }).catch((x: unknown) => console.error(tr('Журнал сообщений сервиса:'), x));
      throw e;
    }
  }

  /** Сервис спрашивает, наш ли это адрес, прежде чем слать на него сообщения. */
  async function probe(req: FastifyRequest, res: FastifyReply): Promise<unknown> {
    const door = await find(sql, tokenOf(req));
    const query = (req.query ?? {}) as Record<string, unknown>;
    const check = door.p ? hookStart(door.p.def).check : null;
    if (check) {
      if (check.word) {
        const secret = await secretOf(sql, check.word.secret);
        if (secret === null || !sameAs(query[check.word.name], secret)) {
          await refuse(door.p!, secret === null ? NO_SECRET(check.word.secret) : phrase('Сервис проверял адрес, но прислал другое слово проверки'), 0);
          throw new AppError(403, 'signature', 'Слово проверки не подходит');
        }
      }
      if (check.echo === null) return say(res, 'ok');
      const text = first(query[check.echo]);
      if (text === null) throw bad(tr('В адресе нет значения «{name}»', { name: check.echo }));
      return say(res, text);
    }
    if (!door.waits) throw new AppError(404, 'missing', 'Такого адреса нет');
    // Пока человек настраивает, проверку проходим сами, иначе сервис не даст сохранить адрес. Что именно он спросил, увидит человек.
    const names = Object.keys(query);
    const echo = names.find((n) => /(^|[._-])challenge$/i.test(n) && first(query[n]) !== null) ?? null;
    await keepProbe(sql, door.processId, { echo, word: names.find((n) => /verify[._-]?token$/i.test(n)) ?? null });
    return say(res, echo ? first(query[echo])! : 'ok');
  }

  // Подпись считается от тела ровно в том виде, в каком его прислали, поэтому здесь оно не разбирается заранее.
  await app.register(async (own) => {
    own.removeAllContentTypeParsers();
    own.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: LIMIT }, (_req, body, done) => done(null, body));
    own.post('/hook/:token', { config: { public: true }, preHandler: guard('hook', 120, 120), bodyLimit: LIMIT }, come);
    own.get('/hook/:token', { config: { public: true }, preHandler: guard('hook-check', 60, 60) }, probe);
  });
}
const sameAs = (sent: unknown, secret: string): boolean => { const s = first(sent); return s !== null && sameWord(s, secret); };
/** Секретное слово, которое приходит внутри сообщения, дальше приёма не идёт. */
const withoutWord = (body: Json, start: HookStart): Json =>
  start.sign?.way === 'word' && start.sign.in === 'body' && typeof body === 'object' && body !== null && !Array.isArray(body) ? Object.fromEntries(Object.entries(body).filter(([k]) => k !== (start.sign as { name: string }).name.trim())) : body;
