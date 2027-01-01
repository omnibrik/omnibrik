// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Отдел продаж. Всё держится на двух полях сделки, «Следующий шаг» и «Когда»: в этот день приходит задача, поэтому ни одна сделка не лежит молча.
import type { FieldDef } from '@crm/shared/fields';
import { emptyPaper, type PaperDef } from '@crm/shared/papers';
import type { Executor, FormField, Step } from '@crm/shared/process';
import { by, calc, count, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, any, approval, back, branch, choice, CLEAR, condition, end, field, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { clientRecipes } from '../recipes/clients.ts';
import { callOff, HOW_PAID, mineOr, moneyRecipes, restForm, taken } from '../recipes/money.ts';
import { aboutUs, aboutUsSet, byHand, callMe, deal, dealBase, DEALS, deals, inquiry, openDeal, whoIs } from '../recipes/pipeline.ts';
import { notToday, onDate, tell, unless } from '../recipes/steps.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, payments, roles, seen } from './common.ts';
import { CORE, keep, lead, look, over, own, process, role, run, views, type Builtin } from './kit.ts';

const mine = clients(
  client.contact, client.from, client.agree, client.last,
  field('de_active', 'Сделок в работе', 'rollup', { linkBaseId: DEALS, via: 'de_client', op: 'count', where: all(openDeal), partial: true, hint: 'Считается само' }),
);
const work = deals(deal.offer, deal.till, deal.from, deal.until, deal.doer, deal.work, deal.gave);
const bases: Record<string, FieldDef[]> = { clients: mine, deals: work, payments: payments(deal.of) };
const REASONS = deal.why.options!;
const manager: Executor = { kind: 'ref', ref: 'row.@owner', otherwise: { kind: 'role', roleId: 'roles.manager', team: 'any' } };
/** Оплата достаётся тому же, кто ведёт сделку: с правом «Свои» он видит долги только своих клиентов. */
const his: Executor = { kind: 'ref', ref: 'row.@owner', otherwise: starter };
/** Сделку выиграли, а потом вернули или проиграли: открытые задачи по ней снимаются. */
const CANCELLED = all(when('de_stage', 'ne', 'won'));

const step = (id: string): FormField[] => [field(`${id}_step`, 'Следующий шаг', 'text', { ...must, hint: 'Например, отправить предложение' }), field(`${id}_day`, 'Когда', 'date', { ...must, hint: 'В этот день придёт задача' })];
const cut = field('df_cut', 'Скидка, %', 'number', { hint: 'Пусто, если скидки нет' });
const why = field('df_why', 'Почему такая скидка', 'text', { showWhen: all(when('df_cut', 'gt', 0)) });
const price = field('df_sum', 'Цена до скидки', 'money', must);

/** Лист предложения собирается из карточки сделки, поэтому его можно сделать и кнопкой «Документ» в ней. */
const offer: PaperDef = {
  ...emptyPaper({ kind: 'base', baseId: DEALS }), title: 'Предложение № {{doc.no}}', footer: { text: 'Страница {{page.no}} из {{page.count}}', align: 'center' },
  blocks: [
    { id: 'title', kind: 'heading', text: 'Предложение № {{doc.no}} от {{doc.date|long}}', size: 'big', align: 'left' },
    { id: 'sides', kind: 'sides', left: { title: 'Предлагаем', fields: [{ ref: 'our.name', label: '' }, { ref: 'our.address' }, { ref: 'our.phone' }, { ref: 'our.email' }] }, right: { title: 'Для кого', fields: [{ ref: 'row.de_client', label: '' }, { ref: 'row.de_client.cl_contact' }] } },
    { id: 'line', kind: 'line' },
    { id: 'what', kind: 'text', text: '{{row.de_offer}}', align: 'left', size: 0 },
    { id: 'sum', kind: 'text', text: 'Цена: **{{row.de_sum}}**. Предложение действует до {{row.de_till}}.', align: 'left', size: 0 },
    { id: 'who', kind: 'text', text: 'Ваш менеджер: {{row.de_who}}', align: 'left', size: 0 },
  ],
};

const flows = () => ({
  deal_lead: process({
    group: null, name: 'Заявка клиента', about: 'Клиент оставил заявку по ссылке, и она сразу стала сделкой. На звонок даётся рабочий час, до троих попыток. Кого уже ведёт ваш менеджер, тот к нему и попадёт.', icon: 'inbox', kind: 'sales',
    def: def({
      start: { kind: 'link' }, title: 'Заявка: {{data.dn_name}}', form: [...callMe('dn'), field('dn_need', 'Что вам нужно', 'long', must), ...aboutUs('dn')],
      steps: inquiry('dn', {
        base: DEALS, client: 'de_client', asks: 'manager', set: { de_name: ref('data.dn_name'), de_need: ref('data.dn_need'), de_stage: val('new') }, person: aboutUsSet('dn'), action: 'звонит по заявке: {{data.dn_name}}, {{data.dn_phone}}. {{data.dn_need}}',
        talk: {
          label: 'Поговорили', form: [field('dn_what', 'Что продаём', 'text', { ...must, hint: 'Так сделка будет называться' }), field('dn_sum', 'На какую сумму', 'money', { hint: 'Хотя бы примерно' }), ...step('dn')],
          set: { de_name: { expr: 'текст({data.dn_what}; ": "; {data.dn_name})' }, de_sum: ref('data.dn_sum'), de_stage: val('talk'), de_step: ref('data.dn_step'), de_day: ref('data.dn_day') },
        },
        lost: { options: REASONS, silent: 'silent', set: (reason) => ({ de_stage: val('lost'), de_why: reason }) },
      }),
    }),
  }, bases),
  deal_new: process({
    group: null, name: 'Новая сделка', about: 'Клиент позвонил или пришёл сам: сделка заведена вместе со следующим шагом. Клиента с тем же телефоном второй раз в базе не будет.', icon: 'handshake', kind: 'sales',
    def: def({
      title: 'Новая сделка: {{data.dm_what}}', form: [...whoIs('dm'), field('dm_what', 'Что продаём', 'text', { ...must, hint: 'Коротко: так сделка будет называться' }), field('dm_need', 'Что нужно клиенту', 'long'), field('dm_sum', 'На какую сумму', 'money', { hint: 'Хотя бы примерно' }), ...step('dm')],
      steps: byHand('dm', { base: DEALS, client: 'de_client', set: { de_name: ref('data.dm_what'), de_need: ref('data.dm_need'), de_sum: ref('data.dm_sum'), de_stage: val('talk'), de_step: ref('data.dm_step'), de_day: ref('data.dm_day') } }),
    }),
  }, bases),
  deal_next: process({
    group: 'sales', gain: 'Сделка не зависнет: в назначенный день приходит задача, и дальше всегда есть новый шаг, победа или причина отказа.',
    name: 'Следующий шаг по сделке', about: 'В день, который назначили, менеджер получает задачу. После неё у сделки новый шаг, победа или причина отказа. Просто забыть нельзя.', icon: 'clock', kind: 'sales',
    def: onDate('dx', {
      base: DEALS, field: 'de_day', shift: { n: 0, unit: 'day', dir: 'before' }, time: '09:00', open: [openDeal], title: 'Следующий шаг: {{row.de_name}}', who: manager, ask: 'ведёт сделку дальше: {{row.de_name}}. {{row.de_step}}', question: ['Чем закончилось', 'Чем закончилось?'],
      next: { id: 'next', label: 'Есть следующий шаг', color: 'gold', day: 'Когда', form: [field('dx_step', 'Следующий шаг', 'text', must)], set: { de_step: ref('data.dx_step'), de_day: notToday('data.dx_day') } },
      ends: [
        { id: 'won', label: 'Договорились, покупает', color: 'green', form: [field('dx_sum', 'На какую сумму', 'money', { ...must, default: ref('row.de_sum') })], set: { de_stage: val('won'), de_sum: ref('data.dx_sum') } },
        { id: 'lost', label: 'Отказ', color: 'red', form: [field('dx_why', 'Почему проиграли', 'list', { ...must, options: REASONS })], set: { de_stage: val('lost'), de_why: ref('data.dx_why') } },
      ],
    }),
  }, bases),
  deal_offer: process({
    group: 'sales', gain: 'Предложение готово за минуту, скидку больше обычной даёт управляющий, а через три дня система напомнит спросить, что решили.', asks: { cut: { name: 'С какой скидки нужно согласие управляющего, %', at: over('df_big'), min: 0, max: 99 } },
    name: 'Предложение и скидка', about: 'Вписали, что предлагаете и за сколько: система собирает PDF, отправляет клиенту и через три дня напоминает спросить, что решили. Большую скидку сначала согласует управляющий.', icon: 'file-text', kind: 'sales',
    def: def({
      title: 'Предложение: {{data.df_deal}}',
      form: [
        field('df_deal', 'Сделка', 'link', { ...must, linkBaseId: DEALS, where: all(openDeal) }), field('df_what', 'Что предлагаем', 'long', { ...must, hint: 'Что входит и в какой срок. Этот текст увидит клиент' }), price, cut, why,
        field('df_till', 'Цена действует до', 'date', { ...must, default: { expr: 'плюсдней(сегодня(); 14)' } }), field('df_file', 'Свой файл предложения', 'file', { hint: 'Своего нет? Система сделает PDF сама' }),
      ],
      steps: [
        condition('df_right', 'Скидка меньше 100 %?', branch('df_wrong', 'Нет', any(when('data.df_cut', 'gte', 100), when('data.df_cut', 'lt', 0)), end('df_stop', 'Скидка бывает от 0 до 99 %. Подайте заявку ещё раз')), branch('df_fine', 'Да', null)),
        condition('df_big', 'Скидка больше обычной?',
          branch('df_ask', 'Да', all(when('data.df_cut', 'gt', 10)), {
            ...approval('df_ok', role('owner'), 'согласует скидку {{data.df_cut}} %: {{data.df_deal}}, цена {{data.df_sum}}. {{data.df_why}}', workdays(1)),
            branches: [branch('df_yes', 'Согласовано', null), branch('df_no', 'Отказ', null, task('df_fix', starter, 'меняет скидку, её не согласовали: {{data.df_deal}}', workdays(1), [price, cut, why]), back('df_again', 'df_right'))],
          }),
          branch('df_usual', 'Нет', null)),
        // Пока ждали согласия, сделку могли уже выиграть или закрыть: вернуть её к предложению значит взять деньги второй раз.
        condition('df_open', 'Сделка ещё в работе?', branch('df_open_yes', 'Да', all(when('data.df_deal.de_stage', 'in', ['new', 'talk', 'offer']))), branch('df_open_no', 'Нет', null, notify('df_late', starter, 'Предложение не отправили, сделку уже решили: {{data.df_deal}}'), end('df_solved', 'Сделку уже решили'))),
        { id: 'df_final_step', kind: 'calc', field: field('df_final', 'Цена для клиента', 'money'), expr: 'округлить({data.df_sum} * (100 - {data.df_cut}) / 100; 2)' },
        record('df_save', 'update', DEALS, 'ref:data.df_deal', {
          de_stage: val('offer'), de_sum: ref('data.df_final'), de_offer: ref('data.df_what'), de_till: ref('data.df_till'), de_step: val('Узнать, что клиент решил по предложению'), de_day: { expr: 'плюсдней(сегодня(); 3)' },
        }),
        condition('df_own', 'Файл уже приложили?', branch('df_has', 'Да', all(when('data.df_file', 'filled'))), branch('df_make', 'Нет', null, { id: 'df_paper', kind: 'paper', paperId: 'papers.offer', row: 'data.df_deal', format: 'pdf', field: field('df_doc', 'Предложение⟨клиенту⟩', 'file') })),
        {
          ...tell('df_say', 'data.df_deal.de_client', 'Здравствуйте! Отправляем предложение. Цена: {{data.df_final}}, действует до {{data.df_till}}. Есть вопросы? Ответьте на это сообщение.', task('df_send', starter, 'отправляет предложение клиенту: {{data.df_deal.de_client}}. Файл лежит в этой заявке', workdays(1))),
          files: ['data.df_file', 'data.df_doc'],
        } as Step,
      ],
    }),
  }, bases),
  deal_done: process({
    group: null, name: 'Сделку выиграли', about: 'Менеджер отмечает, как клиент платит: сразу, частями или позже. Деньги и долг сами попадают в «Оплаты», а работа уходит исполнителю.', icon: 'badge-check', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: DEALS, on: 'change', filter: all(when('de_stage', 'eq', 'won')) }, title: 'Сделку выиграли: {{row.de_name}}',
      steps: [
        record('dw_mark', 'update', DEALS, 'source', { de_closed: ref('today') }),
        condition('dw_known', 'Клиент указан?', branch('dw_has', 'Да', all(when('row.de_client', 'filled')), record('dw_card', 'update', CLIENTS, 'ref:row.de_client', { cl_last: ref('today') })), branch('dw_none', 'Нет', null)),
        unless('dw_live', 'Сделку отменили', CANCELLED, [task('dw_pay', manager, 'записывает, как клиент платит: {{row.de_name}}', workdays(1), [
          field('dw_paid', 'Оплата', 'list', { ...must, options: [...HOW_PAID, choice('none', 'Без оплаты', 'slate')] }),
          field('dw_sum', 'Вся сумма', 'money', { default: ref('row.de_sum'), showWhen: all(when('dw_paid', 'in', ['now', 'part', 'later'])), requiredWhen: all(when('dw_paid', 'in', ['now', 'part', 'later'])) }), ...restForm('dw'),
          field('dw_more', 'Что дальше', 'list', { ...must, options: [choice('work', 'Передать в работу', 'blue'), choice('done', 'Больше ничего делать не нужно', 'slate')] }),
        ], { late: 'lead' })], { then: [end('dw_off', 'Сделку отменили', 'ok')] }),
        taken('dw', { what: ref('row.de_name'), client: 'row.de_client', more: { de_of: ref('step.dw_mark.rowId') }, owner: his }),
        condition('dw_next', 'Передать в работу?', branch('dw_go', 'Да', all(when('data.dw_more', 'eq', 'work')), record('dw_work', 'update', DEALS, 'source', { de_work: val('wait') })), branch('dw_stop', 'Нет', null)),
      ],
    }),
  }, bases),
  deal_lost: process({
    group: null, name: 'Сделку проиграли', about: 'Запоминается день, чтобы видеть, где и почему вы теряете. Клиент передумал уже после победы? Неоплаченные счета закрываются, а сколько ему вернуть, решает менеджер.', icon: 'circle-x', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: DEALS, on: 'change', filter: all(when('de_stage', 'eq', 'lost')) }, title: 'Сделку проиграли: {{row.de_name}}',
      steps: [record('dz_mark', 'update', DEALS, 'source', { de_closed: ref('today'), de_work: CLEAR }), ...callOff('dz', { bills: when('de_of', 'has', { ref: 'step.dz_mark.rowId' }), base: DEALS, gave: 'de_gave', who: manager, pays: role('owner'), says: { ask: 'решает, сколько вернуть клиенту: {{row.de_name}}. Отменено, а у нас его {{data.dz_left}}. {{data.dz_note}}', give: 'возвращает клиенту {{data.dz_sum}}: {{row.de_name}}', paid: 'Возврат: {{row.de_name}}' } })],
    }),
  }, bases),
  deal_work: process({
    group: 'sales', gain: 'Кто делает работу, получает всё, что обещали клиенту, и срок. Непонятно? Вопрос вернётся менеджеру до начала работы, а не после.',
    name: 'Передать сделку в работу', about: 'Менеджер пишет, что обещали клиенту и к какому дню. Исполнитель берёт работу или задаёт вопросы, и они сразу возвращаются менеджеру. Сделал, и менеджер узнаёт об этом. Сделку отменили, и задача снимается сама. Цену исполнитель не видит.', icon: 'send', kind: 'sales',
    def: def({
      start: { kind: 'row', baseId: DEALS, on: 'change', filter: all(when('de_work', 'eq', 'wait')) }, title: 'В работу: {{row.de_name}}',
      steps: [unless('dh_live', 'Сделку отменили', CANCELLED, [
        task('dh_give', manager, 'передаёт в работу: {{row.de_name}}. {{data.dh_ask}}', workdays(1), [
          field('dh_what', 'Что обещали клиенту', 'long', { ...must, default: { expr: 'если(пусто({row.de_offer}); {row.de_need}; {row.de_offer})' }, hint: 'Проверьте: это прочитает тот, кто будет делать. Цену писать не нужно' }), field('dh_until', 'Сделать до', 'date', must),
          field('dh_who', 'Кто делает', 'user', { hint: 'Пусто: возьмёт любой свободный специалист' }), field('dh_files', 'Файлы', 'file'),
        ], { late: 'lead' }),
        task('dh_take', { kind: 'ref', ref: 'data.dh_who', otherwise: { kind: 'role', roleId: 'roles.maker', team: 'any' } }, 'смотрит, всё ли понятно: {{row.de_name}}', workdays(1), [
          field('dh_clear', 'Всё понятно?', 'list', { ...must, options: [choice('yes', 'Да, беру в работу', 'green'), choice('no', 'Есть вопросы', 'gold')] }), field('dh_ask', 'Вопросы менеджеру', 'text', { showWhen: all(when('dh_clear', 'eq', 'no')), requiredWhen: all(when('dh_clear', 'eq', 'no')) }),
        ], { late: 'lead' }),
        condition('dh_ready', 'Всё понятно?', branch('dh_back', 'Нет', all(when('data.dh_clear', 'eq', 'no')), back('dh_return', 'dh_give')), branch('dh_start', 'Да', null)),
        record('dh_doing', 'update', DEALS, 'source', { de_until: ref('data.dh_until'), de_doer: ref('step.dh_take.@by'), de_work: val('doing') }),
        { ...task('dh_do', { kind: 'ref', ref: 'step.dh_take.@by', otherwise: { kind: 'role', roleId: 'roles.maker', team: 'any' } }, 'делает: {{row.de_name}}', workdays(1), [field('dh_result', 'Что сделано', 'long', must), field('dh_proof', 'Файлы с результатом', 'file')], { late: 'lead' }), due: { ref: 'data.dh_until' } } as Step,
        record('dh_done', 'update', DEALS, 'source', { de_work: val('ready') }),
        notify('dh_tell', manager, 'Готово: {{row.de_name}}. Можно сообщить клиенту'),
      ], { then: [notify('dh_drop', { kind: 'ref', ref: 'row.de_doer', otherwise: { kind: 'role', roleId: 'roles.manager', team: 'any' } }, 'Делать больше не нужно, сделку отменили: {{row.de_name}}'), end('dh_off', 'Сделку отменили', 'ok')] })],
    }),
  }, bases),
  ...tuned(moneyRecipes({ asks: mineOr('manager'), category: 'categories.sales', carry: ['de_of'] }), bases, 'payment_in', 'payment_late', 'payment_some', 'payment_fix'),
  ...tuned(clientRecipes({
    asks: mineOr('manager'), after: 90, next: false, busy: 'de_active',
    text: 'Здравствуйте! Прошло три месяца с вашей покупки у нас. Всё ли в порядке? Если появилась новая задача, ответьте на это сообщение, и мы подготовим предложение.',
  }), bases, 'client_back'),
});

