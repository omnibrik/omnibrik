// Учёт просмотров: сколько сотрудник посмотрел, где его предел и что он открывал.
import { isSecretRef, type FieldDef, type Json } from '@crm/shared/fields';
import { tr, phrase } from '@crm/shared/i18n';
import { VIEW_KINDS, type BaseGrant, type ViewKind } from '@crm/shared/rights';
import type { SessionUser } from '../../core/access.ts';
import { choiceOf } from '../../core/choices.ts';
import { AppError, bad } from '../../core/errors.ts';
import { audit, notify } from '../../core/events.ts';
import { inside } from '../../core/inside.ts';
import { afterReveal } from './alerts.ts';
import { openRef } from '../../core/vault.ts';
import type { Db, Sql } from '../../db.ts';
import { instant, loadWorkdays, momentText, nextDate, zoned, type Workdays } from '../engine/time.ts';

export interface Place {
  id: string;
  name: string;
}
/** Что показать не удалось: предел роли на этот час или день. */
export interface LimitNote {
  text: string;
  shown: number;
  asked: number;
}
export interface Taken {
  /** Строки, которые можно показать. */
  ids: Set<string>;
  limit: LimitNote | null;
}

/** Сегодня и который час по часам компании. */
export async function clock(db: Db): Promise<{ day: string; hour: number; time: string; nextHour: Date; workdays: Workdays }> {
  const workdays = await loadWorkdays(db);
  const { date, minutes } = zoned(new Date(), workdays.timezone);
  const two = (n: number) => String(n).padStart(2, '0');
  return { day: date, hour: Math.floor(minutes / 60), time: `${two(Math.floor(minutes / 60))}:${two(Math.floor(minutes % 60))}`, nextHour: new Date(Date.now() + (60 - (minutes % 60)) * 60_000), workdays };
}

/** Ключ программы или ИИ-агент, который сейчас смотрит от имени человека. null: сам человек. У модуля свой сотрудник, его и так видно. */
const keyNow = (): string | null => {
  const via = inside()?.via;
  return via && (via.kind === 'key' || via.kind === 'agent') ? via.id : null;
};

/**
 * Считает просмотр и возвращает то, что показать можно. Строка, которую человек сегодня уже видел, второй раз не считается;
 * раскрытое значение считается каждый раз. Счёт и решение идут одной командой, поэтому одновременные запросы предел не обойдут.
 */
export async function takeViews(db: Db, user: SessionUser, base: Place, grant: BaseGrant, kind: ViewKind, ids: string[], key = keyNow()): Promise<Taken> {
  if (!ids.length) return { ids: new Set(), limit: null };
  const now = await clock(db);
  const { day, hour } = now;
  const max = grant.limits?.[kind];
  const [r] = await db<{ ids: string[] }[]>`select take_views(${user.id}, ${base.id}, ${kind}, ${ids}::uuid[], ${day}::date, ${hour}::int, ${max?.hour ?? null}::int + x.extra, ${max?.day ?? null}::int + x.extra, ${kind === 'reveal'}, ${key}::uuid) as ids
    from (select coalesce((select extra from view_limits where user_id = ${user.id} and base_id = ${base.id} and kind = ${kind} and day = ${day}::date), 0) as extra) x`;
  const left = new Set(r.ids);
  if (left.size) inside()?.redo?.push(async (after) => {
    // Строки, созданные самим пробным запуском, исчезли вместе с ним.
    const real = (await after<{ id: string }[]>`select id from rows where id = any(${[...left]}::uuid[])`).map((x) => x.id);
    const again = await takeViews(after, user, base, grant, kind, real, key);
    if (again.limit) throw new AppError(429, 'limit', again.limit.text);
  });
  if (left.size === new Set(ids).size) return { ids: left, limit: null };
  return { ids: left, limit: { text: await hitLimit(db, user, base, kind, max!, now), shown: left.size, asked: ids.length } };
}
/** То же, но всё или ничего: для карточки, раскрытия и выгрузки. */
export async function needViews(sql: Sql | Db, user: SessionUser, base: Place, grant: BaseGrant, kind: ViewKind, ids: string[]): Promise<void> {
  let limit: LimitNote | null = null;
  if (ids.length === 1) ({ limit } = await takeViews(sql, user, base, grant, kind, ids));
  else {
    // Не поместилось целиком: ничего не засчитываем, потому что человек ничего и не увидел.
    const back = Symbol('limit');
    try {
      await (sql as Sql).begin(async (tx) => {
        ({ limit } = await takeViews(tx, user, base, grant, kind, ids));
        if (limit) throw back;
      });
    } catch (e) {
      if (e !== back) throw e;
      await hitLimit(sql, user, base, kind, grant.limits![kind]!, await clock(sql));
    }
  }
  if (limit) throw new AppError(429, 'limit', (limit as LimitNote).text);
}

