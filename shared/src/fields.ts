// Поля баз и форм: одни и те же типы, проверка значений и условия на сервере и в интерфейсе.
import { habits } from './habits.ts';
import { lang, locale, live, tr } from './i18n.ts';
import { currencyOf, isCurrency, currencyList, toMajor, toMinor, unrounded } from './money.ts';
import type { SlotRules, StayRules } from './slots.ts';
import { instant, isoDay, ourZone, zoned } from './zone.ts';

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export type FieldType =
  | 'text' | 'long' | 'number' | 'money' | 'date' | 'datetime' | 'list' | 'multi' | 'bool'
  | 'phone' | 'email' | 'url' | 'file' | 'user' | 'team' | 'link' | 'formula' | 'currency' | 'secret' | 'rollup' | 'lookup';

export interface ListOption {
  id: string;
  label: string;
  color?: string;
}

export const PICKS = live({ role: 'Роль', account: 'Счёт', category: 'Статья', project: 'Проект', rateSet: 'Набор курсов', kind: 'Вид процесса', base: 'База', process: 'Процесс', company: 'Наша компания', grade: 'Уровень сотрудника', chat: 'Группа в Телеграме' } as const);
export type Pick = keyof typeof PICKS;

/** Что посчитать в сводном поле. */
export const ROLLUPS = live({ count: 'Количество', sum: 'Сумма', avg: 'Среднее', min: 'Наименьшее', max: 'Наибольшее', last: 'Последнее значение' } as const);
export type RollupOp = keyof typeof ROLLUPS;
/** Кого можно выбрать в поле «Сотрудник». Роли и команда вместе: люди этих ролей из этой команды. */
export interface PeopleRule {
  /** Люди любой из этих ролей. */
  roles?: string[];
  /** id команды вместе с командами внутри неё; 'mine': команда того, кто заполняет. */
  team?: string;
}
/** Строки базы, которые автор процесса разрешил показать человеку без входа в CRM. Какие именно, решает where того же поля. */
export interface OutsideRows {
  /** Поля связанной базы, которые видно рядом с названием строки: цена, минуты. Личные и закрытые сюда не попадают. */
  show: string[];
  /** Можно выбрать несколько строк. */
  many?: boolean;
  /** Только в форме, которая ушла наружу: от каких её полей зависит список. Само условие остаётся на сервере. */
  near?: string[];
}
/** Из чего сложилось значение сводного поля. all: нужны все строки базы, а не только свои. */
export interface Need {
  base: string;
  fields: string[];
  all: boolean;
}

export interface FieldDef {
  /** Короткий id. В строке базы значение лежит в data[id]. */
  id: string;
  name: string;
  type: FieldType;
  required?: boolean;
  unique?: boolean;
  /** Личные данные: видны только ролям с правом personal. */
  personal?: boolean;
  /** Для phone, email и text: сколько знаков видно, остальное закрыто точками. Целиком значение открывают кнопкой, и это пишется в журнал. Нет значения: видно всё. */
  mask?: number;
  hint?: string;
  options?: ListOption[];
  /** Для link: на какую базу ссылается. */
  linkBaseId?: string;
  /** Для text: значение выбирают из справочника системы, хранится id. На формах для людей без входа в CRM не показывается. */
  pick?: Pick;
  /** Для money: постоянная валюта, например USDT. Без неё: основная валюта. */
  currency?: string;
  /** Для money: id соседнего поля типа currency, в котором выбирают валюту. Важнее, чем currency. */
  currencyField?: string;
  /** id соседнего поля вида «Ссылка»: нажатие на значение открывает её, см. hrefOf. */
  urlField?: string;
  /** Для formula: выражение (см. expr.ts), ссылки вида {fieldId}. */
  expr?: string;
  /** Для formula с курсом: пересчитывать ещё и раз в сутки, по новому курсу. Без этого значение меняется только вместе со строкой. */
  daily?: boolean;
  /** Для formula, rollup и lookup: каким типом показывать результат. У двух последних его выводит сервер. */
  resultType?: FieldType;
  /** Для rollup и lookup: поле типа link, по которому найдены строки. Своё или из другой базы, см. back. */
  via?: string;
  /** Для rollup. true: считаются строки, которые ссылаются на эту полем via. Нет: строки, которые выбраны в поле via этой строки. */
  back?: boolean;
  op?: RollupOp;
  /** Для rollup и lookup: какое поле найденных строк взять. Можно системное, например '@created'. Количеству не нужно. */
  of?: string;
  /**
   * Условие на поля связанной базы. Для rollup: какие из найденных строк считать. Для link: какие строки можно выбрать.
   * У link значение бывает и ссылкой: у поля базы это row.<поле> той же строки или row.<связь>.<поле>, у поля формы обычная ссылка заявки. См. choose.ts.
   */
  where?: Filter;
  /** Для user: кого можно выбрать. Нет значения: всех. */
  people?: PeopleRule;
  /** Для user в базе: этот сотрудник и отвечает за строку, кто бы поле ни поменял. Такое поле в базе одно. */
  owner?: boolean;
  /** Для обязательного bool: подходит только «Да», как в согласии с условиями. */
  onlyYes?: boolean;
  /** Начальное значение поля базы: его получает новая строка, если поле не прислали. Постоянное или одно из INITIAL. У поля формы для этого есть default. */
  initial?: { value: Json } | { ref: string };
  /** Для чисел и денег: складывать ли в итогах таблицы. Нет значения: решает inTotals. */
  total?: boolean;
  /** Для rollup last: по какому полю определяется последняя строка. Без него по дате создания. */
  by?: string;
  /** Для rollup по деньгам: в какой валюте считать. Без неё в валюте самого поля, а если её выбирают в каждой строке, в основной. */
  into?: string;
  /** Для rollup и lookup: показывать и тем, кому в связанной базе открыта только часть строк. */
  partial?: boolean;
  /** Для rollup и lookup, выводит сервер: связанная база и всё, что человек должен видеть, чтобы увидеть значение. */
  from?: string;
  needs?: Need[];
  /** Показывать, только когда верно условие на соседние поля, они записаны своими id. Скрытое поле не требуется, а присланное значение отбрасывается. */
  showWhen?: Filter;
  /** Обязательно, когда верно условие на соседние поля. Вместе с required не нужно. */
  requiredWhen?: Filter;
  /** Для datetime: «Время для записи». Выбирают только свободное время по этим правилам, а занятое держит server/src/core/slots.ts. */
  slot?: SlotRules;
  /** Для date: «Бронь по дням». Это первый день, а последний лежит в соседнем поле, занятое держит тот же server/src/core/slots.ts. */
  stay?: StayRules;
  /** Для link у поля формы: строки можно показать и человеку без входа в CRM. Нет значения: он этого поля не видит. */
  outside?: OutsideRows;
  /** Только в ответе сервера: этому человеку значение закрыто, см. sight.ts. dots: его можно открыть, filled: видно лишь, что оно есть. */
  shut?: 'dots' | 'filled';
  /** Только в ответе сервера: открыть закрытое этому человеку нельзя. */
  locked?: true;
  /** Только в ответе сервера: строки отбирает условие, которое знает сервер. Список спрашивают у него: POST …/pick. */
  picky?: true;
}

