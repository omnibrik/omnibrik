// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Магазин: заказ с сайта или из переписки, позиции с количеством, один остаток на всех, оплата, сборка, доставка, возврат.
// Базы «Заказы», «Клиенты» и «Товары» и процессы «Обработка заказа» и «Закупка товара» вышли в версии 1.3.0: их адреса, поля и варианты списков прежние.
import type { FieldDef } from '@crm/shared/fields';
import type { Executor, FormField, ProcessDef, Step } from '@crm/shared/process';
import { by, calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, any, approval, branch, choice, condition, end, field, money, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { recipe, tuned } from '../recipes/book.ts';
import { clientRecipes } from '../recipes/clients.ts';
import { workHours } from '../recipes/fixing.ts';
import { addLines, giveBack, giveLines, goodsRecipes, lineFields, lineForm, listed, MOVES, moves, movesBase, paidNow, payFirst, PAYS, reserve, SOLD, STOCK_KIND, totalLines, type Lines } from '../recipes/goods.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { count, dropPay, onlyFor, owes, settle, settleForm } from '../recipes/orders.ts';
import { callMe, calling, newOne, whoIs } from '../recipes/pipeline.ts';
import { board, calendar, tell, withClient } from '../recipes/steps.ts';
import { stock as supply } from '../recipes/stock.ts';
import { categories, client, clientBase, CLIENTS, clients, def, good, GOODS, goods, goodsBase, INBOX, kinds, nameOnly, paymentBase, PAYMENTS, payments, roles, seen } from './common.ts';
import { owe } from './front.ts';
import { base, CORE, keep, lead, look, process, role, run, views, work, type Builtin } from './kit.ts';
import { samplePapers } from './paperwork.ts';

const ORDERS = 'bases.orders';
export const ITEMS: Lines = { base: 'bases.order_items', key: 'oit' };
const WAYS = [choice('ship', 'Доставка', 'blue'), choice('here', 'Самовывоз', 'slate')];
const FROM = [choice('site', 'Сайт', 'blue'), choice('social', 'Соцсети', 'violet'), choice('phone', 'Звонок', 'teal'), choice('market', 'Торговая площадка', 'gold'), choice('place', 'Пришли сами', 'green')];
const LOST = [choice('price', 'Дорого', 'gold'), choice('other', 'Купили у других', 'red'), choice('mind', 'Передумали', 'violet'), choice('none', 'Не было товара', 'orange'), choice('slow', 'Долго ждали', 'blue'), choice('quiet', 'Не отвечают', 'slate'), choice('left', 'Не забрали', 'pink')];
const RETURNED = [choice('size', 'Не подошёл', 'blue'), choice('bad', 'Брак', 'red'), choice('wrong', 'Прислали не то', 'gold'), choice('mind', 'Не понравилось', 'violet')];

const shopGoods = goods({ ...good.price, ...must }, good.min, good.need, good.cost, { ...good.status, initial: { value: 'sale' } }, good.photo);
const shopClients = clients(
  client.address, client.from, client.last, client.agree,
  field('shc_count', 'Сколько раз купил', 'rollup', { linkBaseId: ORDERS, via: 'so_client', op: 'count', where: all(when('so_status', 'eq', 'done')) }), field('shc_sum', 'Купил на сумму', 'rollup', { linkBaseId: ORDERS, via: 'so_client', op: 'sum', of: 'so_sum', where: all(when('so_status', 'eq', 'done')) }),
);
const orders: FieldDef[] = [
  field('so_what', 'Заказ', 'text', { ...must, hint: 'Коротко: что и сколько' }), field('so_client', 'Клиент', 'link', { linkBaseId: CLIENTS }), field('so_sum', 'Сумма', 'money', { hint: 'Вместе с доставкой. По составу заказа посчитается сама' }),
  field('so_status', 'Статус', 'list', {
    initial: { value: 'new' },
    options: [choice('new', 'Новый', 'slate'), choice('pay', 'Ждём оплату', 'orange'), choice('pack', 'Собирается', 'gold'), choice('sent', 'Отправлен', 'blue'), choice('ready', 'Ждёт, когда заберут', 'teal'), choice('done', 'Получен', 'green'), choice('cancel', 'Отменён', 'red')],
  }),
  field('so_way', 'Как отдаём', 'list', { options: WAYS }), field('so_address', 'Куда доставить', 'text'), field('so_track', 'Номер отправления', 'text'),
  field('so_until', 'Нужен к дате', 'date', { hint: 'Для подарков, букетов и тортов' }), field('so_deal', 'Как платит', 'list', { options: PAYS, hint: 'Заполнено: с клиентом уже договорились, и подтверждать заказ не нужно' }), field('so_hold', 'Ждём оплату до', 'date', { showWhen: all(when('so_deal', 'eq', 'before')) }),
  field('so_ship', 'Доставка', 'money', { hint: 'Сколько за неё платит клиент' }), field('so_check', 'Спросить, получен ли', 'date', { hint: 'В этот день менеджеру придёт задача. Ставит процесс, когда заказ отправлен' }), field('so_paid', 'Оплачено', 'rollup', { linkBaseId: PAYMENTS, via: 'so_bill', op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'eq', 'paid')) }), field('so_left', 'Осталось заплатить', 'formula', { resultType: 'money', expr: '{so_sum} - {so_paid}' }),
  field('so_from', 'Откуда заказ', 'list', { options: FROM }), field('so_why', 'Почему отменили', 'list', { options: LOST, showWhen: all(when('so_status', 'eq', 'cancel')) }), field('so_note', 'Пожелания', 'long'), field('so_photo', 'Фото посылки', 'file'),
];
const items = lineFields(ITEMS, ORDERS, all(when('so_status', 'eq', 'new')), field('oit_back', 'Вернули, штук', 'number', { hint: 'Ставит процесс «Возврат товара»' }), field('oit_why', 'Почему вернули', 'list', { options: RETURNED }));
const bases: Record<string, FieldDef[]> = { goods: shopGoods, clients: shopClients, orders, order_items: items, payments: payments(field('so_bill', 'За какой заказ', 'link', { linkBaseId: ORDERS })), stock_moves: moves };

