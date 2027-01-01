// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Товар: приход, продажа, списание и позиции заказа. Остаток один на все шаблоны, и меняют его только эти шаги: поэтому он сходится, кто бы и откуда ни продавал.
import type { FieldDef, Filter } from '@crm/shared/fields';
import type { Executor, FormField, Operand, Ref, Step } from '@crm/shared/process';
import { calc, is, only, period, report } from '@crm/shared/report-samples';
import { all, any, back, branch, choice, CLEAR, condition, end, field, hours, money, must, notify, record, ref, task, val, when } from '../../../seed/processes.ts';
import { def, GOODS, PAYMENTS } from '../templates/common.ts';
import { ACCOUNT, base, process, role } from '../templates/kit.ts';
import type { Recipe } from './book.ts';
import { workHours } from './fixing.ts';
import { askPay, cash, count, onlyFor, pause, untilDay } from './orders.ts';
import { howMany, tell } from './steps.ts';

// ——— Движение товара ———

export const MOVES = 'bases.stock_moves';
export const moves: FieldDef[] = [
  field('mv_what', 'Что произошло', 'text', must), field('mv_goods', 'Товар', 'link', { ...must, linkBaseId: GOODS }),
  field('mv_kind', 'Вид', 'list', { ...must, options: [choice('in', 'Приход', 'green'), choice('out', 'Продажа', 'blue'), choice('back', 'Вернулось', 'gold'), choice('off', 'Списание', 'red')] }),
  field('mv_count', 'Сколько', 'number', must), field('mv_sum', 'Сумма', 'money'), field('mv_address', 'Куда доставить', 'text'),
];
export const movesBase = () => base('Приход и продажи', 'arrow-left-right', 'Каждое изменение остатка', moves);
export const STOCK_KIND = { stock: { name: 'Склад', icon: 'package', color: 'teal', about: 'Приход, продажи и запас' } };

/** Один отчёт на все шаблоны с товаром: продажа за прилавком и заказ лежат в одной истории. */
export const SOLD = {
  name: 'Продажи по товарам', about: 'Что и на какую сумму продали за месяц, и сколько из этого вернулось',
  config: report('base', MOVES, {
    view: 'table', period: period('month'), filter: only(is('mv_kind', 'in', ['out', 'back'])), groups: [{ field: 'mv_goods' }], limit: 50,
    measures: [calc('n', 'Штук', 'sum', 'mv_count', only(is('mv_kind', 'eq', 'out'))), calc('sum', 'На сумму', 'sum', 'mv_sum', only(is('mv_kind', 'eq', 'out'))), calc('back', 'Вернулось', 'sum', 'mv_count', only(is('mv_kind', 'eq', 'back')), 'down')],
  }),
};

const pick = (id: string) => field(id, 'Товар', 'link', { ...must, linkBaseId: GOODS });
/** Прибавить к остатку: приход и возврат. */
const plus = (id: string, goods: Ref, count: Operand): Step => ({ ...record(id, 'update', GOODS, `ref:${goods}`, {}), set: [{ fieldId: 'gd_left', op: 'add', value: count }] });
const right = (id: string, count: Ref): Step =>
  condition(`${id}_right`, 'Количество больше нуля?', branch(`${id}_yes`, 'Да', all(when(count, 'gt', 0))), branch(`${id}_no`, 'Нет', null, end(`${id}_stop`, 'Количество должно быть больше нуля')));

