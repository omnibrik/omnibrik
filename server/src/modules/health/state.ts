// Состояние сервера: процессы, очередь, место на диске, резервная копия. Подробности видит администратор, наружу уходит только «работает» или «нет».
import { randomUUID } from 'node:crypto';
import { readFile, statfs } from 'node:fs/promises';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { z } from 'zod';
import { CRASH_DAYS, type Crash, type ProblemKind, type ServerRules, type ServerState } from '@crm/shared/health';
import { phrase, told, tr, type Phrase } from '@crm/shared/i18n';
import { config } from '../../config.ts';
import { MAX_ATTEMPTS, notify, onDuty } from '../../core/events.ts';
import { strangeZone } from '../../core/lang.ts';
import type { Db, Sql } from '../../db.ts';
import { loadRules } from './rules.ts';

const MINUTE = 60_000;
const GB = 1024 ** 3;

export async function diskSpace(): Promise<ServerState['disk']> {
  try {
    const s = await statfs(config.dataDir);
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  } catch {
    return null;
  }
}

/** Итог копии пишет тот, кто её делает: файл backup.json в папке данных. */
const backupFile = z.object({ at: z.string().datetime({ offset: true }), ok: z.boolean(), bytes: z.number().nonnegative().nullable().default(null), error: z.string().max(2000).nullable().default(null) });
export async function lastBackup(dir = config.dataDir): Promise<ServerState['backup']> {
  const text = await readFile(resolve(dir, 'backup.json'), 'utf8').catch(() => null);
  if (text === null) return null;
  try {
    return backupFile.parse(JSON.parse(text));
  } catch {
    return { at: new Date(0).toISOString(), ok: false, bytes: null, error: tr('Файл backup.json испорчен') };
  }
}

export interface Problem {
  kind: ProblemKind;
  text: Phrase;
}
export function problemsOf(s: Pick<ServerState, 'disk' | 'backup' | 'queue'> & { crashes?: Pick<Crash, 'at'>[]; zone?: string | null }, w: ServerRules['warn'], now = Date.now()): Problem[] {
  const out: Problem[] = [];
  const gb = (n: number) => Math.round((n / GB) * 10) / 10;
  if (w.disk !== null && s.disk && s.disk.free < w.disk * GB) out.push({ kind: 'disk', text: phrase('На диске сервера осталось {free} ГБ из {total}. Когда место кончится, система остановится: освободите его или увеличьте диск', { free: gb(s.disk.free), total: gb(s.disk.total) }) });
  if (w.backup !== null && s.backup) {
    const hours = Math.floor((now - Date.parse(s.backup.at)) / (60 * MINUTE));
    if (!s.backup.ok) out.push({ kind: 'backup', text: phrase('Резервная копия не сделалась. Пока это не исправлено, свежие данные нечем восстановить') });
    else if (hours >= w.backup) out.push({ kind: 'backup', text: phrase('Резервной копии нет уже {n} {n|час|часа|часов}. Проверьте, работает ли ежедневное копирование', { n: hours }) });
  }
  if (w.late !== null && s.queue.late >= w.late) out.push({ kind: 'queue', text: phrase('Очередь событий отстаёт на {n} {n|минуту|минуты|минут}: заявки двигаются и сроки срабатывают с опозданием. Если не пройдёт само, перезапустите сервер', { n: s.queue.late }) });
  if (w.failed !== null && s.queue.failed >= w.failed) out.push({ kind: 'failed', text: phrase('За сутки система не смогла обработать {n} {n|событие|события|событий}. Причина записана в журнале сервера', { n: s.queue.failed }) });
  const crashed = (s.crashes ?? []).filter((x) => now - Date.parse(x.at) < 24 * 60 * MINUTE).length;
  if (w.crash !== null && crashed >= w.crash) out.push({ kind: 'crash', text: phrase('За сутки программа сломалась в {n} {n|месте|местах|местах}. Причины записаны ниже: скопируйте их и отправьте разработчику', { n: crashed }) });
  if (s.zone) out.push({ kind: 'zone', text: phrase('База данных на сервере не знает часовой пояс «{zone}», поэтому в отчётах и сменах нет перехода на летнее время. Поставьте на сервер пакет tzdata и перезапустите базу', { zone: s.zone }) });
  return out;
}

