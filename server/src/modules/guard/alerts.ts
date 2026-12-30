// Необычная активность: один понятный сигнал на человека в день. Следующие причины дописываются к нему и нового уведомления не дают.
import { phrase, type Phrase } from '@crm/shared/i18n';
import { VIEW_KINDS, type ViewKind } from '@crm/shared/rights';
import { choiceOf, loadChoices } from '../../core/choices.ts';
import { notify } from '../../core/events.ts';
import type { Db, Sql } from '../../db.ts';
import { loadRules } from '../health/rules.ts';
import { bossesOf, clock, type Place } from './views.ts';

// Пороги и кому сообщать компания выбирает сама: shared/src/choices.ts, раздел «Защита данных».

/** Меньше этого сигнала не бывает, даже если обычно человек не открывает ничего. */
const FLOOR: Record<ViewKind, number> = { list: 500, card: 60, reveal: 20 };

export type Reason =
  | { kind: 'night'; base: string; n: number }
  | { kind: 'much'; what: ViewKind; n: number; usual: number }
  | { kind: 'strangers'; base: string; n: number }
  | { kind: 'guess'; base: string };

const textOf = (name: string, r: Reason): Phrase => {
  if (r.kind === 'night') return phrase('{name}: ночью выгружена база «{base}», {n} {n|строка|строки|строк}', { name, base: r.base, n: r.n });
  if (r.kind === 'strangers') return phrase('{name}: подряд раскрыты скрытые значения в {n} {n|чужой строке|чужих строках|чужих строках} базы «{base}»', { name, base: r.base, n: r.n });
  if (r.kind === 'guess') return phrase('{name}: файл за файлом сверяет со скрытым полем базы «{base}». Так подбирают скрытые значения', { name, base: r.base });
  return phrase('{name}: сегодня открыто намного больше обычного. {what}: {n}, обычно около {usual} в день', { name, what: VIEW_KINDS[r.what], n: r.n, usual: r.usual });
};