/** keeper: кто следит за запасом и узнаёт, что товара не хватило. */
export const goodsRecipes = ({ keeper = 'keeper' }: { keeper?: string } = {}): Record<string, Recipe> => ({
  stock_arrival: {
    name: 'Приход товара', about: 'Прибавляет остаток и записывает приход.', icon: 'package', kind: 'stock',
    def: def({
      title: 'Приход: {{data.in_goods}}, {{data.in_count}} шт.', form: [pick('in_goods'), field('in_count', 'Сколько пришло', 'number', must), field('in_bill', 'Накладная', 'file')],
      steps: [
        right('in', 'data.in_count'), plus('in_add', 'data.in_goods', ref('data.in_count')),
        record('in_move', 'create', MOVES, 'source', { mv_what: { expr: 'текст("Приход: "; {data.in_goods.gd_name})' }, mv_goods: ref('data.in_goods'), mv_kind: val('in'), mv_count: ref('data.in_count') }),
      ],
    }),
  },
  stock_sale: {
    name: 'Продажа товара', about: 'Отнимает остаток. Если товара не хватает, продажа не проходит, а управляющий складом узнаёт об этом. Остаток пустой? Товар не считают, и продать его можно.', icon: 'shopping-cart', kind: 'stock',
    def: def({
      title: 'Продажа: {{data.sa_goods}}, {{data.sa_count}} шт.',
      form: [
        pick('sa_goods'), field('sa_count', 'Сколько', 'number', must), field('sa_way', 'Как отдаём', 'list', { ...must, options: [choice('here', 'Заберут сами', 'slate'), choice('ship', 'Доставка', 'blue')] }),
        field('sa_address', 'Адрес доставки', 'text', { showWhen: all(when('sa_way', 'eq', 'ship')), requiredWhen: all(when('sa_way', 'eq', 'ship')) }),
      ],
      steps: [
        right('sa', 'data.sa_count'),
        // В базе, которая была раньше, цена бывает и пустой. Узнать об этом нужно до списания, а не после.
        condition('sa_priced', 'Цена указана?', branch('sa_known', 'Да', all(when('data.sa_goods.gd_price', 'gt', 0))), branch('sa_free', 'Нет', null, notify('sa_ask', role(keeper), 'У товара «{{data.sa_goods}}» нет цены: продажа остановлена, остаток не тронут'), end('sa_unpriced', 'У товара нет цены'))),
        condition('sa_kept', 'Остаток этого товара ведут?',
          branch('sa_kept_yes', 'Да', all(when('data.sa_goods.gd_left', 'filled')), {
            ...record('sa_take', 'update', GOODS, 'ref:data.sa_goods', {}), set: [{ fieldId: 'gd_left', op: 'sub', value: ref('data.sa_count'), min: val(0) }],
            branches: [
              branch('sa_enough', 'Хватило', null), branch('sa_short', 'Не хватило', null, notify('sa_tell', role(keeper), 'Не хватило товара «{{data.sa_goods}}»: просили {{data.sa_count}}'), end('sa_none', 'Нет в наличии')),
            ],
          }),
          branch('sa_kept_no', 'Нет', null)),
        { id: 'sa_calc', kind: 'calc', field: field('sa_sum', 'Сумма продажи', 'money'), expr: '{data.sa_goods.gd_price} * {data.sa_count}' },
        record('sa_move', 'create', MOVES, 'source', { mv_what: { expr: 'текст("Продажа: "; {data.sa_goods.gd_name})' }, mv_goods: ref('data.sa_goods'), mv_kind: val('out'), mv_count: ref('data.sa_count'), mv_sum: ref('data.sa_sum'), mv_address: ref('data.sa_address') }),
        money('sa_money', 'income', 'categories.sales', ACCOUNT, ref('data.sa_sum'), 'Продажа: {{data.sa_goods}}, {{data.sa_count}} шт.'),
      ],
    }),
  },
  stock_back: {
    name: 'Покупатель вернул товар', about: 'Целая вещь снова в остатке, испорченная списана, а возвращённые деньги сразу в расходах. Пробили продажу по ошибке? Верните её так же.', icon: 'arrow-left-right', kind: 'stock',
    def: def({
      title: 'Возврат: {{data.sb_goods}}, {{data.sb_count}} шт.',
      form: [
        pick('sb_goods'), field('sb_count', 'Сколько вернули', 'number', { ...must, default: val(1) }), field('sb_sum', 'Сколько денег отдали', 'money', { hint: 'Пусто, если деньги не возвращали' }),
        field('sb_state', 'Что с товаром', 'list', { ...must, options: [choice('good', 'Можно продать снова', 'green'), choice('bad', 'Испорчен, на полку нельзя', 'red')] }), field('sb_why', 'Почему вернули', 'text'),
      ],
      steps: [
        right('sb', 'data.sb_count'),
        record('sb_move', 'create', MOVES, 'source', { mv_what: { expr: 'текст("Возврат: "; {data.sb_goods.gd_name})' }, mv_goods: ref('data.sb_goods'), mv_kind: val('back'), mv_count: ref('data.sb_count'), mv_sum: ref('data.sb_sum') }),
        condition('sb_shelf', 'Можно продать снова?',
          branch('sb_bad', 'Нет', all(when('data.sb_state', 'eq', 'bad')), record('sb_off', 'create', MOVES, 'source', { mv_what: { expr: 'текст("Списание после возврата: "; {data.sb_goods.gd_name})' }, mv_goods: ref('data.sb_goods'), mv_kind: val('off'), mv_count: ref('data.sb_count') })),
          branch('sb_good', 'Да', all(when('data.sb_goods.gd_left', 'filled')), plus('sb_add', 'data.sb_goods', ref('data.sb_count'))), branch('sb_free', 'Да, но остаток не ведут', null)),
        condition('sb_paid', 'Деньги отдали?', branch('sb_paid_yes', 'Да', all(when('data.sb_sum', 'gt', 0)), money('sb_out', 'expense', 'categories.refunds', ACCOUNT, ref('data.sb_sum'), 'Возврат: {{data.sb_goods}}, {{data.sb_count}} шт.'), notify('sb_tell', role(keeper), 'Вернули деньги за товар: {{data.sb_goods}}, {{data.sb_count}} шт., {{data.sb_sum}}. {{data.sb_why}}')), branch('sb_paid_no', 'Нет', null)),
      ],
    }),
  },
  stock_check: {
    name: 'Что пора заказать', about: 'По рабочим дням считает товары, которых осталось меньше нужного.', icon: 'clipboard-check', kind: 'stock',
    asks: { time: { name: 'Во сколько проверять', kind: 'time', at: 'start.time' } },
    def: def({
      start: { kind: 'schedule', every: 'day', day: 1, time: '09:00', workdays: true }, title: 'Что пора заказать',
      steps: [
        howMany('ck_count', 'Товаров пора заказать', GOODS, all(when('gd_need', 'gt', 0))),
        condition('ck_any', 'Есть что заказать?', branch('ck_yes', 'Да', all(when('data.ck_count', 'gt', 0)), notify('ck_tell', role(keeper), 'Пора заказать товаров: {{data.ck_count}}. Список в базе «Товары»')), branch('ck_no', 'Нет', null)),
      ],
    }),
  },
  stock_off: {
    name: 'Списать товар', about: 'Разбили, испортилось, взяли для себя: остаток убавляется, а причина остаётся в истории. Списать больше, чем есть, не получится.', icon: 'circle-x', kind: 'stock',
    def: def({
      title: 'Списание: {{data.wof_goods}}, {{data.wof_count}} шт.',
      form: [
        pick('wof_goods'), field('wof_count', 'Сколько списать', 'number', must),
        field('wof_why', 'Почему', 'list', { ...must, options: [choice('bad', 'Брак', 'red'), choice('old', 'Вышел срок', 'gold'), choice('broken', 'Разбили или испортили', 'orange'), choice('own', 'Взяли для работы', 'blue'), choice('lost', 'Не нашли', 'slate')] }), field('wof_photo', 'Фото', 'file'),
      ],
      steps: [
        right('wof', 'data.wof_count'),
        {
          ...record('wof_take', 'update', GOODS, 'ref:data.wof_goods', {}), set: [{ fieldId: 'gd_left', op: 'sub', value: ref('data.wof_count'), min: val(0) }],
          branches: [
            branch('wof_enough', 'Хватило', null, record('wof_move', 'create', MOVES, 'source', { mv_what: { expr: 'текст("Списание: "; {data.wof_goods.gd_name}; ", "; {data.wof_why})' }, mv_goods: ref('data.wof_goods'), mv_kind: val('off'), mv_count: ref('data.wof_count') })),
            branch('wof_short', 'Не хватило', null, end('wof_none', 'В остатке меньше, чем списывают. Проверьте количество')),
          ],
        },
      ],
    }),
  },
});
/** Те же процессы для шаблона «Склад»: оттуда их берёт каталог. */
export const shelved = (bases: Record<string, FieldDef[]>, more: Record<string, { gain?: string }>, ...keys: string[]): Record<string, unknown> => {
  const list = goodsRecipes();
  return Object.fromEntries(keys.map((k) => [k, process({ ...list[k], group: 'stock', ...more[k] }, bases)]));
};

