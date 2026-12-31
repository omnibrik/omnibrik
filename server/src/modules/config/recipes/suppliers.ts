// Перевод: trDeep. Строки этого файла переводятся целиком, когда каталог собран.
// Поставщики и пересчёт склада.
import type { FieldDef } from '@crm/shared/fields';
import type { Step } from '@crm/shared/process';
import { all, any, approval, back, branch, choice, condition, end, field, must, record, ref, starter, task, val, when, workdays } from '../../../seed/processes.ts';
import { def, GOODS, goods, goodsBase, kinds, roles } from '../templates/common.ts';
import { base, role } from '../templates/kit.ts';
import { book } from './book.ts';
import { board, howMany } from './steps.ts';

export const SUPPLIERS = 'bases.suppliers';
export const suppliers: FieldDef[] = [
  field('spl_name', 'Поставщик', 'text', must), field('spl_what', 'Что у него берём', 'text'), field('spl_phone', 'Телефон', 'phone'), field('spl_email', 'Почта', 'email'), field('spl_pay', 'Куда платить', 'long', { hint: 'Реквизиты' }),
  field('spl_status', 'Статус', 'list', { initial: { value: 'new' }, options: [choice('new', 'Проверяем', 'gold'), choice('ok', 'Работаем', 'green'), choice('no', 'Не работаем', 'red')] }),
  field('spl_docs', 'Документы', 'file'), field('spl_note', 'Заметка', 'long'),
];
export const supplierBase = () => ({ ...base('Поставщики', 'truck', 'У кого покупаете и как платите', suppliers), views: board('spl_status') });

const COUNTS = 'bases.stock_counts';
const counts: FieldDef[] = [
  field('stc_name', 'Товар на полке', 'text', must), field('stc_goods', 'Товар', 'link', { linkBaseId: GOODS }), field('stc_no', 'Номер пересчёта', 'number'), field('stc_was', 'В системе', 'number'), field('stc_fact', 'Насчитали', 'number'),
  field('stc_diff', 'Разница', 'formula', { resultType: 'number', expr: 'если(пусто({stc_fact}); 0; {stc_fact} - {stc_was})' }), field('stc_why', 'Почему не сошлось', 'text'), field('stc_day', 'Когда считали', 'date'),
];
const fields = { goods: goods(), suppliers, stock_counts: counts };
const mine = when('stc_no', 'eq', { ref: 'req.no' });
/** Поправить остаток на разницу, а не записать насчитанное: продажа, которая прошла после пересчёта, останется в остатке. */
const adjust: Step = {
  id: 'sto_fix', kind: 'each', title: 'Поправить остатки', baseId: COUNTS, filter: all(mine, when('stc_diff', 'ne', 0)), order: 'old', limit: 10_000, sum: null,
  branches: [branch('sto_one', 'Каждый товар', null, { ...record('sto_add', 'update', GOODS, 'ref:step.sto_fix.stc_goods', {}), set: [{ fieldId: 'gd_left', op: 'add', value: ref('step.sto_fix.stc_diff') }] })],
};

