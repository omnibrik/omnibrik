// Телефоны. Номер с плюсом везде один и тот же, а местный («0151 234…», «8 701…») понятен только внутри своей страны.
// Какую страну подразумевать, компания выбирает в «Правилах» (phoneCountry). Не выбрана: номер без плюса остаётся как написан.
import { locale } from './i18n.ts';

export interface PhoneRule {
  /** Код страны. */
  code: string;
  /** Что набирают перед номером внутри страны. */
  trunk: string;
  /** Сколько цифр бывает в номере без кода страны. */
  sizes: number[];
}
/** Страна:код:приставка:длины. Источник: открытый справочник Google libphonenumber. */
const TABLE = `
AC:247::5,6|AD:376::6,8,9|AE:971:0:5-12|AF:93:0:9|AG:1:1:10|AI:1:1:10|AL:355:0:6-9|AM:374:0:8|AO:244::9|AR:54:0:10,11|AS:1:1:10|AT:43:0:4-13|AU:61:0:5-10,12|AW:297::7|AX:358:0:5-12
AZ:994:0:9|BA:387:0:8,9|BB:1:1:10|BD:880:0:6-10|BE:32:0:8,9|BF:226::8|BG:359:0:6-9,12|BH:973::8|BI:257::8|BJ:229::10|BL:590:0:9|BM:1:1:10|BN:673::7|BO:591:0:8,9|BQ:599::7|BR:55:0:8-11
BS:1:1:10|BT:975::7,8|BW:267::7,8,10|BY:375:80:6-11|BZ:501::7,11|CA:1:1:7,10|CC:61:0:6-10,12|CD:243:0:7-10|CF:236::8|CG:242::9|CH:41:0:9,12|CI:225::10|CK:682::5|CL:56::9-11|CM:237::8,9
CN:86:0:7-12|CO:57:0:8,10,11|CR:506::8,10|CU:53:0:6-8,10|CV:238::7|CW:599::7,8|CX:61:0:6-10,12|CY:357::8|CZ:420::9-12|DE:49:0:4-13|DJ:253::8|DK:45::8|DM:1:1:10|DO:1:1:10|DZ:213:0:8,9
EC:593:0:8-11|EE:372::7,8,10|EG:20:0:8-10|EH:212:0:9|ER:291:0:7|ES:34::9|ET:251:0:9|FI:358:0:5-12|FJ:679::7,11|FK:500::5|FM:691::7|FO:298::6|FR:33:0:9|GA:241::7,8|GB:44:0:7,9,10|GD:1:1:10
GE:995:0:9|GF:594:0:9|GG:44:0:7,9,10|GH:233:0:8,9|GI:350::8|GL:299::6|GM:220::7,9|GN:224::8,9|GP:590:0:9|GQ:240::9|GR:30::10-12|GT:502::8,11|GU:1:1:10|GW:245::7,9|GY:592::7|HK:852::5-9,11
HN:504::8,11|HR:385:0:7-9|HT:509::8|HU:36:06:8,9|ID:62:0:7-13|IE:353:0:7-10|IL:972:0:7-12|IM:44:0:10|IN:91:0:8-13|IO:246::7|IQ:964:0:8-10|IR:98:0:4-7,10|IS:354::7,9|IT:39::6-12|JE:44:0:10
JM:1:1:10|JO:962:0:8,9|JP:81:0:8-13|KE:254:0:7-10|KG:996:0:9,10|KH:855:0:8-10|KI:686:0:5,8|KM:269::7|KN:1:1:10|KP:850:0:8,10|KR:82:0:5,6,8-13|KW:965::7,8|KY:1:1:10|KZ:7:8:10,14|LA:856:0:8-10
LB:961:0:7,8|LC:1:1:10|LI:423:0:7,9|LK:94:0:9|LR:231:0:7-9|LS:266::8|LT:370:0:8|LU:352::4-11|LV:371::8|LY:218:0:9|MA:212:0:9|MC:377:0:8,9|MD:373:0:8|ME:382:0:8,9|MF:590:0:9|MG:261:0:9
MH:692:1:7|MK:389:0:8|ML:223::8|MM:95:0:6-10|MN:976:0:8-10|MO:853::7,8|MP:1:1:10|MQ:596:0:9|MR:222::8|MS:1:1:10|MT:356::8|MU:230::7,8,10|MV:960::7,10|MW:265:0:7,9|MX:52::10|MY:60:0:8-10
MZ:258::8,9|NA:264:0:8,9|NC:687::6|NE:227::8|NF:672::6|NG:234:0:10-12|NI:505::8|NL:31:0:5-11|NO:47::5,8|NP:977:0:8,10,11|NR:674::7|NU:683::4,7|NZ:64:0:5-13|OM:968::7-9|PA:507::7,8,10,11
PE:51:0:8,9|PF:689::6,8,9|PG:675::7,8|PH:63:0:6,8-13|PK:92:0:8-12|PL:48::6-10|PM:508:0:6,9|PR:1:1:10|PS:970:0:8-10|PT:351::9|PW:680::7|PY:595:0:6-11|QA:974::7-9,11|RE:262:0:9|RO:40:0:6,9
RS:381:0:6-12|RU:7:8:10,14|RW:250:0:8,9|SA:966:0:9,10|SB:677::5,7|SC:248::7|SD:249:0:9|SE:46:0:6-10,12|SG:65::8,10,11|SH:290::4,5|SI:386:0:5-8|SJ:47::5,8|SK:421:0:6,7,9|SL:232:0:8
SM:378::8,10|SN:221::9|SO:252:0:6-9|SR:597::6,7|SS:211:0:9|ST:239::7|SV:503::7,8,11|SX:1:1:10|SY:963:0:8,9|SZ:268::8,9|TA:290::4|TC:1:1:10|TD:235::8|TG:228::8|TH:66:0:8-10,13|TJ:992::9
TK:690::4-7|TL:670::7,8|TM:993:8:8|TN:216::8|TO:676::5,7|TR:90:0:7,10,12,13|TT:1:1:10|TV:688::5-7|TW:886:0:7-11|TZ:255:0:9|UA:380:0:9,10|UG:256:0:9|US:1:1:10|UY:598:0:4-12|UZ:998::9
VA:39::6-12|VC:1:1:10|VE:58:0:10|VG:1:1:10|VI:1:1:10|VN:84:0:7-10|VU:678::5,7|WF:681::6,9|WS:685::5-7,10|XK:383:0:8-12|YE:967:0:7-9|YT:262:0:9|ZA:27:0:5-10|ZM:260:0:9|ZW:263:0:7,9,10`;
const RULES = new Map(TABLE.trim().split(/[\n|]/).map((x): [string, PhoneRule] => {
  const [country, code, trunk, sizes] = x.split(':');
  return [country, { code, trunk, sizes: sizes.split(',').flatMap((s) => { const [from, to = from] = s.split('-').map(Number); return Array.from({ length: to - from + 1 }, (_, i) => from + i); }) }];
}));
export const isPhoneCountry = (x: unknown): x is string => typeof x === 'string' && RULES.has(x);
export const phoneRule = (country: string | null): PhoneRule | null => (country ? (RULES.get(country) ?? null) : null);
/** «Германия, +49» на языке читателя. */
export const phoneCountryName = (country: string): string => `${new Intl.DisplayNames([locale()], { type: 'region' }).of(country) ?? country}, +${RULES.get(country)?.code ?? ''}`;
export const phoneCountries = (): { value: string; label: string }[] =>
  [...RULES.keys()].map((value) => ({ value, label: phoneCountryName(value) })).sort((a, b) => a.label.localeCompare(b.label, locale()));

