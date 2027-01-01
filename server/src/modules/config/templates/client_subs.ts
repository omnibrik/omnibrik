// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Подписки и абонентская плата без платёжного сервиса: счёт перед каждым периодом, оплату отмечает человек, и срок сдвигается сам. Клиенты и оплаты общие со всеми шаблонами.
import type { FieldDef } from '@crm/shared/fields';
import type { Operand, ProcessDef, Step } from '@crm/shared/process';
import { calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, branch, choice, condition, end, field, must, record, ref, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { tuned } from '../recipes/book.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { askPay, cash, count, onlyFor, REFUSED, untilDay } from '../recipes/orders.ts';
import { byHand, whoIs } from '../recipes/pipeline.ts';
import { board, calendar, tell } from '../recipes/steps.ts';
import { nextMonth } from '../recipes/terms.ts';
import { categories, client, clientBase, CLIENTS, clients, def, INBOX, kinds, paymentBase, PAYMENTS, payments, roles, seen } from './common.ts';
import { owe } from './front.ts';
import { base, CORE, keep, lead, look, process, role, run, views, work, type Builtin } from './kit.ts';

const SUBS = 'bases.client_subs';
const people = clients(client.contact);
const subs: FieldDef[] = [
  field('sbs_name', 'За что платит', 'text', { ...must, hint: 'Обслуживание сайта, членство в клубе, доставка раз в неделю' }), field('sbs_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('sbs_price', 'Цена за период', 'money', must), field('sbs_months', 'Платит раз в, месяцев', 'number', { ...must, initial: { value: 1 } }),
  field('sbs_until', 'Оплачено до', 'date', { ...must, hint: 'За три дня до этой даты клиент получит счёт. После оплаты дата сдвинется сама' }),
  field('sbs_status', 'Статус', 'list', { initial: { value: 'active' }, options: [choice('active', 'Действует', 'green'), choice('late', 'Ждём оплату', 'gold'), choice('pause', 'Пауза', 'blue'), choice('off', 'Закончилась', 'slate')], hint: 'После паузы впишите новую дату в «Оплачено до»' }),
  field('sbs_month', 'В месяц', 'formula', { resultType: 'money', expr: 'округлить({sbs_price} / макс({sbs_months}; 1); 2)' }), field('sbs_total', 'Заплатил всего', 'rollup', { linkBaseId: PAYMENTS, via: 'sbs_pay', op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'eq', 'paid')) }),
  field('sbs_why', 'Почему ушёл', 'list', { options: REFUSED, showWhen: all(when('sbs_status', 'eq', 'off')) }), field('sbs_from', 'Первая дата', 'date', { hint: 'Ставит процесс: по ней 31 число остаётся 31-м' }), field('sbs_note', 'Заметка', 'long'),
];
const bases: Record<string, FieldDef[]> = { clients: people, client_subs: subs, payments: payments(field('sbs_pay', 'За какую подписку', 'link', { linkBaseId: SUBS })) };
const manager = role('manager');
const named: Operand = { expr: 'текст("Подписка: "; {row.sbs_name})' };
const set = (id: string, to: Record<string, Operand>): Step => record(id, 'update', SUBS, 'source', to);