export const FIELD_TYPES: Record<FieldType, string> = live({
  text: 'Текст',
  long: 'Длинный текст',
  number: 'Число',
  money: 'Деньги',
  date: 'Дата',
  datetime: 'Дата и время',
  list: 'Список',
  multi: 'Несколько вариантов',
  bool: 'Да или нет',
  phone: 'Телефон',
  email: 'Почта',
  url: 'Ссылка',
  file: 'Файл',
  user: 'Сотрудник',
  team: 'Команда',
  link: 'Связь с базой',
  formula: 'Формула',
  currency: 'Валюта',
  secret: 'Секрет',
  rollup: 'Сводное поле',
  lookup: 'Поле из связанной строки',
});
/** Значение считает система: человек, импорт и процесс его не записывают. */
export const COMPUTED: FieldType[] = ['formula', 'rollup', 'lookup'];
export const isComputed = (f: Part<FieldDef, 'type'> | undefined): boolean => !!f && COMPUTED.includes(f.type);
/** Сводное поле или поле из связанной строки: значение пришло из других строк. */
export const isGathered = (f: Part<FieldDef, 'type'> | undefined): boolean => f?.type === 'rollup' || f?.type === 'lookup';
/** Тип самого значения: у посчитанного поля это тип результата. */
export const kindOf = (f: Part<FieldDef, 'type' | 'resultType'>): FieldType => (isComputed(f) ? (f.resultType ?? 'number') : f.type);
type Part<T, K extends keyof T> = { [P in K]: T[P] };
/** Подходит ли поле связанной базы для такого счёта. Секрет и файл в другую базу не переносятся. */
export function fitsRollup(op: RollupOp | undefined, f: FieldDef): boolean {
  if (f.type === 'secret' || f.type === 'file') return false;
  if (!op || op === 'last' || op === 'count') return true;
  const kinds: FieldType[] = op === 'sum' || op === 'avg' ? ['number', 'money'] : ORDERED_TYPES;
  return kinds.includes(kindOf(f)) && !isMasked(f);
}
/** Значения этих типов можно расположить по порядку: наименьшее, наибольшее, последнее. */
export const ORDERED_TYPES: FieldType[] = ['date', 'datetime', 'number', 'money'];

/*
 * Как значения хранятся:
 *   text, long, phone, email, url: строка
 *   number: число;  money: целое число в минимальных единицах своей валюты, см. money.ts
 *   currency: код валюты, например 'USDT'
 *   date: 'ГГГГ-ММ-ДД';  datetime: ISO-строка в UTC
 *   list: id варианта;  multi: массив id вариантов;  bool: true или false
 *   user, team: id;  file, link: массив id
 *   formula: посчитанное значение, обновляется при каждой записи строки
 *   rollup, lookup: значение из других строк, см. server/src/core/rollup.ts. Скрытая часть телефона или почты сюда попадает уже за точками
 *   secret: { secret: id }, само значение лежит зашифрованным в отдельной таблице. Наружу уходит только { filled: true }
 * Пустое значение не хранится: ключа в data просто нет.
 */
export type RowData = Record<string, Json>;

export const isEmpty = (v: Json | undefined): boolean =>
  v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

// ——— Секреты и скрытая часть значения ———

