// Вымышленные люди и строки. Настоящие имена, телефоны, почта, личные поля и секреты в копию не попадают: их заменяют ещё в рабочей системе, до отправки.
import { currencyList, digitsOf, mainCurrency } from '@crm/shared/money';
import { isEmpty, type FieldDef, type Json, type RowData } from '@crm/shared/fields';
import { lang, tr } from '@crm/shared/i18n';
import { instant, zoned } from '@crm/shared/zone';
import { companyZone } from '../../core/lang.ts';
import type { Db } from '../../db.ts';

// без перевода: у каждого языка свои имена, похожие на настоящие и никому не принадлежащие
const FIRST = ['Айгерим', 'Марат', 'Елена', 'Тимур', 'Ольга', 'Данияр', 'Ирина', 'Руслан', 'Мадина', 'Павел', 'Жанна', 'Антон', 'Сауле', 'Виктор', 'Лейла', 'Глеб', 'Асель', 'Никита', 'Дина', 'Кирилл'];
// без перевода: то же для фамилий
const LAST = ['Примерко', 'Образцук', 'Пробенко', 'Тестович', 'Учебенко', 'Макетич', 'Черновик', 'Эскизян', 'Репетидзе', 'Наглядько'];
const FIRST_EN = ['Alice', 'Ben', 'Clara', 'Daniel', 'Emma', 'Frank', 'Grace', 'Henry', 'Isla', 'Jack', 'Kate', 'Leo', 'Maya', 'Noah', 'Olivia', 'Peter', 'Rose', 'Sam', 'Tara', 'Victor'];
const LAST_EN = ['Sampleton', 'Testwell', 'Draftley', 'Mockford', 'Trialson', 'Demoworth', 'Sketcher', 'Rehearson', 'Modelton', 'Dummond'];
const PERSON = /имя|фио|фамили|отчеств|клиент|контакт|покупател|заказчик|сотрудник|кандидат|person|name|client|customer|contact|buyer|employee|candidate|applicant/i;
const FIRM = /компани|организац|фирм|юрлиц|поставщик|партн[её]р|company|vendor|supplier|organi[sz]ation|partner/i;

/** Одно и то же настоящее значение везде становится одним и тем же вымышленным: связи между строками не теряются. */
export class Faker {
  private made = new Map<string, string>();
  private counts = new Map<string, number>();
  /** Настоящие слова, которых в копии быть не должно. */
  private real = new Set<string>();

  private next(kind: string): number {
    const n = this.counts.get(kind) ?? 0;
    this.counts.set(kind, n + 1);
    return n;
  }
  private once(kind: string, value: string, make: (n: number) => string): string {
    const key = `${kind}:${value.trim().toLowerCase().replace(/\s+/g, ' ')}`;
    const old = this.made.get(key);
    if (old) return old;
    let fake: string;
    // Вымышленное не должно совпасть с настоящим.
    do fake = make(this.next(kind)); while (this.real.has(fake.toLowerCase()));
    this.made.set(key, fake);
    return fake;
  }
  name = (value: string): string => this.once('name', value, (n) => {
    const [first, last] = lang() === 'ru' ? [FIRST, LAST] : [FIRST_EN, LAST_EN];
    const base = `${first[n % first.length]} ${last[Math.floor(n / first.length + n) % last.length]}`;
    const round = Math.floor(n / (first.length * last.length));
    return n < first.length * last.length && !round ? base : `${base} ${round + 1}`;
  });
  /** Код +999 не выдан ни одной стране: такой номер никому не принадлежит. */
  phone = (value: string): string => this.once('phone', value.replace(/\D/g, ''), (n) => `+999${1_000_000 + n}`);
  email = (value: string): string => this.once('email', value, (n) => `${lang() === 'ru' ? 'primer' : 'sample'}${n + 1}@example.com`);
  text = (f: Pick<FieldDef, 'id' | 'name'>, value: string): string => this.once(`text:${f.id}`, value, (n) => `${f.name} ${n + 1}`);
  firm = (value: string): string => this.once('firm', value, (n) => tr('Компания {n}', { n: String(n + 1) }));

  /** Основы имён: по ним узнаются и «Марина», и «Марине». firms: названия, их ищем только с большой буквы, иначе из текста пропали бы обычные слова. */
  private people = new Set<string>();
  private firms = new Set<string>();
  /** Запоминает настоящие имена, чтобы вычистить их и из тех текстов, которые остаются как есть. */
  learn(value: string, firm = false): void {
    const text = value.trim().toLowerCase();
    if (!text) return;
    this.real.add(text);
    for (const word of text.split(/[^\p{L}]+/u)) if (word.length >= 4 || (!firm && word.length === 3)) (firm ? this.firms : this.people).add(word.replace(/[аеёийоуыьэюя]{1,2}$/u, (end) => (word.length - end.length >= 3 ? '' : end)));
  }
  private known(word: string): boolean {
    const low = word.toLowerCase();
    const upper = low !== word;
    // Окончание бывает до трёх букв: «Верблюдов», «Верблюдовой».
    for (let cut = 0; cut <= 3 && low.length - cut >= 3; cut++) {
      const stem = low.slice(0, low.length - cut);
      if (this.people.has(stem) || (upper && this.firms.has(stem))) return true;
    }
    return false;
  }
  /** Текст, который человек разрешил оставить: из него всё равно убираются известные имена, телефоны и почта. */
  scrub(text: string): string {
    return text.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, (x) => this.email(x))
      .replace(/(?<![\w-])\+?\d(?:[\s().-]{0,2}\d){8,14}(?![\w-])/g, (x) => this.phone(x))
      .replace(/(^|[^\p{L}\w])@[a-z]\w{3,}/giu, (_, head: string) => `${head}@primer`)
      .replace(/\p{L}{3,}/gu, (word) => (this.known(word) ? this.name(word.toLowerCase()).split(' ')[0] : word));
  }
}