/** Ответ на правку показывает строку целиком. Сегодня её уже видели в списке или в карточке: второй раз не считается. */
export async function needSeen(sql: Sql, user: SessionUser, base: Place, grant: BaseGrant, rowId: string): Promise<void> {
  if (!grant.limits?.card && !grant.limits?.list) return;
  const { day } = await clock(sql);
  if ((await sql`select 1 from view_seen where user_id = ${user.id} and day = ${day}::date and base_id = ${base.id} and row_id = ${rowId} and kind in ('card', 'list') limit 1`).length) return;
  await needViews(sql, user, base, grant, 'card', [rowId]);
}

/** Руководитель сотрудника: ближайший по структуре и не он сам. */
async function leadOf(db: Db, userId: string): Promise<string | null> {
  const [r] = await db<{ id: string }[]>`with recursive up as (
      select t.id, t.parent_id, t.lead_id, 1 as n from teams t join users u on u.team_id = t.id where u.id = ${userId}
      union select t.id, t.parent_id, t.lead_id, up.n + 1 from teams t join up on t.id = up.parent_id where up.n < 20)
    select u.id from up join users u on u.id = up.lead_id where u.status = 'active' and u.id <> ${userId} order by up.n limit 1`;
  return r?.id ?? null;
}
const adminsOf = async (db: Db, except: string) =>
  (await db<{ id: string }[]>`select distinct u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where r.is_admin and u.status = 'active' and u.kind = 'person' and u.id <> ${except}`).map((x) => x.id);
export const bossesOf = async (db: Db, userId: string): Promise<string[]> => [...new Set([(await leadOf(db, userId)) ?? [], await adminsOf(db, userId)].flat())];

/** Человек упёрся в предел. Руководитель узнаёт об этом один раз за день на каждую базу. */
async function hitLimit(db: Db, user: SessionUser, base: Place, kind: ViewKind, max: { hour?: number | null; day?: number | null }, now: Awaited<ReturnType<typeof clock>>): Promise<string> {
  const [hit] = await db<{ id: string }[]>`insert into view_limits (user_id, base_id, kind, day) values (${user.id}, ${base.id}, ${kind}, ${now.day}::date) on conflict do nothing returning id`;
  const [{ used, extra }] = await db<{ used: number; extra: number }[]>`select coalesce(sum(n), 0)::int as used, coalesce((select extra from view_limits where user_id = ${user.id} and base_id = ${base.id} and kind = ${kind} and day = ${now.day}::date), 0) as extra
    from view_counts where user_id = ${user.id} and base_id = ${base.id} and kind = ${kind} and day = ${now.day}::date`;
  const daily = max.day != null && used >= max.day + extra;
  const n = (daily ? max.day! : (max.hour ?? max.day!)) + extra;
  const next = daily || max.hour == null ? instant(nextDate(now.day), '00:00', now.workdays.timezone) : now.nextHour;
  const onlyAdmin = (await choiceOf(db, 'limitRaise')) === 'admin';
  if (hit) {
    const params = { name: user.name, base: base.name, what: VIEW_KINDS[kind], n };
    const admins = await adminsOf(db, user.id);
    const lead = await leadOf(db, user.id);
    await notify(db, admins, phrase('{name}: достигнут предел просмотров базы «{base}». {what}: {n}. Предел можно поднять на сегодня', params), `/guard/${hit.id}`, 'guard');
    // Руководителю, который поднять предел не вправе, это и не обещаем.
    if (lead && !admins.includes(lead)) await notify(db, [lead], onlyAdmin ? phrase('{name}: достигнут предел просмотров базы «{base}». {what}: {n}. Поднять его может администратор', params) : phrase('{name}: достигнут предел просмотров базы «{base}». {what}: {n}. Предел можно поднять на сегодня', params), `/guard/${hit.id}`, 'guard');
  }
  const params = { base: base.name, n, at: momentText(next, now.workdays.timezone) };
  const text = daily || max.hour == null
    ? { list: tr('На сегодня это всё: ваш предел {n} {n|строка|строки|строк} базы «{base}» в день. Дальше можно с {at}', params), card: tr('На сегодня это всё: ваш предел {n} {n|карточка|карточки|карточек} базы «{base}» в день. Дальше можно с {at}', params), reveal: tr('На сегодня это всё: ваш предел {n} {n|раскрытие|раскрытия|раскрытий} базы «{base}» в день. Дальше можно с {at}', params) }[kind]
    : { list: tr('Ваш предел {n} {n|строка|строки|строк} базы «{base}» в час. Дальше можно с {at}', params), card: tr('Ваш предел {n} {n|карточка|карточки|карточек} базы «{base}» в час. Дальше можно с {at}', params), reveal: tr('Ваш предел {n} {n|раскрытие|раскрытия|раскрытий} базы «{base}» в час. Дальше можно с {at}', params) }[kind];
  return `${text}. ${onlyAdmin ? tr('Если нужно сейчас, напишите администратору: он может поднять предел на сегодня') : tr('Если нужно сейчас, напишите руководителю: он может поднять предел на сегодня')}`;
}

