// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Опт и поставки: у каждого покупателя своя цена, отсрочка и предел долга. Заказ откладывает товар, должнику без согласия не отгружают, а о следующем заказе напоминают сами.
// «Клиенты», «Товары», «Оплаты» и движение склада общие с магазином. Заказы свои: у опта другие этапы, цены и сроки.
import type { FieldDef, Filter } from '@crm/shared/fields';
import type { Executor, FormField, ProcessDef, Ref, Step } from '@crm/shared/process';
import { calc, count as amount, is, only, period, report } from '@crm/shared/report-samples';
import type { Block } from '@crm/shared/section';
import { all, any, approval, branch, choice, CLEAR, condition, end, field, money, must, notify, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { own as show, text } from '../../views/samples.ts';
import { recipe, tuned } from '../recipes/book.ts';
import { workHours } from '../recipes/fixing.ts';
import { addLines, giveBack, giveLines, goodsRecipes, lineFields, lineForm, listed, MOVES, moves, movesBase, payFirst, piece, reserve, SOLD, STOCK_KIND, totalLines, type LinePrice, type Lines } from '../recipes/goods.ts';
import { moneyRecipes } from '../recipes/money.ts';
import { count, dropPay } from '../recipes/orders.ts';
import { newOne, whoIs } from '../recipes/pipeline.ts';
import { board, calendar, howMany, onDate, sameMail, tell, withClient } from '../recipes/steps.ts';
import { stock as supply } from '../recipes/stock.ts';
import { categories, client, clientBase, CLIENTS, clients, def, good, GOODS, goods, goodsBase, INBOX, kinds, nameOnly, paymentBase, PAYMENTS, payments, roles, seen } from './common.ts';
import { owe } from './front.ts';
import { ACCOUNT, base, CORE, keep, lead, look, process, role, run, views, work, type Builtin } from './kit.ts';
import { samplePapers } from './paperwork.ts';

const ORDERS = 'bases.trade_orders';
const ITEMS: Lines = { base: 'bases.trade_items', key: 'wsi' };
const DEAL = [choice('before', 'Вперёд, до отгрузки', 'gold'), choice('after', 'После отгрузки', 'blue')];
const WRONG = [choice('less', 'Не довезли', 'gold'), choice('bad', 'Брак', 'red'), choice('other', 'Привезли не то', 'violet')];
const late = all(when('pm_status', 'eq', 'late'));

const buyers = clients(
  client.contact, client.address, client.tax,
  field('whs_price', 'Какая цена', 'list', { initial: { value: 'small' }, options: [choice('usual', 'Обычная', 'slate'), choice('small', 'Оптовая', 'blue'), choice('large', 'Крупный опт', 'violet')], hint: 'По ней посчитаются заказы этого покупателя' }),
  field('whs_days', 'Отсрочка, дней', 'number', { hint: 'Сколько дней после отгрузки ждём оплату. Пусто: оплата в день отгрузки' }), field('whs_limit', 'Предел долга', 'money', { hint: 'Больше этой суммы в долг не отгружаем без согласия управляющего. Пусто: предела нет' }),
  field('whs_debt', 'Должен сейчас', 'rollup', { linkBaseId: PAYMENTS, via: 'pm_client', op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'in', ['wait', 'late'])), hint: 'По выставленным счетам. К пределу система прибавит и заказы в долг, которые ещё собирают' }), field('whs_late', 'Из них просрочено', 'rollup', { linkBaseId: PAYMENTS, via: 'pm_client', op: 'sum', of: 'pm_sum', where: late }),
  field('whs_every', 'Заказывает раз в, дней', 'number', { hint: 'Через столько дней после отгрузки менеджеру придёт задача позвонить. Пусто: не напоминать' }), field('whs_next', 'Когда ждём заказ', 'date', { hint: 'Ставит процесс после каждой отгрузки' }),
  client.last,
);
const stockGoods = goods(
  { ...good.price, hint: 'Обычная, не оптовая' }, field('whg_small', 'Цена оптовая', 'money', { hint: 'Пусто: продаём по обычной цене' }), field('whg_large', 'Цена, крупный опт', 'money', { hint: 'Пусто: продаём по оптовой цене' }),
  good.min, good.need, good.cost, { ...good.status, initial: { value: 'sale' } },
);
const orders: FieldDef[] = [
  field('wso_what', 'Заказ', 'text', { ...must, hint: 'Коротко: что и сколько' }), field('wso_client', 'Покупатель', 'link', { ...must, linkBaseId: CLIENTS }),
  field('wso_status', 'Статус', 'list', {
    initial: { value: 'new' },
    options: [choice('new', 'Новый', 'slate'), choice('ask', 'Ждёт согласия', 'orange'), choice('pay', 'Ждём оплату', 'gold'), choice('pack', 'Собирается', 'violet'), choice('sent', 'Отгружен, ждём оплату', 'blue'), choice('done', 'Отгружен и оплачен', 'green'), choice('cancel', 'Отменён', 'red')],
  }),
  field('wso_sum', 'Сумма', 'money', { hint: 'По составу заказа посчитается сама' }), field('wso_until', 'Отгрузить до', 'date'), field('wso_deal', 'Как платит', 'list', { options: DEAL, hint: 'Пусто: менеджер сначала дополнит заказ и подтвердит условия' }),
  field('wso_days', 'Отсрочка, дней', 'number', { showWhen: all(when('wso_deal', 'eq', 'after')), hint: 'Пусто: как в карточке покупателя' }), field('wso_address', 'Куда везти', 'text', { hint: 'Пусто: адрес покупателя' }),
  field('wso_again', 'Повторить заказ', 'link', { linkBaseId: 'bases.trade_orders', where: all(when('wso_client', 'has', { ref: 'row.wso_client' })), hint: 'Состав возьмётся из него, а цены посчитаются по сегодняшнему прайсу' }),
  field('wso_sent', 'Когда отгрузили', 'date'), field('wso_track', 'Номер накладной или отправления', 'text'), field('wso_photo', 'Подписанная накладная', 'file'), field('wso_paid', 'Оплачено', 'rollup', { linkBaseId: PAYMENTS, via: 'wso_bill', op: 'sum', of: 'pm_sum', where: all(when('pm_status', 'eq', 'paid')) }),
  field('wso_note', 'Пожелания', 'long'),
];
const items = lineFields(ITEMS, ORDERS, all(when('wso_status', 'eq', 'new')),
  field('wsi_small', 'Оптовая цена в прайсе', 'lookup', { via: 'wsi_goods', of: 'whg_small', partial: true }), field('wsi_large', 'Крупный опт в прайсе', 'lookup', { via: 'wsi_goods', of: 'whg_large', partial: true }),
  field('wsi_back', 'По претензии, штук', 'number', { hint: 'Ставит процесс «Недовоз или брак»' }), field('wsi_why', 'Что было не так', 'list', { options: WRONG }));
