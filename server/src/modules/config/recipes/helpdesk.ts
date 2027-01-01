// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// Вопросы клиентов, просьбы сотрудников и вещи компании.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor, ProcessDef, Step } from '@crm/shared/process';
import { all, approval, branch, choice, CLEAR, condition, end, field, money as operation, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { clientBase, CLIENTS, clients, def, kinds, roles } from '../templates/common.ts';
import { ACCOUNT, base, CORE, role } from '../templates/kit.ts';
import { book } from './book.ts';
import { board, calendar, tell, withClient } from './steps.ts';

export const TICKETS = 'bases.tickets';
const tickets: FieldDef[] = [
  field('tck_what', 'Вопрос', 'long', must), field('tck_from', 'Кто спрашивает', 'text'), field('tck_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('tck_who', 'Кто отвечает', 'user', { owner: true }),
  field('tck_status', 'Статус', 'list', { initial: { value: 'new' }, options: [choice('new', 'Ждёт ответа', 'gold'), choice('up', 'У старшего', 'orange'), choice('done', 'Ответили', 'green')] }), field('tck_answer', 'Что ответили', 'long'),
];
export const GEAR = 'bases.gear';
export const gear: FieldDef[] = [
  field('ger_name', 'Вещь', 'text', { ...must, hint: 'Ноутбук, ключи, инструмент, машина' }), field('ger_no', 'Инвентарный номер', 'text'), field('ger_where', 'Где находится', 'text'),
  field('ger_status', 'Статус', 'list', { initial: { value: 'free' }, options: [choice('free', 'Свободно', 'green'), choice('out', 'Выдано', 'blue'), choice('fix', 'В ремонте', 'gold'), choice('gone', 'Списано', 'slate')] }), field('ger_who', 'У кого', 'user'), field('ger_back', 'Вернуть до', 'date'),
  field('ger_care', 'Кто обслуживает', 'user'), field('ger_next', 'Следующее обслуживание', 'date'), field('ger_months', 'Обслуживать раз в, месяцев', 'number', { hint: 'Пусто, если обслужить нужно один раз' }), field('ger_last', 'Обслужили', 'date'),
];
export const gearBase = () => ({ ...base('Оборудование', 'monitor', 'Что есть у компании, у кого оно и когда обслуживать', gear), views: { ...board('ger_status'), ...calendar('ger_next') } });
const fields = { clients: clients(), tickets, gear };

const manager: Executor = { kind: 'role', roleId: 'roles.manager', team: 'any' };
/** Кому обращение досталось по очереди, тот и отвечает. */
const his: Executor = { kind: 'ref', ref: 'step.tkt_card.@owner', otherwise: manager as never };
const said = (id: string, value: string, more = {}): Step => record(id, 'update', TICKETS, 'step:tkt_card', { tck_status: val(value), ...more });
/** Вопрос из формы или из переписки: дальше у них один путь. chat: клиент написал сам, поэтому ответ уходит в ту же переписку. */
const ticket = (chat: boolean): ProcessDef => {
  const [name, what] = chat ? ['client.name', 'client.text'] : ['data.tkt_name', 'data.tkt_what'];
  const [title, does, hard, rings] = chat
    ? ['Обращение: {{client.name}}', 'отвечает на вопрос: {{client.name}}. {{client.text}}', 'отвечает на трудный вопрос: {{client.name}}. {{client.text}}', 'отвечает человеку сам: {{client.name}}. {{data.tkt_answer}}']
    : ['Обращение: {{data.tkt_name}}', 'отвечает на вопрос: {{data.tkt_name}}. {{data.tkt_what}}', 'отвечает на трудный вопрос: {{data.tkt_name}}. {{data.tkt_what}}', 'звонит и отвечает: {{data.tkt_name}}, {{data.tkt_phone}}. {{data.tkt_answer}}'];
  const call = task('tkt_ring', his, rings, workdays(1));
  return def({
    start: chat ? { kind: 'client', channels: [], words: [], on: 'first', baseId: CLIENTS } : { kind: 'link' }, title,
    form: chat ? [] : [field('tkt_name', 'Как вас зовут', 'text', must), field('tkt_phone', 'Телефон', 'phone', must), field('tkt_email', 'Почта', 'email'), field('tkt_what', 'Ваш вопрос', 'long', must), field('tkt_file', 'Файл или фото', 'file')],
    steps: [
      { ...record('tkt_card', 'create', TICKETS, 'source', { tck_what: ref(what), tck_from: ref(name), tck_status: val('new') }), owner: manager },
      ...(chat ? [] : withClient('tkt', { name: 'data.tkt_name', phone: 'data.tkt_phone', email: 'data.tkt_email' }, (client, n) => [record(`tkt_link${n}`, 'update', TICKETS, 'step:tkt_card', { tck_client: ref(client) })])),
      task('tkt_do', his, does, { n: 8, unit: 'hour', work: true }, [
        field('tkt_said', 'Что с вопросом', 'list', { ...must, options: [choice('done', 'Ответ готов', 'green'), choice('up', 'Передать старшему', 'gold')] }),
        field('tkt_answer', 'Ответ', 'long', { showWhen: all(when('tkt_said', 'eq', 'done')), requiredWhen: all(when('tkt_said', 'eq', 'done')), hint: 'Этот текст получит клиент' }),
      ], { late: 'lead' }),
      condition('tkt_what_now', 'Нужен старший?',
        branch('tkt_up', 'Да', all(when('data.tkt_said', 'eq', 'up')), said('tkt_mark', 'up'), task('tkt_boss', role('owner'), hard, { n: 8, unit: 'hour', work: true }, [field('tkt_answer', 'Ответ', 'long', { ...must, hint: 'Этот текст получит клиент' })], { late: 'lead' })),
        branch('tkt_own', 'Нет', null)),
      tell('tkt_say', chat ? null : 'step.tkt_card.tck_client', '{{data.tkt_answer}}\n\nЕсли вопрос остался, просто ответьте на это сообщение.', call),
      said('tkt_done', 'done', { tck_answer: ref('data.tkt_answer') }),
    ],
  });
};
const words = 'вопрос клиента поддержка заявка в поддержку тикет обращение помощь служба ответить техподдержка';
const reply = { reply: { name: 'Сколько рабочих часов на ответ', at: 'tkt_do.due.n', min: 1, max: 80 } };
const clearGear = { ger_who: CLEAR, ger_back: CLEAR } as const;

export const helpdesk = book('support', () => ({
  ticket: {
    name: 'Вопрос клиента', about: 'Вопрос с сайта не потеряется между сотрудниками: у него есть ответственный и срок, а трудный можно передать старшему.', icon: 'headphones', kind: 'support', words, asks: reply, def: ticket(false),
  },
  ticket_chat: {
    name: 'Клиент написал', about: 'Человек написал в мессенджер или на почту, и у вопроса сразу есть ответственный и срок. Ответ уходит в ту же переписку.', icon: 'message-circle', kind: 'support', words: 'вопрос клиента обращение поддержка ответить помощь сообщение чат переписка мессенджер письмо входящие', asks: reply, def: ticket(true),
  },
  broken: {
    name: 'Сломалось или нужно', about: 'Лампочку, принтер и доступ просят в одном месте, а не в общем чате. Видно, кто этим занят, и закрывает заявку тот, кто просил.', icon: 'wrench', kind: 'support', every: true, words: 'поломка ремонт заявка завхоз принтер компьютер доступ техника айти сисадмин хозяйство',
    asks: { days: { name: 'За сколько рабочих дней чинить', at: 'brk_do.due.n', min: 1, max: 60 } },
    def: def({
      title: '{{data.brk_kind}}: {{data.brk_what}}',
      form: [
        field('brk_kind', 'Что случилось', 'list', { ...must, options: [choice('fix', 'Сломалось', 'red'), choice('buy', 'Нужна вещь', 'blue'), choice('open', 'Нужен доступ', 'violet')] }), field('brk_what', 'Что именно', 'text', must), field('brk_where', 'Где', 'text'), field('brk_stop', 'Мешает работать', 'bool'), field('brk_file', 'Фото', 'file'),
      ],
      steps: [
        condition('brk_ask', 'Нужно разрешение?', branch('brk_yes', 'Да', all(when('data.brk_kind', 'ne', 'fix')), approval('brk_ok', role('owner'), 'разрешает: {{req.starter}}, {{data.brk_what}}', workdays(1))), branch('brk_no', 'Нет', null)),
        condition('brk_fast', 'Мешает работать?', branch('brk_now', 'Да', all(when('data.brk_stop', 'eq', true)), notify('brk_tell', role('helper'), 'СРОЧНО, люди не могут работать: {{data.brk_what}}. {{data.brk_where}}')), branch('brk_later', 'Нет', null)),
        task('brk_do', role('helper'), 'решает: {{data.brk_what}}. {{data.brk_where}}', workdays(3), [field('brk_done', 'Что сделано', 'text', must)], { late: 'lead' }),
        approval('brk_check', starter, 'проверяет, всё ли работает: {{data.brk_what}}', workdays(2), 'brk_do'),
      ],
    }),
  },
  maintenance: {
    name: 'Плановое обслуживание', about: 'Машина, кондиционер или станок не сломаются из-за забытого осмотра: заранее придёт задача, а следующая дата встанет сама.', icon: 'settings', kind: 'support', words: 'техобслуживание осмотр сервис то поверка фильтр машина станок кондиционер график регламент',
    asks: { days: { name: 'За сколько дней напомнить', at: 'start.shift.n', max: 90 } },
    def: def({
      start: { kind: 'date', baseId: GEAR, field: 'ger_next', shift: { n: 7, unit: 'day', dir: 'before' }, time: '10:00', missed: true, filter: all(when('ger_status', 'ne', 'gone')) }, title: 'Обслуживание: {{row.ger_name}}',
      steps: [
        { ...task('mnt_do', { kind: 'ref', ref: 'row.ger_care', otherwise: { kind: 'role', roleId: 'roles.helper', team: 'any' } }, 'обслуживает до {{row.ger_next}}: {{row.ger_name}}, {{row.ger_where}}', workdays(5), [
          field('mnt_did', 'Что сделали', 'long', must), field('mnt_state', 'Как работает', 'list', { ...must, options: [choice('good', 'Всё хорошо', 'green'), choice('fix', 'Нужен ремонт', 'red')] }), field('mnt_cost', 'Сколько нужно заплатить', 'money', { hint: 'Пусто, если платить не за что' }), field('mnt_file', 'Счёт или фото', 'file'),
        ], { late: 'lead' }), due: { ref: 'row.ger_next' } },
        // Дата сдвигается от сегодняшней: обслужили позже, и следующий раз тоже позже.
        record('mnt_next', 'update', GEAR, 'source', { ger_last: ref('today'), ger_next: { expr: 'если({row.ger_months} > 0; плюсмесяцев(сегодня(); {row.ger_months}); "")' } }),
        condition('mnt_how', 'Нужен ремонт?', branch('mnt_bad', 'Да', all(when('data.mnt_state', 'eq', 'fix')), record('mnt_fix', 'update', GEAR, 'source', { ger_status: val('fix') }), notify('mnt_tell', role('owner'), 'Нужен ремонт: {{row.ger_name}}. {{data.mnt_did}}')), branch('mnt_good', 'Нет', null)),
        condition('mnt_paid', 'Нужно заплатить?', branch('mnt_yes', 'Да', all(when('data.mnt_cost', 'gt', 0)), task('mnt_pay', role('accountant'), 'оплачивает обслуживание, {{data.mnt_cost}}: {{row.ger_name}}', workdays(3), [], { late: 'lead' }), operation('mnt_money', 'expense', 'categories.prochie_rashody', ACCOUNT, ref('data.mnt_cost'), 'Обслуживание: {{row.ger_name}}')), branch('mnt_no', 'Нет', null)),
        condition('mnt_more', 'Период указан?', branch('mnt_again', 'Да', all(when('row.ger_months', 'gt', 0))), branch('mnt_once', 'Нет', null, end('mnt_end', 'Обслужили. Период не указан, поэтому следующей даты нет', 'ok'))),
      ],
    }),
  },
  gear_out: {
    name: 'Выдать и вернуть вещь', about: 'Всегда видно, у кого ноутбук, ключи или инструмент. В нужный день напомнят вернуть, а повреждённое или потерянное увидит управляющий.', icon: 'key', kind: 'support', words: 'оборудование выдать инструмент ноутбук ключи имущество техника учёт вернуть форма',
    def: def({
      title: 'Выдали: {{data.gro_what}}, {{data.gro_who}}',
      form: [field('gro_what', 'Что выдаём', 'link', { ...must, linkBaseId: GEAR, where: all(when('ger_status', 'eq', 'free')) }), field('gro_who', 'Кому', 'user', must), field('gro_until', 'Вернуть до', 'date', { hint: 'Пусто, если насовсем' }), field('gro_note', 'В каком виде отдаём', 'text')],
      steps: [
        // Первым шагом: одну вещь двоим сразу не выдадут.
        record('gro_give', 'update', GEAR, 'ref:data.gro_what', { ger_status: val('out'), ger_who: ref('data.gro_who'), ger_back: ref('data.gro_until') }),
        task('gro_take', { kind: 'ref', ref: 'data.gro_who' }, 'подтверждает, что вещь на руках: {{data.gro_what}}', workdays(1), [field('gro_seen', 'Всё ли в порядке', 'text')]),
        condition('gro_dated', 'Вернуть нужно?', branch('gro_forever', 'Нет, отдали насовсем', all(when('data.gro_until', 'empty')), end('gro_end', 'Выдано насовсем', 'ok')), branch('gro_loan', 'Да', null)),
        {
          id: 'gro_both', kind: 'parallel', join: 'all', branches: [
            branch('gro_remind', 'Напомнить', null, { id: 'gro_wait', kind: 'wait', mode: 'date', due: { n: 1, unit: 'day' }, until: 'data.gro_until', filter: all() },
              condition('gro_still', 'Вещь ещё у него?', branch('gro_has', 'Да', all(when('data.gro_what.ger_status', 'eq', 'out'), when('data.gro_what.ger_who', 'eq', { ref: 'data.gro_who' })), notify('gro_ask', { kind: 'ref', ref: 'data.gro_who' }, 'Сегодня нужно вернуть: {{data.gro_what}}')), branch('gro_gave', 'Нет', null))),
            branch('gro_return', 'Вернуть', null,
              { ...task('gro_back', starter, 'принимает вещь назад: {{data.gro_what}}, у кого: {{data.gro_who}}', workdays(1), [
                field('gro_said', 'В каком виде вернули', 'list', { ...must, options: [choice('good', 'Всё цело', 'green'), choice('bad', 'Повреждено', 'gold'), choice('lost', 'Потеряно', 'red')] }), field('gro_why', 'Что случилось', 'text', { showWhen: all(when('gro_said', 'ne', 'good')), requiredWhen: all(when('gro_said', 'ne', 'good')) }),
              ]), due: { ref: 'data.gro_until' } },
              condition('gro_how', 'В каком виде?',
                branch('gro_good', 'Всё цело', all(when('data.gro_said', 'eq', 'good')), record('gro_ok', 'update', GEAR, 'ref:data.gro_what', { ger_status: val('free'), ...clearGear })),
                branch('gro_bad', 'Повреждено', all(when('data.gro_said', 'eq', 'bad')), record('gro_fix', 'update', GEAR, 'ref:data.gro_what', { ger_status: val('fix'), ...clearGear }), notify('gro_tell', role('owner'), 'Вернули повреждённым: {{data.gro_what}}, {{data.gro_who}}. {{data.gro_why}}')),
                branch('gro_lost', 'Потеряно', null, record('gro_gone', 'update', GEAR, 'ref:data.gro_what', { ger_status: val('gone'), ger_back: CLEAR }), notify('gro_tell2', role('owner'), 'Потеряли: {{data.gro_what}}, {{data.gro_who}}. {{data.gro_why}}')))),
          ],
        },
      ],
    }),
  },
}), fields, () => ({
  accounts: CORE.accounts, categories: { prochie_rashody: CORE.categories.prochie_rashody }, kinds: kinds('support'), roles: roles('owner', 'manager', 'accountant', 'helper'),
  bases: { clients: clientBase(fields.clients), tickets: { ...base('Обращения', 'headphones', 'Что спрашивают клиенты и что вы ответили', tickets), views: board('tck_status') }, gear: gearBase() },
}));
