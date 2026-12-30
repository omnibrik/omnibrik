// Отметки активности и смены по кнопке. Из браузера приходит только номер минуты: что человек делал, система не знает и не хранит.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { phrase, tr } from '@crm/shared/i18n';
import { isAdmin } from '@crm/shared/rights';
import { hoursOpen, type Hours } from '@crm/shared/signin';
import { LATE_MARKS, TIME_DEFAULT, trackedBy, type ShiftView, type TimeNow, type TimeSettings } from '@crm/shared/worktime';
import { me, need, type SessionUser } from '../../core/access.ts';
import { choiceOf, ruleSays } from '../../core/choices.ts';
import { bad, conflict } from '../../core/errors.ts';
import { audit, emit, notify } from '../../core/events.ts';
import { registerHours } from '../../core/ledger.ts';
import { read } from '../../core/read.ts';
import type { Db, Sql } from '../../db.ts';
import { loadSettings } from '../auth/store.ts';
import { atomic } from '../engine/run.ts';
import { instant, loadWorkdays, momentText, weekday, zoned } from '../engine/time.ts';
import { approvedHours } from './sheet.ts';

/** Столько минут помещается в запись дня: сутки с переводом часов длятся до 25 часов. */
export const DAY_BITS = 1500;
const MINUTE = 60_000;

export async function loadTime(db: Db): Promise<TimeSettings> {
  const [s] = await db<{ value: Partial<TimeSettings>; roles: string[] }[]>`select value, array(select id from roles) as roles from settings where key = 'time'`;
  const all = { ...TIME_DEFAULT, ...s?.value };
  return { ...all, off: all.off.filter((id) => s!.roles.includes(id)) };
}
/** Время одного человека меняется по очереди: отметка смены, исправление и одобрение не пройдут одновременно. */
export const holdTime = (tx: Db, userId: string) => tx`select pg_advisory_xact_lock(hashtextextended(${`time:${userId}`}, 0))`;
export const changedTime = (tx: Db, userIds: string[] | 'all') => emit(tx, 'push', { userIds, topic: 'time' });

/**
 * Одобренные часы нужны зарплате, даже когда учёт уже выключили: за отработанное всё равно платят.
 * Пока учёта не было ни разу, оплата за час не предлагается.
 */
export async function syncHours(db: Db): Promise<void> {
  const s = await loadTime(db);
  const used = s.activity || s.shifts || (await db`select 1 from work_approvals limit 1`).length > 0;
  registerHours(used ? approvedHours : null);
}

// ——— Активность ———

/**
 * minutes: номера минут от начала эпохи по часам сервера. Повтор той же минуты из другой вкладки или с другого устройства ничего не добавляет.
 * Будущее и давнее не принимаются. Возвращает, сколько минут подошло.
 */
export async function saveMarks(db: Db, userId: string, minutes: number[], byShift: boolean, now = new Date()): Promise<number> {
  const present = Math.floor(now.getTime() / MINUTE);
  // Часы браузера сверены с сервером с точностью до пути сигнала: на границе минуты он может опередить нас на одну.
  const list = [...new Set(minutes.map((m) => (m === present + 1 ? present : m)))].filter((m) => Number.isInteger(m) && m <= present && m > present - LATE_MARKS);
  if (!list.length) return 0;
  const { timezone } = await loadWorkdays(db);
  const days = Map.groupBy(list, (m) => zoned(new Date(m * MINUTE), timezone).date);
  for (const [day, own] of days) {
    const starts = instant(day, '00:00', timezone);
    const first = Math.round(starts.getTime() / MINUTE);
    const bits = Array.from({ length: DAY_BITS }, () => '0');
    for (const m of own) if (m >= first && m < first + DAY_BITS) bits[m - first] = '1';
    // Если посреди дня сменили часовой пояс, сутки записи начинаются в другой момент: отметки сдвигаются на разницу.
    await db`insert into work_days (user_id, day, starts_at, marks, by_shift) values (${userId}, ${day}, ${starts}, ${bits.join('')}::bit(1500), ${byShift})
      on conflict (user_id, day) do update set marks = work_days.marks | (excluded.marks >> (extract(epoch from excluded.starts_at - work_days.starts_at) / 60)::int)`;
  }
  return list.length;
}

// ——— Смена ———