const manager: Executor = role('manager');
const set = (id: string, to: Record<string, Parameters<typeof record>[4][string]>): Step => record(id, 'update', ORDERS, 'source', to);
/** Строка, с которой началась заявка: по ней находят позиции и оплаты именно этого заказа. */
const self = (id: string): Step => ({ id, kind: 'record', op: 'find', baseId: ORDERS, target: 'filter', filter: all(when('@no', 'eq', { ref: 'row.@no' })), set: [] });
const SELF = 'step.or_self.rowId';
const named = { expr: 'текст("Заказ: "; {row.so_what})' };
const cancel = (id: string, why: string): Step[] => [set(`${id}_drop`, { so_status: val('cancel'), so_why: val(why) }), end(`${id}_stop`, 'Заказ отменили')];

/** Что спросить, когда клиент подтвердил заказ. */
const agreed: FormField[] = [
  field('or_deal', 'Как платит', 'list', { ...must, options: PAYS }), field('or_hold', 'Ждём оплату до', 'date', { ...onlyFor('or_deal', 'before'), default: { expr: 'плюсдней(сегодня(); 2)' } }),
  field('or_way', 'Как отдаём', 'list', { options: WAYS, default: ref('row.so_way') }), field('or_address', 'Куда доставить', 'text', { showWhen: all(when('or_way', 'eq', 'ship')), default: ref('row.so_address') }), field('or_ship', 'Доставка', 'money', { showWhen: all(when('or_way', 'eq', 'ship')), default: ref('row.so_ship'), hint: 'Сколько за неё платит клиент' }),
  field('or_wish', 'Пожелания', 'long', { default: ref('row.so_note') }),
];
const confirm: Step = condition('or_known', 'О заказе уже договорились?',
  branch('or_known_yes', 'Да', all(when('row.so_deal', 'filled'))),
  branch('or_known_no', 'Нет', null, ...calling('or', {
    base: ORDERS, card: 'source', who: manager, action: 'подтверждает заказ с клиентом: {{row.so_what}}, {{row.so_client}}',
    talk: { label: 'Клиент подтвердил', form: agreed, set: { so_deal: ref('data.or_deal'), so_hold: ref('data.or_hold'), so_way: ref('data.or_way'), so_address: ref('data.or_address'), so_ship: ref('data.or_ship'), so_note: ref('data.or_wish') } },
    lost: { options: LOST, silent: 'quiet', set: (why) => ({ so_status: val('cancel'), so_why: why }) },
  })));
const stocked = reserve('ort', { lines: ITEMS, base: ORDERS, order: SELF, name: 'so_what', sum: 'so_sum', ship: 'so_ship', who: manager, off: cancel('ort', 'none'), ask: 'решает с клиентом, что делать: не хватает товара «{{data.ort_first}}», всего позиций: {{data.ort_lack}}. {{row.so_what}}', cost: 'вписывает, сколько стоит заказ: {{row.so_what}}' });
const bill = { order: SELF, link: 'so_bill', what: named, client: 'row.so_client', sum: 'row.so_sum' };
const paying: Step = condition('orp_how', 'Как платит?',
  branch('orp_before', 'Вперёд, до отправки', all(when('row.so_deal', 'eq', 'before')),
    set('orp_wait_on', { so_status: val('pay') }),
    ...payFirst('orp', {
      ...bill, until: { expr: 'если(пусто({row.so_hold}); плюсдней(сегодня(); 2); {row.so_hold})' }, who: manager,
      text: 'Здравствуйте! Ваш заказ: {{row.so_what}}. К оплате {{row.so_sum}}, ждём до {{step.orp_bill.pm_until}}. Напишите в ответ, как вам удобно заплатить, и мы сразу начнём собирать.',
      ask: 'просит оплату и говорит, как заплатить: {{row.so_client}}, {{row.so_what}}, {{row.so_sum}}, до {{step.orp_bill.pm_until}}', late: 'решает, что с заказом без оплаты: {{row.so_client}}, {{row.so_what}}, {{row.so_sum}}', off: cancel('orp', 'mind'),
    })),
  branch('orp_now', 'Уже оплачено', all(when('row.so_deal', 'eq', 'paid')), paidNow('orp_cash', bill)),
  branch('orp_later', 'При получении', null));
