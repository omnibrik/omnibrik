// С чего удобно начать калькулятор. В систему сами не попадают: человек выбирает пример при создании.
import type { CalculatorDef } from './calculator.ts';
import { mark, tr } from './i18n.ts';

interface Sample {
  id: string;
  name: string;
  about: string;
  icon: string;
  def: CalculatorDef;
}

export const CALCULATOR_SAMPLES: Sample[] = [
  {
    id: 'exchange', name: mark('Обмен валюты с наценкой'), about: mark('Сколько отдать клиенту по нашему курсу и сколько мы на этом заработаем'), icon: 'arrow-left-right',
    def: {
      fields: [
        { id: 'from', name: mark('Клиент отдаёт'), type: 'currency', required: true },
        { id: 'sum', name: mark('Сумма'), type: 'money', currencyField: 'from', required: true },
        { id: 'to', name: mark('Клиент получает'), type: 'currency', required: true },
        { id: 'markup', name: mark('Наценка, %'), type: 'number', default: 2 },
      ],
      lines: [
        { id: 'rate', name: mark('Курс без наценки'), type: 'number', expr: 'курс({from}; {to})', show: 'row' },
        { id: 'our', name: mark('Курс для клиента'), type: 'number', expr: '{rate} * (1 - {markup}%)', show: 'row' },
        { id: 'pay', name: mark('К выдаче'), type: 'money', currencyField: 'to', expr: '{sum} * {our}', show: 'big' },
        { id: 'profit', name: mark('Наш заработок'), type: 'money', currencyField: 'to', expr: '{sum} * ({rate} - {our})', show: 'row' },
      ],
      note: mark('Курс берётся из основного набора в разделе «Финансы».'),
    },
  },
  {
    id: 'commission', name: mark('Комиссия по объёму'), about: mark('Чем больше сотрудник продал, тем выше его процент'), icon: 'award',
    def: {
      fields: [{ id: 'volume', name: mark('Продажи за месяц'), type: 'money', required: true }],
      lines: [
        { id: 'rate', name: mark('Ставка, %'), type: 'number', expr: 'если({volume} >= 100000; 3; если({volume} >= 30000; 2; 1))', show: 'row' },
        { id: 'commission', name: mark('Комиссия'), type: 'money', expr: '{volume} * {rate}%', show: 'big' },
      ],
      note: mark('До 30 000 платим 1%, до 100 000 платим 2%, дальше 3%. Пороги меняются в формуле ставки.'),
    },
  },
  {
    id: 'deal', name: mark('Прибыль со сделки'), about: mark('Выручка, расходы, прибыль и рентабельность'), icon: 'chart-column',
    def: {
      fields: [
        { id: 'buy', name: mark('Закупка за штуку'), type: 'money', required: true },
        { id: 'sell', name: mark('Продажа за штуку'), type: 'money', required: true },
        { id: 'count', name: mark('Количество'), type: 'number', default: 1 },
        { id: 'costs', name: mark('Другие расходы'), type: 'money' },
      ],
      lines: [
        { id: 'revenue', name: mark('Выручка'), type: 'money', expr: '{sell} * {count}', show: 'row' },
        { id: 'expense', name: mark('Расходы'), type: 'money', expr: '{buy} * {count} + {costs}', show: 'row' },
        { id: 'profit', name: mark('Прибыль'), type: 'money', expr: '{revenue} - {expense}', show: 'big' },
        { id: 'margin', name: mark('Рентабельность, %'), type: 'number', expr: 'если({revenue} > 0; округлить({profit} / {revenue} * 100; 1); 0)', show: 'big' },
      ],
      note: '',
    },
  },
];

/** Пример на языке того, кто его выбрал: дальше это уже его калькулятор. */
export function sampleDef(s: Sample): CalculatorDef {
  const word = <T extends { name: string }>(x: T): T => ({ ...x, name: tr(x.name) });
  return { fields: s.def.fields.map(word), lines: s.def.lines.map(word), note: s.def.note && tr(s.def.note) };
}
