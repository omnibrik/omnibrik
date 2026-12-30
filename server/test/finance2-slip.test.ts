import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { setCurrencies } from '@crm/shared/money';
import { calcSlip, share, type Rule } from '@crm/shared/payroll';

const PRICE: Record<string, number> = { USD: 1, JPY: 0.0065, USDT: 1.0004 };
const rate = (a: string, b: string) => (PRICE[a] && PRICE[b] ? PRICE[a] / PRICE[b] : null);
const rule = (id: string, o: Partial<Rule>): Rule => ({ id, name: id, kind: 'withhold', percent: null, amount: null, currency: null, base: 'accrued', monthLimit: null, totalLimit: null, taken: 0, ...o });
const calc = (accrued: number, currency: string, rules: Rule[], debts: Parameters<typeof calcSlip>[0]['debts'] = [], salary = accrued) => calcSlip({ accrued, salary, currency, rules, debts, rate });
const amounts = (s: ReturnType<typeof calc>) => s.withheld.map((x) => [x.id, x.amount]);

before(() => setCurrencies([['USD', 2], ['JPY', 0], ['USDT', 6], ['EUR', 2]].map(([code, digits]) => ({ code: code as string, name: code as string, symbol: '', digits: digits as number })), 'USD'));

test('порядок удержаний меняет сумму: процент с остатка считается после тех, что выше', () => {
  const tax = rule('налог', { percent: 13 });
  const rest = rule('взнос', { percent: 10, base: 'rest' });
  assert.deepEqual(amounts(calc(100_000, 'USD', [tax, rest])), [['налог', 13_000], ['взнос', 8_700]]);
  assert.deepEqual(amounts(calc(100_000, 'USD', [rest, tax])), [['взнос', 10_000], ['налог', 13_000]]);
  assert.equal(calc(100_000, 'USD', [tax, rest]).total, 78_300);
  // Со ставки: премия в базу не входит.
  assert.deepEqual(amounts(calc(100_000, 'USD', [rule('ставка', { percent: 10, base: 'salary' })], [], 60_000)), [['ставка', 6_000]]);
});

test('округление в валютах с 0, 2 и 6 знаками', () => {
  const tax = [rule('налог', { percent: 13 }), rule('сбор', { percent: 1.5, base: 'rest' })];
  // 333 333 ¥: 13 % это 43 333,29, полторы от остатка 290 000 это 4 350.
  assert.deepEqual([amounts(calc(333_333, 'JPY', tax)), calc(333_333, 'JPY', tax).total], [[['налог', 43_333], ['сбор', 4_350]], 285_650]);
  // 1 234,57 $: 160,4941 и 16,11113.
  assert.deepEqual([amounts(calc(123_457, 'USD', tax)), calc(123_457, 'USD', tax).total], [[['налог', 16_049], ['сбор', 1_611]], 105_797]);
  // 1 000,000001 USDT: 130,00000013 и 13,05000001305.
  assert.deepEqual([amounts(calc(1_000_000_001, 'USDT', tax)), calc(1_000_000_001, 'USDT', tax).total], [[['налог', 130_000_000], ['сбор', 13_050_000]], 856_950_001]);
  assert.deepEqual([share(100, 0.5), share(33, 50), share(1005, 10)], [1, 17, 101], 'половина единицы вверх');
  for (const [currency, sum] of [['JPY', 77_777], ['USD', 100_001], ['USDT', 1_234_567_891]] as const) {
    const s = calc(sum, currency, tax);
    assert.equal(s.total + s.withheld.reduce((a, x) => a + x.amount, 0), sum, `${currency}: ни единицы не потеряно`);
  }
});

test('пределы: за месяц, за всё время, не больше заработка, в своей валюте', () => {
  assert.deepEqual(amounts(calc(100_000, 'USD', [rule('а', { percent: 20, currency: 'USD', monthLimit: 15_000 })])), [['а', 15_000]]);
  const debt = rule('долг', { amount: 30_000, currency: 'USD', totalLimit: 50_000, taken: 35_000 });
  assert.deepEqual(amounts(calc(100_000, 'USD', [debt])), [['долг', 15_000]], 'осталось удержать 150');
  assert.deepEqual(calc(100_000, 'USD', [{ ...debt, taken: 50_000 }]).withheld, [], 'предел исчерпан');
  const all = calc(10_000, 'USD', [rule('а', { amount: 8_000, currency: 'USD' }), rule('б', { amount: 5_000, currency: 'USD' })]);
  assert.deepEqual([amounts(all), all.total], [[['а', 8_000], ['б', 2_000]], 0], 'больше заработанного не удержать');
  // Предел в долларах, зарплата в иенах: 100 $ это 15 385 ¥, и в журнал предела уходит ровно 100 $.
  const [x] = calc(1_000_000, 'JPY', [rule('в', { amount: 10_000, currency: 'USD', totalLimit: 10_000 })]).withheld;
  assert.deepEqual([x.amount, x.own, x.ownCurrency], [15_385, 10_000, 'USD']);
});

test('аванс вычитается последним, чего не хватило, остаётся; взносы компании сумму не меняют', () => {
  const s = calc(100_000, 'USD', [rule('налог', { percent: 10 }), rule('фонд', { percent: 22, kind: 'contribution' })], [{ id: 'a', date: '2026-11-15', left: 60_000, currency: 'USD' }, { id: 'b', date: '2026-11-20', left: 50_000, currency: 'USD' }]);
  assert.deepEqual([s.advances.map((x) => [x.id, x.amount, x.left]), s.total, s.contributions.map((x) => x.amount)], [[['a', 60_000, 0], ['b', 30_000, 20_000]], 0, [22_000]]);
  // Аванс в USDT, зарплата в иенах: закрывается ровно, без остатка от пересчёта.
  const y = calc(500_000, 'JPY', [], [{ id: 'a', date: '2026-11-15', left: 100_000_001, currency: 'USDT' }]);
  assert.deepEqual([y.advances[0].own, y.advances[0].left], [100_000_001, 0]);
  assert.equal(y.total, 500_000 - y.advances[0].amount);
  // Штрафы больше заработка: удерживать не с чего.
  const minus = calc(-5_000, 'USD', [rule('налог', { percent: 10 })], [{ id: 'a', date: '2026-11-15', left: 100, currency: 'USD' }]);
  assert.deepEqual([minus.total, minus.withheld, minus.advances], [-5_000, [], []]);
  assert.deepEqual(calc(1_000, 'USD', [rule('е', { amount: 100, currency: 'EUR' })]).missing, ['EUR к USD'], 'без курса сумма не выдумывается');
});