export const supply = book('stock', () => ({
  new_supplier: {
    name: 'Новый поставщик', about: 'Деньги уйдут только тому, кого проверили: документы, отзывы и реквизиты. Второй раз того же поставщика не заведут.', icon: 'truck', kind: 'supply', words: 'контрагент подрядчик партнёр проверка реквизиты договор закупки снабжение',
    def: def({
      title: 'Новый поставщик: {{data.spn_name}}',
      form: [
        field('spn_name', 'Название', 'text', must), field('spn_what', 'Что будем у него брать', 'text', must), field('spn_phone', 'Телефон', 'phone'), field('spn_email', 'Почта', 'email'), field('spn_pay', 'Куда платить', 'long', { hint: 'Реквизиты из счёта или договора' }), field('spn_docs', 'Документы', 'file'),
      ],
      steps: [
        { id: 'spn_find', kind: 'record', op: 'find', baseId: SUPPLIERS, target: 'filter', filter: any(when('spl_name', 'eq', { ref: 'data.spn_name' }), when('spl_phone', 'eq', { ref: 'data.spn_phone' }), when('spl_email', 'eq', { ref: 'data.spn_email' })), set: [] },
        condition('spn_known', 'Такой уже есть?', branch('spn_old', 'Да', all(when('step.spn_find.rowId', 'filled')), end('spn_stop', 'Такой поставщик уже есть: совпало название, телефон или почта')), branch('spn_new', 'Нет', null)),
        record('spn_card', 'create', SUPPLIERS, 'source', { spl_name: ref('data.spn_name'), spl_what: ref('data.spn_what'), spl_phone: ref('data.spn_phone'), spl_email: ref('data.spn_email'), spl_pay: ref('data.spn_pay'), spl_docs: ref('data.spn_docs'), spl_status: val('new') }),
        task('spn_check', starter, 'проверяет поставщика: {{data.spn_name}}', workdays(3), [
          field('spn_papers', 'Документы настоящие и действуют', 'bool'), field('spn_said', 'Посмотрели отзывы и чужой опыт', 'bool'), field('spn_call', 'Реквизиты подтвердили по телефону, который нашли сами', 'bool', { hint: 'Не по тому номеру, что в письме: так подменяют счета' }), field('spn_note', 'Что узнали', 'long', must),
        ]),
        {
          ...approval('spn_ok', role('owner'), 'разрешает работать с поставщиком: {{data.spn_name}}', workdays(2)),
          branches: [branch('spn_yes', 'Подтверждено', null, record('spn_open', 'update', SUPPLIERS, 'step:spn_card', { spl_status: val('ok'), spl_note: ref('data.spn_note') })), branch('spn_no', 'Отказ', null, record('spn_shut', 'update', SUPPLIERS, 'step:spn_card', { spl_status: val('no'), spl_note: ref('data.spn_note') }))],
        },
      ],
    }),
  },
  stock_count: {
    name: 'Инвентаризация', about: 'Список товаров для пересчёта составится сам. Склад вписывает, сколько насчитал, а остатки поправятся, только когда управляющий увидел разницу.', icon: 'clipboard-check', kind: 'supply', words: 'пересчёт остатки склад ревизия недостача излишек учёт товаров переучёт',
    hands: { packer: ['stock_counts'] },
    def: def({
      title: 'Инвентаризация от {{data.sto_day}}', form: [field('sto_day', 'Когда считаем', 'date', { ...must, default: ref('today'), hint: 'Лучше до открытия: продажи во время пересчёта собьют числа' })],
      steps: [
        {
          id: 'sto_list', kind: 'each', title: 'Составить список', baseId: GOODS, filter: all(), order: 'old', limit: 10_000, sum: null,
          branches: [branch('sto_each', 'Каждый товар', null, record('sto_row', 'create', COUNTS, 'source', { stc_name: ref('step.sto_list.gd_name'), stc_goods: ref('step.sto_list.rowId'), stc_no: ref('req.no'), stc_was: ref('step.sto_list.gd_left'), stc_day: ref('data.sto_day') }))],
        },
        howMany('sto_left', 'Осталось посчитать', COUNTS, all(mine, when('stc_fact', 'empty'))),
        task('sto_count', role('packer'), 'считает товар и вписывает, сколько насчитал, в базу «Пересчёт», номер {{req.no}}. Осталось товаров: {{data.sto_left}}. Не сошлось? Рядом пишет почему', workdays(1), [], { late: 'lead' }),
        howMany('sto_rest', 'Не посчитано', COUNTS, all(mine, when('stc_fact', 'empty'))),
        condition('sto_all', 'Посчитали всё?', branch('sto_yes', 'Да', all(when('data.sto_rest', 'eq', 0))), branch('sto_not', 'Нет', null, back('sto_again', 'sto_left_step'))),
        howMany('sto_wrong', 'Не сошлось товаров', COUNTS, all(mine, when('stc_diff', 'ne', 0))),
        condition('sto_same', 'Всё сошлось?', branch('sto_fine', 'Да', all(when('data.sto_wrong', 'eq', 0)), end('sto_done', 'Всё сошлось', 'ok')), branch('sto_odd', 'Нет', null)),
        approval('sto_ok', role('owner'), 'смотрит разницу в базе «Пересчёт», номер {{req.no}}, и разрешает поправить остатки. Не сошлось товаров: {{data.sto_wrong}}', workdays(1), 'sto_left_step'),
        adjust,
      ],
    }),
  },
}), fields, () => ({
  kinds: kinds('supply'), roles: roles('owner', 'packer'),
  bases: { goods: goodsBase(fields.goods), suppliers: supplierBase(), stock_counts: base('Пересчёт', 'clipboard-check', 'Сколько товара в системе и сколько на полке', counts) },
}));
