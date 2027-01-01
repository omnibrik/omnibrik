// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import type { FieldDef } from '@crm/shared/fields';
import type { Operand, Step } from '@crm/shared/process';
import { all, approval, branch, choice, condition, end, field, must, notify, record, ref, starter, val, when, workdays } from '../../../seed/processes.ts';
import { def, kinds, roles } from '../templates/common.ts';
import { base, role } from '../templates/kit.ts';
import { book } from './book.ts';

const ABSENCES = 'bases.absences';
const kindsOfRest = [choice('rest', 'Отпуск', 'blue'), choice('own', 'По личным делам', 'violet'), choice('ill', 'Больничный', 'gold')];
const absences: FieldDef[] = [
  field('ab_name', 'Имя', 'text', must), field('ab_who', 'Кого не будет', 'user', must), field('ab_kind', 'Причина', 'list', { options: kindsOfRest }), field('ab_from', 'С какого дня', 'date', must), field('ab_to', 'По какой день', 'date', must), field('ab_instead', 'Кто заменит', 'user'),
  field('ab_status', 'Статус', 'list', { initial: { value: 'ok' }, options: [choice('ok', 'Согласован', 'green'), choice('off', 'Отменён', 'slate')] }),
];
/** Системное действие с людьми: в отпуске человек и для задач, и для смен, и для записи на время. */
const mark = (id: string, action: 'user.away' | 'user.back', title: string, inputs: Record<string, Operand>): Step => ({ id, kind: 'action', action, title, inputs });

export const staff = book('people', () => ({
  day_off: {
    name: 'Заявка на отпуск', about: 'Сотрудник просит дни сам, управляющий решает одной кнопкой. Отпуск сразу отмечен: задачи этих дней получит тот, кто заменит, а в календаре видно, кого и когда не будет.', icon: 'calendar', kind: 'staff', every: true, words: 'отгул больничный выходной отсутствие отпуск кадры',
    def: def({
      title: 'Отпуск: {{req.starter}}, {{data.vc_from}} – {{data.vc_to}}',
      form: [
        field('vc_kind', 'Причина', 'list', { ...must, options: kindsOfRest }), field('vc_from', 'С какого дня', 'date', must), field('vc_to', 'По какой день', 'date', must), field('vc_instead', 'Кто заменит', 'user'), field('vc_note', 'Комментарий', 'long'),
      ],
      steps: [
        // До согласования: после него такая заявка встала бы на отметке отпуска.
        condition('vc_right', 'Всё ли верно?',
          branch('vc_no', 'Последний день раньше первого', all(when('data.vc_to', 'lt', { ref: 'data.vc_from' })), end('vc_stop', 'Последний день раньше первого. Подайте заявку ещё раз')),
          branch('vc_self', 'Сотрудник заменяет сам себя', all(when('data.vc_instead', 'eq', { ref: 'req.starter' })), end('vc_stop2', 'Заменить вас должен другой человек. Выберите его и подайте заявку ещё раз')),
          branch('vc_yes', 'Да', null)),
        approval('vc_ok', role('owner'), 'согласует дни с {{data.vc_from}} по {{data.vc_to}}', workdays(2)),
        record('vc_card', 'create', ABSENCES, 'source', { ab_name: ref('req.starter'), ab_who: ref('req.starter'), ab_kind: ref('data.vc_kind'), ab_from: ref('data.vc_from'), ab_to: ref('data.vc_to'), ab_instead: ref('data.vc_instead'), ab_status: val('ok') }),
        // Заместителю об этом скажет само действие.
        mark('vc_mark', 'user.away', 'Отметить отпуск', { userId: ref('req.starter'), from: ref('data.vc_from'), until: ref('data.vc_to'), substituteId: ref('data.vc_instead') }),
        notify('vc_tell', starter, 'Дни с {{data.vc_from}} по {{data.vc_to}} согласованы'),
      ],
    }),
  },
  day_back: {
    name: 'Отпуск отменили', about: 'Поставили «Отменён», и человек снова работает: новые задачи идут ему, а заместитель узнаёт, что подменять не нужно.', icon: 'circle-x', kind: 'staff', words: 'отмена отпуска вышел раньше перенос отпуска отозвать',
    def: def({
      start: { kind: 'row', baseId: ABSENCES, on: 'change', filter: all(when('ab_status', 'eq', 'off'), when('ab_who', 'filled')) }, title: 'Отпуск отменён: {{row.ab_name}}',
      steps: [
        mark('vb_mark', 'user.back', 'Отменить отпуск', { userId: ref('row.ab_who'), from: ref('row.ab_from'), until: ref('row.ab_to') }),
        notify('vb_tell', { kind: 'ref', ref: 'row.ab_who' }, 'Ваши дни с {{row.ab_from}} по {{row.ab_to}} отменены'),
      ],
    }),
  },
}), { absences }, () => ({
  kinds: kinds('staff'), roles: roles('owner'),
  bases: { absences: { ...base('Отпуска и отсутствия', 'calendar', 'Кого и когда не будет', absences), views: { kalendar: { name: 'Календарь', type: 'calendar', config: { sort: [], columns: [], dateField: 'ab_from' } } } } },
}));
