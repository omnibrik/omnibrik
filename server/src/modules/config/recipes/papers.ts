// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import type { FieldDef } from '@crm/shared/fields';
import { choice, field, must, val, when, workdays } from '../../../seed/processes.ts';
import { kinds, roles } from '../templates/common.ts';
import { base } from '../templates/kit.ts';
import { book } from './book.ts';
import { onDate } from './steps.ts';

const DATES = 'bases.deadlines';
const deadlines: FieldDef[] = [
  field('tm_what', 'Что заканчивается', 'text', { ...must, hint: 'Договор, лицензия, страховка, аренда' }), field('tm_until', 'Действует до', 'date', must), field('tm_who', 'Кто отвечает', 'user'),
  field('tm_status', 'Статус', 'list', { initial: { value: 'on' }, options: [choice('on', 'Действует', 'green'), choice('off', 'Больше не нужно', 'slate')] }), field('tm_file', 'Документ', 'file'), field('tm_note', 'Заметка', 'long'),
];

export const papers = book('papers', () => ({
  date_remind: {
    name: 'Напомнить о сроке', about: 'Заранее, до даты из таблицы, тот, кто отвечает, получает задачу: продлить или закрыть. Внесли срок поздно, и задача придёт сразу. Подходит к любой базе, где есть дата.', icon: 'bell', kind: 'paperwork', words: 'договор заканчивается лицензия страховка продлить срок действия аренда паспорт',
    asks: { days: { name: 'За сколько дней напомнить', at: 'start.shift.n', max: 365 } },
    def: onDate('dr', {
      base: DATES, field: 'tm_until', shift: { n: 14, unit: 'day', dir: 'before' }, open: [when('tm_status', 'eq', 'on')], title: 'Скоро закончится: {{row.tm_what}}',
      who: { kind: 'ref', ref: 'row.tm_who', otherwise: { kind: 'role', roleId: 'roles.owner', team: 'any' } }, ask: 'решает, что делать: {{row.tm_what}}, действует до {{row.tm_until}}', due: workdays(5), question: ['Что решили', 'Что решили?'],
      next: { id: 'next', label: 'Продлили', color: 'green', day: 'Новая дата' }, ends: [{ id: 'off', label: 'Больше не нужно', color: 'slate', set: { tm_status: val('off') } }],
    }),
  },
}), { deadlines }, () => ({
  kinds: kinds('paperwork'), roles: roles('owner'),
  bases: { deadlines: { ...base('Сроки', 'clock', 'Что и когда заканчивается', deadlines), views: { kalendar: { name: 'Календарь', type: 'calendar', config: { sort: [], columns: [], dateField: 'tm_until' } } } } },
}));
