// Виды смен, сколько людей нужно и правила графика.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { COLORS } from '@crm/shared/directory';
import { tr } from '@crm/shared/i18n';
import { APPROVERS, CHECKS, clockLength, DUTY_BY, hoursText, NOW_SIGHTS, SIGHTS, SWAP_MODES, type ShiftRules } from '@crm/shared/shifts';
import { me, need, type SessionUser } from '../../core/access.ts';
import { bad, forbidden, missing } from '../../core/errors.ts';
import { audit, emit } from '../../core/events.ts';
import { read } from '../../core/read.ts';
import type { Db } from '../../db.ts';
import { loadRules } from './duty.ts';
import { clock, pushShifts, rest } from './edit.ts';
import { planner, plansTeam, toKind, toNeed } from './store.ts';

const uuid = z.guid('Не найдено');
const kindBody = z.object({ name: z.string().trim().min(1, 'Напишите название').max(60, 'Не длиннее 60 символов'), color: z.enum(COLORS, 'Выберите цвет').default('blue'), from: clock, to: clock, rest: rest.default(0) });
const needBody = z.object({
  name: z.string().trim().max(100, 'Не длиннее 100 символов').default(''), teamId: uuid.nullable().default(null), roleId: uuid,
  days: z.array(z.number().int().min(1).max(7)).min(1, 'Выберите хотя бы один день').max(7).transform((x) => [...new Set(x)].sort()), from: clock, to: clock, people: z.number().int('Целое число').min(1, 'Хотя бы один человек').max(1000, 'Не больше 1000'),
});
const keys = <T extends string>(x: Record<T, string>) => z.enum(Object.keys(x) as [T, ...T[]]);
const check = keys(CHECKS);
/** Из этой же схемы берётся раздел документа настройки, поэтому описания полей здесь. */
export const rulesShape = {
  minRest: z.number().min(0, 'Не меньше нуля').max(48, 'Не больше 48 часов').describe('Отдых между сменами. Сколько часов, от 0 до 48'),
  checks: z.object({
    overlap: check.describe('Две смены в одно время'), rest: check.describe('Отдыха меньше, чем нужно'), away: check.describe('Смена в отпуск'), cant: check.describe('День, в который человек просил не ставить'),
  }).describe('Неудобные смены. off: не проверять, warn: предупредить того, кто ведёт график, deny: не дать опубликовать. Сам человек такую смену себе не возьмёт ни при warn, ни при deny'),
  keep: z.number().int('Целое число минут').min(0, 'Не меньше нуля').max(720, 'Не больше 12 часов').describe('Доделать после смены. Сколько минут начатая задача остаётся за человеком, когда его смена кончилась'),
  late: z.number().int('Целое число минут').min(0, 'Не меньше нуля').max(240, 'Не больше 4 часов').describe('Не считать опозданием. На сколько минут можно прийти позже или уйти раньше'),
  over: z.number().int('Целое число минут').min(0, 'Не меньше нуля').max(480, 'Не больше 8 часов').describe('Переработка. Со скольких минут сверх плана'),
  back: z.number().int('Целое число дней').min(0, 'Не меньше нуля').max(366, 'Не больше года').describe('Правки задним числом. На сколько дней назад можно менять график. Прошлый график нужен, чтобы сравнить план и факт'),
  see: keys(SIGHTS).describe('Чей график видят сотрудники. own: только свой, team: своей команды, all: всей компании. Руководителю команды его людей видно всегда'),
  now: keys(NOW_SIGHTS).describe('Кому видно, кто сейчас на смене. Отметка в «Кто есть кто» и блок на странице раздела. all: всем, team: своей команде, lead: только тем, кто ведёт график'),
  swaps: keys(SWAP_MODES).describe('Обмен сменами. lead: после согласия коллеги решает руководитель, free: достаточно согласия коллеги, off: нельзя'),
  take: keys(SWAP_MODES).describe('Свободные смены. free: человек берёт сам, lead: просит, а решает руководитель, off: раздаёт только руководитель'),
  approver: keys(APPROVERS).describe('Кто решает обмены и просьбы. lead: руководитель команды или отдела над ней, planner: только те, у кого есть право schedule'),
  wishes: z.boolean().describe('Отметки «не могу в этот день». Могут ли сотрудники их ставить'),
  duty: keys(DUTY_BY).describe('Кто считается на смене, если смены отмечают кнопкой. button: кто её нажал, plan: кто стоит в графике'),
};
export const rulesBody = z.object(rulesShape);

