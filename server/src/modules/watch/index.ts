// «Присмотр»: где застряло и кто где остановился. Файлы миграций: 32x.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { phrase, tr } from '@crm/shared/i18n';
import { WHY_IDS, type RemindReply, type WatchDraft, type WatchSetup } from '@crm/shared/watch';
import { me, need, type SessionUser } from '../../core/access.ts';
import { AppError, bad, conflict, forbidden, missing } from '../../core/errors.ts';
import { audit, emit, everySecond, notify } from '../../core/events.ts';
import { coverRoutes } from '../../core/coverage.ts';
import { read } from '../../core/read.ts';
import type { Db, Sql } from '../../db.ts';
import { needFresh } from '../auth/session.ts';
import { People } from '../engine/people.ts';
import { mayAct } from '../engine/read.ts';
import { atomic } from '../engine/run.ts';
import { loadWorkdays, momentText, zoned } from '../engine/time.ts';
import './config-part.ts';
import { checkCases, countSteps, sweepStays } from './check.ts';
import { readDraft } from './draft.ts';
import './follow.ts';
import './ops.ts';
import { watchPeople } from './people.ts';
import { maySet, saveRules, saveSettings, seenSql, sightOf } from './rules.ts';
import { loadSettings, plain, ruleShape, settingsSchema } from './settings.ts';
import { tellCases } from './tell.ts';
import { stuckList, watchProcesses } from './view.ts';

coverRoutes([{ op: 'tasks.remind' }, 'POST /watch/remind'], [{ part: 'watch' }, 'PUT /watch/rules/:id'], [{ part: 'oversight' }, 'PUT /settings/watch']);

const uuid = z.guid('Не найдено');

/** Когда что делать в следующий раз. Дежурный процесс один, а лишняя проверка после его смены ничего не испортит. */
const next = new WeakMap<Sql, { check: number; count: number; sweep: number }>();
const MINUTE = 60_000;
export async function watchTick(sql: Sql): Promise<void> {
  const now = Date.now();
  const at = next.get(sql) ?? next.set(sql, { check: 0, count: 0, sweep: now + 5 * MINUTE }).get(sql)!;
  if (at.count <= now) {
    at.count = now + 60 * MINUTE;
    await countSteps(sql);
  }
  if (at.check <= now) {
    at.check = now + MINUTE / 2;
    await checkCases(sql);
    await tellCases(sql);
  }
  if (at.sweep <= now) {
    at.sweep = now + 24 * 60 * MINUTE;
    await sweepStays(sql);
  }
}

/** Свободной задаче напоминаем всем, кто может её взять, но не целому отделу. */
const REMIND_POOL = 30;

async function remind(tx: Db, u: SessionUser, taskId: string, note: string): Promise<void> {
  const seen = seenSql(tx, u, await sightOf(tx, u));
  const [t] = await tx`select t.*, r.no, r.title as request_title, r.process_id, r.team_id as request_team, p.kind_id, l.lead_id from tasks t join requests r on r.id = t.request_id join processes p on p.id = r.process_id left join teams l on l.id = r.team_id
    where t.id = ${taskId} and ${seen} for key share of r`;
  if (!t) throw missing(tr('Такой задачи нет, или вы за ней не следите'));
  if (!mayAct(u, 'remind', { processId: t.process_id, kindId: t.kind_id, leadId: t.lead_id, teamId: t.request_team })) throw forbidden(tr('Напоминать об этой задаче вам нельзя. Кому это можно, выбирают в настройках «Присмотра»'));
  if (t.status !== 'open') throw conflict(tr('Эту задачу уже закрыли'));
  if (t.external) throw bad(tr('Этот шаг выполняет человек по ссылке: отправьте ему ссылку ещё раз со страницы заявки'));
  const { timezone } = await loadWorkdays(tx);
  const { remind: every } = await loadSettings(tx);
  const [mine] = await tx`update tasks set reminded_at = now() where id = ${taskId} and status = 'open' and (reminded_at is null or reminded_at < now() - make_interval(mins => ${every})) returning 1`;
  if (!mine) throw conflict(tr('Об этой задаче уже напоминали: {time}. Можно раз в {n} {n|минуту|минуты|минут}', { time: momentText(t.reminded_at ?? new Date(), timezone), n: every }));
  const pool = t.assignee_id ? [t.assignee_id as string] : (await People.load(tx, zoned(new Date(), timezone).date)).holders(t.role_id, t.team_id).filter((p) => !p.away).map((p) => p.id).slice(0, REMIND_POOL);
  const others = pool.filter((id) => id !== u.id);
  if (!others.length) throw bad(pool.length ? tr('Это ваша собственная задача') : tr('Напоминать некому: у задачи нет исполнителя'));
  const about = { who: u.name, task: t.title as string, no: String(t.no), title: t.request_title as string };
  await notify(tx, others, note ? phrase('{who} напоминает о задаче «{task}»: {note}. Заявка № {no} «{title}»', { ...about, note }) : phrase('{who} напоминает о задаче «{task}». Заявка № {no} «{title}»', about), `/tasks/${taskId}`, 'task');
  await tx`insert into request_log (request_id, step_id, user_id, kind, text, data) values (${t.request_id}, ${t.step_id}, ${u.id}, 'remind', ${tr('Напоминание о задаче «{task}»', { task: t.title })}, ${note ? tx.json({ comment: note }) : null})`;
  await emit(tx, 'push', { userIds: 'all', topic: `request:${t.request_id}` });
  await emit(tx, 'push', { userIds: 'all', topic: 'watch' });
}