export interface Pause {
  from: string;
  to: string | null;
}
const span = (list: Pause[], end: Date) => Math.round(list.reduce((s, b) => s + (b.to ? Date.parse(b.to) : end.getTime()) - Date.parse(b.from), 0) / MINUTE);
export const toShift = (s: any, now = new Date()): ShiftView => {
  const end: Date = s.ended_at ?? now;
  // У исправленной смены перерыв записан одним числом, без отдельных промежутков.
  const rest = s.ended_at ? s.rest : span(s.breaks, now);
  return {
    id: s.id, day: s.day, from: s.started_at.toISOString(), to: s.ended_at?.toISOString() ?? null, breaks: s.breaks, rest, forgotten: s.forgotten,
    minutes: Math.max(0, Math.floor((end.getTime() - s.started_at.getTime()) / MINUTE) - rest),
  };
};
export const openShift = async (db: Db, userId: string, lock = false) => (await db`select * from work_shifts where user_id = ${userId} and ended_at is null ${lock ? db`for update` : db``}`)[0];

export type Press = 'start' | 'pause' | 'resume' | 'end';
/** Нажатие кнопки. Повторное нажатие на втором устройстве получает понятный отказ, а не вторую смену. */
export async function press(tx: Db, u: SessionUser, act: Press, now = new Date()): Promise<void> {
  await holdTime(tx, u.id);
  const s = await openShift(tx, u.id, true);
  const { timezone } = await loadWorkdays(tx);
  if (act === 'start') {
    if (!trackedBy(await loadTime(tx), u.roleIds).shifts) throw conflict(tr('Смены в компании не отмечают кнопкой'));
    if (s) throw conflict(tr('Смена уже идёт с {time}', { time: momentText(s.started_at, timezone).slice(-5) }));
    await tx`insert into work_shifts (user_id, day, started_at) values (${u.id}, ${zoned(now, timezone).date}, ${now})`;
    return void (await changedTime(tx, [u.id]));
  }
  if (!s) throw conflict(tr('Смена не начата'));
  const list = s.breaks as Pause[];
  const last = list.at(-1);
  const resting = !!last && !last.to;
  if (act === 'pause' && resting) throw conflict(tr('Перерыв уже идёт'));
  if (act === 'resume' && !resting) throw conflict(tr('Перерыва сейчас нет'));
  const breaks = act === 'pause' ? [...list, { from: now.toISOString(), to: null }] : resting ? [...list.slice(0, -1), { ...last, to: now.toISOString() }] : list;
  // Случайно нажатое «Начать» и сразу «Закончить» следа не оставляет.
  if (act === 'end' && now.getTime() - s.started_at.getTime() < MINUTE) await tx`delete from work_shifts where id = ${s.id}`;
  else await tx`update work_shifts set breaks = ${tx.json(breaks as never)}, rest = ${span(breaks.filter((b) => b.to), now)}, ended_at = ${act === 'end' ? now : null} where id = ${s.id}`;
  await changedTime(tx, [u.id]);
}

/** Последнее, что о человеке известно в этой смене: нажатие кнопки или минута активности. */
async function lastSeen(tx: Db, s: any, now: Date): Promise<Date> {
  let last = (s.breaks as Pause[]).reduce((at, b) => Math.max(at, Date.parse(b.to ?? b.from)), s.started_at.getTime());
  for (const d of await tx<{ starts_at: Date; marks: string }[]>`select starts_at, marks::text as marks from work_days where user_id = ${s.user_id} and day between ${s.day}::date and ${s.day}::date + 2`) {
    // Минута, до которой смотрим: активность после проверки относится уже не к этой смене.
    const at = d.starts_at.getTime() + (d.marks.lastIndexOf('1', Math.floor((now.getTime() - d.starts_at.getTime()) / MINUTE)) + 1) * MINUTE;
    if (at > d.starts_at.getTime()) last = Math.max(last, at);
  }
  return new Date(Math.min(now.getTime(), last));
}
/**
 * Закрывает смены, которые забыли закончить. Концом считается последнее действие человека, а не время проверки: лишнего система не приписывает.
 * Два сервера одновременно одну смену не закроют.
 */