const bases: Record<string, FieldDef[]> = { goods: stockGoods, clients: buyers, trade_orders: orders, trade_items: items, payments: payments(field('wso_bill', 'За какой оптовый заказ', 'link', { linkBaseId: ORDERS })), stock_moves: moves };

const manager: Executor = role('manager');
const set = (id: string, to: Record<string, Parameters<typeof record>[4][string]>): Step => record(id, 'update', ORDERS, 'source', to);
const self = (id: string): Step => ({ id, kind: 'record', op: 'find', baseId: ORDERS, target: 'filter', filter: all(when('@no', 'eq', { ref: 'row.@no' })), set: [] });
const cancel = (id: string): Step[] => [set(`${id}_drop`, { wso_status: val('cancel') }), end(`${id}_stop`, 'Заказ отменили')];

/** Какая цена у покупателя: 0 обычная, 1 оптовая, 2 крупный опт. Номер лежит в data.<id>. */
const priceOf = (id: string, who: Ref): Step => {
  const n = (step: string, x: string): Step => ({ ...count(id, 'Уровень цены', 'number', { expr: x }), id: step });
  return condition(`${id}_which`, 'Какая цена у покупателя?', branch(`${id}_large`, 'Крупный опт', all(when(`${who}.whs_price`, 'eq', 'large')), n(`${id}_2`, '2')), branch(`${id}_usual`, 'Обычная', all(when(`${who}.whs_price`, 'eq', 'usual')), n(`${id}_0`, '0')), branch(`${id}_small`, 'Оптовая', null, n(`${id}_1`, '1')));
};
/** Цены для крупного опта нет: берётся оптовая, а нет и её, обычная. */
const byLevel = (level: string, x: { usual: Ref; small: Ref; large: Ref }): string => piece({ expr: `если({${level}} = 2 и {${x.large}} > 0; {${x.large}}; если({${level}} > 0 и {${x.small}} > 0; {${x.small}}; {${x.usual}}))` });
const fromGoods = (level: string): LinePrice => (of) => byLevel(level, { usual: of('gd_price'), small: of('whg_small'), large: of('whg_large') });
const fromRow = (level: string) => (row: (name: string) => Ref) => byLevel(level, { usual: row('list'), small: row('small'), large: row('large') });

const SELF = 'step.wor_self.rowId';
const OLD = (name: string) => `step.wor_copy.wsi_${name}`;
/** Состав прошлого заказа с сегодняшними ценами. */
const again: Step = condition('wor_again', 'Повторить прошлый заказ?',
  branch('wor_again_yes', 'Да', all(when('row.wso_again', 'filled')), {
    id: 'wor_copy', kind: 'each', title: 'Состав прошлого заказа', baseId: ITEMS.base, filter: all(when('wsi_order', 'has', { ref: 'row.wso_again' }), when('wsi_state', 'ne', 'cut')), order: 'old', limit: 1000, sum: null,
    branches: [branch('wor_copy_line', 'Каждая позиция', null, record('wor_copy_add', 'create', ITEMS.base, 'source', {
      wsi_name: ref(OLD('name')), wsi_order: ref(SELF), wsi_goods: ref(OLD('goods')), wsi_count: ref(OLD('count')), wsi_price: { expr: `если(пусто({${OLD('goods')}}); {${OLD('price')}}; ${fromRow('data.wor_level')((n) => OLD(n))})` }, wsi_state: val('wait'),
    }))],
  }),
  branch('wor_again_no', 'Нет', null));
const agree: Step = condition('wor_known', 'Условия уже известны?',
  branch('wor_known_yes', 'Да', all(when('row.wso_deal', 'filled'))),
  branch('wor_known_no', 'Нет', null,
    task('wor_fill', manager, 'дополняет заказ и подтверждает условия: {{row.wso_client}}, {{row.wso_what}}', workHours(4), [
      field('wor_name', 'Заказ', 'text', { ...must, default: ref('row.wso_what'), hint: 'Остальные товары впишите на странице «Оптовые заказы», в блоке «Добавить товар в новый заказ»' }), field('wor_deal', 'Как платит', 'list', { ...must, options: DEAL }),
      field('wor_term', 'Отсрочка, дней', 'number', { showWhen: all(when('wor_deal', 'eq', 'after')), default: ref('row.wso_client.whs_days') }), field('wor_until', 'Отгрузить до', 'date', { default: ref('row.wso_until') }),
    ], { late: 'lead' }),
    set('wor_agreed', { wso_what: ref('data.wor_name'), wso_deal: ref('data.wor_deal'), wso_days: ref('data.wor_term'), wso_until: ref('data.wor_until') })));
const his = (...s: string[]) => all(when('pm_client', 'has', { ref: 'row.wso_client' }), when('pm_status', 'in', s));
const sumOf = (id: string, name: string, baseId: string, filter: Filter, of: string): Step => ({ id: `${id}_step`, kind: 'total', baseId, filter, op: 'sum', of, field: field(id, name, 'money') });
const mine = (...more: Filter['items']): Filter => ({ match: 'all', items: [when('wso_client', 'has', { ref: 'row.wso_client' }), ...more] });
/**
 * Долг считается сейчас, а не по числу в карточке: оно отстаёт на несколько секунд. Счёт появляется только после отгрузки, поэтому заказы в долг, которые ещё собирают, прибавляются сами.
 * Счёт вперёд долгом не считается: этот товар ещё у нас.
 */
