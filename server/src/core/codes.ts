// Одноразовые коды: кто их доставляет, как они хранятся и проверяются.
// Модуль, который умеет доставить сообщение человеку, вызывает registerCodeSender. Пока способ не готов, его нигде не предлагают.
import { tr } from '@crm/shared/i18n';
import type { CodeKind, ContactKind } from '@crm/shared/signin';
import type { Db, Sql } from '../db.ts';
import { choiceOf } from './choices.ts';
import { codeHash, sameHash, sixDigits } from './security.ts';

export interface CodeSender {
  id: CodeKind;
  /** Какой контакт подтверждают кодом, который пришёл этим способом. Не задан: адрес модуль знает сам, например привязанный Телеграм. */
  contact?: ContactKind;
  /** Для людей, через mark(). */
  name: string;
  /** Настроен ли способ: указан сервис, подключён ящик или бот. Временный сбой связи это не «не готов». */
  ready: (db: Db) => Promise<boolean>;
  /** Куда отправить код этому сотруднику. Только подтверждённый адрес; null: его нет. */
  addressOf: (db: Db, user: { id: string }) => Promise<string | null>;
  /** text: готовая фраза с кодом на языке человека. Ошибку AppError человек увидит. Код нельзя записывать ни в журнал, ни в очередь. */
  send: (sql: Sql, to: { address: string; code: string; text: string }) => Promise<void>;
}
const senders = new Map<CodeKind, CodeSender>();
/** Повторный вызов с тем же id заменяет прошлый. */
export const registerCodeSender = (s: CodeSender): void => void senders.set(s.id, s);
export const getSender = (id: string): CodeSender | undefined => senders.get(id as CodeKind);
export async function readySenders(db: Db): Promise<CodeSender[]> {
  const out: CodeSender[] = [];
  for (const s of senders.values()) if (await s.ready(db)) out.push(s);
  return out;
}
/** Подтверждённая почта или телефон сотрудника. */
export async function contactOf(db: Db, userId: string, kind: ContactKind): Promise<string | null> {
  const [c] = await db<{ value: string }[]>`select value from signin_contacts where user_id = ${userId} and kind = ${kind}`;
  return c?.value ?? null;
}

// ——— Хранение ———

/** Столько действует значение, которое человек не набирает: его сверяет сама программа. */
const OWN_MINUTES = 5;

/** Приписка к коду в письме и в Телеграме: срок в ней тот, который выбрала компания. */
export async function codeNote(db: Db): Promise<string> {
  return tr('Код действует {n} {n|минуту|минуты|минут}. Если вы его не запрашивали, ничего делать не нужно.', { n: await choiceOf(db, 'codeMinutes') });
}

/** Сколько минут живёт начатый вход. Не меньше присланного кода: иначе верный код пришёлся бы на уже закрытый вход. */
export const flowMinutes = async (db: Db): Promise<number> => Math.max(15, (await choiceOf(db, 'codeMinutes')) + 10);

/** Новый код вместо прежнего с тем же назначением. own: своё значение вместо шести цифр. Сколько код живёт и сколько раз в нём можно ошибиться, решает компания. */
export async function issueCode(db: Db, scope: string, data: unknown = null, own?: string): Promise<string> {
  const code = own ?? sixDigits();
  const minutes = own === undefined ? await choiceOf(db, 'codeMinutes') : OWN_MINUTES;
  await db`insert into signin_codes (scope, hash, data, expires_at) values (${scope}, ${codeHash(scope, code)}, ${db.json(data as never)}, now() + make_interval(mins => ${minutes}))
    on conflict (scope) do update set hash = excluded.hash, data = excluded.data, tries = 0, expires_at = excluded.expires_at`;
  return code;
}
/**
 * Проверяет код и сразу гасит его. null: не подошёл, устарел или кончились попытки.
 * Вызывать вне транзакции: её отмена вернула бы потраченную попытку.
 */
export async function takeCode<T = unknown>(sql: Sql, scope: string, code: string): Promise<{ data: T } | null> {
  const [c] = await sql<{ hash: Buffer }[]>`update signin_codes set tries = tries + 1 where scope = ${scope} and expires_at > now() and tries < ${await choiceOf(sql, 'codeTries')} returning hash`;
  if (!c || !sameHash(c.hash, codeHash(scope, code))) return null;
  const [mine] = await sql<{ data: T }[]>`delete from signin_codes where scope = ${scope} and hash = ${c.hash} returning data`;
  return mine ?? null;
}

// ——— Отправка без ожидания ———

const busy = new Set<Promise<void>>();
/** Отправка, которой не ждёт ответ: по его времени нельзя понять, есть ли такой сотрудник. */
export function sendLater(work: () => Promise<void>): void {
  const p: Promise<void> = work()
    .catch((e) => console.error(tr('Код для входа не отправлен:'), e instanceof Error ? e.message : tr('неизвестная ошибка')))
    .finally(() => busy.delete(p));
  busy.add(p);
}
/** Ждёт все начатые отправки: нужна тестам и остановке сервера. */
export const codesIdle = async (): Promise<void> => void (await Promise.all(busy));