async function raise(db: Db, userId: string, reason: Reason): Promise<void> {
  const { day } = await clock(db);
  const item = { ...reason, at: new Date().toISOString() };
  const [made] = await db<{ fresh: boolean }[]>`insert into view_alerts as a (user_id, day, reasons) values (${userId}, ${day}::date, ${db.json([item] as never)})
    on conflict (user_id, day) do update set reasons = a.reasons || excluded.reasons, at = now(), seen_by = null, seen_at = null
      where not a.reasons @> ${db.json([{ kind: reason.kind, ...('what' in reason ? { what: reason.what } : {}) }] as never)}
    returning xmax = 0 as fresh`;
  if (!made?.fresh) return;
  const [u] = await db<{ name: string }[]>`select name from users where id = ${userId}`;
  const text = textOf(u.name, reason);
  const to = await choiceOf(db, 'alertsTo');
  if (to === 'none') return;
  // Страницу с подробностями открывает право на журнал. Руководителю без него хватит самого текста.
  const auditors = (await db<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id
    where u.status = 'active' and u.kind = 'person' and u.id <> ${userId} and (r.is_admin or exists (select 1 from grants g where g.role_id = r.id and g.object = 'cap' and g.object_id = 'audit'))`).map((x) => x.id);
  const bosses = to === 'audit' ? [] : await bossesOf(db, userId);
  // Сообщать только руководителю, а его нет: пусть узнает хоть кто-то.
  const heard = to === 'lead' && bosses.length ? auditors.filter((id) => bosses.includes(id)) : auditors;
  await notify(db, heard, text, `/settings/guard?user=${userId}`, 'guard');
  await notify(db, bosses.filter((id) => !heard.includes(id)), text, undefined, 'guard');
}
/** Ночь по часам компании. Она может переходить через полночь, а может и нет. */
function isNight(at: string, { from, to }: { from: string; to: string }): boolean {
  return from < to ? at >= from && at < to : at >= from || at < to;
}

export async function afterExport(sql: Sql | Db, user: { id: string }, base: Place, n: number): Promise<void> {
  const { alertNight, alertNightHours } = await loadChoices(sql);
  if (alertNight !== null && n >= alertNight && isNight((await clock(sql)).time, alertNightHours)) await raise(sql, user.id, { kind: 'night', base: base.name, n });
}
/** Много раскрытий подряд в строках, за которые отвечают другие люди. */
export async function afterReveal(sql: Sql | Db, userId: string, base: Place): Promise<void> {
  const most = await choiceOf(sql, 'alertStrangers');
  if (most === null) return;
  const [{ n }] = await sql<{ n: number }[]>`select count(distinct v.row_id)::int as n from view_log v join rows r on r.id = v.row_id
    where v.user_id = ${userId} and v.base_id = ${base.id} and v.kind in ('reveal', 'copy') and v.at > now() - interval '10 minutes' and r.owner_id <> ${userId}`;
  if (n >= most) await raise(sql, userId, { kind: 'strangers', base: base.name, n });
}

/** Предел сверок со скрытым полем исчерпан файлами: за обычной загрузкой до него не доходят. */
export const afterGuess = (sql: Sql | Db, userId: string, base: Place): Promise<void> => raise(sql, userId, { kind: 'guess', base: base.name });

/** Сравнивает сегодняшний день каждого, кто сейчас работает, с его же обычным днём. У новичка сравнить не с чем: берём обычный день остальных. */
export async function checkActivity(sql: Sql | Db, since = '3 minutes'): Promise<void> {
  const times = await choiceOf(sql, 'alertTimes');
  if (times === null) return;
  const { day } = await clock(sql);
  const list = await sql<{ user_id: string; kind: ViewKind; n: number; usual: number | null; days: number }[]>`
    with now_ as (select user_id, kind, sum(n)::int as n from view_counts where day = ${day}::date and user_id in (select user_id from view_counts where at > now() - ${since}::interval) group by 1, 2),
      past as (select user_id, kind, day, sum(n) as n from view_counts where day >= ${day}::date - 30 and day < ${day}::date group by 1, 2, 3),
      own as (select user_id, kind, percentile_cont(0.5) within group (order by n) as usual, count(*)::int as days from past group by 1, 2),
      peers as (select kind, percentile_cont(0.5) within group (order by n) as usual, count(*)::int as days from past group by 1)
    select x.user_id, x.kind, x.n, case when own.days >= 5 then own.usual when peers.days >= 5 then peers.usual end as usual, coalesce(own.days, 0) as days
    from now_ x left join own using (user_id, kind) left join peers on peers.kind = x.kind`;
  for (const x of list) {
    const least = x.usual === null ? FLOOR[x.kind] * times : Math.max(FLOOR[x.kind], Number(x.usual) * times);
    if (x.n >= least) await raise(sql, x.user_id, { kind: 'much', what: x.kind, n: x.n, usual: Math.round(Number(x.usual ?? 0)) });
  }
}

let next = 0;
let hourly = 0;
export async function guardTick(sql: Sql): Promise<void> {
  if (Date.now() >= next) {
    next = Date.now() + 60_000;
    await checkActivity(sql);
  }
  if (Date.now() < hourly) return;
  hourly = Date.now() + 3_600_000;
  await cleanGuard(sql);
}
export async function cleanGuard(sql: Sql | Db): Promise<void> {
  await sql`delete from view_seen where day < now()::date - 1`;
  await sql`delete from view_counts where day < now()::date - 100`;
  await sql`delete from view_lists where day < now()::date - 100`;
  const { views } = (await loadRules(sql)).keep;
  if (views !== null) await sql`delete from view_log where at < now() - make_interval(months => ${views})`;
  await sql`delete from view_limits where day < now()::date - 100`;
  // Заменённый секрет живёт ещё месяц: на него могла сослаться заявка, которую не закончили.
  await sql`delete from sealed_values v where v.id in (select id from sealed_values where dropped_at < now() - interval '30 days' limit 5000)
    and not exists (select 1 from requests q where q.status in ('active', 'error') and q.data::text like '%' || v.id::text || '%')`;
}