export interface Seen {
  kind: 'card' | 'reveal' | 'copy' | 'export' | 'log';
  baseId?: string | null;
  rowId?: string | null;
  requestId?: string | null;
  field?: Pick<FieldDef, 'id' | 'name'>;
  n?: number;
  /** Значение показано сразу, без кнопки: экран перечитывается сам, поэтому за 10 минут остаётся одна запись. */
  once?: boolean;
}
/** Запись в «Кто что открывал». Карточка и отчёт перечитываются сами, поэтому за 10 минут остаётся одна запись. */
export async function logView(db: Db, userId: string, v: Seen, key = keyNow()): Promise<void> {
  const again = v.kind === 'card' || v.kind === 'log' || v.once;
  inside()?.redo?.push(async (after) => {
    const gone = (v.rowId && !(await after`select 1 from rows where id = ${v.rowId}`).length) || (v.requestId && !(await after`select 1 from requests where id = ${v.requestId}`).length);
    if (!gone) await logView(after, userId, v, key);
  });
  await db`insert into view_log (user_id, kind, base_id, row_id, request_id, field_id, field, n, key_id)
    select ${userId}, ${v.kind}, ${v.baseId ?? null}::uuid, ${v.rowId ?? null}::uuid, ${v.requestId ?? null}::uuid, ${v.field?.id ?? null}, ${v.field?.name ?? null}, ${v.n ?? null}::int, ${key}::uuid
    ${again ? db`where not exists (select 1 from view_log x where x.user_id = ${userId} and x.kind = ${v.kind} and x.key_id is not distinct from ${key}::uuid and x.row_id is not distinct from ${v.rowId ?? null}::uuid ${v.once ? db`and x.request_id is not distinct from ${v.requestId ?? null}::uuid and x.field_id = ${v.field?.id ?? ''}` : db``} and x.at > now() - interval '10 minutes')` : db``}`;
}

export interface Hidden {
  field: FieldDef;
  value: Json | undefined;
  /** Для журнала: «Клиенты, № 5». */
  title: string;
  base?: { place: Place; grant: BaseGrant };
  rowId?: string;
  requestId?: string;
  /** Нужен свежий вход. Нет значения: только для секрета. */
  fresh?: boolean;
  /** Закрыт был файл: после открытия его можно скачать, см. seesFile. */
  files?: string[];
}
/** Открывает одно скрытое значение. Право проверяет вызывающий. Запись в журнал появляется раньше, чем человек увидит значение. */
export async function revealValue(sql: Sql | Db, user: SessionUser, h: Hidden, copy: boolean): Promise<{ value: string; files?: { id: string; name: string }[] }> {
  if (h.value === undefined || h.value === null || h.value === '') throw bad('Это поле не заполнено');
  if (h.base) await needViews(sql, user, h.base.place, h.base.grant, 'reveal', [h.rowId!]);
  const value = isSecretRef(h.value) ? await openRef(sql, h.value) : String(h.value);
  await logView(sql, user.id, { kind: copy ? 'copy' : 'reveal', baseId: h.base?.place.id, rowId: h.rowId, requestId: h.requestId, field: h.field });
  await audit(sql, { userId: user.id, action: copy ? 'copy_hidden' : 'reveal', entity: h.rowId ? 'row' : 'request', entityId: h.rowId ?? h.requestId, title: `${h.title}: ${h.field.name}`, data: { field: h.field.id } });
  if (h.base) await afterReveal(sql, user.id, h.base.place);
  if (h.files) return { value, files: await sql<{ id: string; name: string }[]>`select id, name from files where id = any(${h.files}::uuid[])` };
  return { value };
}
