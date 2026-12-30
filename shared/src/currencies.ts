// Весь файл без перевода: названия валют стоят здесь сразу на двух языках.
// Каталог валют мира. Лежит в коде: в базе только те валюты, которые компания включила.
// Названия, знаки и число знаков обычных валют знает сам Node и браузер (Intl), у криптовалют и металлов свой список.
import { LANGS, locale, mark, type Lang } from './i18n.ts';

export type CurrencyKind = 'currency' | 'crypto' | 'metal';
export interface CatalogItem {
  code: string;
  kind: CurrencyKind;
  digits: number;
  /** Знак после суммы. Пусто: пишется код. */
  symbol: string;
}

/** Вышли из обращения: курса у них больше нет. */
const RETIRED = 'BGN CUC HRK SLL XSU ZWL'.split(' ');
/** Своя валюта островов и офшорный юань: в ISO 4217 их нет, а курс есть. Последние три недавние: браузеры узнают о них позже сервера, а каталог у всех должен быть один. */
const LOCAL: Record<string, [ru: string, en: string]> = {
  CNH: ['Китайский офшорный юань', 'Chinese Yuan (offshore)'], GGP: ['Фунт Гернси', 'Guernsey Pound'], IMP: ['Фунт острова Мэн', 'Isle of Man Pound'], JEP: ['Фунт Джерси', 'Jersey Pound'],
  SLE: ['Леоне', 'Sierra Leonean Leone'], XCG: ['Карибский гульден', 'Caribbean guilder'], ZWG: ['Зимбабвийский золотой', 'Zimbabwean Gold'],
};
/** Название по-русски, по-английски и точность. У монет бывает и 18 знаков, но для учёта хватает 8: дальше суммы не помещаются в точное число. */
const CRYPTO: Record<string, [ru: string, en: string, digits: number]> = {
  BTC: ['Биткоин', 'Bitcoin', 8], ETH: ['Эфириум', 'Ethereum', 8], USDT: ['Tether USDT', 'Tether USDT', 6], USDC: ['USD Coin', 'USD Coin', 6], SOL: ['Солана', 'Solana', 8], XRP: ['Рипл XRP', 'XRP', 6],
  ADA: ['Кардано', 'Cardano', 6], LTC: ['Лайткоин', 'Litecoin', 8], BCH: ['Биткоин Кэш', 'Bitcoin Cash', 8], DOT: ['Полкадот', 'Polkadot', 8], AVAX: ['Аваланч', 'Avalanche', 8], LINK: ['Чейнлинк', 'Chainlink', 8],
  POL: ['Полигон', 'Polygon', 8], ATOM: ['Космос', 'Cosmos', 6], XLM: ['Стеллар', 'Stellar', 7], ETC: ['Эфириум Классик', 'Ethereum Classic', 8], NEAR: ['Нир', 'NEAR Protocol', 8], APT: ['Аптос', 'Aptos', 8],
  SUI: ['Суи', 'Sui', 8], ARB: ['Арбитрум', 'Arbitrum', 8], UNI: ['Юнисвоп', 'Uniswap', 8], AAVE: ['Ааве', 'Aave', 8], FIL: ['Файлкоин', 'Filecoin', 8], ICP: ['Интернет Компьютер', 'Internet Computer', 8],
  HBAR: ['Хедера', 'Hedera', 8], ALGO: ['Алгоранд', 'Algorand', 6], XTZ: ['Тезос', 'Tezos', 6], ZEC: ['Зикэш', 'Zcash', 8], AXS: ['Акси Инфинити', 'Axie Infinity', 8], CHZ: ['Чилиз', 'Chiliz', 8],
  CRV: ['Кёрв', 'Curve DAO', 8], ENA: ['Этена', 'Ethena', 8], MANA: ['Децентраленд', 'Decentraland', 8], ONDO: ['Ондо', 'Ondo', 8], SNX: ['Синтетикс', 'Synthetix', 8],
};
const CRYPTO_SIGN: Record<string, string> = { BTC: '₿', ETH: 'Ξ', LTC: 'Ł' };
const METALS: Record<string, [ru: string, en: string]> = { XAU: ['Золото, унция', 'Gold, troy ounce'], XAG: ['Серебро, унция', 'Silver, troy ounce'], XPT: ['Платина, унция', 'Platinum, troy ounce'], XPD: ['Палладий, унция', 'Palladium, troy ounce'] };