function full(raw: string, rule: PhoneRule | null, bare: boolean): string {
  const digits = raw.replace(/[^0-9]/g, '');
  if (raw.trimStart().startsWith('+')) return digits;
  if (digits.startsWith('00')) return digits.slice(2);
  if (!rule) return digits;
  const fits = (start: string) => digits.startsWith(start) && rule.sizes.includes(digits.length - start.length);
  if (fits(rule.code)) return digits;
  if (rule.trunk && fits(rule.trunk)) return rule.code + digits.slice(rule.trunk.length);
  return bare && rule.sizes.includes(digits.length) ? rule.code + digits : digits;
}
/**
 * Похоже ли значение из таблицы на телефон. С плюсом, с «00», в скобках или с нулём впереди и пробелами пишут только номера.
 * Одни цифры чаще всего код или номер договора: им нужна страна компании (rule) или название колонки (named).
 */
export function looksLikePhone(raw: string, rule: PhoneRule | null, named = false): boolean {
  const s = raw.trim();
  const digits = s.replace(/[^0-9]/g, '');
  if (!/^[+(]?[\d\s().\-/]+$/.test(s) || digits.length < 7 || digits.length > 15) return false;
  // День и адрес машины в сети тоже цифры с разделителями.
  if (/^\d{1,2}([./-])\d{1,2}\1\d{2,4}$|^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return false;
  const apart = /\d[\s).\-/]+\(?\d/.test(s);
  if (named || /^\(?\+/.test(s) || /\(\d+\)\s*\d/.test(s) || (s.startsWith('0') && apart)) return true;
  if (!rule) return false;
  const fits = (start: string) => digits.startsWith(start) && rule.sizes.includes(digits.length - start.length);
  // «1 234 567 890» это число, а «701 555 44 33» уже номер.
  return fits(rule.code) || (!!rule.trunk && fits(rule.trunk)) || (apart && digits.length >= 10 && rule.sizes.includes(digits.length) && !/^\d{1,3}(\s\d{3})+$/.test(s));
}
/** Номер, который написал человек, для сравнения: одни цифры с кодом страны. То же самое в SQL делает phone_key из 954_phone_key.sql. */
export const phoneKey = (raw: string, rule: PhoneRule | null): string => full(raw, rule, true);
/** Номер от сервиса: телефония и мессенджеры дают его с кодом страны, но часто без плюса. Меняется только явная местная запись. */
export const phoneFrom = (raw: string, rule: PhoneRule | null): string => full(raw, rule, false);