/** Ссылка на зашифрованное значение: только она лежит в строке, заявке, истории и очереди событий. */
export interface SecretRef {
  secret: string;
}
export const isSecretRef = (v: unknown): v is SecretRef => typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as { secret?: unknown }).secret === 'string';
/** Так секрет выглядит снаружи. Присланное обратно означает «не менять». */
export const FILLED: Json = { filled: true };
export const isFilledMark = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v) && (v as { filled?: unknown }).filled === true;

type MaskInfo = { type: FieldType; mask?: number; pick?: string; shut?: 'dots' | 'filled' };
export const MASK_TYPES: FieldType[] = ['phone', 'email', 'text'];
export const MAX_MASK = 8;
export const isMasked = (f: MaskInfo | undefined): boolean => !!f && typeof f.mask === 'number' && !f.pick && MASK_TYPES.includes(f.type);
/** Значение видно не целиком: его открывают кнопкой. */
export const isCovered = (f: MaskInfo | undefined): boolean => f?.type === 'secret' || !!f?.shut || isMasked(f);
/** У этих видов нажатие уже занято: позвонить, написать, открыть файл, строку или скрытое. */
const OWN_PRESS: FieldType[] = ['phone', 'email', 'url', 'file', 'link', 'secret'];
/** Может ли нажатие на значение этого поля открывать ссылку из соседнего. */
export const mayLead = (f: Part<FieldDef, 'type' | 'resultType' | 'mask' | 'shut' | 'pick'>): boolean => !OWN_PRESS.includes(kindOf(f)) && !isCovered(f);
/** Поле, ссылку из которого открывает нажатие. Его могли удалить или сменить ему вид: тогда нажатие ничего не открывает. */
export const urlFieldOf = (f: FieldDef, fields: FieldDef[]): FieldDef | undefined => (f.urlField && mayLead(f) ? fields.find((x) => x.id === f.urlField && kindOf(x) === 'url') : undefined);
/** Куда ведёт нажатие на значение: по своему адресу или по ссылке из соседнего поля. Соседнее поле, закрытое человеку, до него не доходит, поэтому и ссылки у него не будет. */
export function hrefOf(f: FieldDef, value: Json | undefined, data?: RowData): string | null {
  if (isEmpty(value)) return null;
  const to = kindOf(f) === 'url' ? value : f.urlField && mayLead(f) ? data?.[f.urlField] : null;
  return typeof to === 'string' && /^https?:\/\/\S+$/i.test(to) ? to : null;
}

const DOTS = '•••';
/** Видимая часть. Половина знаков закрыта всегда, а число точек не выдаёт длину. */
export function maskText(field: MaskInfo, value: string): string {
  const shown = Math.max(0, Math.min(field.mask ?? 0, MAX_MASK));
  if (field.type === 'phone') {
    const digits = value.replace(/\D/g, '');
    // Код страны виден, если номер записан с ним полностью.
    const code = digits.length >= 11 ? `${value.startsWith('+') ? '+' : ''}${digits.slice(0, digits.length - 10)} ` : '';
    const tail = digits.slice(digits.length - Math.min(shown, Math.floor(digits.length / 2), 6));
    const hidden = `${DOTS} ${DOTS}`;
    if (!shown) return `${code}${hidden} •• ••`;
    const groups = tail.length <= 2 ? `•• ${tail.padStart(2, '•')}` : tail.length <= 4 ? `${tail.slice(0, -2).padStart(2, '•')} ${tail.slice(-2)}` : '';
    return groups ? `${code}${hidden} ${groups}` : `${code}${DOTS} ${tail.slice(0, -4).padStart(3, '•')} ${tail.slice(-4, -2)} ${tail.slice(-2)}`;
  }
  if (field.type === 'email') {
    const at = value.lastIndexOf('@');
    const name = value.slice(0, at);
    return `${name.slice(0, Math.min(shown, Math.floor(name.length / 2)))}${DOTS}${value.slice(at)}`;
  }
  const n = Math.min(shown, Math.floor(value.length / 2));
  return `${DOTS}${n ? ` ${value.slice(-n)}` : ''}`;
}
/** Значение для глаз: секрет превращается в «заполнено», у остального закрывается скрытая часть. */
export function coverValue(field: FieldDef | undefined, value: Json | undefined): Json | undefined {
  if (isEmpty(value)) return value;
  if (field?.type === 'secret' || field?.shut || isSecretRef(value)) return FILLED;
  return isMasked(field) && typeof value === 'string' && !isCoveredText(field!, value) ? maskText(field!, value) : value;
}
/** Уже закрыто: видно не больше знаков, чем разрешает поле. Одной точки мало, она может стоять и в самом значении. */
function isCoveredText(field: MaskInfo, value: string): boolean {
  if (!value.includes(DOTS)) return false;
  const seen = field.type === 'email' ? value.slice(0, value.lastIndexOf('@')) : field.type === 'phone' ? value.replace(/^\+?\d{1,6} /, '') : value;
  return seen.replace(/[•\s]/g, '').length <= (field.mask ?? 0);
}
export const coverData = (fields: FieldDef[], data: RowData): RowData => {
  const byId = new Map(fields.filter(isCovered).map((f) => [f.id, f]));
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, coverValue(byId.get(k), v) as Json]));
};

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
/** «Придумать пароль»: 20 знаков без похожих друг на друга букв, это больше 110 бит. */
export function newPassword(length = 20): string {
  const out: string[] = [];
  while (out.length < length) {
    // Лишние значения отбрасываются, чтобы все знаки выпадали одинаково часто.
    for (const b of crypto.getRandomValues(new Uint8Array(length))) if (b < 224 && out.length < length) out.push(LETTERS[b % LETTERS.length]);
  }
  return out.join('');
}