/** Где валюта в ходу: по этим странам её находит поиск. */
const COUNTRIES: Record<string, string> = Object.fromEntries(`
AED AE|AFN AF|ALL AL|AMD AM|ANG CW SX|AOA AO|ARS AR|AUD AU KI NR TV NF CX CC HM|AWG AW|AZN AZ|BAM BA|BBD BB|BDT BD|BHD BH|BIF BI|BMD BM|BND BN|BOB BO|BRL BR|BSD BS|BTN BT|BWP BW|BYN BY|BZD BZ
CAD CA|CDF CD|CHF CH LI|CLP CL|CNY CN|CNH CN HK|COP CO|CRC CR|CUP CU|CVE CV|CZK CZ|DJF DJ|DKK DK GL FO|DOP DO|DZD DZ|EGP EG|ERN ER|ETB ET
EUR AT BE BG HR CY EE FI FR DE GR IE IT LV LT LU MT NL PT SK SI ES AD MC SM VA ME XK GP MQ GF RE YT BL MF PM TF AX|FJD FJ|FKP FK|GBP GB IM JE GG GS|GEL GE|GGP GG|GHS GH|GIP GI|GMD GM|GNF GN|GTQ GT|GYD GY
HKD HK|HNL HN|HTG HT|HUF HU|IDR ID|ILS IL PS|IMP IM|INR IN BT|IQD IQ|IRR IR|ISK IS|JEP JE|JMD JM|JOD JO|JPY JP|KES KE|KGS KG|KHR KH|KMF KM|KPW KP|KRW KR|KWD KW|KYD KY|KZT KZ
LAK LA|LBP LB|LKR LK|LRD LR|LSL LS|LYD LY|MAD MA EH|MDL MD|MGA MG|MKD MK|MMK MM|MNT MN|MOP MO|MRU MR|MUR MU|MVR MV|MWK MW|MXN MX|MYR MY|MZN MZ|NAD NA|NGN NG|NIO NI|NOK NO SJ BV|NPR NP|NZD NZ CK NU PN TK
OMR OM|PAB PA|PEN PE|PGK PG|PHP PH|PKR PK|PLN PL|PYG PY|QAR QA|RON RO|RSD RS|RUB RU|RWF RW|SAR SA|SBD SB|SCR SC|SDG SD|SEK SE|SGD SG|SHP SH|SLE SL|SOS SO|SRD SR|SSP SS|STN ST|SVC SV|SYP SY|SZL SZ
THB TH|TJS TJ|TMT TM|TND TN|TOP TO|TRY TR|TTD TT|TWD TW|TZS TZ|UAH UA|UGX UG|USD US PR GU VI AS MP UM EC SV PA TC VG FM MH PW TL BQ IO|UYU UY|UZS UZ|VES VE|VND VN|VUV VU|WST WS
XAF CM CF TD CG GQ GA|XCD AG DM GD KN LC VC AI MS|XCG CW SX|XOF BJ BF CI GW ML NE SN TG|XPF PF NC WF|YER YE|ZAR ZA LS NA SZ|ZMW ZM|ZWG ZW`.trim().split(/[\n|]/).map((x) => [x.slice(0, 3), x.slice(4)]));

/** Готовые наборы для окна «Добавить валюты». Пустой список кодов: берутся по виду. */
export const CURRENCY_GROUPS: { id: string; name: string; codes: string[]; kind?: CurrencyKind }[] = [
  { id: 'main', name: mark('Самые ходовые'), codes: 'USD EUR GBP CNY JPY CHF CAD AUD HKD SGD'.split(' ') },
  { id: 'europe', name: mark('Европа'), codes: 'EUR GBP CHF PLN CZK HUF RON SEK NOK DKK ISK RSD BAM MKD ALL MDL UAH GEL TRY'.split(' ') },
  { id: 'asia', name: mark('Азия и Океания'), codes: 'AUD NZD CNY CNH JPY KRW HKD TWD MOP SGD INR IDR MYR THB VND PHP PKR BDT LKR NPR BTN MVR MMK KHR LAK BND MNT'.split(' ') },
  { id: 'gulf', name: mark('Ближний Восток'), codes: 'AED SAR QAR KWD BHD OMR JOD ILS IQD IRR LBP SYP YER EGP TRY'.split(' ') },
  { id: 'america', name: mark('Америка'), codes: 'USD CAD MXN BRL ARS CLP COP PEN UYU PYG BOB CRC GTQ HNL NIO PAB DOP JMD TTD BSD BBD BZD'.split(' ') },
  { id: 'africa', name: mark('Африка'), codes: 'ZAR NGN KES GHS EGP MAD DZD TND ETB TZS UGX RWF ZMW BWP NAD MUR MZN AOA XOF XAF'.split(' ') },
  { id: 'central', name: mark('Восточная Европа и Центральная Азия'), codes: 'RUB UAH BYN MDL GEL AMD AZN KZT UZS KGS TJS TMT MNT'.split(' ') },
  { id: 'crypto', name: mark('Криптовалюты'), codes: [], kind: 'crypto' },
];

