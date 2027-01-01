// Настройка старта «Из другого сервиса»: поймать пробное сообщение, посмотреть, что из него получится, журнал и повтор.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { HookEntry, HookEntryFull, HookPreview, HookView } from '@crm/shared/builder';
import { isSpoiled } from '@crm/shared/hook';
import { tr } from '@crm/shared/i18n';
import { me } from '../../../core/access.ts';
import { coverRoutes } from '../../../core/coverage.ts';
import { AppError, bad, conflict, missing } from '../../../core/errors.ts';
import { audit } from '../../../core/events.ts';
import { read } from '../../../core/read.ts';
import { newToken } from '../../../core/security.ts';
import { published } from '../defs.ts';
import { linkTeam } from '../public.ts';
import { LOG_MARK, openMessage, writeLog } from './log.ts';
import { messageOf, parseBody } from './parse.ts';
import { dropSample, hookProcess, listLog, needHook, openLog, putSample, readView, tryHook, waitSample } from './sample.ts';
import { acceptMessage, AlreadyAgain, hookStart as startOf, whyFailed } from './take.ts';
import { hookForm, hookStart } from '../../processes/schema.ts';
import './ops.ts';

const uuid = z.guid('Не найдено');
const one = z.object({ id: uuid });
const entry = one.extend({ n: z.coerce.number().int().positive() });
const PASTE = 1024 * 1024;
/** Тела у сообщения нет, всё пришло в адресе. Без сопоставления брать оттуда нечего. */
const hookTakes = (def: Parameters<typeof startOf>[0]): boolean => !!startOf(def).take?.length;

coverRoutes(
  [{ op: 'processes.sample' }, 'POST /processes/:id/hook/wait', 'PUT /processes/:id/hook/sample', 'DELETE /processes/:id/hook/sample', 'POST /processes/:id/hook/try'],
  [{ op: 'processes.messages.retry' }, 'POST /processes/:id/hook/log/:n/again'],
);