export async function closeForgotten(sql: Sql, now = new Date()): Promise<number> {
  return atomic(sql, async (tx) => {
    const { maxShift } = await loadTime(tx);
    const list = await tx`select * from work_shifts where ended_at is null and started_at < ${new Date(now.getTime() - maxShift * 60 * MINUTE)} order by started_at limit 100 for update skip locked`;
    const { timezone } = await loadWorkdays(tx);
    for (const s of list) {
      const end = await lastSeen(tx, s, now);
      const breaks = (s.breaks as Pause[]).filter((b) => b.to);
      await tx`update work_shifts set ended_at = ${end}, breaks = ${tx.json(breaks as never)}, rest = ${span(breaks, now)}, forgotten = true where id = ${s.id}`;
      await notify(tx, [s.user_id], phrase('Вы не закончили смену {from}. Система закрыла её по последнему действию: {to}. Проверьте время и исправьте, если оно другое', { from: momentText(s.started_at, timezone), to: momentText(end, timezone) }), `/me/work?day=${s.day}`, 'time');
      await changedTime(tx, [s.user_id]);
    }
    return list.length;
  });
}

/** Когда для этих ролей закрылся вход по часам. null: сейчас он открыт или часов у них нет. */
function closedSince(hours: Hours[], timezone: string, now: Date, from: Date): Date | null {
  const open = (at: Date) => { const { date, minutes } = zoned(at, timezone); return hours.every((h) => hoursOpen(h, weekday(date), minutes)); };
  if (!hours.length || open(now)) return null;
  let at = new Date(Math.floor(now.getTime() / MINUTE) * MINUTE);
  while (at > from && !open(new Date(at.getTime() - MINUTE))) at = new Date(at.getTime() - MINUTE);
  return at > from ? at : from;
}
/** Вход для роли закрылся по часам, и кнопку «Закончить» человек уже не нажмёт: иначе за весь день в табеле остался бы ноль. */
export async function closeOutside(sql: Sql, now = new Date()): Promise<number> {
  const { rules } = await loadSettings(sql);
  if (!Object.values(rules).some((r) => r.hours)) return 0;
  return atomic(sql, async (tx) => {
    const { timezone } = await loadWorkdays(tx);
    const list = await tx`select w.*, array(select role_id::text from user_roles where user_id = w.user_id) as roles from work_shifts w where w.ended_at is null and w.started_at < ${now}
      and not exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = w.user_id and r.is_admin) order by w.started_at limit 500 for update of w skip locked`;
    let n = 0;
    for (const s of list) {
      const end = closedSince((s.roles as string[]).flatMap((r) => rules[r]?.hours ?? []), timezone, now, s.started_at);
      if (!end) continue;
      const breaks = (s.breaks as Pause[]).map((b) => (b.to ? b : { ...b, to: end.toISOString() })).filter((b) => b.from < b.to!);
      await tx`update work_shifts set ended_at = ${end}, breaks = ${tx.json(breaks as never)}, rest = ${span(breaks, end)}, forgotten = true where id = ${s.id}`;
      await notify(tx, [s.user_id], phrase('Вход для вашей роли закрылся по часам, и система закончила вашу смену: {to}. Если вы работали дольше, попросите исправить время', { to: momentText(end, timezone) }), `/me/work?day=${s.day}`, 'time');
      await changedTime(tx, [s.user_id]);
      n++;
    }
    return n;
  });
}

/** Человеку закрыли вход посреди смены: нажать «Закончить» уже некому. Часы остаются в табеле с пометкой и ждут одобрения, как у любой смены, которую закрыла система. */
export async function endShift(tx: Db, userId: string, roleIds: string[], now = new Date()): Promise<void> {
  await holdTime(tx, userId);
  const s = await openShift(tx, userId, true);
  if (!s) return;
  // Без учёта активности последнее нажатие кнопки бывает и утром: тогда концом считается эта минута.
  const end = trackedBy(await loadTime(tx), roleIds).activity ? await lastSeen(tx, s, now) : now;
  const breaks = (s.breaks as Pause[]).map((b) => (b.to ? b : { ...b, to: end.toISOString() })).filter((b) => b.from < b.to!);
  await tx`update work_shifts set ended_at = ${end}, breaks = ${tx.json(breaks as never)}, rest = ${span(breaks, now)}, forgotten = true where id = ${s.id}`;
  await changedTime(tx, 'all');
}

const plans = new WeakMap<Sql, number>();
export async function timeTick(sql: Sql): Promise<void> {
  if ((plans.get(sql) ?? 0) > Date.now()) return;
  plans.set(sql, Date.now() + 60_000);
  await closeForgotten(sql);
  await closeOutside(sql);
  await syncHours(sql);
}

// ——— Маршруты ———

export const timeSettings = z.object({
  activity: z.boolean(), shifts: z.boolean(), off: z.array(z.guid()).max(500).transform((x) => [...new Set(x)]),
  maxShift: z.number().int('Целое число часов').min(4, 'Не меньше 4 часов').max(24, 'Не больше 24 часов'),
});