// ——— Позиции заказа ———

/** База с позициями. Поля называются одинаково, меняется приставка: oit_goods у магазина, wsi_goods у опта. */
export interface Lines {
  base: string;
  key: string;
}
export const lineOf = (o: Lines, name: string): string => `${o.key}_${name}`;
/**
 * order: база заказов, fresh: какие из них ещё не подтвердили. Товар откладывается один раз, поэтому позже добавлять некуда: нужен новый заказ.
 * Цена записывается в позицию, когда товар отложен: новая цена в прайсе старый заказ не меняет.
 */
export const lineFields = (o: Lines, order: string, fresh: Filter, ...more: FieldDef[]): FieldDef[] => {
  const x = (name: string) => lineOf(o, name);
  return [
    field(x('name'), 'Позиция', 'text', { hint: 'Пусто: впишется название товара' }), field(x('order'), 'Заказ', 'link', { ...must, linkBaseId: order, where: fresh, hint: 'Здесь только новые заказы. Заказ уже подтвердили? Оформите на добавку новый' }), field(x('goods'), 'Товар', 'link', { linkBaseId: GOODS, where: all(when('gd_status', 'ne', 'off')), hint: 'Нет в базе? Впишите название и цену сами' }),
    field(x('count'), 'Количество', 'number', { ...must, initial: { value: 1 } }), field(x('price'), 'Цена', 'money', { hint: 'Пусто: возьмётся из базы «Товары»' }), field(x('sum'), 'Сумма', 'formula', { resultType: 'money', expr: `{${x('count')}} * {${x('price')}}` }),
    field(x('state'), 'Что с товаром', 'list', { initial: { value: 'wait' }, options: [choice('wait', 'Ждёт', 'slate'), choice('taken', 'Отложен', 'green'), choice('none', 'Не хватает', 'red'), choice('cut', 'Убрали из заказа', 'gold'), choice('back', 'Вернулся', 'violet')] }),
    field(x('left'), 'Остаток на складе', 'lookup', { via: x('goods'), of: 'gd_left', partial: true }), field(x('list'), 'Цена в прайсе', 'lookup', { via: x('goods'), of: 'gd_price', partial: true }), ...more,
  ];
};