async function crashesOf(db: Db): Promise<Crash[]> {
  const list = await db<{ id: string; place: string; reason: string; source: string; version: string; times: number; person: string | null; first_at: Date; last_at: Date }[]>`select c.*, u.name as person
    from crashes c left join users u on u.id = c.user_id where c.last_at > now() - make_interval(days => ${CRASH_DAYS}) order by c.last_at desc limit 100`;
  return list.map((c) => ({ id: c.id, place: c.place, reason: c.reason, source: c.source, version: c.version, times: c.times, person: c.person, since: c.first_at.toISOString(), at: c.last_at.toISOString() }));
}

const ALIVE = '40 seconds';
export async function serverState(db: Db): Promise<ServerState & { found: Problem[] }> {
  const processes = await db<{ host: string; pid: number; duty: boolean; memory: number; started_at: Date }[]>`select host, pid, duty, memory, started_at from server_processes where seen_at > now() - ${ALIVE}::interval order by started_at, pid`;
  const [q] = await db<{ waiting: number; late: number; failed: number }[]>`select
    (select count(*)::int from outbox where done_at is null and run_at <= now()) as waiting,
    greatest(0, floor(extract(epoch from now() - least((select min(run_at) from outbox where done_at is null), (select min(fire_at) from timers where done_at is null and fire_at <= now()))) / 60))::int as late,
    (select count(*)::int from outbox where (done_at > now() - interval '1 day' or (done_at is null and attempts >= ${MAX_ATTEMPTS})) and attempts > 0 and error is not null) as failed`;
  const [d] = await db<ServerState['database'][]>`select pg_database_size(current_database())::float8 as bytes, (select count(*)::int from pg_stat_activity where datname = current_database()) as connections, current_setting('max_connections')::int as most`;
  const rest = { queue: { waiting: q.waiting, late: q.late ?? 0, failed: q.failed }, disk: await diskSpace(), backup: await lastBackup(), crashes: await crashesOf(db) };
  const found = problemsOf({ ...rest, zone: strangeZone() }, (await loadRules(db)).warn);
  return {
    at: new Date().toISOString(), processes: processes.map((p) => ({ host: p.host, pid: p.pid, duty: p.duty, memory: p.memory, startedAt: p.started_at.toISOString() })),
    ...rest, database: { bytes: d.bytes, connections: d.connections, most: d.most }, problems: found.map((p) => ({ kind: p.kind, text: told(p.text) })), found,
  };
}

/** Говорит о неполадках тем, кого выбрали: сразу и потом снова, пока не исправят. */
export async function tellProblems(sql: Sql, list: Problem[]): Promise<void> {
  const { warn } = await loadRules(sql);
  await sql.begin(async (tx) => {
    // Исправленное забывается не сразу: иначе место на диске, которое то есть, то нет, слало бы уведомление каждые пять минут.
    await tx`delete from server_problems where kind <> all(${list.map((p) => p.kind)}::text[]) and told_at < now() - interval '3 hours'`;
    if (!list.length) return;
    const people = (await tx<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id
      where u.status = 'active' and u.kind = 'person' and ${warn.roles.length ? tx`r.id = any(${warn.roles}::uuid[])` : tx`r.is_admin`}`).map((u) => u.id);
    for (const p of list) {
      const [fresh] = await tx`insert into server_problems (kind) values (${p.kind}) on conflict (kind) do update set told_at = now() where server_problems.told_at < now() - make_interval(hours => ${warn.repeat}) returning kind`;
      if (fresh) await notify(tx, people, p.text, '/settings/server', 'system');
    }
  });
}

/** Процесс раз в десять секунд отмечается в базе: так видно, сколько их и кто дежурный. Возвращает остановку. */
export function startPulse(sql: Sql): () => Promise<void> {
  const id = randomUUID();
  const host = hostname().slice(0, 100);
  let last: Promise<unknown> = Promise.resolve();
  const beat = () => {
    last = sql`insert into server_processes (id, host, pid, duty, memory) values (${id}, ${host}, ${process.pid}, ${onDuty()}, ${Math.round(process.memoryUsage().rss / 1024 ** 2)})
      on conflict (id) do update set duty = excluded.duty, memory = excluded.memory, seen_at = now()`.catch((e) => console.error(tr('Отметка процесса:'), (e as Error).message));
  };
  beat();
  const timer = setInterval(beat, 10_000);
  return async () => {
    clearInterval(timer);
    await last;
    await sql`delete from server_processes where id = ${id}`.catch(() => {});
  };
}
