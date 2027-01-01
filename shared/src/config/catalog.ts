// Два каталога: дела целиком (шаблоны) и отдельные процессы. Группы, карточки, вопросы и поиск обычными словами.
import { live } from '../i18n.ts';
import type { Plan, TemplateInfo } from './doc.ts';

/** Группы шаблонов: название и то, как человек сам говорит о своём деле. Порядок здесь это порядок на экране. */
export const BUSINESS_GROUPS = live({
  trade: { name: 'Продажи и торговля', about: 'Продаю товары или услуги', icon: 'shopping-cart' },
  beauty: { name: 'Красота и спорт', about: 'Принимаю по записи и по абонементам', icon: 'calendar' },
  health: { name: 'Медицина', about: 'Лечу пациентов', icon: 'heart' },
  learning: { name: 'Обучение', about: 'Учу детей или взрослых', icon: 'graduation-cap' },
  craft: { name: 'Ремонт, стройка и выезд', about: 'Чиню, строю, делаю на заказ', icon: 'wrench' },
  auto: { name: 'Авто и перевозки', about: 'Обслуживаю машины, вожу грузы', icon: 'truck' },
  realty: { name: 'Недвижимость и проживание', about: 'Продаю, сдаю, принимаю гостей', icon: 'house' },
  service: { name: 'Услуги компаниям', about: 'Веду клиентов по договору или по проектам', icon: 'briefcase' },
  travel: { name: 'Туризм и праздники', about: 'Организую поездки и события', icon: 'globe' },
  solo: { name: 'Работаю без сотрудников', about: 'Частный специалист и личные дела', icon: 'user' },
  addon: { name: 'Дополнения к любому делу', about: 'Склад, подписки, рассылка, документы', icon: 'package' },
  blank: { name: 'Начать с нуля', about: 'Пустая система, без готовых процессов', icon: 'file-text' },
});
export type BusinessGroup = keyof typeof BUSINESS_GROUPS;

export const PROCESS_GROUPS = live({
  sales: { name: 'Продажи', icon: 'shopping-cart' },
  visits: { name: 'Запись и приём', icon: 'calendar' },
  clients: { name: 'Клиенты и отзывы', icon: 'users' },
  money: { name: 'Оплаты и деньги', icon: 'wallet' },
  stock: { name: 'Закупки и склад', icon: 'package' },
  people: { name: 'Сотрудники', icon: 'id-card' },
  papers: { name: 'Документы и согласования', icon: 'file-text' },
  quality: { name: 'Контроль качества', icon: 'clipboard-check' },
  support: { name: 'Поддержка', icon: 'message-circle' },
  tasks: { name: 'Задачи и проекты', icon: 'list-checks' },
});
export type ProcessGroup = keyof typeof PROCESS_GROUPS;

/** Что подключить потом, чтобы шаблон умел больше. Адреса это разделы настроек. */
export const LATER = live({
  mail: { name: 'Почта: письма и ответы клиентам', to: '/settings/mail' },
  telegram: { name: 'Телеграм: клиент пишет боту, а отвечаете вы отсюда', to: '/settings/telegram' },
  sms: { name: 'SMS: код, которым клиент подтверждает согласие', to: '/settings/signin' },
  site: { name: 'Кабинет клиента и форма на сайте', to: '/settings/portal' },
  pay: { name: 'Платёжный сервис: счёт и ответ об оплате', to: '/settings/connections' },
});
export type Later = keyof typeof LATER;

/** Что помнит карточка шаблона, кроме названия и содержимого. */
export interface TemplateCard {
  group: BusinessGroup;
  /** Название и обычные слова, по которым ищут дело, на всех языках. */
  words: string;
  /** Кому ещё подойдёт. */
  fits: string[];
  /** То же «кому подойдёт» на всех языках: для поиска. */
  reach: string;
  /** Узкий или прежний шаблон: в поиске он уступает место обычным делам. */
  narrow: boolean;
  /** Чего здесь нет: честная строка до установки. */
  lacks: string;
  later: Later[];
}

