// Язык ответа. У каждого запроса он свой, а в фоновой работе действует язык компании.
import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import type { FastifyRequest } from 'fastify';
import { choicesOf, habitsOf } from '@crm/shared/choices';
import { setHabits } from '@crm/shared/habits';
import { ownZone, setZone, shiftName, zoned } from '@crm/shared/zone';
import { addWords, isLang, lang, type Lang, langFrom, LANGS, recall } from '@crm/shared/i18n';
import { config } from '../config.ts';
import type { Db, Fragment } from '../db.ts';
import { loadWorkdays } from '../modules/engine/time.ts';

declare module 'fastify' {
  interface FastifyRequest {
    speech: { lang: Lang } | null;
  }
}

for (const l of Object.keys(LANGS) as Lang[]) {
  if (l !== 'ru') addWords(l, JSON.parse(readFileSync(new URL(`../../../shared/src/lang/${l}.json`, import.meta.url), 'utf8')));
}

const asked = new AsyncLocalStorage<{ lang: Lang }>();
/** Язык новой системы: CRM_LANG. */
export const firstLang = (): Lang => (isLang(config.lang) && LANGS[config.lang].ready ? config.lang : 'ru');
/** Пока база не прочитана, язык тот, на котором систему запускают впервые. */
let company: Lang = firstLang();
langFrom(() => asked.getStore()?.lang ?? company);

export const companyLang = (): Lang => company;
let zone = ownZone();
export const companyZone = (): string => zone;
let forBase = zone;
/** Как назвать пояс базе. Обычно так же. Базе, которая его не знает, называем нынешний сдвиг: лучше ошибиться на час летнего времени, чем не открыть страницу. */
export const sqlZone = (tz: string): string => (tz === zone ? forBase : tz);
/** Пояс компании, которого база на сервере не знает. Об этом говорит «Сервер и хранение». */
export const strangeZone = (): string | null => (forBase === zone ? null : zone);
/** Сегодня по часам компании, ГГГГ-ММ-ДД. */
export const companyToday = (): string => zoned(new Date(), zone).date;
/** Язык компании, первый день недели, вид дат, часовой пояс. Вызвать при запуске и после того, как их поменяли. */
export async function refreshLang(db: Db): Promise<void> {
  const rows = await db<{ key: string; value: Record<string, unknown> }[]>`select key, value from settings where key in ('brand', 'choices')`;
  const of = (key: string) => rows.find((r) => r.key === key)?.value;
  const said = of('brand')?.lang;
  company = isLang(said) ? said : 'ru';
  setHabits(habitsOf(choicesOf(of('choices'))));
  zone = (await loadWorkdays(db)).timezone;
  setZone(zone);
  // Названия база берёт из файлов сервера, и там их бывает меньше. Вопрос без ошибки: он бывает и внутри чужой транзакции.
  const [{ known }] = await db<{ known: boolean }[]>`select pg_input_is_valid(${`2027-01-01 00:00:00 ${zone}`}, 'timestamptz') as known`;
  forBase = known ? zone : shiftName(zone);
}

/** Порядок по алфавиту читающего: order by name ${byAlphabet(db)}. По-русски первой идёт кириллица, по-английски латиница, а «Команда 2» раньше «Команды 10». */
export const byAlphabet = (db: Db): Fragment => (lang() === 'en' ? db`collate names_en` : db`collate names_ru`);
/** Фраза для столбца phrase рядом с готовым текстом. Звать сразу после tr. */
export function keepPhrase(db: Db, text: string) {
  const said = recall(text);
  return typeof said === 'string' ? null : db.json(said as never);
}

/** Интерфейс присылает свой язык заголовком. Без него действует язык сотрудника, потом язык компании. */
const wanted = (req: FastifyRequest): Lang | null => (isLang(req.headers['x-lang']) ? req.headers['x-lang'] : null);
export function openLang(req: FastifyRequest, done: () => void): void {
  req.speech = { lang: wanted(req) ?? company };
  asked.run(req.speech, done);
}
/** После чтения тела запроса Node теряет контекст, поэтому его возвращают. */
export const keepLang = (req: FastifyRequest, done: () => void): void => asked.run(req.speech ?? { lang: company }, done);
export function userLang(req: FastifyRequest, lang: Lang | null): void {
  if (req.speech && lang && !wanted(req)) req.speech.lang = lang;
}
/** Ответ, который отдают по частям: следующую часть просит уже не запрос, а сокет, и без этого язык потерялся бы. */
export function inWords<T>(parts: AsyncGenerator<T>): AsyncIterable<T> {
  const [next, stop] = [AsyncResource.bind(() => parts.next()), AsyncResource.bind(() => parts.return(undefined))];
  return { [Symbol.asyncIterator]: () => ({ next, return: stop }) };
}
/** Выполнить на языке человека: письмо, сообщение в Телеграм. */
export const inLang = <T>(lang: Lang | null, fn: () => T): T => asked.run({ lang: lang ?? company }, fn);