export default async function time(app: FastifyInstance) {
  const { sql } = app;

  app.get('/time/now', async (req): Promise<TimeNow> => {
    const u = me(req);
    const tracked = trackedBy(await loadTime(sql), u.roleIds);
    const [x] = await sql<{ time_known_at: Date | null }[]>`select time_known_at from users where id = ${u.id}`;
    // Начатую смену можно закончить и после того, как кнопки выключили.
    const s = await openShift(sql, u.id);
    return { ...tracked, shifts: tracked.shifts || !!s, known: !!x.time_known_at, now: Date.now(), timezone: (await loadWorkdays(sql)).timezone, shift: s ? toShift(s) : null };
  });
  app.post('/time/marks', async (req) => {
    const u = me(req);
    const { minutes } = read(z.object({ minutes: z.array(z.number().int()).min(1).max(120) }), req.body);
    const tracked = trackedBy(await loadTime(sql), u.roleIds);
    const saved = tracked.activity ? await saveMarks(sql, u.id, minutes, tracked.shifts) : 0;
    return { on: tracked.activity, saved, now: Date.now() };
  });
  app.post('/time/known', async (req) => {
    const u = me(req);
    await sql`update users set time_known_at = coalesce(time_known_at, now()) where id = ${u.id}`;
    return { ok: true };
  });
  app.post('/time/shift', async (req) => {
    const u = me(req);
    const { act } = read(z.object({ act: z.enum(['start', 'pause', 'resume', 'end']) }), req.body);
    await atomic(sql, (tx) => press(tx, u, act));
    return { ok: true };
  });

  // ——— Настройка ———

  app.get('/settings/time', async (req) => {
    need(req, 'settings');
    const s = await loadTime(sql);
    const [n] = await sql`select (select count(*) from work_days) as days, count(*) filter (where time_known_at is not null) as known, count(*) as people from users where status = 'active' and kind = 'person'`;
    return { settings: s, stored: Number(n.days), known: Number(n.known), people: Number(n.people) };
  });
  app.put('/settings/time', async (req) => {
    const u = need(req, 'settings');
    const b = read(timeSettings, req.body);
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('settings:time', 0))`;
      const known = await tx<{ id: string }[]>`select id from roles where id = any(${b.off}::uuid[])`;
      if (known.length < b.off.length) throw bad(tr('Одной из ролей больше нет'), { off: tr('Выберите роли заново') });
      const before = await loadTime(tx);
      await tx`insert into settings (key, value) values ('time', ${tx.json(b as never)}) on conflict (key) do update set value = excluded.value`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Учёт рабочего времени'), data: { before, after: b } });
      // Начали учитывать: об этом узнают все, кого это касается, прямо сейчас.
      const people = await tx<{ id: string; roles: string[] }[]>`select u.id, coalesce(array_agg(ur.role_id) filter (where ur.role_id is not null), '{}') as roles from users u left join user_roles ur on ur.user_id = u.id where u.status = 'active' and u.kind = 'person' group by u.id`;
      const on = (s: TimeSettings, roles: string[]) => { const t = trackedBy(s, roles); return t.activity || t.shifts; };
      const fresh = people.filter((p) => on(b, p.roles) && !on(before, p.roles)).map((p) => p.id);
      await notify(tx, fresh, phrase('В системе ведётся учёт рабочего времени. Что записывается, а что нет, написано в вашем кабинете'), '/me/work', 'system');
      await changedTime(tx, 'all');
    });
    await syncHours(sql);
    return { ok: true };
  });
  /** Стирает накопленную активность. Одобренное время остаётся: за него платят. */
  app.post('/settings/time/erase', { config: { fresh: true } }, async (req) => {
    const u = need(req, 'settings');
    if (!isAdmin(u.access) && (await choiceOf(sql, 'timeErase')) !== 'settings') throw ruleSays(u.access, 'timeErase', 'Стереть отметки может только администратор');
    await sql.begin(async (tx) => {
      if ((await loadTime(tx)).activity) throw conflict(tr('Сначала выключите учёт активности, иначе отметки начнут копиться снова'));
      const gone = await tx`delete from work_days`;
      await audit(tx, { userId: u.id, action: 'delete', entity: 'settings', title: tr('Отметки активности'), data: { days: gone.count } });
      await changedTime(tx, 'all');
    });
    return { ok: true };
  });
}
