// Фоновая работа: отдать созревшие просьбы службе, заметить её ответ, узнать о новой версии, поставить исправление само.
import { phrase, told, tr } from '@crm/shared/i18n';
import type { Ask, Job, JobKind } from '@crm/shared/upgrade/system';
import { config } from '../../config.ts';
import { ifFree } from '../../core/bus.ts';
import { AppError } from '../../core/errors.ts';
import { audit, notify, push } from '../../core/events.ts';
import type { Db, Sql } from '../../db.ts';
import { tellWhom } from './people.ts';
import { nextNight, systemRules } from './rules.ts';
import { managed, releaseName, sendAsk, systemBackups, systemPast, systemStamp } from './service.ts';
import { loadSource, placeOf } from './source.ts';
import { loadKnown, look, needRelease, newestFix, sweepFiles } from './versions.ts';

export interface AskRow {
  id: string;
  kind: JobKind | 'forget';
  version: string | null;
  backup: string | null;
  auto: boolean;
  at: Date;
  state: 'waiting' | 'loading' | 'sent' | 'done' | 'cancelled';
  error: string | null;
  by_id: string | null;
  by_name: string | null;
}
export const openAsks = (db: Db) => db<AskRow[]>`select * from system_asks where state in ('waiting', 'loading', 'sent') or (error is not null and created_at > now() - interval '1 day') order by created_at desc limit 20`;

async function send(sql: Sql, a: AskRow): Promise<void> {
  try {
    if (a.kind === 'update' || a.kind === 'rehearse') {
      await sql`update system_asks set state = 'loading' where id = ${a.id}`;
      push('all', 'system');
      await needRelease(sql, a.version!);
    }
    // Пока файл скачивался, просьбу могли отменить.
    const [mine] = await sql`update system_asks set state = 'sent' where id = ${a.id} and state in ('waiting', 'loading') returning id`;
    if (!mine) return;
    const file = a.kind === 'update' || a.kind === 'rehearse' ? { file: releaseName(a.version!) } : {};
    await sendAsk({ id: a.id, kind: a.kind as Ask['kind'], ...file, ...(a.version && a.kind === 'restore' ? { version: a.version } : {}), ...(a.backup ? { backup: a.backup } : {}), ...(a.auto ? { auto: true } : {}), by: a.by_name });
  } catch (e) {
    if (!(e instanceof AppError)) console.error(tr('Просьба к службе обновлений:'), e);
    await sql`update system_asks set state = 'done', error = ${e instanceof AppError ? e.message : tr('Не получилось передать просьбу службе обновлений')} where id = ${a.id}`;
    if (a.by_id) await notify(sql, [a.by_id], phrase('Обновление не началось: {why}', { why: e instanceof AppError ? e.phrase : phrase('внутренняя ошибка') }), '/settings/system', 'system');
  }
  push('all', 'system');
}

const KINDS: Record<JobKind, (j: Job) => ReturnType<typeof phrase> | null> = {
  update: (j) => (j.result === 'ok' ? phrase('CRM обновлена до версии {version}', { version: j.to }) : phrase('Обновить CRM до версии {version} не вышло, система работает как прежде. {why}', { version: j.to, why: j.error ?? '' })),
  rehearse: (j) => (j.result === 'ok' ? phrase('Репетиция обновления до версии {version} прошла успешно', { version: j.to }) : phrase('Репетиция обновления не прошла. {why}', { why: j.error ?? '' })),
  restore: (j) => (j.result === 'ok' ? phrase('Система восстановлена из копии. Войти всем придётся заново') : phrase('Восстановить систему из копии не вышло. {why}', { why: j.error ?? '' })),
  // О неудачной копии говорит страница сервера: она напоминает, пока не исправят.
  backup: () => null,
};
/** Служба закончила работу: записать в журнал и сказать людям. Помнит об этом база, поэтому после возврата к копии скажем ещё раз, и это верно: в той базе об этом не знали. */
async function hearResults(sql: Sql): Promise<void> {
  const past = (await systemPast()).slice(0, 20);
  if (!past.length) return;
  await sql.begin(async (tx) => {
    const [s] = await tx<{ value: { ids: string[] } }[]>`select value from settings where key = 'system_heard' for update`;
    const heard = s?.value.ids ?? [];
    const fresh = past.filter((j) => !heard.includes(j.id));
    if (!fresh.length) return;
    await tx`insert into settings (key, value) values ('system_heard', ${tx.json({ ids: past.map((j) => j.id) })}) on conflict (key) do update set value = excluded.value`;
    await tx`update system_asks set state = 'done' where id = any(${fresh.map((j) => j.id)}::uuid[]) and state = 'sent'`;
    // Новая база о прежних работах не слышала, но рассказывать о них поздно.
    for (const j of fresh.reverse().filter((x) => Date.now() - Date.parse(x.finishedAt ?? x.startedAt) < 86_400_000)) {
      const text = KINDS[j.kind](j);
      await audit(tx, { userId: null, action: j.kind, entity: 'system', title: j.kind === 'backup' ? tr('Резервная копия') : `CRM ${j.from} → ${j.to}`, data: { result: j.result, by: j.by, backup: j.backup, ...(j.error ? { error: told(j.error) } : {}) } });
      if (text) await notify(tx, await tellWhom(tx), text, '/settings/system', 'system');
    }
  });
}