const credit: Step = condition('wcr_need', 'Отгружаем в долг?',
  branch('wcr_need_yes', 'Да', all(when('row.wso_deal', 'eq', 'after')),
    sumOf('wcr_bills', 'Счета ждут оплаты', PAYMENTS, his('wait', 'late'), 'pm_sum'), sumOf('wcr_first', 'Из них вперёд, ещё не отгружены', ORDERS, mine(when('wso_status', 'eq', 'pay')), 'wso_sum'),
    sumOf('wcr_going', 'Другие заказы в долг, ещё не отгружены', ORDERS, mine(when('wso_deal', 'eq', 'after'), when('wso_status', 'in', ['ask', 'pack']), when('@no', 'ne', { ref: 'row.@no' })), 'wso_sum'),
    count('wcr_debt', 'Уже должен', 'money', { expr: 'макс({data.wcr_bills} - {data.wcr_first}; 0) + {data.wcr_going}' }), howMany('wcr_late', 'Просроченных платежей', PAYMENTS, his('late')), count('wcr_after', 'Долг вместе с этим заказом', 'money', { expr: '{data.wcr_debt} + {row.wso_sum}' }),
    condition('wcr_risk', 'Долг просрочен или больше предела?',
      branch('wcr_risk_yes', 'Да', { match: 'any', items: [when('data.wcr_late', 'gt', 0), all(when('row.wso_client.whs_limit', 'filled'), when('data.wcr_after', 'gt', { ref: 'row.wso_client.whs_limit' }))] },
        set('wcr_ask_on', { wso_status: val('ask') }),
        {
          ...approval('wcr_ok', role('owner'), 'решает, отгружать ли в долг: {{row.wso_client}}, заказ на {{row.wso_sum}}, уже должен {{data.wcr_debt}} вместе с заказами в сборке, просроченных платежей: {{data.wcr_late}}', workdays(1)), afterReject: 'next',
          branches: [
            branch('wcr_ok_yes', 'Подтверждено', null),
            branch('wcr_ok_no', 'Отказ', null,
              task('wcr_talk', manager, 'говорит покупателю, что в долг не отгрузим: {{row.wso_client}}, {{row.wso_what}}, уже должен {{data.wcr_debt}}', workdays(1), [field('wcr_said', 'Что решили', 'list', { ...must, options: [choice('before', 'Заплатит вперёд', 'green'), choice('off', 'Отменить заказ', 'red')] })], { late: 'lead' }),
              condition('wcr_what', 'Заплатит вперёд?', branch('wcr_before', 'Да', all(when('data.wcr_said', 'eq', 'before')), set('wcr_turn', { wso_deal: val('before') })), branch('wcr_off', 'Нет', null, ...cancel('wcr')))),
          ],
        }),
      branch('wcr_risk_no', 'Нет', null))),
  branch('wcr_need_no', 'Нет', null));
const named = { expr: 'текст("Оптовый заказ: "; {row.wso_what})' };
const bill = { order: SELF, link: 'wso_bill', what: named, client: 'row.wso_client', sum: 'row.wso_sum' };
const ahead: Step = condition('wop_first', 'Платит вперёд?',
  branch('wop_first_yes', 'Да', all(when('row.wso_deal', 'eq', 'before')), set('wop_wait_on', { wso_status: val('pay') }),
    ...payFirst('wop', {
      ...bill, until: { expr: 'плюсдней(сегодня(); 3)' }, who: manager, text: 'Здравствуйте! Ваш заказ отложен: {{row.wso_what}}. К оплате {{row.wso_sum}}, ждём до {{step.wop_bill.pm_until}}. Отгрузим сразу после оплаты.',
      ask: 'отправляет счёт и просит оплату: {{row.wso_client}}, {{row.wso_what}}, {{row.wso_sum}}, до {{step.wop_bill.pm_until}}', late: 'решает, что с заказом без оплаты: {{row.wso_client}}, {{row.wso_what}}, {{row.wso_sum}}', off: cancel('wop'),
    })),
  branch('wop_first_no', 'Нет', null));
