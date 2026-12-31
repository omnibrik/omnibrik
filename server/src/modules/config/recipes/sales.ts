// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
import type { FieldDef } from '@crm/shared/fields';
import { all, back, branch, choice, condition, end, field, must, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { clientBase, CLIENTS, clients, def, kinds, roles } from '../templates/common.ts';
import { base, role } from '../templates/kit.ts';
import { book } from './book.ts';

const LEADS = 'bases.leads';
const leads: FieldDef[] = [
  field('ld_name', 'Имя', 'text', must), field('ld_phone', 'Телефон', 'phone'), field('ld_email', 'Почта', 'email'), field('ld_want', 'Что нужно', 'long'),
  field('ld_status', 'Статус', 'list', { initial: { value: 'new' }, options: [choice('new', 'Новая', 'slate'), choice('talk', 'Договариваемся', 'gold'), choice('won', 'Стал клиентом', 'green'), choice('lost', 'Отказ', 'red')] }),
  field('ld_again', 'Когда связаться', 'date'), field('ld_why', 'Почему отказался', 'text'),
];
const fields = { clients: clients(), leads };
const status = (id: string, value: string, more = {}) => record(id, 'update', LEADS, 'step:ln_card', { ld_status: val(value), ...more });

export const sales = book('sales', () => ({
  lead_new: {
    name: 'Заявка с сайта', about: 'Человек оставил заявку по ссылке, и она не потеряется: менеджер связывается, а если просили позже, система напомнит в нужный день.', icon: 'inbox', kind: 'sales', words: 'лид форма обращение новый клиент перезвонить заказать звонок',
    def: def({
      start: { kind: 'link' }, title: 'Заявка: {{data.ln_name}}',
      form: [field('ln_name', 'Как вас зовут', 'text', must), field('ln_phone', 'Телефон', 'phone', must), field('ln_email', 'Почта', 'email'), field('ln_want', 'Что вам нужно', 'long')],
      steps: [
        record('ln_card', 'create', LEADS, 'source', { ld_name: ref('data.ln_name'), ld_phone: ref('data.ln_phone'), ld_email: ref('data.ln_email'), ld_want: ref('data.ln_want'), ld_status: val('new') }),
        task('ln_call', role('manager'), 'связывается с человеком: {{data.ln_name}}, {{data.ln_phone}}', workdays(1), [
          field('ln_said', 'Чем закончилось', 'list', { ...must, options: [choice('won', 'Договорились', 'green'), choice('later', 'Связаться позже', 'gold'), choice('no', 'Отказ', 'red')] }),
          field('ln_day', 'Когда связаться', 'date', { showWhen: all(when('ln_said', 'eq', 'later')), requiredWhen: all(when('ln_said', 'eq', 'later')) }),
          field('ln_why', 'Почему отказ', 'text', { showWhen: all(when('ln_said', 'eq', 'no')) }),
        ], { late: 'lead' }),
        condition('ln_what', 'Чем закончилось?',
          branch('ln_won', 'Договорились', all(when('data.ln_said', 'eq', 'won')),
            // Человек мог обратиться не в первый раз: второй такой же клиент не нужен, а телефон в базе может быть без повторов.
            { id: 'ln_find', kind: 'record', op: 'find', baseId: CLIENTS, target: 'filter', filter: all(when('cl_phone', 'eq', { ref: 'data.ln_phone' })), set: [] },
            condition('ln_known', 'Клиент с таким телефоном уже есть?', branch('ln_old', 'Да', all(when('step.ln_find.rowId', 'filled'))), branch('ln_add', 'Нет', null,
              record('ln_client', 'create', CLIENTS, 'source', { cl_name: ref('data.ln_name'), cl_phone: ref('data.ln_phone'), cl_email: ref('data.ln_email'), cl_note: ref('data.ln_want') }))),
            status('ln_done', 'won')),
          branch('ln_later', 'Связаться позже', all(when('data.ln_said', 'eq', 'later')),
            status('ln_talk', 'talk', { ld_again: ref('data.ln_day') }), { id: 'ln_wait', kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: 'data.ln_day', filter: all() }, back('ln_back', 'ln_call')),
          branch('ln_no', 'Отказ', null, status('ln_lost', 'lost', { ld_why: ref('data.ln_why') }), end('ln_end', 'Отказ'))),
      ],
    }),
  },
}), fields, () => ({
  kinds: kinds('sales'), roles: roles('manager'),
  bases: {
    clients: clientBase(fields.clients),
    leads: { ...base('Заявки', 'inbox', 'Кто обратился и чем закончилось', leads), views: { po_statusam: { name: 'По статусам', type: 'board', config: { sort: [], columns: [], boardField: 'ld_status' } } } },
  },
}));