const shipping: Step[] = [
  set('or_packing', { so_status: val('pack') }),
  task('or_pack', role('packer'), 'собирает заказ: {{row.so_what}}. {{row.so_address}}. {{row.so_note}}', workdays(1), [field('or_track', 'Номер отправления', 'text', { hint: 'Если отправляете почтой или службой доставки' }), field('or_photo', 'Фото посылки', 'file')], { late: 'lead', watchers: ['roles.manager'], view: ['row.so_what', 'row.so_way', 'row.so_address', 'row.so_until', 'row.so_note'] }),
  condition('or_how', 'Самовывоз?',
    branch('or_here', 'Да', all(when('row.so_way', 'eq', 'here')), set('or_ready', { so_status: val('ready'), so_photo: ref('data.or_photo'), so_check: ref('today') }),
      tell('or_come', 'row.so_client', 'Здравствуйте! Ваш заказ собран: {{row.so_what}}. Можно забирать.', task('or_come_call', manager, 'сообщает клиенту, что заказ можно забрать: {{row.so_client}}, {{row.so_what}}', workHours(4)))),
    branch('or_ship_out', 'Нет', null, set('or_sent', { so_status: val('sent'), so_track: ref('data.or_track'), so_photo: ref('data.or_photo'), so_check: { expr: 'плюсдней(сегодня(); 3)' } }),
      tell('or_way_say', 'row.so_client', 'Здравствуйте! Ваш заказ отправлен: {{row.so_what}}. Номер отправления: {{row.so_track}}. Если что-то пойдёт не так, ответьте на это сообщение.', task('or_way_call', manager, 'сообщает клиенту, что заказ отправлен: {{row.so_client}}, {{row.so_what}}, номер отправления: {{row.so_track}}', workHours(4))))),
];
const order: ProcessDef = def({
  start: { kind: 'row', baseId: ORDERS, on: 'create', filter: any(when('so_status', 'empty'), when('so_status', 'eq', 'new')) }, title: 'Заказ: {{row.so_what}}',
  steps: [
    self('or_self'),
    // Заказ без статуса на доске попал бы в «Не заполнено».
    condition('or_fresh', 'Статус не указан?', branch('or_fresh_yes', 'Да', all(when('row.so_status', 'empty')), set('or_new', { so_status: val('new') })), branch('or_fresh_no', 'Нет', null)),
    {
      id: 'or_race', kind: 'parallel', join: 'first', branches: [
        branch('or_go', 'Заказ идёт к клиенту', null, confirm, ...stocked, paying, ...shipping),
        branch('or_off', 'Заказ отменили', null, { id: 'or_watch', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('so_status', 'eq', 'cancel')) }),
      ],
    },
  ],
});
const GOT = 'step.ogt_self.rowId';
/** Спрашивают в названный день. «Ещё нет» ставит новый день, и этот же процесс начнётся снова. */
const orderGot: ProcessDef = def({
  start: { kind: 'date', baseId: ORDERS, field: 'so_check', shift: { n: 0, unit: 'day', dir: 'after' }, time: '10:00', missed: true, filter: all(when('so_status', 'in', ['sent', 'ready'])) }, title: 'Получен ли заказ: {{row.so_what}}',
  steps: [
    self('ogt_self'), owes('ogp', 'row.so_left'),
    task('ogt_ask', manager, 'узнаёт, получил ли клиент заказ: {{row.so_client}}, {{row.so_what}}', workdays(1), [
      field('ogt_got', 'Клиент получил заказ?', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('wait', 'Ещё нет', 'gold'), choice('back', 'Не забрал, вернулся к нам', 'red')] }),
      ...settleForm('ogp', 'row.so_left', { only: when('ogt_got', 'eq', 'yes'), day: { expr: 'плюсдней(сегодня(); 3)' } }), field('ogt_day', 'Когда спросить снова', 'date', { ...onlyFor('ogt_got', 'wait'), default: { expr: 'плюсдней(сегодня(); 2)' } }),
    ], { late: 'lead' }),
    condition('ogt_what', 'Клиент получил заказ?',
      branch('ogt_wait', 'Ещё нет', all(when('data.ogt_got', 'eq', 'wait')), set('ogt_next', { so_check: ref('data.ogt_day') }), end('ogt_later', 'Спросим ещё раз', 'ok')),
      branch('ogt_back', 'Вернулся к нам', all(when('data.ogt_got', 'eq', 'back')),
        task('ogt_take', role('packer'), 'принимает посылку обратно: {{row.so_what}}', workdays(3), [field('ogt_state', 'В каком виде товар', 'list', { ...must, options: [choice('good', 'Можно продать снова', 'green'), choice('bad', 'Испорчен', 'red')] })], { late: 'lead' }),
        condition('ogt_spoilt', 'Товар испорчен?', branch('ogt_spoilt_yes', 'Да', all(when('data.ogt_state', 'eq', 'bad')), { ...record('ogt_waste', 'update', ITEMS.base, 'filter', { oit_state: val('cut') }), filter: all(when('oit_order', 'has', { ref: GOT }), when('oit_state', 'eq', 'taken')) } as Step), branch('ogt_spoilt_no', 'Нет', null)),
        ...cancel('ogt', 'left')),
      branch('ogt_yes', 'Да', null, ...settle('ogp', { base: ORDERS, target: 'source', order: GOT, sum: 'so_sum', worth: 'row.so_sum', link: 'so_bill', what: named, client: 'row.so_client' }))),
    set('ogt_done', { so_status: val('done') }),
    condition('ogt_who', 'Клиент указан?', branch('ogt_who_yes', 'Да', all(when('row.so_client', 'filled')), record('ogt_last', 'update', CLIENTS, 'ref:row.so_client', { cl_last: ref('today') })), branch('ogt_who_no', 'Нет', null)),
  ],
});