/** «1 234,56» → 1234.56; null, если это не число. */
export function parseNumber(raw: string): number | null {
  const bare = raw.replace(/[\s\u00a0\u202f']/g, '');
  // По-английски запятая делит разряды: «1,234.56». Но «1,5» и там дробь.
  const clean = lang() === 'en' && /^[+-]?\d{1,3}(,\d{3})+(\.\d*)?$/.test(bare) ? bare.replaceAll(',', '') : bare.replace(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(clean)) return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

/** 1234.56 → «1234,56», а по-английски «1234.56»: для поля ввода и обмена с таблицами. */
export const decimalText = (n: number | string): string => (lang() === 'en' ? String(n) : String(n).replace('.', ','));
/** Число в истории, в письме и в сообщении клиенту: столько же знаков, сколько на экране. Без шума деления (0,9368700000001577) и без записи 1e-7. */
export const numberText = (n: number): string => n.toLocaleString(locale(), { maximumFractionDigits: 10, useGrouping: false });

const isDate = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
/** Принимает ГГГГ-ММ-ДД, ДД.ММ.ГГГГ и ДД/ММ/ГГГГ. Там, где пишут 12/31/2026, перед косой чертой стоит месяц. */
export function parseDate(raw: string): string | null {
  const s = raw.trim();
  if (isDate(s)) return s;
  const m = /^(\d{1,2})([./])(\d{1,2})[./](\d{4})$/.exec(s);
  if (!m) return null;
  const [day, month] = m[2] === '/' && habits().dates === 'us' ? [m[3], m[1]] : [m[1], m[3]];
  const iso = `${m[4]}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return isDate(iso) ? iso : null;
}

export type Parsed = { ok: true; value: Json | undefined } | { ok: false; error: string };
const good = (value: Json | undefined): Parsed => ({ ok: true, value });
/** Сразу на языке того, кто вводит: причина часто попадает внутрь другой фразы или в список, где её уже никто не переведёт. */
const bad = (error: string): Parsed => ({ ok: false, error: tr(error) });
/** Составное значение, например файл: в причину отказа его словами не впишешь. */
const compound = (v: Json): boolean => typeof v === 'object' && (!Array.isArray(v) || v.some((x) => typeof x === 'object'));

/**
 * Приводит введённое значение к виду для хранения.
 * Деньги строкой («1 500,50») считаются в основных единицах, числом: уже в минимальных.
 * data: соседние значения, из них берётся валюта денежного поля.
 */
export function parseValue(field: FieldDef, raw: Json | undefined, data?: RowData): Parsed {
  if (isEmpty(raw)) return good(undefined);
  const v = raw as Json;
  // Поле закрыто для того, кто заполняет форму: он вернул отметку «заполнено», значит, менять не просил.
  if (field.type !== 'secret' && isFilledMark(v)) return isEmpty(data?.[field.id]) ? bad('Заполните это поле заново') : good(data![field.id]);
  // Форма вернула то, что ей показали: само значение она не знает и менять его не просили.
  if (MASK_TYPES.includes(field.type) && !field.pick && typeof v === 'string' && v.includes('•')) {
    const old = data?.[field.id];
    if (typeof old === 'string' && maskText(field, old) === v) return good(old);
    if (isMasked(field)) return bad('Часть значения закрыта точками. Введите его целиком');
  }
  switch (field.type) {
    case 'secret': {
      const old = data?.[field.id];
      if (isFilledMark(v)) return isEmpty(old) ? bad('Введите значение секрета') : good(old);
      if (typeof v === 'object') return isSecretRef(v) && isSecretRef(old) && old.secret === v.secret ? good(old) : bad('Введите значение секрета');
      const s = String(v).trim();
      return s.length > 10_000 ? bad('Слишком длинный текст') : good(s || undefined);
    }
    case 'text':
    case 'long': {
      const s = String(v).trim();
      if (s.length > (field.type === 'text' ? 1000 : 50_000)) return bad('Слишком длинный текст');
      return good(s || undefined);
    }
    case 'phone': {
      const s = String(v).replace(/[^\d+]/g, '');
      return /^\+?\d{5,16}$/.test(s) ? good(s) : bad('Похоже, это не телефон');
    }
    case 'email': {
      const s = String(v).trim().toLowerCase();
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? good(s) : bad('Похоже, это не почта');
    }
    case 'url': {
      const s = String(v).trim();
      const full = /^[a-z][a-z\d+.-]*:/i.test(s) ? s : `https://${s}`;
      // Без «https://» ссылку выдаёт точка в адресе: слово «нет» из таблицы ссылкой не станет.
      return /^https?:\/\/[^\s]+$/i.test(full) && (full === s || /^[^/?#]+\.[^/?#]+/.test(s)) ? good(full) : bad('Похоже, это не ссылка');
    }
    case 'number': {
      const n = typeof v === 'number' ? v : parseNumber(String(v));
      return n === null || !Number.isFinite(n) ? bad('Нужно число') : good(n);
    }
    case 'money': {
      const minor = typeof v === 'number' ? Math.round(v) : toMinor(parseNumber(String(v)) ?? NaN, currencyOf(field, data));
      return Number.isSafeInteger(minor) ? good(minor) : bad('Нужна сумма');
    }
    case 'currency': {
      const s = String(v).trim().toUpperCase();
      return isCurrency(s) || !currencyList().length ? good(s) : bad(compound(v) ? 'Выберите валюту' : tr('Валюты «{n}» нет в списке', { n: s }));
    }
    case 'date': {
      // Вместе с первым днём брони человек снаружи присылает выбранное место: «день|место».
      const d = parseDate(field.stay ? String(v).split('|')[0] : String(v));
      return d ? good(d) : bad('Нужна дата, например 25.12.2026');
    }
    case 'datetime': {
      // Человек снаружи вместе со временем присылает, к кому записывается: «время|к кому». См. slotPick в slots.ts.
      const d = new Date(field.slot ? String(v).split('|')[0] : String(v));
      return Number.isNaN(d.getTime()) ? bad('Нужны дата и время') : good(d.toISOString());
    }
    case 'bool': {
      if (typeof v === 'boolean') return good(v);
      const s = String(v).trim().toLowerCase();
      if (['да', /* без перевода: так пишут в файлах */ 'true', '1', '+', 'yes'].includes(s)) return good(true);
      if (['нет', /* без перевода: так пишут в файлах */ 'false', '0', '-', 'no'].includes(s)) return good(false);
      return bad('Нужно «да» или «нет»');
    }
    case 'list': {
      const s = String(v).trim();
      const o = field.options?.find((x) => x.id === s) ?? field.options?.find((x) => x.label.toLowerCase() === s.toLowerCase());
      return o ? good(o.id) : bad(compound(v) ? 'Выберите из списка' : tr('Нет варианта «{n}»', { n: s }));
    }
    case 'multi': {
      const items = Array.isArray(v) ? v.map(String) : String(v).split(/[;,]/).map((x) => x.trim()).filter(Boolean);
      const out: string[] = [];
      for (const s of items) {
        const o = field.options?.find((x) => x.id === s) ?? field.options?.find((x) => x.label.toLowerCase() === s.toLowerCase());
        if (!o) return bad(compound(v) ? 'Выберите из списка' : tr('Нет варианта «{n}»', { n: s }));
        if (!out.includes(o.id)) out.push(o.id);
      }
      return good(out.length ? out : undefined);
    }
    case 'user':
    case 'team':
      return typeof v === 'string' ? good(v) : bad('Выберите из списка');
    case 'file':
    case 'link': {
      const items = Array.isArray(v) ? v : [v];
      return items.every((x) => typeof x === 'string') ? good(items) : bad('Выберите из списка');
    }
    case 'formula':
    case 'rollup':
    case 'lookup':
      return bad('Это поле считается само');
  }
}

/**
 * Значение для формул и текста: деньги в основных единицах, список подписью. data: соседние значения, из них берётся валюта.
 * Секрета здесь нет, а у скрытого значения видна только его часть: поэтому они не попадают ни в формулы, ни в названия строк, ни в тексты.
 */
export function toHuman(field: FieldDef | undefined, value: Json | undefined, data?: RowData): Json {
  if (isEmpty(value) || field?.type === 'secret' || field?.shut || isSecretRef(value)) return null;
  if (isMasked(field)) return coverValue(field, value) ?? null;
  const type = field && kindOf(field);
  if (type === 'money' && typeof value === 'number') return toMajor(value, currencyOf(field, data));
  if (type === 'list') return field?.options?.find((o) => o.id === value)?.label ?? value!;
  if (type === 'multi' && Array.isArray(value)) {
    return value.map((id) => field?.options?.find((o) => o.id === id)?.label ?? String(id)).join(', ');
  }
  return value!;
}

export { formatMoney } from './money.ts';

// ——— Условия ———

export type Op = 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'has' | 'in' | 'soon' | 'empty' | 'filled';
export const OPS: Record<Op, string> = live({
  eq: 'равно',
  ne: 'не равно',
  gt: 'больше',
  gte: 'не меньше',
  lt: 'меньше',
  lte: 'не больше',
  has: 'содержит',
  in: 'одно из',
  soon: 'в ближайшие, дней',
  empty: 'пусто',
  filled: 'заполнено',
});

/** Значение, которое берётся в момент проверки: из заявки, «я», «сегодня». */
export interface Dyn {
  ref: string;
}
export const isDyn = (v: unknown): v is Dyn => typeof v === 'object' && v !== null && !Array.isArray(v) && 'ref' in v;

export interface Condition {
  id: string;
  /** В базах: id поля или системное '@no', '@created', '@updated', '@owner', '@team', '@author'. В процессах: ссылка из process.ts. */
  field: string;
  op: Op;
  value?: Json | Dyn;
}
export interface Filter {
  match: 'all' | 'any';
  items: (Condition | Filter)[];
}
export const isGroup = (x: Condition | Filter): x is Filter => 'items' in x;
export const everything: Filter = { match: 'all', items: [] };

export const SYSTEM_FIELDS: FieldDef[] = live([
  { id: '@no', name: 'Номер', type: 'number' },
  { id: '@created', name: 'Создана', type: 'datetime' },
  { id: '@updated', name: 'Изменена', type: 'datetime' },
  { id: '@owner', name: 'Ответственный', type: 'user' },
  { id: '@team', name: 'Команда строки', type: 'team' },
  { id: '@author', name: 'Кто создал', type: 'user' },
]);

const OPS_FOR: Partial<Record<FieldType, Op[]>> = {
  number: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'empty', 'filled'],
  list: ['eq', 'ne', 'in', 'empty', 'filled'],
  multi: ['has', 'empty', 'filled'],
  bool: ['eq'],
  user: ['eq', 'ne', 'in', 'empty', 'filled'],
  link: ['has', 'empty', 'filled'],
  file: ['empty', 'filled'],
  currency: ['eq', 'ne', 'empty', 'filled'],
  secret: ['eq', 'empty', 'filled'],
};
const DATE_OPS: Op[] = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'soon', 'empty', 'filled'];
/** Искать по части и сравнивать закрытое значение нельзя: так его подобрали бы по знаку. */
const COVERED_OPS: Op[] = ['eq', 'ne', 'in', 'empty', 'filled'];
/** open: сотруднику открыто скрытое всех строк, которые он видит. */
export const opsOpen = (field: FieldDef | undefined, open: boolean): Op[] => opsFor(field).filter((op) => open || !isMasked(field) || COVERED_OPS.includes(op));
export function opsFor(field: FieldDef | undefined): Op[] {
  const type = field && kindOf(field);
  if (type === 'date' || type === 'datetime') return DATE_OPS;
  if (type === 'money') return OPS_FOR.number!;
  if (type === 'team') return OPS_FOR.user!;
  return OPS_FOR[type as FieldType] ?? ['eq', 'ne', 'has', 'empty', 'filled'];
}

/** Сравнение, которое для такого поля никогда не сработает: связь больше другой не бывает. «Равно» и «не равно» у связи понятны, хотя выбирают в редакторе «содержит». */
export function hopeless(field: FieldDef, op: Op): boolean {
  const type = kindOf(field);
  if (type === 'file') return needsValue(op);
  return ['gt', 'gte', 'lt', 'lte'].includes(op) && ['link', 'multi', 'list', 'user', 'team', 'bool', 'currency'].includes(type);
}
export const needsValue = (op: Op) => op !== 'empty' && op !== 'filled';
export const conditionReady = (c: Condition) =>
  !!c.field && (!needsValue(c.op) || (isDyn(c.value) ? !!c.value.ref : !isEmpty(c.value as Json)));

/** Дальше десяти лет «ближайшие дни» не считают. */
export const MAX_SOON = 3650;
/** Сколько дней написано в условии «в ближайшие, дней». null: это не число дней. */
export const soonDays = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v.replace(',', '.')) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= MAX_SOON ? n : null;
};
/** Дни «ближайших N дней»: с сегодняшнего по последний, оба входят. */
export function soonRange(days: number, zone = ourZone(), now = new Date()): { from: string; to: string } {
  const from = zoned(now, zone).date;
  return { from, to: isoDay(Date.parse(`${from}T00:00:00Z`) + days * 86_400_000) };
}

