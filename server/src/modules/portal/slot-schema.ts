// Правила полей «Время для записи» и «Бронь по дням» в запросах: одни и те же для полей базы, форм процессов и документа настройки.
import { z } from 'zod';
import { newSlot, newStay } from '@crm/shared/slots';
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
  service: ref.optional().describe('Услуга. Соседнее поле «Связь с базой», в котором её выбирают: от неё зависят длительность и те, кто принимает'),
  serviceMinutes: ref.optional().describe('Минуты услуги. Числовое поле базы услуг. Несколько услуг складываются, ноль времени не добавляет, а у услуги без числа обычная длительность minutes. Без него запись всегда длится minutes'),
  serviceWho: z.array(ref).max(10).optional().describe('Кто делает услугу. Поля базы услуг: «Сотрудник», если записывают к сотруднику, или связь с той же базой, к строкам которой записывают. Предлагаются только они; пусто у самой услуги: все'),
  minutes: z.number().int().min(5, 'Не короче 5 минут').max(1440, 'Не длиннее суток').default(start.minutes).describe('Длительность. Сколько минут длится запись'),
  gap: z.number().int().min(0).max(1440).default(start.gap).describe('Перерыв. Сколько минут между записями'),
  step: z.number().int().min(5, 'Не чаще чем раз в 5 минут').max(1440, 'Не реже раза в сутки').optional().describe('Шаг. Через сколько минут начинается следующая возможная запись. Без него сразу после обычной записи и перерыва. Пригодится, когда услуги разной длины'),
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

const usual = newStay();
/** «Бронь по дням»: правила поля «Дата», с которого она начинается. */
export const stayShape = <T>(where: z.ZodType<T>, ref = z.string().max(120)) => ({
  same: ref.optional().describe('Поле базы. Только в форме процесса: взять правила и занятость из поля базы, остальное, кроме until и by, тогда не нужно'),
  until: ref.describe('До какого дня. Соседнее поле типа date, обычное'),
  by: ref.optional().describe('Какое место. Соседнее поле «Связь с базой»: квартира, машина, велосипед. Без него место одно на всех'),
  where: where.optional().describe('Какие строки. Какие места той базы подходят'),
  turn: z.boolean().default(usual.turn).describe('Последний день свободен. true: выезд и новый заезд бывают в один день. false: последний день тоже занят, и бронь бывает на один день'),
  min: z.number().int().min(1).max(366).default(usual.min).describe('Самая короткая. На сколько суток клиент бронирует самое меньшее; с turn: false считаются дни'),
  max: z.number().int().min(1).max(366).default(usual.max).describe('Самая длинная. На сколько суток клиент бронирует самое большее'),
  notice: z.number().int().min(0).max(365).default(usual.notice).describe('Самое позднее. За сколько дней до начала клиент ещё может забронировать'),
  ahead: z.number().int().min(1).max(731).default(usual.ahead).describe('Самое раннее. На сколько дней вперёд открыта бронь'),
  off: z.array(day).max(400).default(usual.off).describe('Дни без брони'),
  cancel: z.number().int().min(0).max(365).nullable().default(usual.cancel).describe('Отмена. За сколько дней до начала клиент ещё может отменить сам. null: не может'),
  choose: z.boolean().default(usual.choose).describe('Выбирает сам. Клиент видит места и выбирает. Нет: ему достанется любое свободное'),
});
export const staySchema = (where: z.ZodType<Filter>) => z.object(stayShape(where));
