import { habits, setHabits, USUAL_HABITS, type Habits } from '@crm/shared/habits';
import { addWords, isLang, LANGS, langFrom, type Lang } from '@crm/shared/i18n';
import words from 'virtual:words';

const KEY = 'crm-lang';
/** Язык, который человек сам выбрал на странице входа. После входа он становится его языком. */
const PICKED = 'crm-lang-picked';
/** Страницы для людей снаружи: они говорят на языке браузера. У согласия с документом (/agree) язык самого документа. */
const outside = /^\/(x|start|embed|unsubscribe)\/|^\/portal(\/|$)/.test(location.pathname);
let now: Lang = 'ru';

/** Из чего выбирать. Язык с незаконченным переводом не предлагаем. */
export const langOptions = Object.entries(LANGS).flatMap(([value, l]) => (l.ready && isLang(value) ? [{ value, label: l.name }] : []));

/** Внутри чужого сайта (чат и форма) браузер может не дать хранилище: тогда остаётся язык по умолчанию. */
function stored(key = KEY): Lang | null {
  try {
    const saved = localStorage.getItem(key);
    return isLang(saved) && LANGS[saved].ready ? saved : null;
  } catch {
    return null;
  }
}
function browserLang(): Lang | null {
  for (const x of navigator.languages ?? [navigator.language]) {
    const lang = x.slice(0, 2).toLowerCase();
    if (isLang(lang) && LANGS[lang].ready) return lang;
  }
  return null;
}

const HABITS = 'crm-habits';
function storedHabits(): Habits {
  try {
    return { ...USUAL_HABITS, ...JSON.parse(localStorage.getItem(HABITS) ?? '{}') };
  } catch {
    return USUAL_HABITS;
  }
}
let answered = false;
/** Первый день недели и вид дат, которые выбрала компания. true: страница уже нарисована по-старому, и её пора нарисовать заново. */
export function followHabits(h: Habits): boolean {
  if (h === USUAL_HABITS) return false;
  const [first, changed] = [!answered, JSON.stringify(h) !== JSON.stringify(habits())];
  answered = true;
  if (!changed) return false;
  setHabits(h);
  try {
    localStorage.setItem(HABITS, JSON.stringify(h));
  } catch {
    // Без хранилища система спросит об этом при каждом открытии.
  }
  // Поменяли посреди работы: рисовать всё заново нельзя, на экране может быть несохранённая правка.
  return first;
}

/** Вызывается до загрузки остального кода: тексты в постоянных списках переводятся один раз. */
export async function startLang(): Promise<void> {
  setHabits(storedHabits());
  now = (outside && browserLang()) || stored() || now;
  if (words[now]) {
    addWords(now, (await words[now].first()).default);
    // Остальное догружается, пока человек смотрит на первую страницу.
    setTimeout(() => void pageWords().catch(() => {}), 1500);
  }
  langFrom(() => now);
  document.documentElement.lang = now;
}
let pages: Promise<void> | null = null;
/** Перевод остальных страниц. Нужен до загрузки их кода: постоянные списки переводятся один раз. */
export const pageWords = (): Promise<void> => (pages ??= words[now] ? words[now].pages().then((m) => addWords(now, m.default)) : Promise.resolve()).catch((e) => { pages = null; throw e; });

let others: Promise<unknown> | null = null;
/** Слова поиска на остальных языках. Зовут там, где ищут по готовому списку: inEvery(() => tr(…)) увидит их, как только загрузятся. */
export const searchWords = (): void => {
  others ??= Promise.all(Object.entries(words).map(async ([l, w]) => isLang(l) && l !== now && addWords(l, (await w.search()).default))).catch(() => (others = null));
};

/** Язык сотрудника. Если на экране другой, страница перезагружается уже на нужном. */
export function followLang(lang: Lang | undefined): void {
  if (!lang || lang === now || !LANGS[lang].ready || stored() === lang) return;
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    return;
  }
  location.reload();
}
/** Язык компании: пока человек не вошёл и ничего не выбирал. */
export const followCompanyLang = (lang: Lang): void => {
  if (!stored() && !(outside && browserLang())) followLang(lang);
};

/** Выбор на странице входа. */
export function pickLang(lang: Lang): void {
  try {
    localStorage.setItem(PICKED, lang);
  } catch {
    return;
  }
  followLang(lang);
}
/** Отдаёт выбор один раз: за тем же компьютером потом может войти другой. */
export function takePicked(): Lang | null {
  const lang = stored(PICKED);
  if (lang) localStorage.removeItem(PICKED);
  return lang;
}