const same = (a: Json, b: Json) =>
  typeof a === 'string' && typeof b === 'string' ? a.trim().toLowerCase() === b.trim().toLowerCase() : a === b;

/** Проверка одного условия. Пустое значение не равно ничему и не больше и не меньше ничего. zone: чьё «сегодня» у ближайших дней. */
export function holds(op: Op, value: Json | undefined, expected: Json | undefined, zone?: string): boolean {
  if (op === 'empty') return isEmpty(value);
  if (op === 'filled') return !isEmpty(value);
  // Пустое поле «Да или нет» означает «нет».
  if (op === 'eq' && expected === false) return isEmpty(value) || value === false;
  if (op === 'ne') return isEmpty(value) ? !isEmpty(expected) : !holds('eq', value, expected);
  if (isEmpty(value) || isEmpty(expected)) return false;
  const v = value as Json;
  const e = expected as Json;
  switch (op) {
    case 'soon': {
      const [days, at] = [soonDays(e), new Date(String(v))];
      if (days === null || Number.isNaN(at.getTime())) return false;
      const { from, to } = soonRange(days, zone);
      const day = String(v).length > 10 ? zoned(at, zone ?? ourZone()).date : String(v);
      return day >= from && day <= to;
    }
    // Связь, файл и «Несколько из списка» хранятся списком. «Равно» для них значит то же, что «содержит», и здесь, и в поиске по базе.
    case 'eq':
      return [v].flat().some((x) => [e].flat().some((y) => same(x, y)));
    case 'in':
      return (Array.isArray(e) ? e : [e]).some((x) => holds('eq', v, x));
    case 'has':
      return Array.isArray(v)
        ? (Array.isArray(e) ? e : [e]).some((x) => v.includes(x))
        : String(v).toLowerCase().includes(String(e).trim().toLowerCase());
    default: {
      // Числа сравниваются как числа, даты в формате ISO сравниваются как строки.
      const [a, b] = typeof v === 'number' && typeof e === 'number' ? [v, e] : [String(v), String(e)];
      return op === 'gt' ? a > b : op === 'gte' ? a >= b : op === 'lt' ? a < b : a <= b;
    }
  }
}