/** Клиент из формы: выбран, найден по телефону или заведён. */
const attach = (id: string, card: string, more: Record<string, ReturnType<typeof ref>> = {}, byMail = false): Step[] =>
  withClient(`${id}c`, { ...newOne(id), byMail, more }, (row, n) => [record(`${id}_link${n}`, 'update', ORDERS, `step:${card}`, { so_client: ref(row) })]);
/** Позиции и сумма уже созданного заказа. */
const fill = (id: string): Step[] => [
  ...addLines(id, ITEMS, `step.${id}_card.rowId`), ...totalLines(`${id}t`, ITEMS, `step.${id}_card.rowId`, 'wait'),
  condition(`${id}_priced`, 'Товары выбраны?', branch(`${id}_priced_yes`, 'Да', all(when(`data.${id}t_lines`, 'gt', 0)), record(`${id}_sum_set`, 'update', ORDERS, `step:${id}_card`, { so_sum: { expr: `{data.${id}t_sum} + {step.${id}_card.so_ship}` } })), branch(`${id}_priced_no`, 'Нет', null)),
];
const shipTo = (id: string): FormField[] => [field(`${id}_way`, 'Как отдаём', 'list', { ...must, options: WAYS }), field(`${id}_address`, 'Куда доставить', 'text', onlyFor(`${id}_way`, 'ship'))];

const orderNew: ProcessDef = def({
  title: 'Новый заказ',
  form: [
    ...whoIs('onw'), ...lineForm('onw'), field('onw_what', 'Что заказали', 'text', { showWhen: all(when('onw_g1', 'empty')), requiredWhen: all(when('onw_g1', 'empty')), hint: 'Если товара нет в базе' }), field('onw_total', 'Сумма', 'money', { showWhen: all(when('onw_g1', 'empty')) }),
    ...shipTo('onw'), field('onw_ship', 'Доставка', 'money', { showWhen: all(when('onw_way', 'eq', 'ship')), hint: 'Сколько за неё платит клиент' }), field('onw_until', 'Нужен к дате', 'date'), field('onw_from', 'Откуда заказ', 'list', { options: FROM }),
    field('onw_more', 'Добавлю ещё товары', 'bool', { hint: 'Больше пяти? Остальные впишите на странице «Работа с заказами», а потом подтвердите заказ в своих задачах' }),
    field('onw_deal', 'Как платит', 'list', { options: PAYS, showWhen: all(when('onw_more', 'ne', true)), requiredWhen: all(when('onw_more', 'ne', true)) }), field('onw_hold', 'Ждём оплату до', 'date', { ...onlyFor('onw_deal', 'before'), default: { expr: 'плюсдней(сегодня(); 2)' } }), field('onw_note', 'Пожелания', 'long'),
  ],
  steps: [
    record('onw_card', 'create', ORDERS, 'source', {
      so_what: { expr: `если(пусто({data.onw_g1}); {data.onw_what}; ${listed('onw')})` }, so_client: ref('data.onw_client'), so_sum: { expr: 'если(пусто({data.onw_total}); 0; {data.onw_total})' }, so_status: val('new'), so_way: ref('data.onw_way'), so_address: ref('data.onw_address'), so_ship: ref('data.onw_ship'),
      so_until: ref('data.onw_until'), so_from: ref('data.onw_from'), so_deal: ref('data.onw_deal'), so_hold: ref('data.onw_hold'), so_note: ref('data.onw_note'),
    }),
    condition('onw_who', 'Клиент уже выбран?', branch('onw_who_yes', 'Да', all(when('data.onw_client', 'filled'))), branch('onw_who_no', 'Нет', null, ...attach('onw', 'onw_card', {}, true))),
    ...fill('onw'),
  ],
});
const orderLink: ProcessDef = def({
  start: { kind: 'link' }, title: 'Заказ с сайта: {{data.olk_name}}',
  form: [
    ...callMe('olk'), ...lineForm('olk', true), field('olk_wish', 'Чего нет в списке и пожелания', 'long', { requiredWhen: all(when('olk_g1', 'empty')) }), field('olk_way', 'Как получить', 'list', { ...must, options: WAYS }), field('olk_address', 'Куда доставить', 'text', onlyFor('olk_way', 'ship')),
    field('olk_until', 'К какому дню нужен', 'date', { hint: 'Если важна дата' }), field('olk_agree', 'Можно присылать новости и предложения', 'bool'),
  ],
  steps: [
    record('olk_card', 'create', ORDERS, 'source', {
      so_what: { expr: `если(пусто({data.olk_g1}); "По описанию клиента"; ${listed('olk')})` }, so_sum: val(0), so_status: val('new'), so_way: ref('data.olk_way'), so_address: ref('data.olk_address'), so_until: ref('data.olk_until'), so_from: val('site'), so_note: ref('data.olk_wish'),
    }),
    ...attach('olk', 'olk_card', { cl_address: ref('data.olk_address'), cl_agree: ref('data.olk_agree'), cl_from: val('site') }), ...fill('olk'), end('olk_end', 'Спасибо! Заказ у нас. Скоро свяжемся с вами и подтвердим его', 'ok'),
  ],
});
const orderOff: ProcessDef = def({
  start: { kind: 'row', baseId: ORDERS, on: 'change', filter: all(when('so_status', 'eq', 'cancel')) }, title: 'Отмена: {{row.so_what}}',
  steps: [self('orf_self'), giveLines('orf', ITEMS, 'step.orf_self.rowId'), ...dropPay('orf', { order: 'step.orf_self.rowId', link: 'so_bill', who: manager, ask: 'решает, вернуть ли деньги за отменённый заказ: {{row.so_client}}, {{row.so_what}}, заплатил {{data.orf_paid}}', comment: 'Возврат: {{row.so_what}}' })],
});

