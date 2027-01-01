// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// После продажи: первые шаги с новым клиентом, возврат и поздравление.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor } from '@crm/shared/process';
import { all, approval, branch, choice, condition, field, money as operation, must, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { categories, client, clientBase, CLIENTS, clients, def, kinds, roles } from '../templates/common.ts';
import { ACCOUNT, base, CORE, role } from '../templates/kit.ts';
import { book } from './book.ts';
import { board, fromLimit, LIMIT, tell } from './steps.ts';

export const RETURNS = 'bases.returns';
const reasons = [choice('bad', 'Брак или плохая работа', 'red'), choice('wrong', 'Не то, что заказывали', 'gold'), choice('mind', 'Передумали', 'violet'), choice('other', 'Другое', 'slate')];
const returns: FieldDef[] = [
  field('rfn_what', 'Что возвращают', 'text', must), field('rfn_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('rfn_why', 'Почему', 'list', { options: reasons }), field('rfn_sum', 'Сумма', 'money'),
  field('rfn_status', 'Статус', 'list', { initial: { value: 'new' }, options: [choice('new', 'Решаем', 'gold'), choice('done', 'Вернули или заменили', 'green'), choice('no', 'Отказали', 'red')] }),
];
const fields = { clients: clients(client.agree, client.born, field('clw_deal', 'О чём договорились', 'long')), returns };
const his: Executor = { kind: 'ref', ref: 'data.cls_who' };
const asMoney = all(when('rfd_want', 'eq', 'money'));

export const care = book('clients', () => ({
  client_start: {
    name: 'Новый клиент: первые шаги', about: 'Клиент не остаётся один сразу после покупки: он знает, кто с ним работает, а вы вовремя спрашиваете, всё ли в порядке.', icon: 'handshake', kind: 'clients', words: 'знакомство начало работы приветствие онбординг подключить клиента старт удержать',
    asks: { days: { name: 'Через сколько дней спросить, всё ли в порядке', at: 'cls_wait.due.n', min: 1, max: 180 } },
    def: def({
      title: 'Новый клиент: {{data.cls_client}}', form: [field('cls_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('cls_what', 'Что он купил или заказал', 'text', must), field('cls_who', 'Кто с ним работает', 'user', must), field('cls_ask', 'Что нужно от него получить', 'long', { hint: 'Размеры, файлы, доступы' })],
      steps: [
        tell('cls_say', 'data.cls_client', 'Здравствуйте! Спасибо, что выбрали нас. Дальше с вами работает {{data.cls_who}}. Если появятся вопросы, просто ответьте на это сообщение.', task('cls_ring', his, 'звонит и знакомится с новым клиентом: {{data.cls_client}}', workdays(1))),
        task('cls_begin', his, 'договаривается о начале работы: {{data.cls_client}}, {{data.cls_what}}. Нужно получить: {{data.cls_ask}}', workdays(2), [field('cls_deal', 'О чём договорились', 'long', must), field('cls_files', 'Что прислал клиент', 'file')], { late: 'lead' }),
        record('cls_save', 'update', CLIENTS, 'ref:data.cls_client', { clw_deal: ref('data.cls_deal') }),
        { id: 'cls_wait', kind: 'wait', mode: 'time', due: { n: 14, unit: 'day' }, until: null, filter: all() },
        task('cls_check', his, 'спрашивает, всё ли в порядке: {{data.cls_client}}', workdays(2), [field('cls_mood', 'Что говорит клиент', 'list', { ...must, options: [choice('good', 'Всё хорошо', 'green'), choice('risk', 'Недоволен или может уйти', 'red')] }), field('cls_note', 'Что его беспокоит', 'long', { showWhen: all(when('cls_mood', 'eq', 'risk')), requiredWhen: all(when('cls_mood', 'eq', 'risk')) })]),
        condition('cls_how', 'Может уйти?', branch('cls_risk', 'Да', all(when('data.cls_mood', 'eq', 'risk')), task('cls_boss', role('owner'), 'решает, как удержать клиента: {{data.cls_client}}. {{data.cls_note}}', workdays(1), [field('cls_done', 'Что сделали', 'long', must)], { late: 'lead' })), branch('cls_fine', 'Нет', null)),
      ],
    }),
  },
  refund: {
    name: 'Возврат денег или замена', about: 'Понятный путь возврата: деньги не уходят без согласия, расход виден в финансах, а клиент знает, чем всё закончилось.', icon: 'arrow-left-right', kind: 'clients', words: 'вернуть деньги клиенту брак обмен товара возврат товара замена гарантия',
    asks: { limit: { ...LIMIT('rfd_big'), hint: 'Ноль: согласовать каждый возврат. Замену согласуют всегда' } },
    def: def({
      title: 'Возврат: {{data.rfd_client}}, {{data.rfd_what}}',
      form: [
        field('rfd_client', 'Клиент', 'link', { ...must, linkBaseId: CLIENTS }), field('rfd_what', 'Что возвращают', 'text', must), field('rfd_why', 'Почему', 'list', { ...must, options: reasons }), field('rfd_want', 'Чего хочет клиент', 'list', { ...must, options: [choice('money', 'Вернуть деньги', 'gold'), choice('swap', 'Заменить или переделать', 'blue')] }),
        field('rfd_sum', 'Сколько вернуть', 'money', { showWhen: asMoney, requiredWhen: asMoney }), field('rfd_note', 'Подробности', 'long'), field('rfd_file', 'Фото', 'file'),
      ],
      steps: [
        record('rfd_card', 'create', RETURNS, 'source', { rfn_what: ref('data.rfd_what'), rfn_client: ref('data.rfd_client'), rfn_why: ref('data.rfd_why'), rfn_sum: ref('data.rfd_sum'), rfn_status: val('new') }),
        fromLimit('rfd_big', 'data.rfd_sum', {
          ...approval('rfd_ok', role('owner'), 'решает о возврате: {{data.rfd_client}}, {{data.rfd_what}}, {{data.rfd_sum}}', workdays(1)),
          branches: [branch('rfd_yes', 'Подтверждено', null), branch('rfd_no', 'Отказ', null, record('rfd_off', 'update', RETURNS, 'step:rfd_card', { rfn_status: val('no') }), task('rfd_sorry', starter, 'объясняет клиенту, почему отказали: {{data.rfd_client}}, {{data.rfd_what}}', workdays(1)))],
        }),
        condition('rfd_how', 'Чего хочет клиент?',
          branch('rfd_money', 'Вернуть деньги', all(when('data.rfd_want', 'eq', 'money')),
            task('rfd_pay', role('accountant'), 'возвращает {{data.rfd_sum}}: {{data.rfd_client}}, {{data.rfd_what}}', workdays(2), [field('rfd_doc', 'Подтверждение возврата', 'file')], { late: 'lead' }), operation('rfd_out', 'expense', 'categories.refunds', ACCOUNT, ref('data.rfd_sum'), 'Возврат: {{data.rfd_what}}'),
            tell('rfd_say', 'data.rfd_client', 'Здравствуйте! Мы вернули вам {{data.rfd_sum}}: {{data.rfd_what}}. Простите за неудобства.', task('rfd_ring', starter, 'сообщает клиенту, что деньги вернули: {{data.rfd_client}}, {{data.rfd_sum}}', workdays(1)))),
          branch('rfd_swap', 'Заменить или переделать', null, task('rfd_new', starter, 'заменяет или переделывает: {{data.rfd_client}}, {{data.rfd_what}}', workdays(3), [field('rfd_done', 'Чем закончилось', 'text', must)], { late: 'lead' }))),
        record('rfd_close', 'update', RETURNS, 'step:rfd_card', { rfn_status: val('done') }),
      ],
    }),
  },
  birthday_client: {
    name: 'День рождения клиента', about: 'Клиент получает поздравление утром своего дня. Только тот, кто разрешил вам писать.', icon: 'gift', kind: 'clients', words: 'поздравить поздравление подарок скидка именинник праздник',
    def: def({
      start: { kind: 'date', baseId: CLIENTS, field: 'cl_born', shift: { n: 0, unit: 'day', dir: 'before' }, time: '10:00', yearly: true, filter: all(when('cl_agree', 'eq', true)) }, title: 'День рождения: {{row.cl_name}}',
      steps: [tell('bdc_say', null, '{{row.cl_name}}, с днём рождения! Здоровья, радости и хороших людей рядом. Будем рады вас видеть.', task('bdc_ring', role('manager'), 'поздравляет с днём рождения: {{row.cl_name}}', workdays(1)))],
    }),
  },
}), fields, () => ({
  accounts: CORE.accounts, categories: categories('refunds'), kinds: kinds('clients'), roles: roles('manager', 'owner', 'accountant'),
  bases: { clients: clientBase(fields.clients), returns: { ...base('Возвраты', 'arrow-left-right', 'Что и почему вернули клиенты', returns), views: board('rfn_status') } },
}));