async function saveRules(tx: Db, u: SessionUser, b: ShiftRules): Promise<void> {
  await tx`select pg_advisory_xact_lock(hashtextextended('settings:shifts', 0))`;
  const before = await loadRules(tx);
  await tx`insert into settings (key, value) values ('shifts', ${tx.json(b as never)}) on conflict (key) do update set value = excluded.value`;
  await audit(tx, { userId: u.id, action: 'change', entity: 'settings', title: tr('Правила графика смен'), data: { before, after: b } });
  await pushShifts(tx);
  await emit(tx, 'push', { userIds: 'all', topic: 'company' });
}

/** Нужны люди в команде: это решает тот, кто ведёт её график. Для всей компании нужно право на график всех. */
function needTeam(u: SessionUser, teamId: string | null): void {
  if (!plansTeam(u, teamId)) throw forbidden(teamId ? tr('График этой команды ведёте не вы') : tr('Сколько людей нужно всей компании, решает тот, кто ведёт график всех. Выберите свою команду'));
}
const saved = <T extends Record<string, unknown>>({ from, to, teamId, roleId, ...b }: T & { from?: string; to?: string; teamId?: string | null; roleId?: string }) => ({
  ...b, ...(from ? { from_at: from } : {}), ...(to ? { to_at: to } : {}), ...(teamId === undefined ? {} : { team_id: teamId }), ...(roleId ? { role_id: roleId } : {}),
});
function restFits(b: { from: string; to: string; rest: number }): void {
  if (b.rest >= clockLength(b)) throw bad(tr('Перерыв не короче самой смены'), { rest: tr('Меньше длины смены') });
}