const HOUR = 3_600_000;
/** Раз в десять минут: пора ли спросить о новых версиях и поставить исправление. */
async function lookAround(sql: Sql): Promise<void> {
  const rules = await systemRules(sql);
  const known = await loadKnown(sql);
  const every = rules.look === 'day' ? 24 * HOUR : rules.look === 'week' ? 7 * 24 * HOUR : null;
  if (every && placeOf(await loadSource(sql)) && Date.now() - Date.parse(known.checkedAt ?? '2000-01-01') > every) await look(sql).catch(async (e) => {
    console.error(tr('Новые версии:'), e instanceof AppError ? e.message : e);
    // Раньше отвечали, а теперь отказали: вышел срок ключа или хранилище закрыли. Человек этого не заметит, о новых версиях просто станет тихо.
    if (e instanceof AppError && e.code === 'denied' && known.checkedAt && !known.error) await notify(sql, await tellWhom(sql), phrase('CRM больше не узнаёт о новых версиях. {why}', { why: e.phrase }), '/settings/system', 'system');
  });
  await sweepFiles();
  if (!rules.auto || !rules.mayUpdate || !managed()) return;
  const version = await newestFix(sql);
  // Версию, которая уже не поставилась, система сама второй раз не пробует: решит человек.
  if (version) await sql`insert into system_asks (kind, version, auto) select 'update', ${version}, true where not exists (select 1 from system_asks where kind = 'update' and (version = ${version} or state in ('waiting', 'loading', 'sent')))`;
}

let going: Promise<unknown> | null = null;
let stamp = 0;
let next = { file: 0, look: 0 };
export async function systemTick(sql: Sql): Promise<void> {
  if (config.sandbox) return;
  const now = Date.now();
  if (now >= next.look) {
    next = { ...next, look: now + 10 * 60_000 };
    void lookAround(sql).catch((e) => console.error(tr('Обновления:'), e));
  }
  if (!managed()) return;
  if (now >= next.file) {
    next = { ...next, file: now + 2000 };
    const seen = await systemStamp();
    if (seen !== stamp) {
      stamp = seen;
      await hearResults(sql);
      // Об удалении копии служба работу не пишет: копии нет в списке, значит просьба выполнена. Оставила у себя: тоже ответ.
      await sql`update system_asks set state = 'done' where kind = 'forget' and state = 'sent' and (backup <> all(${(await systemBackups()).map((b) => b.id)}) or created_at < now() - interval '1 hour')`;
      push('all', 'system');
    }
  }
  if (going) return;
  const [a] = await sql<AskRow[]>`select * from system_asks where state = 'waiting' and at <= now() order by at limit 1`;
  if (a) going = ifFree(sql, 'system-ask', () => send(sql, a)).finally(() => (going = null));
}
export const systemIdle = async (): Promise<void> => void (await going);
/** Для проверок: сделать сразу то, что обычно ждёт своей минуты. */
export const hurrySystem = (): void => {
  stamp = -1;
  next = { file: 0, look: 0 };
};

export interface NewAsk {
  kind: AskRow['kind'];
  version?: string | null;
  backup?: string | null;
  night?: boolean;
  by: { id: string; name: string };
}
/** Записывает просьбу. Сама она уйдёт службе после транзакции: отменили операцию агента, и просьбы нет. */
export async function addAsk(tx: Db, a: NewAsk): Promise<{ id: string; at: string }> {
  const at = a.night ? nextNight(await systemRules(tx)) : new Date();
  const [r] = await tx<{ id: string; at: Date }[]>`insert into system_asks (kind, version, backup, at, by_id, by_name) values (${a.kind}, ${a.version ?? null}, ${a.backup ?? null}, ${at}, ${a.by.id}, ${a.by.name.slice(0, 200)}) returning id, at`;
  await audit(tx, { userId: a.by.id, action: 'ask_service', entity: 'system', entityId: r.id, title: { backup: tr('Сделать резервную копию'), rehearse: tr('Отрепетировать обновление'), update: tr('Обновить CRM'), restore: tr('Восстановить из копии'), forget: tr('Удалить резервную копию') }[a.kind], data: { version: a.version, backup: a.backup, at: at.toISOString() } });
  return { id: r.id, at: r.at.toISOString() };
}