const NAMES = [
  { goods: 'Товар', count: 'Количество', asked: 'Товар выбран?' }, { goods: 'Товар 2', count: 'Количество 2', asked: 'Есть второй товар?' }, { goods: 'Товар 3', count: 'Количество 3', asked: 'Есть третий товар?' },
  { goods: 'Товар 4', count: 'Количество 4', asked: 'Есть четвёртый товар?' }, { goods: 'Товар 5', count: 'Количество 5', asked: 'Есть пятый товар?' },
];
/** Столько товаров помещается в форму. Больше: их добавляют в уже созданный заказ. */
export const LINES = NAMES.length;
/** Пять строк «товар и сколько»: следующая появляется, когда заполнена прошлая. outside: форму заполняет покупатель, он видит только то, что можно купить, и цену. */
export function lineForm(id: string, outside = false): FormField[] {
  const where = outside
    ? { match: 'all' as const, items: [when('gd_status', 'in', ['sale', 'order']), when('gd_price', 'gt', 0), any(when('gd_left', 'empty'), when('gd_left', 'gt', 0), when('gd_status', 'eq', 'order'))] }
    : all(when('gd_status', 'ne', 'off'));
  return NAMES.flatMap(({ goods, count }, i) => {
    const before = i ? { showWhen: all(when(`${id}_g${i}`, 'filled')) } : {};
    const chosen = all(when(`${id}_g${i + 1}`, 'filled'));
    return [
      field(`${id}_g${i + 1}`, goods, 'link', { linkBaseId: GOODS, where, ...before, ...(outside ? { outside: { show: ['gd_price'] } } : {}) }),
      field(`${id}_n${i + 1}`, count, 'number', { default: val(1), showWhen: chosen, requiredWhen: chosen }),
    ];
  });
}
/** Формула, которая станет частью другой. */
export const piece = (x: { expr: string }): string => x.expr;
/** Меньше нуля и ноль превращаются в одну штуку: форму заполняет и покупатель. */
const amount = (id: string, i: number): string => piece({ expr: `если({data.${id}_n${i}} > 0; {data.${id}_n${i}}; 1)` });
/** «Кружка × 2, Чай × 1»: так заказ называется в списках и задачах. */
export const listed = (id: string): string => {
  const one = (i: number): string => piece({ expr: `если(пусто({data.${id}_g${i}}); ""; текст(${i > 1 ? '", "; ' : ''}{data.${id}_g${i}.gd_name}; " × "; ${amount(id, i)}))` });
  return piece({ expr: `текст(${NAMES.map((_, i) => one(i + 1)).join('; ')})` });
};
/** Цена позиции формулой. of: где взять поле товара. У опта она зависит от покупателя, у магазина это «Цена» товара. */
export type LinePrice = (of: (field: string) => Ref) => string;
const plain: LinePrice = (of) => `{${of('gd_price')}}`;
/** Строка на каждый выбранный товар. order: ссылка на строку заказа. */
export const addLines = (id: string, o: Lines, order: Ref, price: LinePrice = plain): Step[] => NAMES.map(({ asked }, i) => {
  const goods = `data.${id}_g${i + 1}`;
  return condition(`${id}_has${i + 1}`, asked,
    branch(`${id}_has${i + 1}_yes`, 'Да', all(when(goods, 'filled')), record(`${id}_line${i + 1}`, 'create', o.base, 'source', {
      [lineOf(o, 'name')]: ref(`${goods}.gd_name`), [lineOf(o, 'order')]: ref(order), [lineOf(o, 'goods')]: ref(goods), [lineOf(o, 'count')]: { expr: amount(id, i + 1) }, [lineOf(o, 'price')]: { expr: price((f) => `${goods}.${f}`) }, [lineOf(o, 'state')]: val('wait'),
    })),
    branch(`${id}_has${i + 1}_no`, 'Нет', null));
});

