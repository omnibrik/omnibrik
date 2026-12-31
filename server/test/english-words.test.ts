// Словарь: ничего не забыто, ничего лишнего, подстановки и формы на месте. И то, что пишут по-английски сами: формулы, числа, даты.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calc, exprError, exprIn, FUNCTIONS, wordOf } from '@crm/shared/expr';
import { decimalText, numberText, parseNumber } from '@crm/shared/fields';
import { LANGS, listAnd, tr } from '@crm/shared/i18n';
import { formatMoney, setCurrencies } from '@crm/shared/money';
import { emptyPaper, matchTags, type PaperWorld } from '@crm/shared/papers';
import { bestKind, findKinds, KIND_GROUPS } from '@crm/shared/steps';
import { z } from 'zod';
import { inLang } from '../src/core/lang.ts';
import { listOperations } from '../src/core/operations.ts';
import { describe, read } from '../src/core/read.ts';
import { findByWords } from '../src/modules/agent/find.ts';
import { configParts } from '../src/modules/config/registry.ts';
import '../src/modules/index.ts';
import { dayText } from '../src/modules/papers/reader.ts';
import { moneyWords } from '../src/modules/papers/words.ts';
// @ts-expect-error: скрипт проверки словаря написан без типов
import { collect, readDict, wrong } from '../scripts/lang/collect.mjs';

interface Place { file: string; line: number }
const { keys, loose } = collect() as { keys: Map<string, Place[]>; loose: (Place & { value: string })[] };
const dict = readDict('en') as Record<string, string>;

test('каждый текст идёт через перевод', () => {
  assert.deepEqual(loose.map((t) => `${t.file}:${t.line} ${t.value}`), []);
});

test('у каждой фразы есть перевод, и лишних нет', () => {
  const lost = [...keys].filter(([key]) => !dict[key]);
  assert.deepEqual(lost.map(([key, [t]]) => `${t.file}:${t.line} ${key}`), []);
  assert.deepEqual(Object.keys(dict).filter((key) => !keys.has(key)), []);
});

test('подстановки, метки и формы чисел в переводе те же', () => {
  assert.deepEqual(Object.entries(dict).flatMap(([key, text]) => { const why = wrong('en', key, text); return why ? [`${why}: ${key}`] : []; }), []);
});

test('проверка словаря ловит то, что обещает', () => {
  const bad: [string, string, RegExp][] = [
    ['Строк: {n}', 'Rows', /пропала/],
    ['Строк: {n}', 'Rows: {n} of {all}', /лишняя/],
    ['{n} {n|строка|строки|строк}', '{n} {n|row|rows|rows}', /форм: 2/],
    ['Готово', 'Готово', /русские/],
    ['Нажмите <a>сюда</a>', 'Click here', /метки/],
    ['Счёт {{data.no}}', 'Invoice {{data.number}}', /ссылки/],
  ];
  for (const [key, text, why] of bad) assert.match(wrong('en', key, text) ?? '', why, key);
  assert.equal(wrong('en', '{n} {n|строка|строки|строк}', '{n} {n|row|rows}'), null);
});

test('слова формул понятны на обоих языках, и считают они одно и то же', () => {
  const value = (text: string) => calc(text, (ref) => ({ sum: 1000 } as Record<string, number>)[ref] ?? null);
  const pairs: [string, string][] = [
    ['если({sum} > 500 и не {sum} = 7; округлить({sum} / 3; 2); 0)', 'if({sum} > 500 and not {sum} = 7; round({sum} / 3; 2); 0)'],
    ['макс(мин({sum}; 10); модуль(-3))', 'max(min({sum}; 10); abs(-3))'],
    ['текст({sum}) = "1000" или нет', 'text({sum}) = "1000" or no'],
    ['дней("2026-01-01"; "2026-01-31")', 'days("2026-01-01"; "2026-01-31")'],
    ['датавремя(ближайший("2027-01-05"; "чт, сб"); "19:00")', 'datetime(nextday("2027-01-05"; "чт, сб"); "19:00")'],
  ];
  for (const [ru, en] of pairs) {
    assert.deepEqual(value(en), value(ru), en);
    assert.equal(exprIn(ru, 'en'), en);
    assert.equal(exprIn(en, 'ru'), ru);
  }
  for (const name of Object.keys(FUNCTIONS)) {
    assert.match(wordOf(name, 'en'), /^[a-z]+$/, name);
    inLang('en', () => assert.ok(FUNCTIONS[name].about.startsWith(`${wordOf(name)}(`), `${name}: ${FUNCTIONS[name].about}`));
  }
  // Слова своего языка остаются как написаны, а названия полей и тексты в кавычках не трогают.
  assert.equal(exprIn('ЕСЛИ({Если}; "если"; 1)', 'ru'), 'ЕСЛИ({Если}; "если"; 1)');
  assert.equal(exprIn('ЕСЛИ({Если}; "если"; 1)', 'en'), 'if({Если}; "если"; 1)');
  assert.match(inLang('en', () => exprError('if(1; 2')) ?? '', /^[\x20-\x7e“”’]+$/);
});