// ——— Каталог процессов ———

export interface CatalogStep {
  text: string;
  /** Глубина: шаги внутри веток сдвинуты вправо. */
  level: number;
}
/** GET /api/catalog */
export interface CatalogItem {
  /** Имя в каталоге, оно же ключ процесса в шаблоне. */
  id: string;
  group: ProcessGroup;
  name: string;
  /** Одна фраза: чем он полезен. */
  about: string;
  icon: string;
  /** Чем запускается, словами. */
  start: string;
  steps: CatalogStep[];
  /** Из каких шаблонов он взят. Пусто: из общей библиотеки. */
  from: string[];
  words: string;
  /** Слова о шаблоне, где он стоит: по ним ищут бизнес, поэтому совпадение с ними слабее. */
  near?: string;
}
/** Создать новое. Пустая строка: оставить место незаполненным. Остальное: ключ своего объекта. */
export const FRESH = '+';
export interface CatalogOption {
  value: string;
  label: string;
}
/** Поле базы, которым пользуется процесс. */
export interface CatalogField {
  key: string;
  name: string;
  type: string;
  /** Ключ своего поля, FRESH или пусто. */
  value: string;
  options: CatalogOption[];
  /** Вариантов, которых нет в вашем списке: их добавит создание процесса. */
  added: string[];
}
/** Вопрос: что из вашей системы здесь имеется в виду. */
export interface CatalogNeed {
  /** Адрес в шаблоне: bases.clients, roles.owner. */
  ref: string;
  part: string;
  /** «База», «Роль». */
  title: string;
  name: string;
  about: string;
  /** Где используется: что делает роль. */
  why: string[];
  value: string;
  options: CatalogOption[];
  /** Право создать такое у этого человека есть. */
  may: boolean;
  /** Обойтись без него нельзя, например без вида процессов. */
  must: boolean;
  /** Своя база, которая похожа, но уверенности нет: сама она не подставляется, а человеку на неё показывают. */
  maybe?: string;
  /** Только у баз. fields: чем пользуется процесс; whole: какие поля получит новая база. */
  fields?: CatalogField[];
  whole?: string[];
  /** Только у своей роли, которой не хватает прав на этот процесс. */
  opens?: CatalogOpens;
}
export const OPENS = ['process', 'bases'] as const;
export type Opens = (typeof OPENS)[number];
/** Чего своя роль не увидит, пока ей этого не откроют: иначе сотрудник не поймёт, где его задачи. */
export interface CatalogOpens {
  /** Права менять роли у этого человека нет: открыть попросит администратора. */
  may: boolean;
  /** Самого процесса она сейчас не увидит. Вместе с ним открываются базы, которые создаёт каталог. */
  process: boolean;
  /** Базы, которые нужны процессу, а роли закрыты. */
  bases: string[];
  /** Что откроется вместе с созданием. */
  now: Opens[];
}
/** Число или время, которое у каждого своё: порог суммы, срок в днях, час запуска. Обычное значение уже стоит. */
export interface CatalogAsk {
  key: string;
  /** Вопрос: «С какой суммы нужно согласие». */
  name: string;
  hint: string;
  kind: AskKind;
  /** Сумма в основной валюте, время как 09:00. */
  value: number | string;
  min: number;
  max: number;
}
export type AskKind = 'number' | 'money' | 'time';
/** Кто запускает процесс кнопкой: без этого сотрудники не увидят, где его начать. */
export interface CatalogStart {
  /** Права менять роли у этого человека есть. */
  may: boolean;
  /** Процесс задуман для каждого сотрудника: отпуск, возмещение, заявка. */
  every: boolean;
  /** Роли, которые запустят его и так: у них есть право на такие процессы или свои шаги в этом. */
  ready: string[];
  /** Кому его ещё можно открыть. */
  options: CatalogOption[];
  /** Ключи выбранных ролей. EVERYONE: все, какие есть. */
  value: string[];
}
export const EVERYONE = '*';
/** Ответы человека. Чего здесь нет, система подставит сама. */
export interface CatalogAnswers {
  name?: string;
  /** Ключ вопроса → число или время. */
  numbers?: Record<string, number | string>;
  /** Адрес в шаблоне → ключ своего объекта, FRESH или пусто. */
  use?: Record<string, string>;
  /** Ключ поля в шаблоне → ключ своего поля, FRESH или пусто. */
  fields?: Record<string, string>;
  /** Адрес роли в шаблоне → что открыть своей роли, которая этого ещё не видит. Пустой список: ничего. */
  open?: Record<string, Opens[]>;
  /** Кто запускает: ключи ролей или EVERYONE. */
  start?: string[];
}
/** POST /api/catalog/:id/plan */
export interface CatalogPlan {
  item: CatalogItem;
  /** Название, под которым процесс появится. */
  name: string;
  needs: CatalogNeed[];
  asks: CatalogAsk[];
  /** null: процесс запускается не кнопкой. */
  start: CatalogStart | null;
  /** Такой процесс в системе уже есть: открыть его вернее, чем заводить второй. */
  twin?: { id: string; name: string; published: boolean };
  /** Чего в черновике не хватит: эти места покажет кнопка «Проверить». */
  blanks: string[];
  /** Что в выбранных базах помешает процессу, хотя проверку он пройдёт: обязательное поле, поле без повторов. */
  notes: string[];
  /** Что сделать после создания, чтобы процесс заработал: назначить людей, завести услуги, выбрать валюту. */
  todo: string[];
  plan: Plan;
}