const tasks = (width: Block['width']): Block => ({ id: 'tasks', kind: 'tasks', width, title: '' });
const alive = [is('de_stage', 'in', ['new', 'talk', 'offer'])];
const table = (id: string, width: Block['width'], title: string, columns: string[], ...filter: ReturnType<typeof is>[]): Block => ({ id, kind: 'base', width, title, baseId: DEALS, view: 'table', field: null, columns, filter: only(...filter) });
const number = (id: string, title: string, name: string, more: Parameters<typeof report>[2]): Block => show(id, 'third', title, report('base', DEALS, { view: 'number', measures: [count('n', name)], ...more }));
const wins = { period: period('month', 'de_closed'), filter: only(is('de_stage', 'eq', 'won')) };

export const sales: Builtin = {
  id: 'sales', icon: 'handshake', name: 'Отдел продаж',
  about: 'Каждая заявка сразу получает менеджера, срок ответа и следующий шаг. Предложение собирается само, большую скидку согласует управляющий, выигранная сделка передаётся в работу, а оплата попадает в финансы. Видно, на каком этапе вы теряете клиентов и почему.',
  group: 'trade', words: 'продажи сделки воронка менеджеры команда продавцы лиды лизинг полиграфия оборудование b2b услуги компаниям холодные звонки crm коммерческое предложение', fits: ['Продажа услуг и оборудования компаниям', 'Лизинг и аренда техники для компаний', 'Полиграфия и наружная реклама', 'Не нашли своё дело в списке? Начните отсюда'],
  lacks: 'Телефонии внутри нет, и звонки сами сюда не записываются. Предложение это обычный лист с ценой: договор, счёт, налоги и подпись по правилам своей страны вы добавляете сами. Список товаров с остатками ведёт «Магазин и заказы». Процент менеджерам сам не начисляется: правило вы включаете в разделе «Мотивация».', later: ['mail', 'telegram', 'site'],
  parts() {
    const v = views({
      reports: [
        { name: 'Воронка сделок', about: 'Сколько сделок этого квартала дошло до каждого этапа и где они теряются', roles: ['manager', 'owner'], config: report('base', DEALS, { view: 'funnel', period: period('quarter'), funnel: { field: 'de_stage', stages: ['new', 'talk', 'offer', 'won'] } }) },
        { name: 'Почему проигрываем', about: 'Причины отказов за последние 90 дней: сколько сделок и на какую сумму', roles: ['manager', 'owner'], config: report('base', DEALS, { view: 'table', period: period('days90', 'de_closed'), filter: only(is('de_stage', 'eq', 'lost')), groups: [by('de_why')], measures: [count('n', 'Сделок', undefined, 'down'), calc('sum', 'На сумму', 'sum', 'de_sum', undefined, 'down')] }) },
        { name: 'Продажи по менеджерам', about: 'Сколько каждый выиграл и проиграл за месяц, на какую сумму и как изменилось к прошлому', roles: ['owner'], config: report('base', DEALS, { view: 'rating', compare: 'prev', period: period('month', 'de_closed'), groups: [by('de_who')], measures: [calc('sum', 'Продано', 'sum', 'de_sum', only(is('de_stage', 'eq', 'won'))), count('won', 'Выиграно', only(is('de_stage', 'eq', 'won'))), count('lost', 'Проиграно', only(is('de_stage', 'eq', 'lost')), 'down')] }) },
        { name: 'Откуда приходят сделки', about: 'Какой источник приводит клиентов и сколько из них купили, за этот год', roles: ['owner'], config: report('base', DEALS, { view: 'table', period: period('year'), groups: [by('de_from')], measures: [count('n', 'Сделок'), count('won', 'Выиграно', only(is('de_stage', 'eq', 'won'))), calc('sum', 'Продано', 'sum', 'de_sum', only(is('de_stage', 'eq', 'won')))] }) },
        ...seen(['owner'], 'paid', 'debts'),
      ],
      sections: [
        {
          name: 'Мои сделки', icon: 'handshake', roles: ['manager'],
          blocks: [
            tasks('half'), { id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ['processes.deal_new', 'processes.deal_offer'] },
            { id: 'board', kind: 'base', width: 'full', title: 'Сделки по этапам', baseId: DEALS, view: 'board', field: 'de_stage', columns: ['de_name', 'de_sum', 'de_step', 'de_day'], filter: only(...alive) },
            number('sold', 'Продано за месяц', 'Сделок', { ...wins, compare: 'prev', measures: [calc('sum', 'Продано', 'sum', 'de_sum')] }), number('won', 'Выиграно за месяц', 'Сделок', { ...wins, compare: 'prev' }), number('open', 'Сейчас в работе', 'Сделок', { period: period('all'), filter: only(...alive), measures: [calc('sum', 'На сумму', 'sum', 'de_sum')] }),
          ],
        },
        {
          name: 'Продажи сегодня', icon: 'chart-column', roles: ['owner'],
          blocks: [
            tasks('half'), show('funnel', 'half', 'Воронка квартала', report('base', DEALS, { view: 'funnel', period: period('quarter'), funnel: { field: 'de_stage', stages: ['new', 'talk', 'offer', 'won'] } })),
            number('fresh', 'Новые без ответа', 'Сделок', { period: period('all'), filter: only(is('de_stage', 'eq', 'new')), measures: [count('n', 'Сделок', undefined, 'down')] }), number('sold', 'Продано за месяц', 'Сделок', { ...wins, compare: 'prev', measures: [calc('sum', 'Продано', 'sum', 'de_sum')] }), number('open', 'Сейчас в работе', 'Сделок', { period: period('all'), filter: only(...alive), measures: [calc('sum', 'На сумму', 'sum', 'de_sum')] }),
            table('late', 'full', 'Шаг просрочен', ['de_name', 'de_who', 'de_step', 'de_day', 'de_sum'], ...alive, is('de_day', 'lt', { ref: 'today' })),
            table('work', 'full', 'В работе после продажи', ['de_name', 'de_work', 'de_doer', 'de_until', 'de_who'], is('de_work', 'in', ['wait', 'doing'])),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections,
      categories: { ...CORE.categories, ...categories('sales', 'refunds') }, kinds: kinds('sales', 'clients', 'payments'), roles: roles('manager', 'maker', 'owner'),
      bases: { ...CORE.bases, clients: clientBase(mine), deals: dealBase(work), payments: paymentBase(bases.payments) },
      papers: { offer: { name: 'Предложение⟨клиенту⟩', about: 'Что предлагаем, цена и до какого дня она действует', icon: 'file-text', ...offer } },
      inbox: INBOX, processes: flows(),
      rights: {
        manager: { ...v.rights('manager'), inbox: 'own', bases: { clients: own, deals: own, payments: own }, kinds: { sales: run('own'), clients: run('own'), payments: run('own') } },
        maker: v.rights('maker'),
        owner: {
          ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'payroll_prepare', 'payroll_approve', 'reports'],
          bases: { clients: keep, deals: keep, payments: keep, staff: look }, kinds: { sales: lead, clients: lead, payments: lead },
        },
      },
    };
  },
};
