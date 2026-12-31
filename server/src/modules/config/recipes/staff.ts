// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor } from '@crm/shared/process';
import { all, approval, branch, choice, condition, end, field, must, notify, record, ref, starter, when, workdays } from '../../../seed/processes.ts';
import { def, kinds, roles } from '../templates/common.ts';
import { base, role } from '../templates/kit.ts';
import { book } from './book.ts';

const ABSENCES = 'bases.absences';
const kindsOfRest = [choice('rest', 'Отпуск', 'blue'), choice('own', 'По личным делам', 'violet'), choice('ill', 'Больничный', 'gold')];
const absences: FieldDef[] = [
  field('ab_name', 'Имя', 'text', must), field('ab_who', 'Кого не будет', 'user', must), field('ab_kind', 'Причина', 'list', { options: kindsOfRest }), field('ab_from', 'С какого дня', 'date', must), field('ab_to', 'По какой день', 'date', must), field('ab_instead', 'Кто заменит', 'user'),
];
const instead: Executor = { kind: 'ref', ref: 'data.vc_instead', otherwise: { kind: 'starter' } };

export const staff = book('people', () => ({
  day_off: {
    name: 'Заявка на отпуск', about: 'Сотрудник просит дни сам, управляющий решает одной кнопкой, а в календаре видно, кого и когда не будет.', icon: 'calendar', kind: 'staff', words: 'отгул больничный выходной отсутствие отпуск кадры',
    def: def({
      title: 'Отпуск: {{req.starter}}, {{data.vc_from}} – {{data.vc_to}}',
      form: [
        field('vc_kind', 'Причина', 'list', { ...must, options: kindsOfRest }), field('vc_from', 'С какого дня', 'date', must), field('vc_to', 'По какой день', 'date', must), field('vc_instead', 'Кто заменит', 'user'), field('vc_note', 'Комментарий', 'long'),
      ],
      steps: [
        condition('vc_right', 'Даты по порядку?', branch('vc_yes', 'Да', all(when('data.vc_to', 'gte', { ref: 'data.vc_from' }))), branch('vc_no', 'Нет', null, end('vc_stop', 'Последний день раньше первого. Подайте заявку ещё раз'))),
        approval('vc_ok', role('owner'), 'согласует дни с {{data.vc_from}} по {{data.vc_to}}', workdays(2)),
        record('vc_card', 'create', ABSENCES, 'source', { ab_name: ref('req.starter'), ab_who: ref('req.starter'), ab_kind: ref('data.vc_kind'), ab_from: ref('data.vc_from'), ab_to: ref('data.vc_to'), ab_instead: ref('data.vc_instead') }),
        notify('vc_tell', starter, 'Дни с {{data.vc_from}} по {{data.vc_to}} согласованы'),
        notify('vc_other', instead, 'С {{data.vc_from}} по {{data.vc_to}} вы заменяете: {{req.starter}}'),
      ],
    }),
  },
}), { absences }, () => ({
  kinds: kinds('staff'), roles: roles('owner'),
  bases: { absences: { ...base('Отпуска и отсутствия', 'calendar', 'Кого и когда не будет', absences), views: { kalendar: { name: 'Календарь', type: 'calendar', config: { sort: [], columns: [], dateField: 'ab_from' } } } } },
}));