/** POST /api/catalog/:id/create */
export interface CatalogMade {
  /** Процесс: черновик, который откроется в конструкторе. */
  id: string;
  key: string;
  name: string;
  blanks: string[];
  todo: string[];
  historyId: number | null;
}

// ——— Поиск ———

/** Слова без смысла для поиска: «для», «и», «the». */
// без перевода: здесь слова сразу на двух языках
const STOP = new Set('и а в во на по с со к у о об от до из за для не про или мой моя моё мое мы я нам у меня нас наш что как хочу нужен нужна нужно свой своя the a an and or for of to in on my our we i need with'.split(' '));
const words = (s: string): string[] => s.toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\d]+/gu) ?? [];
/** Слово без окончания: «ногти», «ногтей» и «ногтями» начинаются одинаково. */
// без перевода: окончания двух языков
const ENDS = /(ыми|ими|ями|ами|ого|его|ому|ему|ться|ить|ать|ять|еть|ешь|ишь|ые|ие|ой|ей|ий|ый|ая|яя|ое|ее|ую|юю|ов|ев|ам|ям|ах|ях|ом|ем|ию|ия|ии|а|я|о|е|ы|и|у|ю|ь|й|ing|ers|er|ies|es|ed|s|y)$/;
const stem = (w: string): string => { const s = w.replace(ENDS, ''); return s.length >= 3 ? s : w; };