const nameLike = (f: FieldDef) => f.type === 'text' && !f.pick && (!!f.personal || PERSON.test(f.name) || FIRM.test(f.name));
/** Все настоящие имена системы: сотрудники, клиенты из переписки, личные поля, а в базах с телефонами и почтой ещё и названия строк. */
export async function learnNames(db: Db, faker: Faker, bases: { id: string; titleField: string | null; fields: FieldDef[] }[]): Promise<void> {
  for (const u of await db<{ name: string; login: string }[]>`select name, login from users`) {
    faker.learn(u.name);
    faker.learn(u.login);
  }
  for (const c of await db<{ name: string }[]>`select name from contacts where name <> '' union select name from dialogs where name <> ''`) faker.learn(c.name);
  for (const b of bases) {
    const people = b.fields.some((f) => f.type === 'phone' || f.type === 'email');
    for (const f of b.fields.filter((x) => nameLike(x) || (people && x.id === b.titleField && x.type === 'text' && !x.pick))) {
      const firm = !f.personal && !PERSON.test(f.name) && FIRM.test(f.name);
      for (const r of await db<{ value: string }[]>`select distinct data ->> ${f.id} as value from rows where base_id = ${b.id} and deleted_at is null and data ? ${f.id} limit 100000`) faker.learn(r.value, firm);
    }
  }
}

const day = (value: string, n: number): string => {
  const d = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return `${d.toISOString().slice(0, 10)}${value.slice(10)}`;
};
/** Настоящая строка без настоящих людей. people: сотрудники, которые есть и в копии. */
export function maskRow(fields: FieldDef[], data: RowData, o: { faker: Faker; open: Set<string>; people: Set<string>; teams: (id: string) => string | null; picks: (kind: string, id: string) => string | null }): RowData {
  const out: RowData = {};
  for (const f of fields) {
    const v = data[f.id];
    if (isEmpty(v)) continue;
    const text = String(v);
    switch (f.type) {
      case 'text':
        if (f.pick) out[f.id] = o.picks(f.pick, text);
        else if (!f.personal && o.open.has(f.id)) out[f.id] = o.faker.scrub(text);
        else out[f.id] = f.personal || PERSON.test(f.name) ? o.faker.name(text) : FIRM.test(f.name) ? o.faker.firm(text) : o.faker.text(f, text);
        break;
      case 'long': out[f.id] = !f.personal && o.open.has(f.id) ? o.faker.scrub(text) : tr('Пример: {name}', { name: f.name }); break;
      case 'phone': out[f.id] = o.faker.phone(text); break;
      case 'email': out[f.id] = o.faker.email(text); break;
      // В адресах страниц бывают имена и телефоны людей.
      case 'url': out[f.id] = 'https://example.com'; break;
      case 'user': out[f.id] = o.people.has(text) ? text : null; break;
      case 'team': out[f.id] = o.teams(text); break;
      // Файлы, секреты и то, что система считает сама, не переносятся.
      case 'file': case 'secret': case 'formula': case 'rollup': case 'lookup': break;
      default:
        if (!f.personal || f.type === 'link') out[f.id] = v;
        // Личное число, дата или вариант списка тоже чьи-то. Дата рождения сдвигается, остальное становится примером.
        else if (f.type === 'date' || f.type === 'datetime') out[f.id] = day(text, 400);
        else out[f.id] = sampleOf(f, 1, {});
    }
  }
  return out;
}

/** Вымышленное значение поля. n: номер строки, чтобы значения не повторялись. */
export function sampleOf(f: FieldDef, n: number, data: RowData, faker = new Faker(), zone = companyZone()): Json {
  // 5 и 41 не делятся друг на друга, поэтому день повторится только через 41 строку, а час к тому времени будет другой: двух записей на одно время не выйдет.
  const day = zoned(new Date(Date.now() + (((n * 5) % 41) - 20) * 86_400_000), zone).date;
  switch (f.type) {
    case 'text': return PERSON.test(f.name) ? faker.name(`${f.id}${n}`) : FIRM.test(f.name) ? faker.firm(`${f.id}${n}`) : `${f.name} ${n + 1}`;
    case 'long': return tr('Пример: {name}', { name: f.name });
    case 'number': return f.unique ? n + 1 : ((n * 7) % 20) + 1;
    case 'money': {
      const code = (f.currencyField ? (data[f.currencyField] as string | null) : f.currency) ?? mainCurrency();
      return (((n * 37) % 50) + 5) * 100 * 10 ** digitsOf(code);
    }
    case 'date': return day;
    case 'datetime': return instant(day, `${String(9 + ((n * 3) % 8)).padStart(2, '0')}:00`, zone).toISOString();
    case 'bool': return n % 3 !== 0;
    case 'list': return f.options?.length ? f.options[n % f.options.length].id : null;
    case 'multi': return f.options?.length ? [f.options[n % f.options.length].id] : [];
    case 'phone': return faker.phone(`${f.id}${n}000`);
    case 'email': return faker.email(`${f.id}${n}`);
    case 'url': return `https://example.com/${n + 1}`;
    case 'currency': return mainCurrency() ?? currencyList()[0]?.code ?? null;
    case 'secret': return `primer-${n + 1}`;
    default: return null;
  }
}
