// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import type { FieldDef } from '@crm/shared/fields';
import { all, branch, choice, condition, field, must, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { def, kinds, roles } from '../templates/common.ts';
import { base } from '../templates/kit.ts';
import { book } from './book.ts';

const DATES = 'bases.deadlines';
const deadlines: FieldDef[] = [
  field('tm_what', 'Что заканчивается', 'text', { ...must, hint: 'Договор, лицензия, страховка, аренда' }), field('tm_until', 'Действует до', 'date', must), field('tm_who', 'Кто отвечает', 'user'),
  field('tm_status', 'Статус', 'list', { initial: { value: 'on' }, options: [choice('on', 'Действует', 'green'), choice('off', 'Больше не нужно', 'slate')] }), field('tm_file', 'Документ', 'file'), field('tm_note', 'Заметка', 'long'),
];

export const papers = book('papers', () => ({
  date_remind: {
    name: 'Напомнить о сроке', about: 'За две недели до даты из таблицы тот, кто отвечает, получает задачу: продлить или закрыть. Внесли срок позже, и задача придёт сразу. Подходит к любой базе, где есть дата.', icon: 'bell', kind: 'paperwork', words: 'договор заканчивается лицензия страховка продлить срок действия аренда паспорт',
    def: def({
      start: { kind: 'date', baseId: DATES, field: 'tm_until', shift: { n: 2, unit: 'week', dir: 'before' }, time: '10:00', missed: true, filter: all(when('tm_status', 'eq', 'on')) }, title: 'Скоро закончится: {{row.tm_what}}',
      steps: [
        task('dr_do', { kind: 'ref', ref: 'row.tm_who', otherwise: { kind: 'role', roleId: 'roles.owner', team: 'any' } }, 'решает, что делать: {{row.tm_what}}, действует до {{row.tm_until}}', workdays(5), [
          field('dr_said', 'Что решили', 'list', { ...must, options: [choice('next', 'Продлили', 'green'), choice('off', 'Больше не нужно', 'slate')] }),
          field('dr_day', 'Новая дата', 'date', { showWhen: all(when('dr_said', 'eq', 'next')), requiredWhen: all(when('dr_said', 'eq', 'next')) }),
        ], { late: 'lead' }),
        condition('dr_what', 'Продлили?',
          branch('dr_yes', 'Да', all(when('data.dr_said', 'eq', 'next')), record('dr_next', 'update', DATES, 'source', { tm_until: ref('data.dr_day') })),
          branch('dr_no', 'Нет', null, record('dr_off', 'update', DATES, 'source', { tm_status: val('off') }))),
      ],
    }),
  },
}), { deadlines }, () => ({
  kinds: kinds('paperwork'), roles: roles('owner'),
  bases: { deadlines: { ...base('Сроки', 'clock', 'Что и когда заканчивается', deadlines), views: { kalendar: { name: 'Календарь', type: 'calendar', config: { sort: [], columns: [], dateField: 'tm_until' } } } } },
}));