export default async function hookRoutes(app: FastifyInstance): Promise<void> {
  const { sql } = app;

  app.get('/processes/:id/hook', async (req): Promise<HookView> => {
    const u = me(req);
    return readView(sql, u, await hookProcess(sql, u, read(one, req.params).id));
  });
  /** Ждать первое сообщение или перестать. Адрес у процесса появляется вместе с ожиданием, публиковать ничего не нужно. */
  app.post('/processes/:id/hook/wait', async (req): Promise<HookView> => {
    const u = me(req);
    const p = await hookProcess(sql, u, read(one, req.params).id);
    const { on } = read(z.object({ on: z.boolean().default(true) }), req.body);
    if (on) {
      needHook(p);
      await sql`insert into process_links (process_id, token) values (${p.id}, ${newToken()}) on conflict (process_id) do nothing`;
    }
    await waitSample(sql, u, p.id, on);
    return readView(sql, u, p);
  });
  /** Пример вставили текстом или взяли из журнала. */
  app.put('/processes/:id/hook/sample', { bodyLimit: 2 * PASTE }, async (req): Promise<HookView> => {
    const u = me(req);
    const p = await hookProcess(sql, u, read(one, req.params).id);
    needHook(p);
    const b = read(z.object({ text: z.string().max(PASTE, 'Пример слишком большой. Оставьте одно сообщение').optional(), from: z.number().int().positive().optional() }), req.body);
    if ((b.text === undefined) === (b.from === undefined)) throw bad('Вставьте пример сообщения');
    if (b.from !== undefined) {
      const [r] = await sql<{ body: Buffer | null }[]>`select body from hook_log where process_id = ${p.id} and id = ${b.from}`;
      const m = openMessage(r?.body ?? null);
      if (!m) throw missing('Это сообщение уже не хранится');
      if (isSpoiled(m)) throw conflict('Из этого сообщения взять нечего: оно не разобралось. Возьмите другое или вставьте пример');
      // Сообщение чужое: видно в нём то же, что было видно в журнале.
      await putSample(sql, u, p.id, m, false);
    } else {
      const text = b.text!.trim();
      if (!text) throw bad('Вставьте пример сообщения');
      // Ошибка стоит у самого поля: в длинном примере её место иначе не найти.
      const { body, headers } = await paste(text).catch((e: unknown) => { throw e instanceof AppError ? bad(e.message, { text: e.message }) : e; });
      await putSample(sql, u, p.id, messageOf(body, headers, {}), true);
    }
    return readView(sql, u, p);
  });
  app.delete('/processes/:id/hook/sample', async (req) => {
    const u = me(req);
    const p = await hookProcess(sql, u, read(one, req.params).id);
    await dropSample(sql, p.id);
    return { ok: true };
  });
  /** Что получится из пробного сообщения. Без тела запроса берётся черновик. */
  app.post('/processes/:id/hook/try', async (req): Promise<HookPreview> => {
    const u = me(req);
    const p = await hookProcess(sql, u, read(one, req.params).id);
    needHook(p);
    const b = read(z.object({ start: hookStart.optional(), form: hookForm.optional() }), req.body);
    return tryHook(sql, u, p, (b.start ?? p.draft.start) as Parameters<typeof tryHook>[3], b.form ?? p.draft.form);
  });

  // ——— Журнал ———

  app.get('/processes/:id/hook/log', async (req): Promise<{ items: HookEntry[]; more: boolean }> => {
    const u = me(req);
    const p = await hookProcess(sql, u, read(one, req.params).id);
    return listLog(sql, u, p, read(z.object({ before: z.coerce.number().int().positive().optional(), state: z.enum(['taken', 'partly', 'skipped', 'repeat', 'failed', 'refused']).optional() }), req.query));
  });
  app.get('/processes/:id/hook/log/:n', async (req): Promise<HookEntryFull> => {
    const u = me(req);
    const { id, n } = read(entry, req.params);
    return openLog(sql, u, await hookProcess(sql, u, id), n);
  });
  /** Разобрать сообщение ещё раз по нынешней настройке. force: заявка по нему уже есть, но нужна ещё одна. seen: какой запись видел человек, чтобы второе нажатие не начало третью. */
  app.post('/processes/:id/hook/log/:n/again', async (req) => {
    const u = me(req);
    const { id, n } = read(entry, req.params);
    const { force, seen } = read(z.object({ force: z.boolean().default(false), seen: z.iso.datetime({ offset: true }).optional() }), req.body);
    const own = await hookProcess(sql, u, id);
    const p = await published(sql, id);
    if (!p || p.isBlock || p.def.start.kind !== 'webhook') throw conflict('Процесс сейчас не принимает сообщения. Опубликуйте его и повторите');
    const [r] = await sql<{ state: string; body: Buffer | null; digest: Buffer | null; size: number; at: Date; mark: string }[]>`select state, body, digest, size, at, ${LOG_MARK(sql)} as mark from hook_log where process_id = ${id} and id = ${n}`;
    if (!r) throw missing('Такого сообщения в журнале уже нет');
    const m = openMessage(r.body);
    if (!m) throw conflict(r.state === 'refused' ? 'Повторить нельзя: сообщение пришло без верной подписи, поэтому не хранится' : 'Это сообщение уже не хранится');
    // Настройка тут ни при чём: сообщение испорчено у самого сервиса. Прежняя причина остаётся в журнале.
    if (isSpoiled(m)) throw conflict(m.raw ? 'Повторить нельзя: сообщение пришло с ошибкой в самом тексте. Исправить её можно только в сервисе, который его прислал' : 'Повторить нельзя: сообщение пришло пустым');
    if (force && seen && new Date(seen).getTime() !== r.at.getTime()) throw new AlreadyAgain();
    if ((r.state === 'taken' || r.state === 'repeat') && !force) throw conflict('Заявка по этому сообщению уже есть. Если нужна ещё одна, подтвердите это');
    const [l] = await sql<{ token: string }[]>`select token from process_links where process_id = ${id}`;
    const o = { id: n, mark: r.mark, message: m, digest: r.digest, size: r.size };
    try {
      if (m.raw !== undefined && !hookTakes(p.def)) throw bad('Пришлите JSON с полями формы');
      const done = await acceptMessage(sql, p, m, { link: l?.token ?? '', entry: o, force, teamId: linkTeam(p) });
      await audit(sql, { userId: u.id, action: 'retry', entity: 'process', entityId: id, title: own.name, data: { message: n, state: done.state } });
      return done;
    } catch (e) {
      if (e instanceof AlreadyAgain) throw e;
      await writeLog(sql, p, { ...o, state: 'failed', ...whyFailed(p.def, e) });
      // Ошибка в настройке, а не в запросе человека: он увидит её словами.
      if (e instanceof AppError) throw new AppError(422, 'refused', tr('Сообщение снова не принято. {why}', { why: whyFailed(p.def, e).why }), e.fields);
      throw e;
    }
  });
}

/** Пример бывает целым запросом: заголовки, пустая строка и тело. */
async function paste(text: string): Promise<{ body: Awaited<ReturnType<typeof parseBody>>; headers: Record<string, string> }> {
  const m = /^((?:(?:[A-Z]+ \S+(?: HTTP\/[\d.]+)?|HTTP\/[\d.]+ .*)\r?\n)?(?:[A-Za-z][\w-]*:[^\n]*\r?\n)+)\r?\n([\s\S]+)$/.exec(text);
  const headers = m ? Object.fromEntries([...m[1].matchAll(/^([A-Za-z][\w-]*):[ \t]*(.*?)\r?$/gm)].map((x) => [x[1].toLowerCase(), x[2]])) : {};
  const body = await parseBody(Buffer.from(m ? m[2] : text), (headers['content-type'] ?? '').toLowerCase().startsWith('multipart/') ? headers['content-type'] : '');
  return { body, headers };
}
