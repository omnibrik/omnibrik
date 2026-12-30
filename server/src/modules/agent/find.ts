// Поиск действия по обычным словам: «добавь сотрудника», «кто вчера менял выплаты», «удали старую базу».
import { inEvery, mark, tr } from '@crm/shared/i18n';
import type { Operation } from '../../core/operations.ts';
import type { ConfigPart } from '../config/registry.ts';

/** Как ещё люди называют разделы настройки. */
const PART_WORDS: Record<string, string> = {
  bases: mark('база таблица справочник поле колонка список'), processes: mark('процесс порядок работы согласование автоматизация'), roles: mark('роль должность'), rights: mark('права доступ разрешение видит'), teams: mark('отдел команда подразделение'), menu: mark('меню пункт боковое'), sections: mark('раздел страница экран'),
  reports: mark('отчёт график сводка'), brand: mark('название компании цвет язык тема оформление'), money: mark('основная валюта'), accounts: mark('счёт касса кошелёк'), categories: mark('статья расходов доходов'), signin: mark('пароль вход второй шаг'), ai: mark('ии искусственный интеллект включить выключить нейросеть'), webhooks: mark('вебхук интеграция уведомлять программу'),
  connections: mark('сервис интеграция подключить'), workdays: mark('график рабочие дни праздники'), papers: mark('договор счёт акт документ'), knowledge: mark('база знаний'), articles: mark('статья инструкция регламент'), mailboxes: mark('почта ящик email подключить imap smtp'), mail: mark('почта системы уведомления письмом'), cabinet: mark('личный кабинет профиль сотрудника'),
  worktime: mark('учёт рабочего времени смены активность табель'), company: mark('чаты объявления контакты дни рождения'), paySchemes: mark('оклад ставка'), commissionRules: mark('комиссия процент'), gradeLines: mark('грейд уровень'), calculators: mark('калькулятор расчёт цены'), replies: mark('быстрый ответ заготовка'),
};
/** Что документ настройки делает с любым своим объектом. */
// без перевода: здесь слова сразу на двух языках
const PART_VERBS = 'создать добавить сделать настроить изменить поменять переименовать удалить убрать включить выключить create add change rename delete remove';
// без перевода: здесь слова сразу на двух языках
const STOP = new Set('и а в во на по с со к ко у о об от до из за для не ни же бы ли мне меня нам нас все всё это этот эта эти тот как что чтобы кто где когда какой какая какие сколько есть был была были надо нужно можно пожалуйста сделай сейчас старый старую старое старые новый the a an of to in on for and or is are me my please how what who which'.split(' '));

/** Агент спрашивает на языке человека, а документы и примеры бывают на другом: ищем по всем. */
const all = (read: () => string): string[] => tokens(inEvery(read).join(' '));
const tokens = (s: string): string[] => s.toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\d]+/gu) ?? [];
/** «Счетах» и «счёт», «добавь» и «добавить»: одно слово в разных формах. Окончания в русском короткие, поэтому хватает общего начала. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  let n = 0;
  while (n < short.length && short[n] === long[n]) n++;
  return short.length < 3 ? false : short.length <= 4 ? n >= Math.max(3, short.length - 1) && long.length <= short.length + 2 : n >= Math.max(3, short.length - 2) && n >= long.length - 4;
}

interface Entry {
  op?: Operation;
  part?: ConfigPart;
  /** Чем заметнее место, тем больше вес слова. */
  words: [weight: number, list: string[]][];
}
const TITLE = 3;
const OTHER = 2;
const ABOUT = 1;
export type Found = { op: Operation } | { part: ConfigPart };

/** Лучшее по словам запроса. Редкое слово весит больше: «удалить» есть почти у всех, «базу» нет. */
export function findByWords(query: string, ops: Operation[], parts: ConfigPart[], max = 6): Found[] {
  const said = [...new Set(tokens(query))];
  const asked = said.filter((w) => !STOP.has(w) && w.length > 1);
  const words = asked.length ? asked : said;
  const entries: Entry[] = [
    ...ops.map((op): Entry => ({ op, words: [[TITLE, all(() => tr(op.title))], [OTHER, all(() => `${op.id} ${op.words ? tr(op.words) : ''}`)], [ABOUT, all(() => tr(op.about))]] })),
    ...parts.map((part): Entry => ({ part, words: [[TITLE, all(() => tr(part.title))], [OTHER, all(() => `${part.key} ${tr(PART_WORDS[part.key] ?? '')}`)], [ABOUT, tokens(PART_VERBS)]] })),
  ];
  const score = entries.map(() => 0);
  for (const w of words) {
    const hit = entries.map((e) => Math.max(0, ...e.words.map(([weight, list]) => (list.some((x) => sameWord(w, x)) ? weight : 0))));
    const met = hit.filter(Boolean).length;
    if (met) hit.forEach((n, i) => (score[i] += n * Math.log(1 + entries.length / met)));
  }
  const best = Math.max(0, ...score);
  return entries.map((e, i) => ({ e, n: score[i] })).filter((x) => x.n > 0 && x.n >= best * 0.55).sort((x, y) => y.n - x.n).slice(0, max).map(({ e }) => (e.op ? { op: e.op } : { part: e.part! }));
}