const shipping: Step[] = [
  set('wor_packing', { wso_status: val('pack'), wso_address: { expr: 'если(пусто({row.wso_address}); {row.wso_client.cl_address}; {row.wso_address})' } }),
  task('wor_pack', role('packer'), 'собирает и отгружает: {{row.wso_client}}, {{row.wso_what}}. {{row.wso_address}}. {{row.wso_note}}', workdays(1), [field('wor_track', 'Номер накладной или отправления', 'text'), field('wor_photo', 'Подписанная накладная', 'file')], { late: 'lead', watchers: ['roles.manager'], view: ['row.wso_what', 'row.wso_until', 'row.wso_address', 'row.wso_note'] }),
  set('wor_sent', { wso_status: val('sent'), wso_sent: ref('today'), wso_track: ref('data.wor_track'), wso_photo: ref('data.wor_photo') }),
  record('wor_client', 'update', CLIENTS, 'ref:row.wso_client', { cl_last: ref('today'), whs_next: { expr: 'если({row.wso_client.whs_every} > 0; плюсдней(сегодня(); {row.wso_client.whs_every}); {row.wso_client.whs_next})' } }),
  condition('wor_paid', 'Заказ уже оплачен?',
    branch('wor_paid_yes', 'Да', all(when('row.wso_deal', 'eq', 'before')),
      tell('wor_say', 'row.wso_client', 'Здравствуйте! Отгрузили ваш заказ: {{row.wso_what}}. Номер накладной: {{row.wso_track}}. Если чего-то не хватит, ответьте на это сообщение.', task('wor_call', manager, 'сообщает покупателю об отгрузке: {{row.wso_client}}, {{row.wso_what}}, {{row.wso_track}}', workHours(4)))),
    branch('wor_paid_no', 'Нет', null,
      record('wor_bill', 'create', PAYMENTS, 'source', { pm_what: named, pm_client: ref('row.wso_client'), pm_sum: ref('row.wso_sum'), pm_status: val('wait'), pm_until: { expr: 'плюсдней(сегодня(); макс(если(пусто({row.wso_days}); {row.wso_client.whs_days}; {row.wso_days}); 0))' }, wso_bill: ref(SELF) }),
      tell('wor_say2', 'row.wso_client', 'Здравствуйте! Отгрузили ваш заказ: {{row.wso_what}}. Номер накладной: {{row.wso_track}}. К оплате {{row.wso_sum}} до {{step.wor_bill.pm_until}}. Если чего-то не хватит, ответьте на это сообщение.',
        task('wor_call2', manager, 'сообщает покупателю об отгрузке и сроке оплаты: {{row.wso_client}}, {{row.wso_what}}, {{row.wso_sum}} до {{step.wor_bill.pm_until}}', workHours(4))),
      { id: 'wor_wait', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('pm_status', 'in', ['paid', 'cancel'])), baseId: PAYMENTS, target: 'step:wor_bill' })),
  set('wor_done', { wso_status: val('done') }),
];
const order: ProcessDef = def({
  start: { kind: 'row', baseId: ORDERS, on: 'create', filter: any(when('wso_status', 'empty'), when('wso_status', 'eq', 'new')) }, title: 'Оптовый заказ: {{row.wso_what}}',
  steps: [
    self('wor_self'), condition('wor_fresh', 'Статус не указан?', branch('wor_fresh_yes', 'Да', all(when('row.wso_status', 'empty')), set('wor_new', { wso_status: val('new') })), branch('wor_fresh_no', 'Нет', null)),
    priceOf('wor_level', 'row.wso_client'),
    {
      id: 'wor_race', kind: 'parallel', join: 'first', branches: [
        branch('wor_go', 'Заказ идёт к покупателю', null, again, agree, ...reserve('wot', { lines: ITEMS, base: ORDERS, order: SELF, name: 'wso_what', sum: 'wso_sum', who: manager, price: fromRow('data.wor_level'), off: cancel('wot'), ask: 'решает с покупателем, что делать: не хватает товара «{{data.wot_first}}», всего позиций: {{data.wot_lack}}. {{row.wso_what}}', cost: 'вписывает, сколько стоит заказ: {{row.wso_what}}' }), credit, ahead, ...shipping),
        branch('wor_off', 'Заказ отменили', null, { id: 'wor_watch', kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('wso_status', 'eq', 'cancel')) }),
      ],
    },
  ],
});

const NEW = (() => {
  const [first, ...rest] = lineForm('whn') as [FormField, ...FormField[]];
  const picked = all(when('whn_again', 'ne', true));
  return [{ ...first, showWhen: picked, requiredWhen: picked }, ...rest];
})();
const orderNew: ProcessDef = def({
  title: 'Новый оптовый заказ',
  form: [
    ...whoIs('whn'), field('whn_again', 'Повторить прошлый заказ', 'bool', { showWhen: all(when('whn_client', 'filled')), hint: 'Те же товары и количество, цены сегодняшние' }), ...NEW,
    field('whn_more', 'Добавлю ещё товары', 'bool', { hint: 'Больше пяти? Остальные впишите на странице «Оптовые заказы», а потом подтвердите условия в своих задачах' }),
    field('whn_deal', 'Как платит', 'list', { options: DEAL, showWhen: all(when('whn_more', 'ne', true)), requiredWhen: all(when('whn_more', 'ne', true)) }), field('whn_days', 'Отсрочка, дней', 'number', { showWhen: all(when('whn_deal', 'eq', 'after')), hint: 'Пусто: как в карточке покупателя' }),
    field('whn_until', 'Отгрузить до', 'date'), field('whn_address', 'Куда везти', 'text', { hint: 'Пусто: адрес покупателя' }), field('whn_note', 'Пожелания', 'long'),
  ],
  steps: [
    condition('whn_repeat', 'Повторить прошлый заказ?',
      branch('whn_repeat_yes', 'Да', all(when('data.whn_again', 'eq', true), when('data.whn_client', 'filled')),
        { id: 'whn_last', kind: 'record', op: 'find', baseId: ORDERS, target: 'filter', filter: all(when('wso_client', 'has', { ref: 'data.whn_client' }), when('wso_status', 'ne', 'cancel')), set: [] },
        condition('whn_had', 'Заказ уже был?', branch('whn_had_yes', 'Да', all(when('step.whn_last.rowId', 'filled'))), branch('whn_had_no', 'Нет', null, end('whn_none', 'У этого покупателя ещё не было заказов. Подайте заявку ещё раз и выберите товары')))),
      branch('whn_repeat_no', 'Нет', null)),
    condition('whn_who', 'Покупатель уже выбран?', branch('whn_who_yes', 'Да', all(when('data.whn_client', 'filled'))), branch('whn_who_no', 'Нет', null, ...withClient('whnc', { ...newOne('whn'), more: { cl_address: ref('data.whn_address'), whs_price: val('small') } }))),
    { id: 'whn_buyer', kind: 'record', op: 'find', baseId: CLIENTS, target: 'filter', filter: { match: 'any', items: [when('@no', 'eq', { ref: 'data.whn_client.@no' }), when('cl_phone', 'eq', { ref: 'data.whn_phone' }), sameMail('whnc')] }, set: [] },
    priceOf('whn_level', 'step.whn_buyer'),
    record('whn_card', 'create', ORDERS, 'source', {
      wso_what: { expr: `если({data.whn_again}; {step.whn_last.wso_what}; ${listed('whn')})` }, wso_client: ref('step.whn_buyer.rowId'), wso_status: val('new'), wso_until: ref('data.whn_until'), wso_deal: ref('data.whn_deal'), wso_days: ref('data.whn_days'), wso_address: ref('data.whn_address'), wso_again: ref('step.whn_last.rowId'), wso_note: ref('data.whn_note'),
    }),
    ...addLines('whn', ITEMS, 'step.whn_card.rowId', fromGoods('data.whn_level')), ...totalLines('whnt', ITEMS, 'step.whn_card.rowId', 'wait'), record('whn_sum', 'update', ORDERS, 'step:whn_card', { wso_sum: ref('data.whnt_sum') }),
  ],
});
/** Одна и та же дата ведёт покупателя по кругу: отгрузили, назвали следующую, позвонили. */
const nextOrder: ProcessDef = onDate('whe', {
  base: CLIENTS, field: 'whs_next', shift: { n: 0, unit: 'day', dir: 'after' }, open: [when('whs_next', 'filled')], title: 'Пора заказать: {{row.cl_name}}', who: manager, ask: 'узнаёт, что привезти: {{row.cl_name}}, прошлая отгрузка {{row.cl_last}}',
  question: ['Что ответил покупатель', 'Что ответил покупатель?'],
  next: { id: 'later', label: 'Позже', color: 'gold', day: 'Когда позвонить' }, ends: [{ id: 'yes', label: 'Заказал: оформлю кнопкой «Новый оптовый заказ»', color: 'green' }, { id: 'no', label: 'Больше не заказывает', color: 'slate', set: { whs_next: CLEAR, whs_every: CLEAR } }],
});
const orderOff: ProcessDef = def({
  start: { kind: 'row', baseId: ORDERS, on: 'change', filter: all(when('wso_status', 'eq', 'cancel')) }, title: 'Отмена: {{row.wso_what}}',
  steps: [self('wof2_self'), giveLines('wfr', ITEMS, 'step.wof2_self.rowId'), ...dropPay('wfr', { order: 'step.wof2_self.rowId', link: 'wso_bill', who: manager, ask: 'решает, вернуть ли деньги за отменённый оптовый заказ: {{row.wso_client}}, {{row.wso_what}}, заплатил {{data.wfr_paid}}', comment: 'Возврат: {{row.wso_what}}' })],
});