const LINE = 'data.rt_line';
const refund = all(when('data.rt_want', 'eq', 'money'));
/** Возврат не состоялся: столько же снова можно вернуть. */
const rtFree = (id: string): Step => ({ ...record(id, 'update', ITEMS.base, `ref:${LINE}`, {}), set: [{ fieldId: 'oit_back', op: 'sub', value: ref('data.rt_count') }, { fieldId: 'oit_state', value: val('taken') }] });
const tracked = (id: string, yes: Step[]): Step => condition(id, 'Остаток этого товара ведут?', branch(`${id}_yes`, 'Да', all(when(`${LINE}.oit_goods`, 'filled'), when(`${LINE}.oit_left`, 'filled')), ...yes), branch(`${id}_no`, 'Нет', null));
const orderReturn: ProcessDef = def({
  title: 'Возврат: {{data.rt_line}}, {{data.rt_order}}',
  form: [
    field('rt_order', 'Из какого заказа', 'link', { ...must, linkBaseId: ORDERS, where: all(when('so_status', 'eq', 'done')) }), field('rt_line', 'Что возвращают', 'link', { ...must, linkBaseId: ITEMS.base, where: all(when('oit_order', 'has', { ref: 'data.rt_order' }), when('oit_state', 'eq', 'taken')) }),
    field('rt_count', 'Количество', 'number', { ...must, default: val(1) }), field('rt_why', 'Почему', 'list', { ...must, options: RETURNED }), field('rt_want', 'Чего хочет клиент', 'list', { ...must, options: [choice('money', 'Вернуть деньги', 'gold'), choice('swap', 'Заменить на такой же', 'blue')] }), field('rt_photo', 'Фото', 'file'),
  ],
  steps: [
    condition('rt_some', 'Количество больше нуля?', branch('rt_some_no', 'Нет', all(when('data.rt_count', 'lte', 0)), end('rt_zero', 'Количество должно быть больше нуля')), branch('rt_some_yes', 'Да', null)),
    // Отметка ставится сразу: пока склад проверяет вещь, второй возврат на неё уже не примут.
    { ...record('rt_hold', 'update', ITEMS.base, `ref:${LINE}`, {}), set: [{ fieldId: 'oit_back', op: 'add', value: ref('data.rt_count') }, { fieldId: 'oit_why', value: ref('data.rt_why') }] },
    condition('rt_right', 'Столько покупали?',
      branch('rt_right_no', 'Нет', all(when('step.rt_hold.oit_back', 'gt', { ref: `${LINE}.oit_count` })), { ...record('rt_undo', 'update', ITEMS.base, `ref:${LINE}`, {}), set: [{ fieldId: 'oit_back', op: 'sub', value: ref('data.rt_count') }] }, end('rt_much', 'Вернуть можно не больше, чем купили. Возможно, этот возврат уже оформлен')), branch('rt_right_yes', 'Да', null)),
    task('rt_take', role('packer'), 'принимает возврат: {{data.rt_line}}, {{data.rt_count}} шт. {{data.rt_order}}', workdays(10), [field('rt_state', 'Что с товаром', 'list', { ...must, options: [choice('good', 'Можно продать снова', 'green'), choice('bad', 'Брак, на полку нельзя', 'red'), choice('none', 'Клиент ничего не вернул', 'slate')] })]),
    condition('rt_none', 'Товар у нас?', branch('rt_none_no', 'Нет', all(when('data.rt_state', 'eq', 'none')), rtFree('rt_none_free'), notify('rt_none_tell', starter, 'Клиент не вернул товар, возврат закрыт: {{data.rt_line}}, {{data.rt_order}}'), end('rt_none_end', 'Товар не вернули', 'ok')), branch('rt_none_yes', 'Да', null)),
    count('rt_sum', 'Сколько он стоил', 'money', { expr: `{${LINE}.oit_price} * {data.rt_count}` }),
    condition('rt_pay', 'Вернуть деньги?',
      branch('rt_pay_yes', 'Да', refund, {
        ...approval('rt_ok', role('owner'), 'решает о возврате денег: {{data.rt_line}}, {{data.rt_count}} шт., {{data.rt_sum}}. {{data.rt_why}}', workdays(1)), form: [field('rt_give', 'Сколько вернуть', 'money', { ...must, default: ref('data.rt_sum') })],
        branches: [branch('rt_ok_yes', 'Подтверждено', null), branch('rt_ok_no', 'Отказ', null, rtFree('rt_ok_free'), task('rt_sorry', starter, 'объясняет клиенту, почему отказали, и отдаёт товар: {{data.rt_line}}, {{data.rt_order}}', workdays(1)))],
      }),
      branch('rt_pay_no', 'Нет', null)),
    condition('rt_whole', 'Вернули всё?', branch('rt_whole_yes', 'Да', all(when(`${LINE}.oit_back`, 'gte', { ref: `${LINE}.oit_count` })), record('rt_shut', 'update', ITEMS.base, `ref:${LINE}`, { oit_state: val('back') })), branch('rt_whole_no', 'Нет', null)),
    condition('rt_good', 'Можно продать снова?', branch('rt_good_yes', 'Да', all(when('data.rt_state', 'eq', 'good')), tracked('rt_stock', giveBack('rt_back', `${LINE}.oit_goods`, ref('data.rt_count'), `${LINE}.oit_name`))), branch('rt_good_no', 'Нет', null)),
    condition('rt_how', 'Чего хочет клиент?',
      branch('rt_money', 'Вернуть деньги', refund,
        task('rt_give_do', manager, 'возвращает деньги: {{data.rt_give}}, {{data.rt_order.so_client}}, {{data.rt_line}}', workdays(2), [field('rt_doc', 'Подтверждение', 'file')], { late: 'lead' }),
        money('rt_out', 'expense', 'categories.refunds', 'accounts.osnovnoy', ref('data.rt_give'), 'Возврат: {{data.rt_line}}, {{data.rt_order}}'),
        tell('rt_say', 'data.rt_order.so_client', 'Здравствуйте! Мы вернули вам {{data.rt_give}}: {{data.rt_line}}. Простите за неудобства.', notify('rt_say_call', manager, 'Клиенту написать некуда. Скажите ему, что деньги вернули: {{data.rt_order.so_client}}, {{data.rt_give}}'))),
      branch('rt_swap', 'Заменить на такой же', null,
        tracked('rt_new', [{
          ...record('rt_new_take', 'update', GOODS, `ref:${LINE}.oit_goods`, {}), set: [{ fieldId: 'gd_left', op: 'sub', value: ref('data.rt_count'), min: val(0) }],
          branches: [
            branch('rt_new_has', 'Хватило', null, record('rt_new_move', 'create', MOVES, 'source', { mv_what: { expr: `текст("Замена: "; {${LINE}.oit_name})` }, mv_goods: ref(`${LINE}.oit_goods`), mv_kind: val('out'), mv_count: ref('data.rt_count') })),
            branch('rt_new_none', 'Не хватило', null, notify('rt_new_tell', manager, 'Замены нет в наличии: {{data.rt_line}}, {{data.rt_count}} шт. Договоритесь с клиентом о сроке или о другом товаре')),
          ],
        }]),
        task('rt_swap_do', role('packer'), 'отправляет замену: {{data.rt_line}}, {{data.rt_count}} шт. {{data.rt_order.so_address}}', workdays(2), [field('rt_track', 'Номер отправления', 'text')], { late: 'lead' }),
        tell('rt_swap_say', 'data.rt_order.so_client', 'Здравствуйте! Отправили вам замену: {{data.rt_line}}. Номер отправления: {{data.rt_track}}.', notify('rt_swap_call', manager, 'Клиенту написать некуда. Скажите ему, что замену отправили: {{data.rt_order.so_client}}, {{data.rt_track}}')))),
  ],
});