const mine = (o: Lines, order: Ref, ...states: string[]) => all(when(lineOf(o, 'order'), 'has', { ref: order }), when(lineOf(o, 'state'), 'in', states));
/**
 * Отложить товар по заказу: остаток убавился, продать его второй раз уже нельзя. Чего не хватило, помечено «Не хватает», остальное отложено.
 * У товара с пустым остатком склад не ведут: он откладывается без счёта. price: цена позиции, которую вписали в базу руками.
 */
export function takeLines(id: string, o: Lines, order: Ref, price: (row: (name: string) => Ref) => string = (row) => `{${row('list')}}`): Step[] {
  const row = (name: string) => `step.${id}_each.${lineOf(o, name)}`;
  const mark = (step: string, state: string) => record(step, 'update', o.base, `step:${id}_each`, { [lineOf(o, 'state')]: val(state) });
  return [
    {
      id: `${id}_each`, kind: 'each', title: 'Отложить товар по заказу', baseId: o.base, filter: mine(o, order, 'wait', 'none'), order: 'old', limit: 1000, sum: null,
      branches: [branch(`${id}_line`, 'Каждая позиция', null,
        // Позицию вписали в базу руками: название и цена берутся у товара. Дальше цена не меняется, даже если прайс поменяют.
        condition(`${id}_fresh`, 'Название и цену нужно взять у товара?',
          branch(`${id}_fresh_yes`, 'Да', { match: 'all', items: [when(row('goods'), 'filled'), any(when(row('name'), 'empty'), when(row('price'), 'empty'))] }, record(`${id}_fill`, 'update', o.base, `step:${id}_each`, { [lineOf(o, 'name')]: ref(row('goods')), [lineOf(o, 'price')]: { expr: `если(пусто({${row('price')}}); ${price(row)}; {${row('price')}})` } })), branch(`${id}_fresh_no`, 'Нет', null)),
        condition(`${id}_counted`, 'Остаток этого товара ведут?',
          branch(`${id}_counted_yes`, 'Да', all(when(row('goods'), 'filled'), when(row('left'), 'filled')), {
            ...record(`${id}_take`, 'update', GOODS, `ref:${row('goods')}`, {}), set: [{ fieldId: 'gd_left', op: 'sub', value: ref(row('count')), min: val(0) }],
            branches: [
              branch(`${id}_enough`, 'Хватило', null, mark(`${id}_taken`, 'taken'),
                record(`${id}_move`, 'create', MOVES, 'source', { mv_what: { expr: `текст("Заказ: "; {step.${id}_taken.${lineOf(o, 'name')}})` }, mv_goods: ref(row('goods')), mv_kind: val('out'), mv_count: ref(row('count')), mv_sum: ref(`step.${id}_taken.${lineOf(o, 'sum')}`) })),
              branch(`${id}_short`, 'Не хватило', null, mark(`${id}_none`, 'none')),
            ],
          }),
          branch(`${id}_counted_no`, 'Нет', null, mark(`${id}_free`, 'taken'))))],
    },
    howMany(`${id}_lack`, 'Чего не хватает, позиций', o.base, mine(o, order, 'none')),
  ];
}
/** Отложенный товар возвращается на полку: заказ отменили или посылка приехала обратно. */
export function giveLines(id: string, o: Lines, order: Ref): Step {
  const row = (name: string) => `step.${id}_each.${lineOf(o, name)}`;
  return {
    id: `${id}_each`, kind: 'each', title: 'Вернуть товар на склад', baseId: o.base, filter: mine(o, order, 'taken'), order: 'old', limit: 1000, sum: null,
    branches: [branch(`${id}_line`, 'Каждая позиция', null,
      record(`${id}_state`, 'update', o.base, `step:${id}_each`, { [lineOf(o, 'state')]: val('back') }),
      condition(`${id}_counted`, 'Остаток этого товара ведут?', branch(`${id}_counted_yes`, 'Да', all(when(row('goods'), 'filled'), when(row('left'), 'filled')), ...giveBack(id, row('goods'), ref(row('count')), `step.${id}_each.${lineOf(o, 'name')}`)), branch(`${id}_counted_no`, 'Нет', null)))],
  };
}
/** Одна вещь снова на полке, и это видно в истории склада. */
export const giveBack = (id: string, goods: Ref, count: Operand, name: Ref): Step[] => [
  plus(`${id}_plus`, goods, count), record(`${id}_move`, 'create', MOVES, 'source', { mv_what: { expr: `текст("Вернулось: "; {${name}})` }, mv_goods: ref(goods), mv_kind: val('back'), mv_count: count }),
];
/** Убрать из заказа то, чего нет. */
export const cutLines = (id: string, o: Lines, order: Ref): Step => ({ ...record(id, 'update', o.base, 'filter', { [lineOf(o, 'state')]: val('cut') }), filter: mine(o, order, 'none') }) as Step;
/** Сумма позиций и сколько их: data.<id>_sum, data.<id>_lines. state: какие считать, обычно уже отложенные. */
export const totalLines = (id: string, o: Lines, order: Ref, state: 'taken' | 'wait' = 'taken'): Step[] => [
  howMany(`${id}_lines`, 'Позиций в заказе', o.base, mine(o, order, state)),
  { id: `${id}_sum_step`, kind: 'total', baseId: o.base, filter: mine(o, order, state), op: 'sum', of: lineOf(o, 'sum'), field: field(`${id}_sum`, 'Сумма по позициям', 'money') },
];
/** Чего не хватает, первым названием: его видно прямо в задаче. */
export const firstLack = (id: string, o: Lines, order: Ref): Step => ({ id: `${id}_step`, kind: 'total', baseId: o.base, filter: mine(o, order, 'none'), op: 'first', of: lineOf(o, 'name'), field: field(id, 'Чего не хватает', 'text') });
export interface Reserve {
  lines: Lines;
  /** База заказов и где в заявке лежит её строка. Поля заказа: название, сумма и цена доставки, если она есть. */
  base: string;
  order: Ref;
  name: string;
  sum: string;
  ship?: string;
  who: Executor;
  /** Задача, когда товара не хватило: первый такой лежит в data.<id>_first, сколько их всего в data.<id>_lack. */
  ask: string;
  /** Задача назвать сумму, когда состав заказа не вписан. */
  cost: string;
  price?: Parameters<typeof takeLines>[3];
  /** Заказ отменили, потому что товара нет: отметить это и закончить. */
  off: Step[];
}
/**
 * Отложить товар и посчитать заказ. Товар отложен: продать его второй раз уже нельзя. Не хватило: решает сотрудник вместе с клиентом, ждать поставку, отправить без него или отменить.
 * Состав не вписан: сумму называет сотрудник. Заказ это строка, с которой началась заявка.
 */