export function matches(
  filter: Filter,
  get: (field: string) => Json | undefined,
  resolve: (ref: string) => Json | undefined,
): boolean {
  const test = (x: Condition | Filter): boolean =>
    isGroup(x) ? matches(x, get, resolve) : holds(x.op, get(x.field), isDyn(x.value) ? resolve(x.value.ref) : (x.value as Json));
  if (!filter.items.length) return true;
  return filter.match === 'all' ? filter.items.every(test) : filter.items.some(test);
}

// ——— Поля по условию ———

/** Поля, от которых зависит условие. */
export const filterFields = (filter: Filter | null | undefined): string[] => (filter?.items ?? []).flatMap((x) => (isGroup(x) ? filterFields(x) : [x.field]));
/**
 * Условие, которое в той же группе уже выбрало валюту этой суммы: «валюта равна EUR и сумма больше 1000» это 1000 €.
 * Нет такого: постоянная сумма условия написана в валюте самого поля, а если её нет, в основной. Чужие деньги с ней сравнивают по курсу.
 */
export function coinBeside(filter: Filter, c: Condition, f: FieldDef | undefined): Condition | undefined {
  if (!f?.currencyField || filter.match !== 'all') return undefined;
  const ids = [f.currencyField, c.field.slice(0, c.field.lastIndexOf('.') + 1) + f.currencyField];
  return filter.items.find((x): x is Condition => !isGroup(x) && x.op === 'eq' && ids.includes(x.field) && !isEmpty(x.value as Json | undefined));
}
/** Порог для хранения. null: рядом валюту не выбрали, это обычная сумма поля. undefined: не число. */
export function sumStored(filter: Filter, c: Condition, f: FieldDef): number | null | undefined {
  if (kindOf(f) !== 'money' || !coinBeside(filter, c, f)) return null;
  if (typeof c.value === 'number') return c.value;
  const n = parseNumber(String(c.value ?? ''));
  return n === null ? undefined : unrounded(n, f.currency);
}
/** Порог для экрана: в валюте, которую выбрали рядом. Если её называет сама заявка, это просто число. */
export function sumShown(filter: Filter, c: Condition, f: FieldDef): { field: FieldDef; value: Condition['value'] } {
  const coin = kindOf(f) === 'money' ? coinBeside(filter, c, f)?.value : undefined;
  if (coin === undefined || isDyn(c.value)) return { field: f, value: c.value };
  const n = typeof c.value === 'number' ? toMajor(c.value, f.currency) : null;
  if (typeof coin !== 'string') return { field: { ...f, type: 'number' }, value: n ?? c.value };
  return { field: { ...f, currencyField: undefined, currency: coin }, value: n === null ? c.value : toMinor(n, coin) };
}
/** То же условие, где поля названы иначе. */
export const renameFields = (filter: Filter, name: (field: string) => string): Filter => ({
  ...filter, items: filter.items.map((x) => (isGroup(x) ? renameFields(x, name) : { ...x, field: x.field && name(x.field) })),
});

