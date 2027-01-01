// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import type { FieldDef } from '@crm/shared/fields';
import { all, branch, choice, condition, field, must, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { clientBase, CLIENTS, clients, def, kinds, roles } from '../templates/common.ts';
import { base, role } from '../templates/kit.ts';
import { book, type Recipe } from './book.ts';
import { tell } from './steps.ts';

export const COMPLAINTS = 'bases.complaints';
export const complaints: FieldDef[] = [
  field('cp_what', 'Что случилось', 'long', must), field('cp_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('cp_status', 'Статус', 'list', { initial: { value: 'new' }, options: [choice('new', 'Разбираемся', 'gold'), choice('done', 'Решена', 'green'), choice('bad', 'Клиент недоволен', 'red')] }),
  field('cp_answer', 'Что решили', 'long'), field('cp_why', 'Почему так вышло', 'list', { options: [choice('work', 'Качество работы', 'red'), choice('time', 'Опоздали', 'gold'), choice('people', 'Общение', 'violet'), choice('price', 'Цена или счёт', 'blue'), choice('other', 'Другое', 'slate')] }),
];
export const complaintBase = () => ({ ...base('Жалобы', 'message-circle', 'Что не понравилось клиентам и что вы сделали', complaints), views: { po_statusam: { name: 'По статусам', type: 'board', config: { sort: [], columns: [], boardField: 'cp_status' } } } });
const fields = { clients: clients(), complaints };

export interface SupportOptions {
  /** Роль, которая разбирается с жалобой первой. */
  asks?: string;
  /** Роль, к которой жалоба уходит, если клиент всё ещё недоволен. */
  boss?: string;
}
export const supportRecipes = ({ asks = 'manager', boss = 'owner' }: SupportOptions = {}): Record<string, Recipe> => ({
  complaint: {
    name: 'Жалоба клиента', about: 'Жалоба не потеряется: у неё есть ответственный и срок, клиент получает ответ, а если он всё ещё недоволен, решает управляющий.', icon: 'message-circle', kind: 'support', words: 'претензия рекламация недоволен обращение плохо конфликт',
    asks: { reply: { name: 'Сколько рабочих часов, чтобы разобраться', at: 'cm_fix.due.n', min: 1, max: 80 } },
    def: def({
      title: 'Жалоба: {{data.cm_client}}', form: [field('cm_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('cm_what', 'Что случилось', 'long', must)],
      steps: [
        record('cm_card', 'create', COMPLAINTS, 'source', { cp_what: ref('data.cm_what'), cp_client: ref('data.cm_client'), cp_status: val('new') }),
        task('cm_fix', role(asks), 'разбирается и решает, что предложить клиенту: {{data.cm_what}}', { n: 4, unit: 'hour', work: true }, [
          field('cm_why', 'Почему так вышло', 'list', { ...must, options: complaints[4].options }), field('cm_answer', 'Что предложите клиенту', 'long', { ...must, hint: 'Этот текст уйдёт клиенту' }),
        ], { late: 'lead' }),
        record('cm_save', 'update', COMPLAINTS, 'step:cm_card', { cp_answer: ref('data.cm_answer'), cp_why: ref('data.cm_why') }),
        tell('cm_say', 'data.cm_client', 'Здравствуйте! Мы разобрались с вашим обращением. {{data.cm_answer}}', task('cm_call', role(asks), 'звонит клиенту {{data.cm_client}} и рассказывает, что решили: {{data.cm_answer}}', workdays(1))),
        task('cm_check', role(asks), 'узнаёт через день, доволен ли клиент {{data.cm_client}}', workdays(2), [field('cm_good', 'Клиент доволен?', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('no', 'Нет', 'red')] })], { late: 'lead' }),
        condition('cm_what_now', 'Клиент доволен?',
          branch('cm_yes', 'Да', all(when('data.cm_good', 'eq', 'yes')), record('cm_done', 'update', COMPLAINTS, 'step:cm_card', { cp_status: val('done') })),
          branch('cm_no', 'Нет', null,
            record('cm_bad', 'update', COMPLAINTS, 'step:cm_card', { cp_status: val('bad') }),
            task('cm_boss', role(boss), 'решает, что делать с клиентом {{data.cm_client}}: {{data.cm_what}}', workdays(1), [field('cm_last', 'Чем закончилось', 'long', must)], { late: 'lead' }),
            record('cm_final', 'update', COMPLAINTS, 'step:cm_card', { cp_answer: ref('data.cm_last'), cp_status: val('done') }))),
      ],
    }),
  },
});
export const support = book('support', () => supportRecipes(), fields, () => ({ kinds: kinds('support'), roles: roles('manager', 'owner'), bases: { clients: clientBase(fields.clients), complaints: complaintBase() } }));