const flows = () => ({
  order: process({
    group: 'sales', gain: 'Ни один заказ не висит без ответа: товар отложен, оплату ждут до срока, посылка отправлена, а клиент об этом знает.',
    name: 'Обработка заказа', about: 'Начинается сама, когда появился заказ: подтвердить с клиентом, отложить товар, дождаться оплаты, собрать, отправить и сообщить клиенту.', icon: 'shopping-cart', kind: 'orders', def: order,
  }, bases),
  order_link: process({
    group: 'sales', gain: 'Покупатель сам выбирает товар и количество, а заказ не теряется в переписке.',
    name: 'Заказ с сайта', about: 'Ссылку ставят на сайт и в профиль. Клиент видит товары с ценой, выбирает, сколько нужно, и заказ сразу появляется на доске. Кто уже покупал, вторым клиентом не станет.', icon: 'globe', kind: 'orders', def: orderLink,
  }, bases),
  order_new: process({ group: null, name: 'Новый заказ', about: 'Заказ из звонка, переписки или с площадки: выберите клиента и товары, остальное пойдёт само.', icon: 'shopping-cart', kind: 'orders', def: orderNew }, bases),
  order_got: process({
    group: 'sales', gain: 'Посылка не потеряется: о каждой спросят, а оплату при получении запишут один раз. Заплатили не всё: остаток ждут к сроку.',
    name: 'Получен ли заказ', about: 'Через несколько дней после отправки менеджер узнаёт, дошла ли посылка. Получен: оплата записана и заказ закрыт. Не забрали: товар возвращается в остаток.', icon: 'package-open', kind: 'orders', def: orderGot,
  }, bases),
  order_off: process({ group: null, name: 'Заказ отменили', about: 'Отложенный товар сам возвращается в остаток, счёт больше не ждут, а если клиент уже заплатил, менеджеру придёт задача вернуть деньги.', icon: 'circle-x', kind: 'orders', def: orderOff }, bases),
  order_return: process({
    group: 'sales', gain: 'Возврат не забыт: товар проверен и снова в остатке, а деньги уходят только с согласия управляющего.',
    name: 'Возврат товара', about: 'Клиент возвращает покупку целиком или часть. Склад проверяет вещь, управляющий решает о деньгах, целый товар возвращается в остаток.', icon: 'arrow-left-right', kind: 'orders', def: orderReturn,
  }, bases),
  purchase: { ...(recipe(supply, 'purchase').purchase as object), kind: 'kinds.orders' },
  ...tuned(goodsRecipes({ keeper: 'owner' }), bases, 'stock_arrival', 'stock_check'),
  ...tuned(moneyRecipes({ category: 'categories.sales' }), bases, 'payment_in', 'payment_late', 'payment_fix'),
  ...tuned(clientRecipes({ next: false, again: 'Заказал снова', text: 'Здравствуйте! Давно вас не было. У нас появились новинки, будем рады помочь с выбором. Ответьте на это сообщение, если что-то присмотрели.' }), bases, 'client_back'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const start = (...ids: string[]): Block => ({ id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ids.map((x) => `processes.${x}`) });
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board' | 'calendar', at: string | null, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: at, columns, filter });
const need = rows('need', 'Пора заказать', GOODS, 'table', null, ['gd_name', 'gd_code', 'gd_left', 'gd_need'], only(is('gd_need', 'gt', 0)));

export const shop: Builtin = {
  id: 'shop', icon: 'shopping-cart', name: 'Магазин и заказы',
  about: 'Заказы с сайта, из переписки и по телефону лежат на одной доске. Товар откладывается сам и второй раз не продаётся, оплату ждут до срока, а о посылке, которую не забрали, вы узнаёте вовремя. Возврат снова кладёт вещь на полку.',
  group: 'trade', words: 'торговля товар продажа корзина маркетплейс инстаграм магазин доставка торт букет запчасти одежда розница бутик косметика подарок сувенир', fits: ['Интернет-магазин', 'Продажи через соцсети', 'Продавец на маркетплейсе', 'Цветы, подарки, торты на заказ', 'Автозапчасти', 'Магазин с постоянными покупателями'],
  lacks: 'Это не касса: чеки по закону печатает ваша кассовая программа. Заказы с площадок сами не загружаются. Продажу за прилавком одной кнопкой добавит шаблон «Склад», товары у них общие. Налоги и формы отчётности вашей страны вы вписываете сами.', later: ['mail', 'telegram', 'site'],
  parts() {
    const v = views({
      reports: [
        { name: 'Воронка заказов', about: 'Сколько заказов дошло до сборки, отправки и получения, и где они теряются', roles: ['manager', 'owner'], config: report('base', ORDERS, { view: 'funnel', funnel: { field: 'so_status', stages: ['new', 'pack', 'sent', 'done'] } }) },
        ...seen(['owner'], 'paid', 'from'), ...seen(['owner', 'manager'], 'debts'), { ...SOLD, roles: ['owner', 'manager'] },
        { name: 'Откуда приходят заказы', about: 'Сколько заказов и на какую сумму принёс каждый канал за последние 90 дней', roles: ['owner', 'manager'], config: report('base', ORDERS, { view: 'table', period: period('days90'), groups: [by('so_from')], measures: [amount('n', 'Заказов'), amount('done', 'Получено', only(is('so_status', 'eq', 'done'))), calc('sum', 'На сумму', 'sum', 'so_sum', only(is('so_status', 'eq', 'done')))] }) },
        { name: 'Почему отменяют заказы', about: 'Причины за последние 90 дней: дорого, долго ждали или не забрали', roles: ['owner', 'manager'], config: report('base', ORDERS, { view: 'shares', period: period('days90'), filter: only(is('so_status', 'eq', 'cancel')), groups: [by('so_why')], measures: [amount('n', 'Заказов', undefined, 'down')] }) },
        { name: 'Что и почему возвращают', about: 'Какие товары возвращают чаще всего и по какой причине', roles: ['owner'], config: report('base', ITEMS.base, { view: 'table', period: period('year'), filter: only(is('oit_back', 'gt', 0)), groups: [by('oit_goods'), by('oit_why')], limit: 50, measures: [calc('n', 'Вернули, штук', 'sum', 'oit_back', undefined, 'down')] }) },
      ],
      sections: [
        {
          name: 'Работа с заказами', icon: 'shopping-cart', roles: ['manager'],
          blocks: [
            tasks, start('order_new', 'order_return', 'purchase'), rows('board', 'Заказы', ORDERS, 'board', 'so_status', ['so_what', 'so_client', 'so_sum', 'so_until']),
            owe, { id: 'add', kind: 'form', width: 'half', title: 'Добавить товар в новый заказ', baseId: ITEMS.base, fields: ['oit_order', 'oit_goods', 'oit_count'] },
            { ...rows('lack', 'Чего не хватает', ITEMS.base, 'table', null, ['oit_name', 'oit_order', 'oit_count', 'oit_left'], only(is('oit_state', 'eq', 'none'))), width: 'half' },
            rows('dates', 'К какому дню нужны', ORDERS, 'calendar', 'so_until', ['so_what', 'so_status'], only(is('so_status', 'in', ['new', 'pay', 'pack', 'sent', 'ready']))),
          ],
        },
        {
          name: 'Сборка заказов', icon: 'package', roles: ['packer'],
          blocks: [tasks, start('stock_arrival', 'purchase'), rows('pack', 'Что собрать', ORDERS, 'table', null, ['so_what', 'so_until', 'so_way', 'so_address', 'so_note'], only(is('so_status', 'eq', 'pack'))), need, rows('moves', 'Приход и продажи', MOVES, 'table', null, ['mv_what', 'mv_kind', 'mv_count', '@created'])],
        },
        {
          name: 'Магазин в цифрах', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            show('income', 'third', 'Пришло за месяц', report('base', PAYMENTS, { view: 'number', compare: 'prev', period: period('month', 'pm_paid'), filter: only(is('pm_status', 'eq', 'paid')), measures: [calc('sum', 'Пришло', 'sum', 'pm_sum')] })),
            show('today', 'third', 'Новых сегодня', report('base', ORDERS, { view: 'number', compare: 'prev', period: period('today'), measures: [amount('n', 'Заказов')] })),
            show('avg', 'third', 'Средний заказ', report('base', ORDERS, { view: 'number', compare: 'prev', period: period('month'), filter: only(is('so_status', 'eq', 'done')), measures: [calc('avg', 'В среднем', 'avg', 'so_sum')] })),
            tasks, start('purchase'), rows('wait', 'Ждём оплату', ORDERS, 'table', null, ['so_what', 'so_client', 'so_sum', 'so_hold'], only(is('so_status', 'eq', 'pay'))), need,
            show('days', 'full', 'Заказы по дням', report('base', ORDERS, { view: 'line', compare: 'prev', groups: [by('@created', 'day')], measures: [amount('n', 'Заказы')] })),
            text('begin', '# С чего начать\n- **Люди.** На странице «Сотрудники» дайте роль «Менеджер» тому, кто говорит с покупателями, и «Склад» тому, кто собирает заказы. Сотрудников пока нет? Возьмите обе роли себе.\n- **Товары.** Загрузите список из файла или впишите сами. Остаток впишите один раз, дальше его меняют приход, заказы и возвраты. Пустой остаток значит, что товар не считают: торты и букеты на заказ.\n- **Размеры и цвета.** Каждый размер это отдельная строка, иначе остаток не сойдётся.\n- **Ссылка.** Адрес формы лежит в процессе «Заказ с сайта». Клиент увидит товары, которые есть в наличии или под заказ.\n- **Деньги.** Пришла оплата? Менеджер ставит «Оплачено» в списке «Кто ещё не заплатил», и доход запишется сам, а оплаченный заказ уйдёт в сборку.\n- **Счёт.** Его делают кнопкой «Документы» в карточке заказа. Реквизиты впишите в настройках компании.\n\nВсё готово? Администратор может убрать этот блок.'),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('sales', 'purchases', 'refunds') }, inbox: INBOX, processes: flows(),
      kinds: { orders: { name: 'Заказы и склад', icon: 'shopping-cart', color: 'orange', about: 'От заказа до доставки и закупки' }, ...STOCK_KIND, ...kinds('payments', 'clients') },
      roles: roles('manager', 'packer', 'owner'),
      bases: {
        ...CORE.bases, clients: clientBase(shopClients), goods: goodsBase(shopGoods),
        orders: { ...base('Заказы', 'shopping-cart', 'Новая строка сразу запускает обработку', orders), views: { ...board('so_status'), ...calendar('so_until') } },
        order_items: base('Состав заказов', 'list-checks', 'Какой товар, сколько и по какой цене в каждом заказе', items), payments: paymentBase(bases.payments), stock_moves: movesBase(),
      },
      papers: samplePapers({ source: ORDERS, bases: { clients: { name: 'Клиенты', fields: shopClients }, orders: { name: 'Заказы', fields: orders }, order_items: { name: 'Состав заказов', fields: items } }, total: 'so_sum', rows: { field: 'oit_state', in: ['wait', 'taken'] } }, {
        shop_invoice: { sample: 'invoice', name: 'Счёт покупателю', about: 'Что заказал клиент, сколько это стоит и куда платить' },
      }),
      rights: {
        manager: {
          ...v.rights('manager'), inbox: 'all', kinds: { orders: run('all'), payments: run('own'), clients: run('all') },
          bases: { clients: work, orders: work, order_items: { ...work, remove: 'all' }, goods: { ...look, hidden: ['gd_cost'] }, payments: { ...work, readonly: ['pm_booked'] }, stock_moves: look },
        },
        packer: {
          ...v.rights('packer'), kinds: { orders: run('own'), stock: run('all') },
          bases: { orders: { ...look, hidden: ['so_sum', 'so_ship', 'so_paid', 'so_left', 'so_deal', 'so_hold'] }, order_items: { ...look, hidden: ['oit_price', 'oit_sum', 'oit_list'] }, clients: { ...nameOnly, hidden: [...nameOnly.hidden, 'cl_address', 'shc_sum', 'shc_count'] }, goods: { ...work, create: false, hidden: ['gd_cost'], readonly: ['gd_left', 'gd_price'] }, stock_moves: { ...look, hidden: ['mv_sum'] } },
        },
        owner: {
          ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'payroll_prepare', 'finance_settings', 'finance_close', 'payroll_approve', 'reports'], kinds: { orders: lead, stock: lead, payments: lead, clients: lead },
          bases: { clients: keep, orders: keep, order_items: keep, goods: keep, payments: keep, stock_moves: look, staff: look },
        },
      },
    };
  },
};