const LINE = 'data.wcl_line';
const less = all(when('data.wcl_want', 'eq', 'less'));
/** Претензия не подтвердилась: по этим штукам снова можно обратиться. */
const wclFree = (id: string): Step => ({ ...record(id, 'update', ITEMS.base, `ref:${LINE}`, {}), set: [{ fieldId: 'wsi_back', op: 'sub', value: ref('data.wcl_count') }] });
const tracked = (id: string, ...yes: Step[]): Step => condition(id, 'Остаток этого товара ведут?', branch(`${id}_yes`, 'Да', all(when(`${LINE}.wsi_goods`, 'filled'), when(`${LINE}.wsi_left`, 'filled')), ...yes), branch(`${id}_no`, 'Нет', null));
const claim: ProcessDef = def({
  title: '{{data.wcl_why}}: {{data.wcl_line}}, {{data.wcl_order}}',
  form: [
    field('wcl_order', 'Какой заказ', 'link', { ...must, linkBaseId: ORDERS, where: all(when('wso_status', 'in', ['sent', 'done'])) }), field('wcl_line', 'Какой товар', 'link', { ...must, linkBaseId: ITEMS.base, where: all(when('wsi_order', 'has', { ref: 'data.wcl_order' }), when('wsi_state', 'eq', 'taken')) }),
    field('wcl_why', 'Что не так', 'list', { ...must, options: WRONG }), field('wcl_count', 'Сколько штук', 'number', must), field('wcl_want', 'Чего хочет покупатель', 'list', { ...must, options: [choice('more', 'Довезти или заменить', 'blue'), choice('less', 'Уменьшить счёт', 'gold')] }), field('wcl_photo', 'Фото', 'file'),
  ],
  steps: [
    condition('wcl_some', 'Количество больше нуля?', branch('wcl_some_no', 'Нет', all(when('data.wcl_count', 'lte', 0)), end('wcl_empty', 'Количество должно быть больше нуля')), branch('wcl_some_yes', 'Да', null)),
    // Отметка ставится сразу: пока склад проверяет, вторую претензию на те же штуки не примут.
    { ...record('wcl_hold', 'update', ITEMS.base, `ref:${LINE}`, {}), set: [{ fieldId: 'wsi_back', op: 'add', value: ref('data.wcl_count') }, { fieldId: 'wsi_why', value: ref('data.wcl_why') }] },
    condition('wcl_much', 'Столько отгружали?', branch('wcl_much_no', 'Нет', all(when('step.wcl_hold.wsi_back', 'gt', { ref: `${LINE}.wsi_count` })), wclFree('wcl_undo'), end('wcl_stop', 'Больше, чем отгрузили. Проверьте количество: возможно, эта претензия уже есть')), branch('wcl_much_yes', 'Да', null)),
    task('wcl_look', role('packer'), 'проверяет претензию: {{data.wcl_line}}, {{data.wcl_count}} шт., {{data.wcl_why}}. {{data.wcl_order}}', workdays(1), [
      field('wcl_right', 'Покупатель прав?', 'list', { ...must, options: [choice('yes', 'Да', 'green'), choice('no', 'Нет, отгрузили верно', 'red')] }), field('wcl_back', 'Вернулось на полку, штук', 'number', { showWhen: all(when('wcl_right', 'eq', 'yes')), hint: 'Целый товар, который можно продать. Недовезённый тоже: он остался у вас' }), field('wcl_note', 'Что выяснили', 'long'),
    ], { late: 'lead', view: ['data.wcl_photo'] }),
    condition('wcl_true', 'Покупатель прав?', branch('wcl_true_no', 'Нет', all(when('data.wcl_right', 'eq', 'no')), wclFree('wcl_true_free'), task('wcl_sorry', starter, 'объясняет покупателю, что отгрузили верно: {{data.wcl_order}}, {{data.wcl_line}}. {{data.wcl_note}}', workdays(1)), end('wcl_wrong', 'Отгрузили верно', 'ok')), branch('wcl_true_yes', 'Да', null)),
    condition('wcl_shelf', 'Что-то вернулось на полку?', branch('wcl_shelf_yes', 'Да', all(when('data.wcl_back', 'gt', 0)), tracked('wcl_stock', ...giveBack('wclb', `${LINE}.wsi_goods`, ref('data.wcl_back'), `${LINE}.wsi_name`))), branch('wcl_shelf_no', 'Нет', null)),
    count('wcl_sum', 'Сколько это стоит', 'money', { expr: `{${LINE}.wsi_price} * {data.wcl_count}` }),
    condition('wcl_how', 'Чего хочет покупатель?',
      branch('wcl_less', 'Уменьшить счёт', less,
        { ...approval('wcl_ok', role('owner'), 'решает, насколько уменьшить счёт: {{data.wcl_order}}, {{data.wcl_line}}, {{data.wcl_count}} шт., {{data.wcl_sum}}. {{data.wcl_note}}', workdays(1)), form: [field('wcl_minus', 'На сколько уменьшить', 'money', { ...must, default: ref('data.wcl_sum') })], branches: [branch('wcl_ok_yes', 'Подтверждено', null), branch('wcl_ok_no', 'Отказ', null, wclFree('wcl_ok_free'), task('wcl_no_say', starter, 'объясняет покупателю, почему счёт не уменьшили: {{data.wcl_order}}, {{data.wcl_line}}', workdays(1)))] },
        { id: 'wcl_bill', kind: 'record', op: 'find', baseId: PAYMENTS, target: 'filter', filter: all(when('wso_bill', 'has', { ref: 'data.wcl_order' }), when('pm_status', 'in', ['wait', 'late'])), set: [] },
        condition('wcl_owes', 'Счёт ещё не оплачен?',
          branch('wcl_owes_part', 'Да, вычесть часть', all(when('step.wcl_bill.rowId', 'filled'), when('step.wcl_bill.pm_sum', 'gt', { ref: 'data.wcl_minus' })), { ...record('wcl_cut', 'update', PAYMENTS, 'ref:step.wcl_bill.rowId', {}), set: [{ fieldId: 'pm_sum', op: 'sub', value: ref('data.wcl_minus') }] }),
          branch('wcl_owes_all', 'Да, платить больше нечего', all(when('step.wcl_bill.rowId', 'filled')), record('wcl_zero', 'update', PAYMENTS, 'ref:step.wcl_bill.rowId', { pm_status: val('cancel') })),
          branch('wcl_owes_no', 'Нет', null, task('wcl_pay', manager, 'возвращает деньги покупателю: {{data.wcl_order}}, {{data.wcl_minus}}', workdays(2), [field('wcl_doc', 'Подтверждение', 'file')], { late: 'lead' }), money('wcl_out', 'expense', 'categories.refunds', ACCOUNT, ref('data.wcl_minus'), 'Претензия: {{data.wcl_line}}, {{data.wcl_order}}'))),
        tell('wcl_say', 'data.wcl_order.wso_client', 'Здравствуйте! Вы были правы: {{data.wcl_line}}, {{data.wcl_count}} шт. Уменьшили сумму на {{data.wcl_minus}}. Простите за неудобства.', task('wcl_call', starter, 'сообщает покупателю, что сумма меньше на {{data.wcl_minus}}: {{data.wcl_order}}', workHours(4)))),
      branch('wcl_more', 'Довезти или заменить', null,
        tracked('wcl_new', {
          ...record('wcl_take', 'update', GOODS, `ref:${LINE}.wsi_goods`, {}), set: [{ fieldId: 'gd_left', op: 'sub', value: ref('data.wcl_count'), min: val(0) }],
          branches: [
            branch('wcl_has', 'Хватило', null, record('wcl_move', 'create', MOVES, 'source', { mv_what: { expr: `текст("Замена: "; {${LINE}.wsi_name})` }, mv_goods: ref(`${LINE}.wsi_goods`), mv_kind: val('out'), mv_count: ref('data.wcl_count') })),
            branch('wcl_none', 'Не хватило', null, notify('wcl_none_tell', manager, 'Довезти нечего: {{data.wcl_line}}, {{data.wcl_count}} шт. Договоритесь с покупателем о сроке')),
          ],
        }),
        task('wcl_bring', role('packer'), 'довозит товар: {{data.wcl_line}}, {{data.wcl_count}} шт., {{data.wcl_order.wso_address}}', workdays(2), [field('wcl_track', 'Номер накладной', 'text')], { late: 'lead' }),
        tell('wcl_say2', 'data.wcl_order.wso_client', 'Здравствуйте! Отгрузили то, чего не хватало: {{data.wcl_line}}, {{data.wcl_count}} шт. Простите за неудобства.', task('wcl_call2', starter, 'сообщает покупателю, что недостающее отгрузили: {{data.wcl_order}}, {{data.wcl_line}}', workHours(4))))),
  ],
});