const part = (code: string, how: 'symbol' | 'narrowSymbol') => new Intl.NumberFormat('en', { style: 'currency', currency: code, currencyDisplay: how }).formatToParts(1).find((p) => p.type === 'currency')?.value.replace(/\s/g, ' ').replace(/\.$/, '') ?? code;
let list: CatalogItem[] | null = null;
let byCode = new Map<string, CatalogItem>();
/** Все валюты, о которых система знает заранее: обычные, криптовалюты, металлы. */
export function currencyCatalog(): CatalogItem[] {
  if (list) return list;
  const codes = [...new Set([...Intl.supportedValuesOf('currency').filter((c) => !RETIRED.includes(c)), ...Object.keys(LOCAL)])].sort();
  const narrow = codes.map((c) => part(c, 'narrowSymbol'));
  const sign = (code: string, i: number): string => {
    const wide = part(code, 'symbol');
    // Короткий знак берём, только если он ни с кем не общий: «$» это не всегда доллар США. Одна латинская буква тоже сбивает с толку, а знак сома есть не во всех шрифтах.
    const short = wide !== code ? wide : narrow.filter((x) => x === narrow[i]).length > 1 || /^[A-Z]$/.test(narrow[i]) || code === 'KGS' ? '' : narrow[i];
    return short === code || short.length > 6 ? '' : short;
  };
  const digits = (code: string) => new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2;
  list = [
    ...codes.map((code, i): CatalogItem => ({ code, kind: 'currency', digits: digits(code), symbol: sign(code, i) })),
    ...Object.entries(CRYPTO).map(([code, [, , d]]): CatalogItem => ({ code, kind: 'crypto', digits: d, symbol: CRYPTO_SIGN[code] ?? '' })),
    ...Object.keys(METALS).map((code): CatalogItem => ({ code, kind: 'metal', digits: 4, symbol: '' })),
  ];
  byCode = new Map(list.map((c) => [c.code, c]));
  return list;
}
export function catalogItem(code: string): CatalogItem | undefined {
  currencyCatalog();
  return byCode.get(code);
}

const names = new Map<string, Intl.DisplayNames>();
function display(type: 'currency' | 'region', at: string): Intl.DisplayNames {
  const key = `${type}:${at}`;
  let found = names.get(key);
  if (!found) names.set(key, (found = new Intl.DisplayNames(at, { type })));
  return found;
}
/** Название валюты на языке читателя. Незнакомый код остаётся кодом. */
export function catalogName(code: string, at: string = locale()): string {
  const own = LOCAL[code] ?? CRYPTO[code] ?? METALS[code];
  if (own) return own[at.startsWith('ru') ? 0 : 1];
  if (!/^[A-Z]{3}$/.test(code)) return code;
  const name = display('currency', at).of(code) ?? code;
  return name[0].toLocaleUpperCase(at) + name.slice(1);
}
export const currencyCountries = (code: string, at: string = locale()): string[] => (COUNTRIES[code] ?? '').split(' ').filter(Boolean).map((r) => display('region', at).of(r) ?? r);

const words = new Map<string, string>();
/** Текст, по которому валюту находят: код, знак, названия и страны на всех языках системы. «Фунт», «Britain» и GBP находят одно и то же. */
export function currencyWords(code: string, own = ''): string {
  let found = words.get(code);
  if (found === undefined) {
    const all = (Object.keys(LANGS) as Lang[]).flatMap((l) => [catalogName(code, LANGS[l].locale), ...currencyCountries(code, LANGS[l].locale)]);
    words.set(code, (found = [code, catalogItem(code)?.symbol ?? '', ...all].join(' ').toLowerCase().replaceAll('ё', 'е')));
  }
  return own ? `${found} ${own.toLowerCase().replaceAll('ё', 'е')}` : found;
}
/** Каждое слово запроса должно найтись. Точный код и начало кода идут первыми. */
export function searchCurrencies<T extends { code: string; name?: string | null }>(items: T[], text: string): T[] {
  const parts = text.trim().toLowerCase().replaceAll('ё', 'е').split(/\s+/).filter(Boolean);
  if (!parts.length) return items;
  const code = parts.join('').toUpperCase();
  const rank = (c: T) => (c.code === code ? 0 : c.code.startsWith(code) ? 1 : catalogName(c.code).toLowerCase().startsWith(parts[0]) ? 2 : 3);
  return items.filter((c) => parts.every((p) => currencyWords(c.code, c.name ?? '').includes(p))).sort((a, b) => rank(a) - rank(b));
}
