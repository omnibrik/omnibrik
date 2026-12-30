// Свободное время для форм сотрудников и для ИИ-агента. Правила поля сервер берёт сам: присланным условиям верить нельзя, они рассказали бы о чужих строках.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { formatInZone, isSlot, type FreeTimes } from '@crm/shared/slots';
import { mark, tr } from '@crm/shared/i18n';
import type { FieldDef } from '@crm/shared/fields';
import { me, type SessionUser } from '../../core/access.ts';
import { loadFields } from '../../core/base-fields.ts';
import { bad, missing } from '../../core/errors.ts';
import { registerOperation } from '../../core/operations.ts';
import { read } from '../../core/read.ts';
import { freeTimes } from '../../core/slots.ts';
import type { Db } from '../../db.ts';
import { findBase, findField, findProcess, findUser, isUuid } from '../api/names.ts';
import { openBase, openRow } from '../bases/common.ts';
import { openStart } from '../engine/drafts.ts';
import { getTask } from '../engine/read.ts';

const query = z.object({
  field: z.string().min(1).max(60), who: z.guid().optional(), from: z.iso.date().optional(),
  /** Откуда поле: задача, запуск процесса или база. row: строка, которую переносят или с которой запускают. */
  task: z.guid().optional(), process: z.guid().optional(), row: z.guid().optional(),
});
async function sourceOf(db: Db, user: SessionUser, q: z.infer<typeof query>): Promise<{ fields: FieldDef[]; rowId?: string; requestId?: string }> {
  if (q.task) {
    const t = await getTask(db, user, q.task);
    return { fields: t.form, requestId: t.requestId };
  }
  if (q.process) return { fields: (await openStart(db, user, q.process, q.row)).def.form };
  const [f] = await db<{ base_id: string }[]>`select base_id from fields where id = ${q.field} and archived_at is null`;
  if (!f) throw missing('Такого поля нет');
  if (q.row) {
    const { row } = await openRow(db, user, q.row, 'view');
    if (row.baseId !== f.base_id) throw missing('Такого поля нет');
    return { fields: await loadFields(db, f.base_id), rowId: q.row };
  }
  const sight = await openBase(db, user, f.base_id, 'view').catch(() => openBase(db, user, f.base_id, 'create'));
  if (!sight.fields.some((x) => x.id === q.field)) throw missing('Такого поля нет');
  return { fields: await loadFields(db, f.base_id) };
}

export default async function slots(app: FastifyInstance) {
  const { sql } = app;
  app.get('/slots', async (req): Promise<FreeTimes> => {
    const u = me(req);
    const q = read(query, req.query);
    const from = await sourceOf(sql, u, q);
    const f = from.fields.find((x) => x.id === q.field);
    if (!f || !isSlot(f)) throw missing('У этого поля нет времени для записи');
    return freeTimes(sql, f, from.fields, { who: q.who, from: q.from, outside: false, rowId: from.rowId, requestId: from.requestId });
  });
}

registerOperation({
  id: 'slots.free', title: mark('Свободное время для записи'), about: mark('Когда можно записаться: по полю «Время для записи» базы, формы запуска или задачи. Выбранное время передайте значением этого поля в rows.create, rows.update, requests.start или tasks.complete: занятое сервер не примет.'),
  scope: ['bases', 'processes'], kind: 'read', words: mark('запись на приём бронь расписание слот календарь окно'),
  input: z.object({
    base: z.string().max(200).optional().describe('База: название или id. Нужно одно из трёх: base, process или task'), process: z.string().max(200).optional().describe('Процесс: название или id, если время выбирают в форме запуска'), task: z.guid().optional().describe('id задачи, если время выбирают в её форме'),
    field: z.string().min(1).max(200).describe('Поле «Время для записи»: название или id'), who: z.string().max(200).optional().describe('К кому или к чему: id строки, id сотрудника или его имя. Без него время, когда свободен хоть кто-то'),
    from: z.iso.date().optional().describe('С какого дня смотреть, ГГГГ-ММ-ДД. Без него с сегодняшнего'),
  }),
  example: { base: 'Записи', field: 'Время' },
  output: z.object({
    timezone: z.string().describe('Часовой пояс компании'), minutes: z.number().describe('Сколько минут длится запись'),
    days: z.array(z.object({ date: z.string().describe('День по времени компании'), times: z.array(z.object({ at: z.string().describe('Начало в UTC. Это значение и передавайте в поле'), local: z.string().describe('Начало по времени компании, ЧЧ:ММ') })).describe('Свободное время') })).describe('Дни, в которых есть свободное время'),
    next: z.string().nullable().describe('С какого дня спросить дальше. null: дальше записи нет'),
  }),
  run: async (q, ctx) => {
    if ([q.base, q.process, q.task].filter(Boolean).length !== 1) throw bad(tr('Нужно одно из трёх: base, process или task'));
    const p = q.process ? await findProcess(ctx, q.process) : null;
    const fields = q.base ? (await findBase(ctx, q.base)).fields : p ? p.def.form : (await ctx.call<{ form: FieldDef[] }>('GET', `/tasks/${q.task}`)).form;
    const f = findField(fields, q.field);
    const by = fields.find((x) => x.id === f.slot?.by);
    const who = q.who && by ? (isUuid(q.who) ? q.who : by.type === 'user' ? (await findUser(ctx, q.who)).id : null) : undefined;
    if (who === null) throw bad(tr('Чтобы записать к строке базы, укажите её id'));
    const at = new URLSearchParams({ field: f.id, ...(who ? { who } : {}), ...(q.from ? { from: q.from } : {}), ...(q.task ? { task: q.task } : {}), ...(p ? { process: p.id } : {}) });
    const r = await ctx.call<FreeTimes>('GET', `/slots?${at}`);
    return { timezone: r.timezone, minutes: r.minutes, days: r.days.map((d) => ({ date: d.date, times: d.times.map((t) => ({ at: t, local: formatInZone(t, r.timezone) })) })), next: r.next };
  },
});