export function reserve(id: string, o: Reserve): Step[] {
  const set = (step: string, to: Record<string, Operand>) => record(step, 'update', o.base, 'source', to);
  return [
    ...takeLines(id, o.lines, o.order, o.price),
    condition(`${id}_ok`, 'Товара хватило?',
      branch(`${id}_ok_yes`, 'Да', all(when(`data.${id}_lack`, 'eq', 0))),
      branch(`${id}_ok_no`, 'Нет', null,
        firstLack(`${id}_first`, o.lines, o.order),
        task(`${id}_ask`, o.who, o.ask, workHours(4), [
          field(`${id}_said`, 'Что решили', 'list', { ...must, options: [choice('wait', 'Ждём поставку', 'gold'), choice('cut', 'Отправляем без него', 'blue'), choice('no', 'Отменить заказ', 'red')] }),
          field(`${id}_day`, 'Когда проверить снова', 'date', onlyFor(`${id}_said`, 'wait')), field(`${id}_left`, 'Что остаётся в заказе', 'text', { ...onlyFor(`${id}_said`, 'cut'), default: ref(`row.${o.name}`) }),
        ], { late: 'lead' }),
        condition(`${id}_what`, 'Что решили?',
          branch(`${id}_wait`, 'Ждём поставку', all(when(`data.${id}_said`, 'eq', 'wait')), untilDay(`${id}_till`, `data.${id}_day`), back(`${id}_again`, `${id}_each`)),
          branch(`${id}_cut`, 'Отправляем без него', all(when(`data.${id}_said`, 'eq', 'cut')), cutLines(`${id}_drop_lines`, o.lines, o.order), set(`${id}_name_set`, { [o.name]: ref(`data.${id}_left`) })),
          branch(`${id}_no`, 'Отменить заказ', null, ...o.off)))),
    ...totalLines(`${id}s`, o.lines, o.order),
    condition(`${id}_any`, 'Состав заказа вписан?', branch(`${id}_any_yes`, 'Да', all(when(`data.${id}s_lines`, 'gt', 0)), set(`${id}_sum_set`, { [o.sum]: o.ship ? { expr: `{data.${id}s_sum} + {row.${o.ship}}` } : ref(`data.${id}s_sum`) })), branch(`${id}_any_no`, 'Нет', null)),
    condition(`${id}_zero`, 'Сумма известна?', branch(`${id}_zero_yes`, 'Да', all(when(`row.${o.sum}`, 'gt', 0))), branch(`${id}_zero_no`, 'Нет', null, task(`${id}_sum_ask`, o.who, o.cost, workHours(2), [field(`${id}_total`, 'Сумма вместе с доставкой', 'money', must)], { late: 'lead' }), set(`${id}_sum_put`, { [o.sum]: ref(`data.${id}_total`) }))),
  ];
}

