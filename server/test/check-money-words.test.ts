// Сумма прописью читается обратно: свой разбор слов даёт то же число, что было. Не нужна ни база, ни сервер.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setCurrencies } from '@crm/shared/money';
import { moneyWords, numberWords } from '../src/modules/papers/words.ts';

const RU: Record<string, number> = {
  ноль: 0, один: 1, одна: 1, одно: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15,
  шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19, двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60, семьдесят: 70, восемьдесят: 80, девяносто: 90,
  сто: 100, двести: 200, триста: 300, четыреста: 400, пятьсот: 500, шестьсот: 600, семьсот: 700, восемьсот: 800, девятьсот: 900,
};
const EN: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const POWER: [RegExp, bigint][] = [[/^(тысяч[аи]?|thousand)$/, 10n ** 3n], [/^(миллион(а|ов)?|million)$/, 10n ** 6n], [/^(миллиард(а|ов)?|billion)$/, 10n ** 9n], [/^(триллион(а|ов)?|trillion)$/, 10n ** 12n], [/^(квадриллион(а|ов)?|quadrillion)$/, 10n ** 15n]];
/** Число словами → число и то, что осталось после него. */
function parse(text: string): { n: bigint; rest: string; words: string[] } {
  const words = text.toLowerCase().split(' ');
  let [sum, part, i] = [0n, 0, 0];
  for (; i < words.length; i++) {
    const w = words[i];
    const power = POWER.find(([re]) => re.test(w))?.[1];
    if (power) [sum, part] = [sum + BigInt(part) * power, 0];
    else if (w === 'hundred') part *= 100;
    else if (w in RU) part += RU[w];
    else if (w.split('-').every((x) => x in EN)) part += w.split('-').reduce((s, x) => s + EN[x], 0);
    else break;
  }
  return { n: sum + BigInt(part), rest: words.slice(i).join(' '), words: words.slice(0, i) };
}
let state = 20261229;
const random = () => ((state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 2 ** 32);
/** Русская форма слова по последнему числу. */
const form = (n: bigint, [one, few, many]: string[]) => {
  const [a, b] = [Number(n % 100n), Number(n % 10n)];
  return a >= 11 && a <= 14 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
};

test('сумма прописью: случайные числа до девяти квадриллионов, оба языка, разная точность', () => {
  setCurrencies([['USD', 2], ['EUR', 2], ['RUB', 2], ['UAH', 2], ['JPY', 0], ['KWD', 3], ['BTC', 8], ['GBP', 2]].map(([code, digits]) => ({ code, digits, name: null, symbol: '', used: true })) as never, 'USD');
  const list = [0, 1, 2, 5, 10, 11, 12, 14, 15, 19, 20, 21, 22, 100, 101, 111, 112, 121, 199, 200, 1000, 1001, 2000, 5000, 11_000, 12_000, 21_000, 101_000, 1_000_000, 2_000_000, 1_000_001, 1e9, 1e12, 1e15, Number.MAX_SAFE_INTEGER];
  for (let i = 0; i < 6000; i++) list.push(Math.floor(random() * 10 ** (1 + Math.floor(random() * 15))));
  for (const minor of list) {
    for (const [code, digits, ru, en] of [
      ['USD', 2, ['доллар сша', 'доллара сша', 'долларов сша'], ['us dollar', 'us dollars']], ['UAH', 2, ['гривна', 'гривны', 'гривен'], ['hryvnia', 'hryvnias']], ['JPY', 0, ['иена', 'иены', 'иен'], ['yen', 'yen']],
    ] as [string, number, string[], string[]][]) {
      const [whole, part] = [BigInt(minor) / 10n ** BigInt(digits), Number(BigInt(minor) % 10n ** BigInt(digits))];
      const r = parse(moneyWords(minor, code, 'ru'));
      assert.equal(r.n, whole, `${code} ${minor}: ${moneyWords(minor, code, 'ru')}`);
      assert.ok(r.rest.startsWith(form(whole, ru)), `${minor}: ${moneyWords(minor, code, 'ru')}`);
      // «Одна тысяча», «две гривны», но «один миллион» и «два доллара».
      const last = r.words.at(-1)!;
      if (['один', 'одна', 'два', 'две'].includes(last)) assert.equal(['одна', 'две'].includes(last), code !== 'USD', moneyWords(minor, code, 'ru'));
      for (const [i, w] of r.words.entries()) if (/^тысяч/.test(w)) assert.ok(!['один', 'два'].includes(r.words[i - 1]), r.words.join(' '));
      const e = parse(moneyWords(minor, code, 'en'));
      assert.equal(e.n, whole, moneyWords(minor, code, 'en'));
      assert.ok(e.rest.startsWith(en[whole === 1n ? 0 : 1]), moneyWords(minor, code, 'en'));
      if (digits) assert.deepEqual([Number(/(\d+)/.exec(r.rest)![1]), Number(/(\d+)/.exec(e.rest)![1])], [part, part]);
    }
    // Валюта с тремя и восемью знаками: доля дробью, и дробь равна доле.
    for (const [code, digits] of [['KWD', 3], ['BTC', 8]] as const) {
      const r = parse(moneyWords(minor, code, 'ru'));
      const f = /(\d+)\/(\d+)$/.exec(r.rest);
      const part = BigInt(minor) % 10n ** BigInt(digits);
      assert.equal(r.n, BigInt(minor) / 10n ** BigInt(digits));
      assert.equal(!!f, part > 0n, moneyWords(minor, code, 'ru'));
      if (f) assert.equal(BigInt(f[1]) * 10n ** BigInt(digits), part * BigInt(f[2]), moneyWords(minor, code, 'ru'));
    }
  }
  assert.equal(moneyWords(-100, 'USD', 'ru'), 'Минус один доллар США 00 центов');
});

test('число прописью: дроби до тысячных', () => {
  for (let i = 0; i < 3000; i++) {
    const milli = Math.floor(random() * 5_000_000);
    const text = numberWords(milli / 1000, 'ru');
    const whole = parse(text);
    const cut = /^цел(?:ая|ых) (.+) (десят|сот|тысячн)(?:ая|ых)$/.exec(whole.rest);
    const tail = cut ? Number(parse(cut[1]).n) * { десят: 100, сот: 10, тысячн: 1 }[cut[2] as 'сот'] : 0;
    assert.equal(Number(whole.n) * 1000 + tail, milli, text);
    const en = numberWords(milli / 1000, 'en').split(' point ');
    assert.equal(Number(`${parse(en[0]).n}.${(en[1] ?? '').split(' ').filter(Boolean).map((w) => EN[w]).join('')}`), milli / 1000);
  }
});