const flows = () => ({
  trade_order: process({
    group: 'sales', gain: 'Должник не получит товар без вашего согласия, а счёт с отсрочкой не забудут выставить.',
    name: 'Оптовый заказ', about: 'Начинается сам, когда появился заказ: отложить товар, проверить долг покупателя, собрать, отгрузить, выставить счёт с отсрочкой и дождаться оплаты.', icon: 'truck', kind: 'sales', def: order,
  }, bases),
  trade_order_new: process({ group: null, name: 'Новый оптовый заказ', about: 'Выберите покупателя и товары, цены посчитаются по его прайсу. Берёт то же, что обычно? Повторите прошлый заказ одной отметкой.', icon: 'shopping-cart', kind: 'sales', def: orderNew }, bases),
  trade_again: process({
    group: 'sales', gain: 'Постоянный покупатель не уйдёт к другим только потому, что ему забыли позвонить.',
    name: 'Пора заказать снова', about: 'У каждого покупателя свой ритм заказов. Подошёл день, а заказа нет: менеджеру приходит задача узнать, что привезти.', icon: 'repeat', kind: 'sales', def: nextOrder,
  }, bases),
  trade_claim: process({
    group: 'sales', gain: 'Претензия разобрана за день, а счёт уменьшают только с согласия управляющего.', words: 'рекламация претензия возврат брак недостача',
    name: 'Недовоз или брак', about: 'Покупателю не довезли, привезли не то или с браком. Склад проверяет, а дальше товар довозят или уменьшают счёт.', icon: 'triangle-alert', kind: 'sales', def: claim,
  }, bases),
  trade_off: process({ group: null, name: 'Оптовый заказ отменили', about: 'Отложенный товар сам возвращается в остаток, счёт больше не ждут, а если покупатель уже заплатил, менеджеру придёт задача вернуть деньги.', icon: 'circle-x', kind: 'sales', def: orderOff }, bases),
  purchase: { ...(recipe(supply, 'purchase').purchase as object), kind: 'kinds.stock' },
  ...tuned(goodsRecipes({ keeper: 'owner' }), bases, 'stock_arrival', 'stock_check'),
  ...tuned(moneyRecipes({ category: 'categories.sales', carry: ['wso_bill'] }), bases, 'payment_in', 'payment_some', 'payment_remind', 'payment_late', 'payment_fix'),
});