test('числа, деньги и даты пишутся по правилам языка', () => {
  const both = <T>(fn: () => T): [T, T] => [inLang('ru', fn), inLang('en', fn)];
  const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');
  setCurrencies([{ code: 'USD', name: 'USD', symbol: '$', digits: 2 }, { code: 'USDT', name: 'USDT', symbol: '', digits: 6 }], 'USD');
  assert.deepEqual(both(() => plain(formatMoney(123_456_789, 'USD'))), ['1 234 567,89 $', '$1,234,567.89']);
  assert.deepEqual(both(() => plain(formatMoney(-150_000, 'USD'))), ['-1 500 $', '-$1,500']);
  assert.deepEqual(both(() => plain(formatMoney(1_500_000_000, 'USDT'))), ['1 500 USDT', '1,500 USDT']);
  assert.deepEqual(both(() => decimalText(1234.5)), ['1234,5', '1234.5']);
  // Курс, посчитанный делением, и очень маленькое число: в сообщении клиенту ни шума, ни «1e-7».
  assert.deepEqual(both(() => [numberText(0.9368700000001577), numberText(1e-7), numberText(-1234567.5)].join(' ')), ['0,93687 0,0000001 -1234567,5', '0.93687 0.0000001 -1234567.5']);
  assert.deepEqual(both(() => parseNumber('1,234.56')), [null, 1234.56]);
  assert.deepEqual(both(() => parseNumber('1234,56')), [1234.56, 1234.56]);
  assert.deepEqual(both(() => listAnd(['A', 'B', 'C'])), ['A, B и C', 'A, B and C']);
  assert.deepEqual([dayText('2026-04-03', 'ru'), dayText('2026-04-03', 'en')], ['03.04.2026', '3 Apr 2026']);
  assert.equal(moneyWords(123_401, 'USD', 'en'), 'One thousand two hundred thirty-four US dollars and 01 cent');
  assert.equal(moneyWords(100, 'USD', 'en'), 'One US dollar and 00 cents');
});

test('метки в файле Word узнаются на обоих языках, на каком бы его ни проверяли', () => {
  const world = { base: () => [], bases: () => [], process: () => undefined, our: [] } as unknown as PaperWorld;
  const found = ['Номер документа', 'Document number'].map((name) => ({ kind: 'value', name }) as never);
  for (const l of ['ru', 'en'] as const) {
    const r = inLang(l, () => matchTags(emptyPaper(), found, world));
    assert.deepEqual([r.problems, r.tags.map((x) => x.ref)], [[], ['doc.no', 'doc.no']]);
  }
});

test('пометка смысла нигде не видна', () => {
  assert.equal(tr('Готово⟨проверка⟩'), 'Готово');
  assert.deepEqual(Object.values(dict).filter((x) => /[⟨⟩]/.test(x)), []);
  assert.deepEqual(Object.keys(LANGS).sort(), ['en', 'ru']);
});

test('ищут словами любого языка, на каком бы ни был экран', () => {
  const step = (text: string) => bestKind(findKinds(KIND_GROUPS, text), text)?.kind;
  const op = (text: string) => findByWords(text, listOperations(), configParts()).map((x) => ('op' in x ? x.op.id : x.part.key));
  for (const lang of ['ru', 'en'] as const) {
    inLang(lang, () => {
      assert.deepEqual(['Подтверждение', 'approval', 'если', 'branch', 'invoice', 'письмо', 'email'].map(step), ['approval', 'approval', 'condition', 'condition', 'paper', 'mail', 'mail'], lang);
      for (const text of ['добавь нового сотрудника', 'add a new employee']) assert.ok(op(text).includes('people.create'), `${lang}: ${text} → ${op(text)}`);
      for (const text of ['резервная копия', 'backup']) assert.ok(op(text).some((id) => id.startsWith('system.backup')), `${lang}: ${text} → ${op(text)}`);
      for (const text of ['составь график смен', 'make a shift schedule']) assert.ok(op(text).includes('schedule.plan'), `${lang}: ${text} → ${op(text)}`);
    });
  }
});

test('ошибка ввода говорит о значении на языке читающего, а не о типах', () => {
  const schema = z.object({ name: z.string().min(1), n: z.number().int().min(3), kind: z.enum(['a', 'b']), list: z.array(z.string()).min(1), who: z.union([z.object({ kind: z.literal('role'), id: z.string() }), z.object({ kind: z.literal('user'), n: z.number() })]), mail: z.email(), own: z.string().max(5, 'Слишком длинное имя') });
  const said = (value: unknown) => {
    try {
      read(schema, value);
    } catch (e) {
      return describe(e)!.fields;
    }
  };
  const typed = { name: '', n: 1.5, kind: 'c', list: [], who: { kind: 'role', id: 5 }, mail: 'x', own: 'abcdef' };
  assert.deepEqual(inLang('ru', () => said(typed)), {
    name: 'Заполните это поле', n: 'Здесь нужно другое значение: целое число', kind: 'Подходит одно из значений: a или b', list: 'Нужно хотя бы одно значение', who: 'id: Здесь нужно другое значение: текст', mail: 'Проверьте адрес почты', own: 'Слишком длинное имя',
  });
  assert.deepEqual(inLang('en', () => said(typed)), {
    name: 'Fill in this field', n: 'Another value is needed here: whole number', kind: 'Must be one of: a or b', list: 'At least one value is needed', who: 'id: Another value is needed here: text', mail: 'Check the email address', own: 'Слишком длинное имя',
  }, 'свой текст схемы переводит обработчик ответа');
  assert.deepEqual(Object.values(inLang('en', () => said({}))!), Array(7).fill('Fill in this field'));
});