/** «В ближайшие, дней» обычными датами: по чужим часам «сегодня» было бы другим днём. Нужно форме, которую откроют вне CRM. */
export const soonAsDates = (filter: Filter, fields: FieldDef[], zone: string): Filter => ({
  ...filter, items: filter.items.map((x) => {
    if (isGroup(x)) return soonAsDates(x, fields, zone);
    const days = x.op === 'soon' ? soonDays(x.value) : null;
    if (days === null) return x;
    const f = fields.find((y) => y.id === x.field);
    const start = (day: string) => (f && kindOf(f) === 'datetime' ? instant(day, '00:00', zone).toISOString() : day);
    return { match: 'all', items: [{ ...x, op: 'gte', value: start(soonRange(0, zone).from) }, { ...x, op: 'lt', value: start(soonRange(days + 1, zone).to) }] };
  }),
});

export interface FieldStates {
  hidden: Set<string>;
  /** Обязательны сейчас: всегда или по условию. Скрытых и формул здесь нет. */
  required: Set<string>;
}
/** Поле «Сотрудник», которое решает, кто отвечает за строку. */
export const ownerFieldOf = (fields: FieldDef[]): FieldDef | undefined => fields.find((f) => f.type === 'user' && f.owner);

/** Проверка одного условия. undefined: ответить нельзя, потому что поле неизвестно. */
export type FieldTest = (c: Condition, value: Json | undefined) => boolean | undefined;

/** Суммы сравниваются в основных единицах: у разных валют разное число знаков. */
const plainTest = (fields: FieldDef[], data: RowData, resolve: (ref: string) => Json | undefined): FieldTest => (c, value) => {
  const f = fields.find((x) => x.id === c.field);
  const expected = isDyn(c.value) ? resolve(c.value.ref) : (c.value as Json | undefined);
  if (!f || (expected === undefined && needsValue(c.op))) return undefined;
  if (kindOf(f) !== 'money') return holds(c.op, value, expected);
  const major = (v: Json | undefined, code: string | null | undefined) => (typeof v === 'number' ? toMajor(v, code) : v);
  return holds(c.op, major(value, currencyOf(f, data)), major(expected, f.currency));
};