const tasks: Block = { id: 'tasks', kind: 'tasks', width: 'half', title: '' };
const start = (...ids: string[]): Block => ({ id: 'start', kind: 'start', width: 'half', title: 'Начать', processIds: ids.map((x) => `processes.${x}`) });
const rows = (id: string, title: string, baseId: string, view: 'table' | 'board' | 'calendar', at: string | null, columns: string[], filter = only()): Block => ({ id, kind: 'base', width: 'full', title, baseId, view, field: at, columns, filter });
const need = rows('need', 'Пора заказать у поставщика', GOODS, 'table', null, ['gd_name', 'gd_code', 'gd_left', 'gd_need'], only(is('gd_need', 'gt', 0)));
const PRICES = ['gd_name', 'gd_code', 'gd_price', 'whg_small', 'whg_large', 'gd_left', 'gd_status'];

export const wholesale: Builtin = {
  id: 'wholesale', icon: 'truck', name: 'Оптовая торговля и поставки',
  about: 'У каждого покупателя своя цена, отсрочка и предел долга. Заказ сам откладывает товар, должнику без вашего согласия не отгружают, а о сроке оплаты напоминают заранее. Прошлый заказ повторяется одной отметкой.',
  group: 'trade', words: 'опт оптовик поставщик дистрибьютор прайс отгрузка отсрочка накладная дебиторка контрагент', fits: ['Поставки в магазины и кафе', 'Продукты и напитки оптом', 'Стройматериалы оптом', 'Дистрибьютор', 'Производство, которое продаёт оптом'],
  lacks: 'Один склад: партий, сроков годности и серийных номеров здесь нет. Покупатель сам заказ не оформляет, его вписывает менеджер. Налоги, накладные и отчётность по форме вашей страны вы вписываете сами.', later: ['mail', 'telegram'],
  parts() {
    const v = views({
      reports: [
        ...seen(['owner'], 'paid', 'debts'), { ...SOLD, roles: ['owner', 'manager'] },
        { name: 'Кто сколько покупает оптом', about: 'Отгрузки каждому покупателю за последние 90 дней: сколько заказов, на какую сумму и сколько в среднем', roles: ['owner', 'manager'], config: report('base', ORDERS, { view: 'table', period: period('days90', 'wso_sent'), filter: only(is('wso_status', 'in', ['sent', 'done'])), groups: [{ field: 'wso_client' }], limit: 50, measures: [calc('sum', 'На сумму', 'sum', 'wso_sum'), amount('n', 'Заказов'), calc('avg', 'В среднем', 'avg', 'wso_sum')] }) },
        { name: 'Претензии по отгрузкам', about: 'По каким товарам чаще всего недовоз, брак и ошибки за этот год', roles: ['owner'], config: report('base', ITEMS.base, { view: 'table', period: period('year'), filter: only(is('wsi_back', 'gt', 0)), groups: [{ field: 'wsi_goods' }, { field: 'wsi_why' }], limit: 50, measures: [calc('n', 'Штук', 'sum', 'wsi_back', undefined, 'down')] }) },
      ],
      sections: [
        {
          name: 'Оптовые заказы', icon: 'truck', roles: ['manager'],
          blocks: [
            tasks, start('trade_order_new', 'trade_claim', 'payment_some'), rows('board', 'Заказы', ORDERS, 'board', 'wso_status', ['wso_what', 'wso_client', 'wso_sum', 'wso_until']),
            { id: 'add', kind: 'form', width: 'half', title: 'Добавить товар в новый заказ', baseId: ITEMS.base, fields: ['wsi_order', 'wsi_goods', 'wsi_count'] },
            { ...rows('soon', 'Скоро ждём заказ', CLIENTS, 'table', null, ['cl_name', 'whs_next', 'cl_last'], only(is('whs_next', 'soon', 7))), width: 'half' },
            owe, rows('price', 'Прайс', GOODS, 'table', null, PRICES.slice(0, 6), only(is('gd_status', 'ne', 'off'))),
          ],
        },
        {
          name: 'Отгрузки', icon: 'package', roles: ['packer'],
          blocks: [tasks, start('stock_arrival', 'purchase'), rows('pack', 'Что отгрузить', ORDERS, 'table', null, ['wso_what', 'wso_client', 'wso_until', 'wso_address', 'wso_note'], only(is('wso_status', 'eq', 'pack'))), rows('days', 'К какому дню', ORDERS, 'calendar', 'wso_until', ['wso_what', 'wso_status'], only(is('wso_status', 'in', ['new', 'ask', 'pay', 'pack']))), need],
        },
        {
          name: 'Опт в цифрах', icon: 'layout-dashboard', roles: ['owner'],
          blocks: [
            show('out', 'third', 'Отгрузили за месяц', report('base', ORDERS, { view: 'number', compare: 'prev', period: period('month', 'wso_sent'), filter: only(is('wso_status', 'in', ['sent', 'done'])), measures: [calc('sum', 'На сумму', 'sum', 'wso_sum')] })),
            show('debt', 'third', 'Нам должны', report('base', PAYMENTS, { view: 'number', period: period('all'), filter: only(is('pm_status', 'in', ['wait', 'late'])), measures: [calc('sum', 'Ждём', 'sum', 'pm_sum')] })),
            show('late', 'third', 'Из них просрочено', report('base', PAYMENTS, { view: 'number', period: period('all'), filter: only(is('pm_status', 'eq', 'late')), measures: [calc('sum', 'Просрочено', 'sum', 'pm_sum', undefined, 'down')] })),
            tasks, start('purchase'), rows('debtors', 'Кто должен', CLIENTS, 'table', null, ['cl_name', 'whs_debt', 'whs_late', 'whs_limit', 'whs_days'], only(is('whs_debt', 'gt', 0))), need,
            show('months', 'full', 'Отгрузки по месяцам', report('base', ORDERS, { view: 'bars', compare: 'prev', period: period('year', 'wso_sent'), filter: only(is('wso_status', 'in', ['sent', 'done'])), groups: [{ field: 'wso_sent', step: 'month' }], measures: [calc('sum', 'На сумму', 'sum', 'wso_sum')] })),
            text('begin', '# С чего начать\n- **Люди.** На странице «Сотрудники» дайте роль «Менеджер» тому, кто ведёт покупателей, и «Склад» тому, кто отгружает. Сотрудников пока нет? Возьмите обе роли себе.\n- **Прайс.** Загрузите товары из файла: обычная цена, оптовая и для крупного опта. Пустая цена значит, что берётся соседняя. Остаток впишите один раз, дальше его меняют приход и заказы.\n- **Покупатели.** В карточке отметьте, какая у покупателя цена, отсрочка, предел долга и как часто он заказывает.\n- **Долги, которые уже есть.** Впишите их в «Оплаты» со статусом «Ждём»: по ним считается предел.\n- **Деньги.** Пришла оплата? Менеджер ставит «Оплачено» в списке «Кто ещё не заплатил». Заплатили часть: кнопка «Оплатили часть счёта».\n- **Счёт и накладная.** Их делают кнопкой «Документы» в карточке заказа. Реквизиты впишите в настройках компании.\n\nВсё готово? Администратор может убрать этот блок.'),
          ],
        },
      ],
    });
    return {
      ...CORE, reports: v.reports, sections: v.sections, categories: { ...CORE.categories, ...categories('sales', 'purchases', 'refunds') }, inbox: INBOX, processes: flows(), kinds: { ...kinds('sales', 'payments'), ...STOCK_KIND }, roles: roles('manager', 'packer', 'owner'),
      bases: {
        ...CORE.bases, clients: clientBase(buyers), goods: { ...goodsBase(stockGoods), views: { prays: { name: 'Прайс', type: 'table', config: { sort: [], columns: stockGoods.map((f) => ({ id: f.id, ...(PRICES.includes(f.id) ? {} : { hidden: true }) })) } } } },
        trade_orders: { ...base('Оптовые заказы', 'truck', 'Новая строка сразу запускает заказ: товар, долг, отгрузка и оплата', orders), views: { ...board('wso_status'), ...calendar('wso_until') } },
        trade_items: base('Состав оптовых заказов', 'list-checks', 'Какой товар, сколько и по какой цене в каждом оптовом заказе', items), payments: paymentBase(bases.payments), stock_moves: movesBase(),
      },
      // Состав стоит первым: таблица документа берётся из него, а не из повторных заказов.
      papers: samplePapers({ source: ORDERS, bases: { trade_items: { name: 'Состав оптовых заказов', fields: items }, clients: { name: 'Клиенты', fields: buyers }, trade_orders: { name: 'Оптовые заказы', fields: orders } }, rows: { field: 'wsi_state', in: ['wait', 'taken'] } }, {
        trade_invoice: { sample: 'invoice', name: 'Счёт на оптовый заказ', about: 'Товары, цены и сумма к оплате' }, trade_act: { sample: 'act', name: 'Накладная к заказу', about: 'Что передали покупателю, с подписями сторон' }, trade_contract: { sample: 'contract', name: 'Договор поставки', about: 'Образец текста. Проверьте его с юристом' },
      }),
      rights: {
        manager: {
          ...v.rights('manager'), inbox: 'all', kinds: { sales: run('all'), payments: run('own') },
          bases: { clients: { ...work, readonly: ['whs_limit'] }, trade_orders: work, trade_items: { ...work, remove: 'all' }, goods: { ...look, hidden: ['gd_cost'] }, payments: { ...work, readonly: ['pm_booked'] }, stock_moves: look },
        },
        packer: {
          ...v.rights('packer'), kinds: { sales: run('own'), stock: run('all') },
          bases: {
            trade_orders: { ...look, hidden: ['wso_sum', 'wso_paid', 'wso_deal', 'wso_days'] }, trade_items: { ...look, hidden: ['wsi_price', 'wsi_sum', 'wsi_list', 'wsi_small', 'wsi_large'] }, stock_moves: { ...look, hidden: ['mv_sum'] },
            clients: { ...nameOnly, hidden: [...nameOnly.hidden, 'cl_tax', 'whs_price', 'whs_days', 'whs_limit', 'whs_debt', 'whs_late'] }, goods: { ...work, create: false, hidden: ['gd_cost', 'whg_small', 'whg_large'], readonly: ['gd_left', 'gd_price'] },
          },
        },
        owner: {
          ...v.rights('owner', true), inbox: 'all', caps: ['finance_view', 'finance_operate', 'payroll_prepare', 'finance_settings', 'finance_close', 'payroll_approve', 'reports'], kinds: { sales: lead, stock: lead, payments: lead },
          bases: { clients: keep, trade_orders: keep, trade_items: keep, goods: keep, payments: keep, stock_moves: look, staff: look },
        },
      },
    };
  },
};