const fresh: ProcessDef = def({
  title: 'Новая подписка: {{data.sbn_what}}',
  form: [
    ...whoIs('sbn'), field('sbn_what', 'За что платит', 'text', { ...must, hint: 'Обслуживание сайта, членство в клубе' }), field('sbn_price', 'Цена за период', 'money', must), field('sbn_months', 'Платит раз в, месяцев', 'number', { ...must, default: val(1) }),
    field('sbn_day', 'С какого дня', 'date', { ...must, default: ref('today') }), field('sbn_paid', 'Первый период', 'list', { ...must, options: [choice('yes', 'Уже оплачен', 'green'), choice('no', 'Нужно выставить счёт', 'gold')] }), field('sbn_note', 'Заметка', 'long'),
  ],
  steps: byHand('sbn', {
    base: SUBS, client: 'sbs_client', set: { sbs_name: ref('data.sbn_what'), sbs_price: ref('data.sbn_price'), sbs_months: ref('data.sbn_months'), sbs_until: ref('data.sbn_day'), sbs_from: ref('data.sbn_day'), sbs_note: ref('data.sbn_note'), sbs_status: val('active') },
    steps: (n) => [condition(`sbn_first${n}`, 'Первый период оплачен?',
      branch(`sbn_first${n}_yes`, 'Да', all(when('data.sbn_paid', 'eq', 'yes')), record(`sbn_next${n}`, 'update', SUBS, `step:sbn_card${n}`, { sbs_until: { expr: 'плюсмесяцев({data.sbn_day}; макс({data.sbn_months}; 1))' } }), cash(`sbn_cash${n}`, { what: { expr: 'текст("Подписка: "; {data.sbn_what})' }, client: `step.sbn_card${n}.sbs_client`, sum: 'data.sbn_price', more: { sbs_pay: ref(`step.sbn_card${n}.rowId`) } })),
      branch(`sbn_first${n}_no`, 'Нет', null))],
  }),
});
const BILL = 'step:sbw_bill';
const came = (id: string): Step => ({ id, kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('pm_status', 'in', ['paid', 'cancel'])), baseId: PAYMENTS, target: BILL });
/** О просрочке спрашивает общий процесс «Оплата просрочена»: второй раз о том же человека не просят. */
const renew: ProcessDef = def({
  start: { kind: 'date', baseId: SUBS, field: 'sbs_until', shift: { n: 3, unit: 'day', dir: 'before' }, time: '10:00', missed: true, filter: all(when('sbs_status', 'eq', 'active')) }, title: 'Продление: {{row.sbs_client}}, {{row.sbs_name}}',
  steps: [
    { id: 'sbw_self', kind: 'record', op: 'find', baseId: SUBS, target: 'filter', filter: all(when('@no', 'eq', { ref: 'row.@no' })), set: [] }, ...nextMonth('sbw', { date: 'row.sbs_until', from: 'row.sbs_from', months: 'row.sbs_months' }),
    record('sbw_bill', 'create', PAYMENTS, 'source', { pm_what: named, pm_client: ref('row.sbs_client'), pm_sum: ref('row.sbs_price'), pm_until: { expr: 'если(дней(сегодня(); {row.sbs_until}) < 0; сегодня(); {row.sbs_until})' }, pm_status: val('wait'), sbs_pay: ref('step.sbw_self.rowId') }),
    count('sbw_dead', 'Ждём до конца дня', 'date', { expr: 'плюсдней({step.sbw_bill.pm_until}; 1)' }),
    {
      id: 'sbw_race', kind: 'parallel', join: 'first', branches: [
        branch('sbw_paid', 'Оплата пришла', null, came('sbw_see')),
        branch('sbw_time', 'Просим оплатить', null,
          tell('sbw_say', 'row.sbs_client', 'Здравствуйте! {{row.sbs_name}}: следующий период до {{data.sbw_next}}. К оплате {{row.sbs_price}}, до {{step.sbw_bill.pm_until}}. Напишите в ответ, как вам удобно заплатить. Уже оплатили? Тогда спасибо.', ...askPay('sbw', manager, 'просит оплатить следующий период: {{row.sbs_client}}, {{row.sbs_name}}, {{row.sbs_price}}, до {{step.sbw_bill.pm_until}}', workdays(1), BILL)),
          untilDay('sbw_wait', 'data.sbw_dead'), set('sbw_late', { sbs_status: val('late') }), came('sbw_still')),
        branch('sbw_off', 'Подписку закончили или поставили на паузу', null, { id: 'sbw_watch', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('sbs_status', 'in', ['off', 'pause'])) }),
      ],
    },
    condition('sbw_what', 'Оплата пришла?',
      branch('sbw_yes', 'Да', all(when('step.sbw_bill.pm_status', 'eq', 'paid')), set('sbw_move', { sbs_until: ref('data.sbw_next'), sbs_from: ref('data.sbw_from'), sbs_status: val('active') }), end('sbw_done', 'Подписка продлена', 'ok')),
      branch('sbw_ended', 'Нет, подписка закончилась или на паузе', all(when('row.sbs_status', 'in', ['off', 'pause'])), record('sbw_stop', 'update', PAYMENTS, BILL, { pm_status: val('cancel') }), end('sbw_end', 'Подписку не продлили', 'ok')),
      branch('sbw_no', 'Нет, счёт отменили', null,
        task('sbw_think', manager, 'решает, что с подпиской: счёт отменили, денег не будет. {{row.sbs_client}}, {{row.sbs_name}}', workdays(1), [
          field('sbw_plan', 'Что решили', 'list', { ...must, options: [choice('off', 'Закончить подписку', 'red'), choice('free', 'Продлить без оплаты', 'green')] }), field('sbw_why', 'Почему ушёл', 'list', { ...onlyFor('sbw_plan', 'off'), options: REFUSED }),
        ], { late: 'lead' }),
        condition('sbw_then', 'Закончить подписку?',
          branch('sbw_then_yes', 'Да', all(when('data.sbw_plan', 'eq', 'off')), set('sbw_close', { sbs_status: val('off'), sbs_why: ref('data.sbw_why') }), end('sbw_gone', 'Подписку закончили', 'ok')),
          branch('sbw_then_no', 'Нет', null, set('sbw_gift', { sbs_until: ref('data.sbw_next'), sbs_from: ref('data.sbw_from'), sbs_status: val('active') }))))),
  ],
});