export default async function watch(app: FastifyInstance) {
  const { sql } = app;
  everySecond(watchTick);

  app.get('/watch/processes', async (req) => watchProcesses(sql, me(req)));
  app.get('/watch/requests', async (req) =>
    stuckList(sql, me(req), read(z.object({ process: uuid.optional(), why: z.enum(WHY_IDS as [(typeof WHY_IDS)[number], ...typeof WHY_IDS]).optional(), team: uuid.optional(), user: uuid.optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }), req.query)));
  app.get('/watch/people', async (req) => watchPeople(sql, me(req)));
  app.get('/watch/drafts/:id', async (req): Promise<WatchDraft> => sql.begin((tx) => readDraft(tx, me(req), read(z.object({ id: uuid }), req.params).id)) as Promise<WatchDraft>);

  /** Напоминание нескольким сразу: одно неудачное не отменяет остальные. */
  app.post('/watch/remind', async (req): Promise<RemindReply> => {
    const u = me(req);
    const b = read(z.object({ tasks: z.array(uuid).min(1, 'Выберите задачи').max(100, 'За один раз не больше 100 задач'), note: z.string().trim().max(500, 'Не больше 500 знаков').default('') }), req.body);
    const out: RemindReply = { done: [], failed: [] };
    for (const id of new Set(b.tasks)) {
      try {
        await atomic(sql, (tx) => remind(tx, u, id, b.note));
        out.done.push(id);
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        out.failed.push({ id, message: tr(e.message) });
      }
    }
    return out;
  });

  app.put('/watch/rules/:id', async (req): Promise<{ ok: true }> => {
    const u = me(req);
    const { id } = read(z.object({ id: uuid }), req.params);
    // Здесь только своё. null и пустое: всё как у всех.
    const { rules } = read(z.object({ rules: z.object(ruleShape).partial().nullable() }), req.body);
    await atomic(sql, async (tx) => {
      const [p] = await tx`select id, name, kind_id, watch from processes where id = ${id} and archived_at is null for no key update`;
      if (!p || !maySet(u, { id, kindId: p.kind_id })) throw forbidden(tr('Настроить присмотр может ответственный за процесс или тот, кто его меняет'));
      await saveRules(tx, id, rules);
      await audit(tx, { userId: u.id, action: 'change', entity: 'process', entityId: id, title: tr('{name}: когда тревожить', { name: p.name }), data: { before: p.watch, after: rules } });
    });
    return { ok: true };
  });

  app.get('/settings/watch', async (req): Promise<WatchSetup> => {
    need(req, 'settings');
    const [{ n }] = await sql<{ n: number }[]>`select count(*) as n from processes where watch is not null and archived_at is null`;
    return { settings: plain(await loadSettings(sql)), own: Number(n) };
  });
  app.put('/settings/watch', async (req): Promise<{ ok: true }> => {
    const u = need(req, 'settings');
    const next = read(settingsSchema, req.body);
    // Открыть чужие черновики можно, но только тому, кто точно сидит за этим компьютером.
    if (next.drafts === 'text' && (await loadSettings(sql)).drafts !== 'text') needFresh(req);
    await atomic(sql, (tx) => saveSettings(tx, u, next));
    return { ok: true };
  });
}
