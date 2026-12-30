// Правила поля «Время для записи» в запросах: одни и те же для полей базы, форм процессов и документа настройки.
import { z } from 'zod';
import { newSlot } from '@crm/shared/slots';
import type { Filter } from '@crm/shared/fields';

const start = newSlot();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата в виде ГГГГ-ММ-ДД');
const time = z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, 'Время в виде ЧЧ:ММ');

/** ref: как записаны ссылки на поля и роли. В документе настройки это адреса, в остальных местах id. */
export const slotShape = <T>(where: z.ZodType<T>, ref = z.string().max(120)) => ({
  same: ref.optional().describe('Поле базы. Только в форме процесса: взять правила и занятость из поля базы, остальное тогда не нужно'),
  by: ref.optional().describe('К кому или к чему. Соседнее поле «Сотрудник» или «Связь с базой». Без него очередь одна на всех'),
  roles: z.array(ref).max(100).optional().describe('Роли. Люди каких ролей принимают, если записывают к сотруднику или часы берутся из смен. Пусто: любые'),
  when: z.enum(['hours', 'shift']).optional().describe('Когда можно записаться. hours: в часы из hours (обычно). shift: пока на смене тот, кто принимает, по опубликованному графику; hours тогда не нужны. Мест столько, сколько людей на смене'),
  team: ref.optional().describe('Команда. Для when: shift без сотрудника в by: люди какой команды принимают'),
  crowd: z.boolean().optional().describe('Больше записей, чем людей. Для when: shift, если записывают к строке базы. true: записей сразу бывает столько, сколько свободных строк, даже если на смене один человек'),
  where: where.optional().describe('Какие строки. Если записывают к строке базы: какие подходят'),
  minutes: z.number().int().min(5, 'Не короче 5 минут').max(1440, 'Не длиннее суток').default(start.minutes).describe('Длительность. Сколько минут длится запись'),
  gap: z.number().int().min(0).max(1440).default(start.gap).describe('Перерыв. Сколько минут между записями'),
  hours: z.array(z.object({
    days: z.array(z.number().int().min(1).max(7)).max(7).describe('Дни недели. 1 понедельник … 7 воскресенье'),
    from: time.describe('Начало. ЧЧ:ММ по часам компании'),
    to: time.describe('Конец. ЧЧ:ММ, до полуночи пишут 24:00'),
  })).max(30).default(start.hours).describe('Рабочие часы. Для перерыва на обед укажите два промежутка'),
  off: z.array(day).max(400).default(start.off).describe('Дни без записи'),
  holidays: z.boolean().default(start.holidays).describe('Праздники. В праздники компании записи нет'),
  notice: z.number().int().min(0).max(8760).default(start.notice).describe('Самое позднее. За сколько часов до начала клиент ещё может записаться'),
  ahead: z.number().int().min(1).max(366).default(start.ahead).describe('Самое раннее. На сколько дней вперёд открыта запись'),
  cancel: z.number().int().min(0).max(8760).nullable().default(start.cancel).describe('Отмена. За сколько часов до начала клиент ещё может отменить сам. null: не может'),
  choose: z.boolean().default(start.choose).describe('Выбирает сам. Клиент видит, к кому записывается. Нет: запишут к любому свободному'),
});
export const slotSchema = (where: z.ZodType<Filter>) => z.object(slotShape(where));