const flows = () => ({
  sub_new: process({ group: null, name: 'Новая подписка', about: 'Клиент, цена и как часто он платит. Первый период уже оплачен? Доход запишется сразу, а о следующем система напомнит сама.', icon: 'repeat', kind: 'payments', def: fresh }, bases),
  sub_renew: process({
    group: 'money', gain: 'О ежемесячной оплате не нужно помнить: счёт приходит вовремя, а оплаченный срок сдвигается сам.',
    name: 'Продлить подписку', about: 'Перед концом срока клиент получает счёт. Вы отметили оплату, и дата сдвинулась на следующий период. Платёжный сервис для этого не нужен.', icon: 'repeat', kind: 'payments',
    asks: { days: { name: 'За сколько дней до конца срока выставить счёт', at: 'start.shift.n', max: 60 } }, def: renew,
  }, bases),
  ...tuned(moneyRecipes({ category: 'categories.service' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board', at: string | null, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: at, columns, filter });

export const clientSubs: Builtin = {
  id: 'client_subs', icon: 'repeat', name: 'Подписки и абонентская плата',
  about: 'Клиенты платят каждый месяц, квартал или год. За три дня до срока им приходит счёт, вы отмечаете оплату, и дата сдвигается сама. Работает сразу, без платёжного сервиса.',
  group: 'addon', words: 'абонемент ежемесячно продление членство рекуррент платеж раз в месяц', fits: ['Абонентское обслуживание', 'Клуб или сообщество', 'Онлайн-сервис', 'Поддержка и сопровождение раз в месяц', 'К любому делу, где платят каждый месяц'],
  lacks: 'Карту клиента система сама не списывает: он платит, как вам удобно, а вы отмечаете оплату. Чеки и налоги остаются за вами. Для занятий по абонементу возьмите «Фитнес и йогу».', later: ['mail', 'telegram', 'pay'],
  parts() {
    const v = views({
      reports: [
        ...seen(['owner'], 'paid', 'debts'),
        { name: 'Почему уходят с подписки', about: 'Сколько подписок закончилось за этот год и по какой причине', roles: ['owner'], config: report('base', SUBS, { view: 'shares', period: period('year'), filter: only(is('sbs_status', 'eq', 'off')), groups: [{ field: 'sbs_why' }], measures: [amount('n', 'Подписок', undefined, 'down')] }) },
      ],
      sections: [{
        name: 'Подписки клиентов', icon: 'repeat', roles: ['manager', 'owner'],
        blocks: [
          show('active', 'third', 'Действуют', report('base', SUBS, { view: 'number', period: period('all'), filter: only(is('sbs_status', 'in', ['active', 'late'])), measures: [amount('n', 'Подписок')] })),
          show('sum', 'third', 'Приносят в месяц', report('base', SUBS, { view: 'number', period: period('all'), filter: only(is('sbs_status', 'in', ['active', 'late'])), measures: [calc('sum', 'Сумма', 'sum', 'sbs_month')] })),
          show('late', 'third', 'Ждём оплату', report('base', SUBS, { view: 'number', period: period('all'), filter: only(is('sbs_status', 'eq', 'late')), measures: [amount('n', 'Подписок', undefined, 'down')] })),
          tasks, { id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ['processes.sub_new'] }, rows('soon', 'Скоро платить', SUBS, 'table', null, ['sbs_name', 'sbs_client', 'sbs_until', 'sbs_price'], only(is('sbs_status', 'in', ['active', 'late']), is('sbs_until', 'soon', 7))), owe,
          rows('board', 'Все подписки', SUBS, 'board', 'sbs_status', ['sbs_name', 'sbs_client', 'sbs_until', 'sbs_price']),
          text('begin', '# С чего начать\n- **Люди.** На странице «Сотрудники» дайте роль «Менеджер» тому, кто следит за оплатами. Сотрудников пока нет? Возьмите её себе.\n- **Действующие подписки.** Загрузите их из файла или впишите сами: клиент, цена, раз в сколько месяцев платит и до какого дня уже оплачено.\n- **Оплата пришла.** Поставьте «Оплачено» в списке «Кто ещё не заплатил»: доход запишется, а срок сдвинется.\n- **Пауза.** Поменяйте статус на доске. Когда клиент вернётся, поставьте «Действует» и новую дату.\n\nВсё готово? Администратор может убрать этот блок.'),
        ],
      }],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('service') }, inbox: INBOX, processes: flows(), kinds: kinds('payments'), roles: roles('manager', 'owner'),
      bases: { ...CORE.bases, clients: clientBase(people), client_subs: { ...base('Подписки', 'repeat', 'Кто за что платит регулярно и до какого дня оплачено', subs), views: { ...board('sbs_status'), ...calendar('sbs_until') } }, payments: paymentBase(bases.payments) },
      rights: {
        manager: { ...v.rights('manager'), inbox: 'all', kinds: { payments: run('all') }, bases: { clients: work, client_subs: work, payments: { ...work, readonly: ['pm_booked'] } } },
        owner: { ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'finance_settings', 'finance_close', 'reports'], kinds: { payments: lead }, bases: { clients: keep, client_subs: keep, payments: keep, staff: look } },
      },
    };
  },
};