export default async function settings(app: FastifyInstance) {
  const { sql } = app;

  // ——— Виды смен ———
  app.post('/shifts/kinds', async (req) => {
    const u = need(req, 'schedule');
    const b = read(kindBody, req.body);
    restFits(b);
    return sql.begin(async (tx) => {
      const [k] = await tx`insert into shift_kinds ${tx({ ...saved(b), position: tx`(select coalesce(max(position), 0) + 1 from shift_kinds)` } as never)} returning *`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'shift_kind', entityId: k.id, title: k.name });
      await pushShifts(tx);
      return toKind(k);
    });
  });
  app.patch('/shifts/kinds/:id', async (req) => {
    const u = need(req, 'schedule');
    const { id } = req.params as { id: string };
    const patch = read(kindBody.partial(), req.body);
    return sql.begin(async (tx) => {
      const [old] = await tx`select * from shift_kinds where id = ${id} and archived_at is null for update`;
      if (!old) throw missing(tr('Такого вида смены нет'));
      // Значения по умолчанию частичная схема тоже подставляет, поэтому берём только присланное.
      const sent = Object.fromEntries(Object.entries(patch).filter(([k]) => k in (req.body as object)));
      const next = { ...toKind(old), ...sent };
      restFits(next);
      const [k] = await tx`update shift_kinds set ${tx({ name: next.name, color: next.color, rest: next.rest, from_at: next.from, to_at: next.to })} where id = ${id} returning *`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'shift_kind', entityId: id, title: k.name, data: { before: toKind(old), after: toKind(k) } });
      await pushShifts(tx);
      return toKind(k);
    });
  });
  app.put('/shifts/kinds/order', async (req) => {
    const u = need(req, 'schedule');
    const { ids } = read(z.object({ ids: z.array(uuid).max(500) }), req.body);
    await sql.begin(async (tx) => {
      await tx`update shift_kinds k set position = x.n from unnest(${ids}::uuid[]) with ordinality as x(id, n) where k.id = x.id`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'shift_kind', title: tr('Порядок видов смен') });
      await pushShifts(tx);
    });
    return { ok: true };
  });

  // ——— Сколько людей нужно ———
  const naming = async (tx: Db, b: z.output<typeof needBody>): Promise<string> => {
    const [r] = await tx<{ name: string }[]>`select name from roles where id = ${b.roleId}`;
    if (!r) throw bad(tr('Такой роли нет'), { roleId: tr('Выберите из списка') });
    if (b.teamId && !(await tx`select 1 from teams where id = ${b.teamId} and archived_at is null`).length) throw bad(tr('Такой команды нет'), { teamId: tr('Выберите из списка') });
    return b.name || `${r.name}, ${hoursText(b)}`;
  };
  app.post('/shifts/needs', async (req) => {
    const u = me(req);
    const b = read(needBody, req.body);
    needTeam(u, b.teamId);
    return sql.begin(async (tx) => {
      const name = await naming(tx, b);
      const [n] = await tx`insert into shift_needs ${tx({ ...saved(b), name, position: tx`(select coalesce(max(position), 0) + 1 from shift_needs)` } as never)} returning *`;
      await audit(tx, { userId: u.id, action: 'create', entity: 'shift_need', entityId: n.id, title: name });
      await pushShifts(tx);
      return toNeed(n);
    });
  });
  app.patch('/shifts/needs/:id', async (req) => {
    const u = me(req);
    const { id } = req.params as { id: string };
    const patch = read(needBody.partial(), req.body);
    return sql.begin(async (tx) => {
      const [old] = await tx`select * from shift_needs where id = ${id} and archived_at is null for update`;
      if (!old || !plansTeam(u, old.team_id)) throw missing(tr('Такой записи нет'));
      const sent = Object.fromEntries(Object.entries(patch).filter(([k]) => k in (req.body as object)));
      const { id: _, ...was } = toNeed(old);
      const next = { ...was, ...sent } as z.output<typeof needBody>;
      needTeam(u, next.teamId);
      // Название, которое система составила сама, меняется вместе с ролью и часами.
      const auto = was.name === (await naming(tx, { ...was, name: '' })) && !('name' in sent);
      const name = await naming(tx, auto ? { ...next, name: '' } : next);
      const [n] = await tx`update shift_needs set ${tx({ ...saved(next), name } as never)} where id = ${id} returning *`;
      await audit(tx, { userId: u.id, action: 'change', entity: 'shift_need', entityId: id, title: name, data: { before: toNeed(old), after: toNeed(n) } });
      await pushShifts(tx);
      return toNeed(n);
    });
  });

  // ——— Убрать и вернуть ———
  for (const [path, table, entity] of [['kinds', 'shift_kinds', 'shift_kind'], ['needs', 'shift_needs', 'shift_need']] as const) {
    for (const act of ['archive', 'restore'] as const) {
      app.post(`/shifts/${path}/:id/${act}`, async (req) => {
        const u = path === 'kinds' ? need(req, 'schedule') : me(req);
        const { id } = req.params as { id: string };
        await sql.begin(async (tx) => {
          const [x] = await tx`select * from ${tx(table)} where id = ${id} for update`;
          if (!x || (path === 'needs' && !plansTeam(u, x.team_id))) throw missing(tr('Такой записи нет'));
          await tx`update ${tx(table)} set archived_at = ${act === 'archive' ? tx`coalesce(archived_at, now())` : null} where id = ${id}`;
          await audit(tx, { userId: u.id, action: act, entity, entityId: id, title: x.name });
          await pushShifts(tx);
        });
        return { ok: true };
      });
    }
  }

  // ——— Правила ———
  app.get('/settings/shifts', async (req): Promise<ShiftRules> => {
    if (planner(me(req)) === null) need(req, 'schedule');
    return loadRules(sql);
  });
  app.put('/settings/shifts', async (req) => {
    const u = need(req, 'schedule');
    const b = read(rulesBody, req.body);
    await sql.begin((tx) => saveRules(tx, u, b));
    return { ok: true };
  });
}
