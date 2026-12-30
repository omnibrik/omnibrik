// Перевод: trDeep. Строки этого файла переводятся целиком, когда документ собран.
// Готовые примеры для руководства агента. Тест применяет их к пустой системе: пример, который перестал подходить, виден сразу.
export const EXAMPLE_SETUP = {
  parts: {
    brand: { name: 'Мастерская' },
    currencies: { EUR: {} },
    money: { currency: 'EUR' },
    teams: { service: { name: 'Сервис' } },
    roles: { master: { name: 'Мастер', color: 'blue', about: 'Осматривает и чинит' }, starshiy: { name: 'Старший мастер', color: 'gold', about: 'Согласует дорогой ремонт' } },
    accounts: { kassa: { name: 'Касса' } },
    categories: { remont: { name: 'Ремонт', kind: 'income' } },
    kinds: { service: { name: 'Сервис', icon: 'wrench', color: 'teal' } },
    bases: {
      remonty: {
        name: 'Ремонты', icon: 'wrench', about: 'Что принесли в ремонт', title: 'chto',
        fields: {
          chto: { name: 'Что сломалось', type: 'text', required: true },
          klient: { name: 'Клиент', type: 'text' },
          telefon: { name: 'Телефон', type: 'phone', personal: true },
          tsena: { name: 'Цена', type: 'money' },
          status: { name: 'Статус', type: 'list', options: [{ id: 'new', label: 'Принят', color: 'slate' }, { id: 'done', label: 'Готов', color: 'green' }, { id: 'refused', label: 'Отказ', color: 'red' }] },
        },
      },
    },
    reports: {
      remonty_za_mesyac: {
        name: 'Ремонты за месяц', about: 'Сколько приняли и на какую сумму',
        config: { source: 'base', of: 'bases.remonty', period: { field: null, kind: 'month' }, groups: [{ field: 'status' }], measures: [{ id: 'n', name: 'Ремонтов', fn: 'count' }, { id: 'sum', name: 'Сумма', fn: 'sum', field: 'tsena' }], view: 'table' },
      },
    },
  },
};
/** Права ролей это отдельное разрешение подключения. */
export const EXAMPLE_RIGHTS = {
  parts: {
    rights: {
      master: { bases: { remonty: { view: 'all', create: true, edit: 'all' } }, kinds: { service: { start: true, watch: 'own' } } },
      starshiy: { bases: { remonty: { view: 'all', create: true, edit: 'all' } }, kinds: { service: { start: true, watch: 'all' } }, reports: { remonty_za_mesyac: { view: true } } },
    },
  },
};
export const EXAMPLE_PROCESS = {
  name: 'Ремонт', about: 'От осмотра до оплаты. Дорогой ремонт согласует старший мастер.', kind: 'Сервис', icon: 'wrench',
  def: {
    start: { kind: 'row', baseId: 'Ремонты', on: 'create' },
    title: 'Ремонт: {{row.Что сломалось}}',
    steps: [
      { id: 'osmotr', kind: 'task', who: 'Мастер', action: 'осматривает «{{row.Что сломалось}}» и называет цену', form: [{ name: 'Цена ремонта', type: 'money', required: true }, { name: 'Что нужно сделать', type: 'long' }], due: { n: 4, unit: 'hour' }, late: 'lead' },
      {
        id: 'dorogo', kind: 'condition', question: 'Цена больше 50 000?',
        branches: [
          { label: 'Да', rule: [{ field: 'data.Цена ремонта', op: 'gt', value: 50000 }], steps: [{ id: 'soglasie', kind: 'approval', who: 'Старший мастер', action: 'согласует ремонт за {{data.Цена ремонта}}', reject: 'osmotr' }] },
          { label: 'Нет', rule: null, steps: [] },
        ],
      },
      { id: 'pochinka', kind: 'task', who: 'Мастер', action: 'чинит и отдаёт клиенту', due: { n: 3, unit: 'workday' } },
      { id: 'itog', kind: 'record', op: 'update', baseId: 'Ремонты', target: 'source', set: { Цена: { ref: 'data.Цена ремонта' }, Статус: 'Готов' } },
      { id: 'oplata', kind: 'money', op: 'income', categoryId: 'Ремонт', accountId: 'Касса', amount: { ref: 'data.Цена ремонта' }, comment: 'Ремонт: {{row.Что сломалось}}' },
    ],
  },
};
export const EXAMPLE_EDITS = [
  { do: 'add', after: 'osmotr', step: { id: 'skidka', kind: 'calc', field: { name: 'Цена со скидкой', type: 'money' }, expr: '{data.Цена ремонта} * 0.9' } },
  { do: 'set', step: 'pochinka', values: { due: { n: 5, unit: 'workday' }, late: 'lead' } },
  { do: 'move', step: 'oplata', before: 'itog' },
];
export const EXAMPLE_ANSWERS = { osmotr: { values: { 'Цена ремонта': 80000 } }, soglasie: [{ approve: false }, { approve: true }] };