// ——— Оплата по заказу ———

/** Как клиент платит. Одинаково у магазина и у опта: по этому ответу заказ либо ждёт денег, либо сразу идёт в сборку. */
export const PAYS = [choice('before', 'Вперёд, до отправки', 'gold'), choice('after', 'При получении', 'blue'), choice('paid', 'Уже оплачено', 'green')];
export interface PayFirst {
  /** Строка заказа и поле «Оплат», где лежит ссылка на неё. */
  order: Ref;
  link: string;
  what: Operand;
  client: Ref;
  sum: Ref;
  until: Operand;
  who: Executor;
  /** Клиенту. Срок лежит в step.<id>_bill.pm_until. */
  text: string;
  /** Писать некуда: попросить самому. */
  ask: string;
  /** Срок вышел, а денег нет. */
  late: string;
  /** Дальше не ждём: отменить заказ и закончить. */
  off: Step[];
}
/** Просят оплату и ждут её до названного дня. Пришла раньше: просить уже не нужно, и задача закроется сама. Не пришла: сотрудник решает, ждать ещё или отменить. */
export function payFirst(id: string, o: PayFirst): Step[] {
  const bill = `step:${id}_bill`;
  const dead = { expr: `плюсдней({step.${id}_bill.pm_until}; 1)` };
  return [
    record(`${id}_bill`, 'create', PAYMENTS, 'source', { pm_what: o.what, pm_client: ref(o.client), pm_sum: ref(o.sum), pm_until: o.until, pm_status: val('wait'), [o.link]: ref(o.order) }),
    count(`${id}_dead`, 'Ждём до конца дня', 'date', dead),
    {
      id: `${id}_race`, kind: 'parallel', join: 'first', branches: [
        branch(`${id}_paid`, 'Оплата пришла', null, { id: `${id}_see`, kind: 'wait', mode: 'change', due: { n: 1, unit: 'day' }, until: null, filter: all(when('pm_status', 'in', ['paid', 'cancel'])), baseId: PAYMENTS, target: bill }),
        branch(`${id}_time`, 'Срок вышел', null, tell(`${id}_say`, o.client, o.text, ...askPay(id, o.who, o.ask, workHours(2), bill)), untilDay(`${id}_wait`, `data.${id}_dead`), pause(`${id}_morning`, hours(9))),
      ],
    },
    condition(`${id}_what`, 'Оплата пришла?',
      branch(`${id}_yes`, 'Да', all(when(`step.${id}_bill.pm_status`, 'eq', 'paid'))),
      branch(`${id}_no`, 'Нет', null,
        // Об этом счёте спрашивают здесь: без срока его не трогает общий процесс «Оплата просрочена», и второй такой же задачи нет.
        record(`${id}_quiet`, 'update', PAYMENTS, bill, { pm_until: CLEAR }),
        task(`${id}_late`, o.who, o.late, workHours(4), [
          field(`${id}_said`, 'Что решили', 'list', { ...must, options: [choice('paid', 'Деньги пришли', 'green'), choice('more', 'Ждём ещё', 'gold'), choice('off', 'Отменить заказ', 'red')] }), field(`${id}_day`, 'До какого дня', 'date', onlyFor(`${id}_said`, 'more')),
        ], { late: 'lead' }),
        condition(`${id}_then`, 'Что решили?',
          branch(`${id}_got`, 'Деньги пришли', all(when(`data.${id}_said`, 'eq', 'paid')), record(`${id}_mark`, 'update', PAYMENTS, bill, { pm_status: val('paid') })),
          branch(`${id}_more`, 'Ждём ещё', all(when(`data.${id}_said`, 'eq', 'more')), record(`${id}_shift`, 'update', PAYMENTS, bill, { pm_until: ref(`data.${id}_day`), pm_status: val('wait') }), { ...count(`${id}_dead`, 'Ждём до конца дня', 'date', dead), id: `${id}_next` } as Step, back(`${id}_again`, `${id}_race`)),
          branch(`${id}_off`, 'Отменить заказ', null, ...o.off)))),
  ];
}
/** Деньги уже взяли: строка в «Оплатах», а доход запишет процесс «Оплата пришла», один раз. */
export const paidNow = (id: string, o: Pick<PayFirst, 'order' | 'link' | 'what' | 'client' | 'sum'>): Step => cash(id, { what: o.what, client: o.client, sum: o.sum, more: { [o.link]: ref(o.order) } });