/**
 * Какие поля сейчас скрыты и какие обязательны. Скрытое поле для других условий считается пустым.
 * Условие на незнакомое поле или значение ничего не меняет: поле видно и не требуется, решит сервер.
 * resolve: значения не из этой формы; undefined, если они неизвестны.
 */
export function fieldStates(fields: FieldDef[], data: RowData, resolve: (ref: string) => Json | undefined = () => undefined, test: FieldTest = plainTest(fields, data, resolve)): FieldStates {
  if (!fields.some((f) => f.showWhen || f.requiredWhen)) return { hidden: new Set(), required: new Set(fields.filter((f) => f.required && !isComputed(f)).map((f) => f.id)) };
  const byId = new Map(fields.map((f) => [f.id, f]));
  const seen = new Map<string, boolean>();
  const going = new Set<string>();
  const shown = (id: string): boolean => {
    const f = byId.get(id);
    if (!f?.showWhen?.items.length) return true;
    const known = seen.get(id);
    if (known !== undefined) return known;
    // Круг из условий публикация не пропускает, но считать его бесконечно нельзя и здесь.
    if (going.has(id)) return true;
    going.add(id);
    const yes = check(f.showWhen) !== false;
    going.delete(id);
    seen.set(id, yes);
    return yes;
  };
  const check = (filter: Filter): boolean | undefined => {
    const list = filter.items.map((x) => (isGroup(x) ? check(x) : test(x, shown(x.field) ? data[x.field] : undefined)));
    if (!list.length) return true;
    if (filter.match === 'all') return list.includes(false) ? false : list.includes(undefined) ? undefined : true;
    return list.includes(true) ? true : list.includes(undefined) ? undefined : false;
  };
  const hidden = new Set(fields.filter((f) => !shown(f.id)).map((f) => f.id));
  const must = (f: FieldDef) => !isComputed(f) && !hidden.has(f.id) && (f.required || (!!f.requiredWhen?.items.length && check(f.requiredWhen) === true));
  return { hidden, required: new Set(fields.filter(must).map((f) => f.id)) };
}

/**
 * Условия, для которых ответ уже известен, убираются из описания: нужное поле остаётся без условия, ненужное исчезает.
 * decide: ответ на условие по полю не из этой формы; undefined, если поле здесь же и его ещё заполняют.
 */
export function settleFields<T extends FieldDef>(fields: T[], decide: (c: Condition) => boolean | undefined): T[] {
  const settle = (filter: Filter): Filter | boolean => {
    const all = filter.match === 'all';
    const items: Filter['items'] = [];
    for (const x of filter.items) {
      const r = isGroup(x) ? settle(x) : (decide(x) ?? x);
      if (r === !all) return !all;
      if (typeof r !== 'boolean') items.push(r);
    }
    return items.length ? { ...filter, items } : all || !filter.items.length;
  };
  return fields.flatMap((f) => {
    const show = f.showWhen?.items.length ? settle(f.showWhen) : true;
    if (show === false) return [];
    const must = f.requiredWhen?.items.length ? settle(f.requiredWhen) : false;
    const { showWhen: _s, requiredWhen: _r, ...rest } = f;
    return [{ ...rest, ...(show === true ? {} : { showWhen: show }), ...(must === true ? { required: true } : must ? { requiredWhen: must } : {}) } as T];
  });
}

/** Поля, условия показа которых зависят друг от друга по кругу. */
export function showLoop(fields: FieldDef[]): FieldDef | undefined {
  const deps = (id: string, seen: Set<string>): Set<string> => {
    for (const x of filterFields(fields.find((f) => f.id === id)?.showWhen)) {
      if (seen.has(x)) continue;
      seen.add(x);
      deps(x, seen);
    }
    return seen;
  };
  return fields.find((f) => f.showWhen && deps(f.id, new Set()).has(f.id));
}

/** Приводит набранные в редакторе значения к виду для хранения и убирает незаполненные условия. */
export function cleanFilter(filter: Filter, fields: FieldDef[]): Filter {
  const items = filter.items.flatMap((x): (Condition | Filter)[] => {
    if (isGroup(x)) {
      const g = cleanFilter(x, fields);
      return g.items.length ? [g] : [];
    }
    const field = [...SYSTEM_FIELDS, ...fields].find((f) => f.id === x.field);
    if (field && x.value !== undefined && !isDyn(x.value) && x.op !== 'in' && typeof x.value === 'string') {
      const type = kindOf(field);
      if (x.op === 'soon') return soonDays(x.value) === null ? [] : [{ ...x, value: soonDays(x.value) }];
      if (type === 'number' || type === 'money') {
        const sum = sumStored(filter, x, field);
        if (sum !== null) return sum === undefined ? [] : [{ ...x, value: sum }];
        const r = parseValue({ ...field, type }, x.value);
        return r.ok && r.value !== undefined ? [{ ...x, value: r.value }] : [];
      }
    }
    return conditionReady(x) ? [x] : [];
  });
  return { ...filter, items };
}