/** Сколько букв нужно поправить, чтобы одно слово стало другим; больше max не считаем. */
function typos(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let [before, now]: number[][] = [[], Array.from({ length: b.length + 1 }, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(now[j] + 1, next[j - 1] + 1, now[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1);
    }
    if (Math.min(...next) > max) return max + 1;
    [before, now] = [now, next];
  }
  return now[b.length];
}
/**
 * Насколько слово запроса похоже на слово карточки: 1 то же самое, 0 чужое. То же слово с другим окончанием почти так же хорошо.
 * Начало слова слабее целого: человек мог не дописать, но «сто» это станция, а не стоматология. Чем больше дописано, тем вернее.
 */
function alike(asked: string, word: string): number {
  if (asked === word) return 1;
  const [a, b] = [stem(asked), stem(word)];
  if (a === b && a.length >= 3) return 0.95;
  if (asked.length >= 2 && word.startsWith(asked)) return 0.7 + 0.2 * (asked.length / word.length) - (asked.length < 4 ? 0.2 : 0);
  if (a.length < 3 || b.length < 3) return 0;
  if (a.length >= 4 && b.startsWith(a)) return 0.7;
  // Слово карточки короче: «шиномонтажка» почти шиномонтаж, а «планёрка» это не план.
  if (b.length >= 4 && a.startsWith(b)) return b.length * 3 >= a.length * 2 ? 0.7 : 0.4;
  // Короткие слова без пары букв превращаются друг в друга: «торт» и «тот». Опечатки ищем только в длинных.
  const max = a.length >= 8 ? 2 : a.length >= 5 ? 1 : 0;
  return max && b.length >= 4 && Math.min(typos(a, b, max), typos(a, b.slice(0, a.length), max)) <= max && a[0] === b[0] ? 0.5 : 0;
}
/** Похожи ли названия: каждое слово короткого есть в длинном. «Управляющий» и «Управляющий мастерской», «Клиент» и «Наши клиенты». */
export function akin(a: string, b: string): boolean {
  const [x, y] = [words(a), words(b)].map((l) => l.filter((w) => !STOP.has(w))).sort((p, q) => p.length - q.length);
  return !!x.length && x.every((w) => y.some((o) => Math.max(alike(w, o), alike(o, w)) >= 0.7));
}
/**
 * Лучшее сверху. weigh: тексты карточки с весом, самое заметное первым. Если все слова сразу нигде не встретились, подходит и часть:
 * «салон красоты в центре» всё равно найдёт салон. Набрали название целиком: эта карточка первая.
 */
export function searchIn<T>(list: readonly T[], query: string, weigh: (x: T) => [weight: number, text: string][]): T[] {
  const whole = words(query).join(' ');
  const said = [...new Set(words(query))];
  const asked = said.filter((w) => !STOP.has(w));
  const need = asked.length ? asked : said;
  if (!need.length) return [...list];
  const found = list.map((x, i) => {
    const texts = weigh(x).map(([weight, text]) => [weight, words(text)] as const);
    const hits = need.map((w) => Math.max(0, ...texts.map(([weight, own]) => weight * Math.max(0, ...own.map((o) => alike(w, o))))));
    const named = texts.some(([, own]) => own.join(' ') === whole);
    return { x, i, met: hits.filter(Boolean).length, sum: hits.reduce((s, n) => s + n, 0) + (named ? 1 : 0) };
  }).filter((r) => r.met);
  const best = Math.max(0, ...found.map((r) => r.met));
  const full = found.filter((r) => r.met === best);
  // Рядом с точным попаданием случайное совпадение в описании только мешает.
  const top = Math.max(0, ...full.map((r) => r.sum));
  return full.filter((r) => r.sum * 3 >= top).sort((a, b) => b.sum - a.sum || a.i - b.i).map((r) => r.x);
}
/** По каким словам ищут шаблон и процесс: одинаково на экране, у программы и у агента. */
export const templateTexts = ({ name, about, card }: Pick<TemplateInfo, 'name' | 'about' | 'card'>): [number, string][] =>
  ([[3, name], [3, card?.words ?? ''], [2, card?.reach ?? ''], [1, about], [1, card ? BUSINESS_GROUPS[card.group].name : '']] as [number, string][]).map(([weight, text]) => [card?.narrow ? weight / 2 : weight, text]);
export const processTexts = (x: CatalogItem): [number, string][] => [[3, x.name], [2, x.words], [1, x.about], [1, `${x.from.join(' ')} ${x.near ?? ''}`], [1, PROCESS_GROUPS[x.group].name]];
/** Слово карточки, из-за которого она нашлась: «шиномонтаж» у автосервиса. null: искали и так видное. */
export function foundBy(query: string, shown: string, list: string[]): string | null {
  const need = words(query).filter((w) => !STOP.has(w));
  const seen = words(shown);
  const hidden = need.filter((w) => !seen.some((o) => alike(w, o) >= 0.7));
  return hidden.length ? (list.find((x) => words(x).some((o) => hidden.some((w) => alike(w, o) >= 0.5))) ?? null) : null;
}
