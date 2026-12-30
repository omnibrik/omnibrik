// Весь файл без перевода: числа и деньги прописью, у каждого языка свои правила.
// Суммы и числа прописью. Копейки пишутся цифрами: так принято в счетах и договорах.
import type { Lang } from '@crm/shared/i18n';
import { digitsOf } from '@crm/shared/money';

type Gender = 'm' | 'f' | 'n';
type Forms = [string, string, string];

const UNITS = ['', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять', 'десять', 'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать', 'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать', 'девятнадцать'];
const TENS = ['', '', 'двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто'];
const HUNDREDS = ['', 'сто', 'двести', 'триста', 'четыреста', 'пятьсот', 'шестьсот', 'семьсот', 'восемьсот', 'девятьсот'];
const SCALES: { forms: Forms; gender: Gender }[] = [
  { forms: ['', '', ''], gender: 'm' }, { forms: ['тысяча', 'тысячи', 'тысяч'], gender: 'f' }, { forms: ['миллион', 'миллиона', 'миллионов'], gender: 'm' },
  { forms: ['миллиард', 'миллиарда', 'миллиардов'], gender: 'm' }, { forms: ['триллион', 'триллиона', 'триллионов'], gender: 'm' }, { forms: ['квадриллион', 'квадриллиона', 'квадриллионов'], gender: 'm' },
];
const form = (n: number, [one, few, many]: Forms): string => {
  const [a, b] = [n % 100, n % 10];
  return a > 10 && a < 20 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many;
};
function triad(n: number, gender: Gender): string[] {
  const rest = n % 100;
  const unit = rest < 20 ? rest : rest % 10;
  const word = unit === 1 ? { m: 'один', f: 'одна', n: 'одно' }[gender] : unit === 2 ? (gender === 'f' ? 'две' : 'два') : UNITS[unit];
  return [HUNDREDS[Math.floor(n / 100)], rest >= 20 ? TENS[Math.floor(rest / 10)] : '', word].filter(Boolean);
}
function ru(n: number, gender: Gender = 'm'): string {
  if (n === 0) return 'ноль';
  const out: string[] = [];
  for (let i = 0; n > 0; i++, n = Math.floor(n / 1000)) {
    const part = n % 1000;
    if (part) out.unshift(...triad(part, i ? SCALES[i].gender : gender), ...(i ? [form(part, SCALES[i].forms)] : []));
  }
  return out.join(' ');
}

const EN_UNITS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const EN_SCALES = ['', 'thousand', 'million', 'billion', 'trillion', 'quadrillion'];
function en(n: number): string {
  if (n === 0) return 'zero';
  const out: string[] = [];
  for (let i = 0; n > 0; i++, n = Math.floor(n / 1000)) {
    const part = n % 1000;
    if (!part) continue;
    const rest = part % 100;
    const small = rest < 20 ? EN_UNITS[rest] : [EN_TENS[Math.floor(rest / 10)], EN_UNITS[rest % 10]].filter(Boolean).join('-');
    const hundred = part >= 100 ? `${EN_UNITS[Math.floor(part / 100)]} hundred` : '';
    out.unshift([hundred, small].filter(Boolean).join(' '), ...(i ? [EN_SCALES[i]] : []));
  }
  return out.filter(Boolean).join(' ');
}

interface Name {
  ru: Forms;
  gender: Gender;
  /** Сотая часть. Нет значения: пишется дробью. */
  part?: Forms;
  /** Единственное и множественное число. */
  en: [string, string];
  enPart?: [string, string];
}
const same = (x: string): Forms => [x, x, x];
const CENT: Pick<Name, 'part' | 'enPart'> = { part: ['цент', 'цента', 'центов'], enPart: ['cent', 'cents'] };
const KOP: Forms = ['копейка', 'копейки', 'копеек'];
const dollar = (name: string, en: string): Name => ({ ru: [`${name} доллар`, `${name.slice(0, -2)}их доллара`, `${name.slice(0, -2)}их долларов`], gender: 'm', en: [`${en} dollar`, `${en} dollars`], ...CENT });
/** Валюты, для которых слова проверены. У остальных рядом с числом стоит код: это понятно и без ошибок в падеже. */
const NAMES: Record<string, Name> = {
  RUB: { ru: ['рубль', 'рубля', 'рублей'], gender: 'm', part: KOP, en: ['ruble', 'rubles'], enPart: ['kopeck', 'kopecks'] },
  KZT: { ru: same('тенге'), gender: 'm', part: same('тиын'), en: ['tenge', 'tenge'], enPart: ['tiyn', 'tiyn'] },
  USD: { ru: ['доллар США', 'доллара США', 'долларов США'], gender: 'm', en: ['US dollar', 'US dollars'], ...CENT },
  EUR: { ru: same('евро'), gender: 'm', en: ['euro', 'euros'], ...CENT },
  UAH: { ru: ['гривна', 'гривны', 'гривен'], gender: 'f', part: KOP, en: ['hryvnia', 'hryvnias'], enPart: ['kopiyka', 'kopiyky'] },
  BYN: { ru: ['белорусский рубль', 'белорусских рубля', 'белорусских рублей'], gender: 'm', part: KOP, en: ['Belarusian ruble', 'Belarusian rubles'], enPart: ['kopeck', 'kopecks'] },
  KGS: { ru: ['сом', 'сома', 'сомов'], gender: 'm', part: ['тыйын', 'тыйына', 'тыйынов'], en: ['som', 'som'], enPart: ['tyiyn', 'tyiyn'] },
  UZS: { ru: ['сум', 'сума', 'сумов'], gender: 'm', part: ['тийин', 'тийина', 'тийинов'], en: ['sum', 'sum'], enPart: ['tiyin', 'tiyin'] },
  GBP: { ru: ['фунт стерлингов', 'фунта стерлингов', 'фунтов стерлингов'], gender: 'm', part: ['пенс', 'пенса', 'пенсов'], en: ['pound sterling', 'pounds sterling'], enPart: ['penny', 'pence'] },
  CNY: { ru: ['юань', 'юаня', 'юаней'], gender: 'm', part: ['фэнь', 'фэня', 'фэней'], en: ['yuan', 'yuan'], enPart: ['fen', 'fen'] },
  TRY: { ru: ['турецкая лира', 'турецкие лиры', 'турецких лир'], gender: 'f', part: ['куруш', 'куруша', 'курушей'], en: ['Turkish lira', 'Turkish liras'], enPart: ['kurus', 'kurus'] },
  AED: { ru: ['дирхам ОАЭ', 'дирхама ОАЭ', 'дирхамов ОАЭ'], gender: 'm', part: ['филс', 'филса', 'филсов'], en: ['UAE dirham', 'UAE dirhams'], enPart: ['fils', 'fils'] },
  GEL: { ru: same('лари'), gender: 'm', part: same('тетри'), en: ['lari', 'lari'], enPart: ['tetri', 'tetri'] },
  AMD: { ru: ['армянский драм', 'армянских драма', 'армянских драмов'], gender: 'm', en: ['Armenian dram', 'Armenian drams'] },
  AZN: { ru: ['азербайджанский манат', 'азербайджанских маната', 'азербайджанских манатов'], gender: 'm', part: ['гяпик', 'гяпика', 'гяпиков'], en: ['Azerbaijani manat', 'Azerbaijani manats'], enPart: ['qapik', 'qapik'] },
  TJS: { ru: same('сомони'), gender: 'm', part: ['дирам', 'дирама', 'дирамов'], en: ['somoni', 'somoni'], enPart: ['diram', 'dirams'] },
  MDL: { ru: ['молдавский лей', 'молдавских лея', 'молдавских леев'], gender: 'm', part: ['бан', 'бана', 'банов'], en: ['Moldovan leu', 'Moldovan lei'], enPart: ['ban', 'bani'] },
  JPY: { ru: ['иена', 'иены', 'иен'], gender: 'f', en: ['yen', 'yen'] },
  KRW: { ru: ['вона', 'воны', 'вон'], gender: 'f', en: ['won', 'won'] },
  CHF: { ru: ['швейцарский франк', 'швейцарских франка', 'швейцарских франков'], gender: 'm', part: ['сантим', 'сантима', 'сантимов'], en: ['Swiss franc', 'Swiss francs'], enPart: ['centime', 'centimes'] },
  PLN: { ru: ['злотый', 'злотых', 'злотых'], gender: 'm', part: ['грош', 'гроша', 'грошей'], en: ['zloty', 'zlotys'], enPart: ['grosz', 'groszy'] },
  INR: { ru: ['индийская рупия', 'индийские рупии', 'индийских рупий'], gender: 'f', en: ['Indian rupee', 'Indian rupees'] },
  CAD: dollar('канадский', 'Canadian'),
  AUD: dollar('австралийский', 'Australian'),
};
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Дробь без лишних нулей, но не короче двух знаков: 5 из 1 000 000 → 000005/1000000, 50 из 100 → 50/100. */
function fraction(part: number, digits: number): string {
  let text = String(part).padStart(digits, '0');
  while (text.length > 2 && text.endsWith('0')) text = text.slice(0, -1);
  return `${text}/1${'0'.repeat(text.length)}`;
}

/** minor: сумма в минимальных единицах своей валюты. */
export function moneyWords(minor: number, code: string | null, lang: Lang): string {
  const digits = digitsOf(code);
  const scale = 10 ** digits;
  const all = Math.abs(minor);
  const [whole, part] = [Math.floor(all / scale), all % scale];
  const n = code ? NAMES[code] : undefined;
  const parts = [minor < 0 ? (lang === 'ru' ? 'минус' : 'minus') : ''];
  if (lang === 'ru') {
    parts.push(ru(whole, n?.gender), n ? form(whole, n.ru) : (code ?? ''));
    if (digits === 2 && n?.part) parts.push(String(part).padStart(2, '0'), form(part, n.part));
    else if (part) parts.push('и', fraction(part, digits));
  } else {
    parts.push(en(whole), n ? n.en[whole === 1 ? 0 : 1] : (code ?? ''));
    if (digits === 2 && n?.enPart) parts.push('and', String(part).padStart(2, '0'), n.enPart[part === 1 ? 0 : 1]);
    else if (part) parts.push('and', fraction(part, digits));
  }
  return capital(parts.filter(Boolean).join(' '));
}

const TENTHS: Forms[] = [['десятая', 'десятых', 'десятых'], ['сотая', 'сотых', 'сотых'], ['тысячная', 'тысячных', 'тысячных']];
export function numberWords(value: number, lang: Lang): string {
  const all = Math.abs(value);
  const text = all.toFixed(3).replace(/\.?0+$/, '');
  const [whole, tail = ''] = text.split('.');
  const minus = value < 0 && Number(text) !== 0 ? (lang === 'ru' ? 'минус ' : 'minus ') : '';
  if (lang === 'en') return `${minus}${en(Number(whole))}${tail ? ` point ${[...tail].map((d) => EN_UNITS[Number(d)] || 'zero').join(' ')}` : ''}`;
  if (!tail) return `${minus}${ru(Number(whole))}`;
  const [n, part] = [Number(whole), Number(tail)];
  return `${minus}${ru(n, 'f')} ${form(n, ['целая', 'целых', 'целых'])} ${ru(part, 'f')} ${form(part, TENTHS[tail.length - 1])}`;
}
