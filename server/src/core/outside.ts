// Единственная дверь наружу. Через неё проходит всё, что CRM отправляет: запросы в сервисы, письма, SMS, сообщения клиентам, веб-хуки, ИИ.
//   await outside(sql, { kind: 'telegram', to: chat, title: tr('Уведомление'), body: text }, () => callTelegram(…), () => ({ messageId: null }))
// В рабочей системе это просто вызов отправки. В пробной копии отправка не вызывается: содержимое попадает в список «Что было бы отправлено», а вместо ответа идёт пример или то, что вписал человек.
// То, что только читает чужое (почта, опрос бота, курсы), в копии не работает: в проверке по времени if (config.sandbox) return, в остальных местах needOutside().
// Дверь нельзя забыть: соединение мимо неё в копии обрывает core/outside-lock.ts.
import type { FieldDef, Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { currencyList, mainCurrency } from '@crm/shared/money';
import type { ExitAsk, ExitKind } from '@crm/shared/sandbox';
import { config } from '../config.ts';
import type { Db } from '../db.ts';
import { AppError, bad, conflict, missing } from './errors.ts';
import { push } from './events.ts';
import { lockOutside } from './outside-lock.ts';

if (config.sandbox) lockOutside();

export interface Exit {
  kind: ExitKind;
  /** Куда: адрес сервиса, телефон, почта. */
  to: string;
  /** Что это: название шага, тема письма. */
  title?: string;
  /** Содержимое, которое ушло бы. Ключи и пароли замени точками. */
  body?: string;
  requestId?: string | null;
  /** Чего ждут в ответ. Есть, даже пустое: человек может вписать ответ сам или сказать, что сервис отказал. */
  ask?: ExitAsk[];
  /** id дела в таблице timers. С ним копия умеет ждать ответа человека: outside бросит Waits, дело уже отложено, а с ответом его разбудят. */
  timer?: number;
  /** Чем похожи запросы, на которые отвечают одинаково: например, процесс и шаг. */
  place?: string;
  /** Кому пишем (contacts.id): за этого клиента можно будет ответить. */
  contactId?: string | null;
}
/** Ответа ещё нет, его впишет человек. Поймав эту ошибку, дело оставляют как есть. */
export class Waits extends AppError {
  constructor() {
    super(409, 'waits', tr('Пробная копия ждёт, пока вы впишете ответ сервиса'));
  }
}

/** Пример вместо ответа сервиса: такое значение мог бы вписать человек. */
export function example(f: FieldDef): Json {
  switch (f.type) {
    case 'number': return '1';
    case 'money': return '1000';
    case 'date': return '2026-01-15';
    case 'datetime': return '2026-01-15T10:00:00.000Z';
    case 'bool': return tr('да');
    case 'list': return f.options?.[0]?.label ?? '';
    case 'multi': return f.options?.slice(0, 1).map((o) => o.label) ?? [];
    case 'phone': return '+12025550123';
    case 'email': return 'primer@example.com';
    case 'url': return 'https://example.com';
    case 'currency': return mainCurrency() || currencyList()[0]?.code || '';
    default: return tr('Пример: {name}', { name: f.name });
  }
}

/** Для того, что без настоящей связи не имеет смысла: проверить ключ, войти в сервис, прочитать почту. */
export function needOutside(): void {
  if (config.sandbox) throw bad('В пробной копии наружу ничего не отправляется');
}

/**
 * send: настоящая отправка. reply: ответ для пробной копии из значений, которые перечислены в ask.
 * Вызывать вне транзакции, как и саму отправку. exit можно передать функцией, если собирать описание дорого: в рабочей системе её не вызовут.
 */
export async function outside<T>(db: Db, exit: Exit | (() => Exit | Promise<Exit>), send: () => Promise<T>, reply: (values: Record<string, Json>) => T): Promise<T> {
  if (!config.sandbox) return send();
  const x = typeof exit === 'function' ? await exit() : exit;
  const place = x.place ?? `${x.kind}:${x.to}`;
  const examples = Object.fromEntries((x.ask ?? []).map((a) => [a.id, a.example]));
  type Given = { answer: Record<string, Json> | null; error: string | null };
  const back = (g: Given): T => {
    if (g.error !== null) throw bad(g.error);
    return reply({ ...examples, ...g.answer });
  };
  if (x.timer !== undefined) {
    const [old] = await db<(Given & { state: string })[]>`select answer, error, state from outside_log where timer_id = ${x.timer} order by id desc limit 1`;
    if (old?.state === 'answered') return back(old);
    if (old?.state === 'waiting') return putOff(db, x.timer);
  }
  const [kept] = x.ask ? await db<Given[]>`select answer, error from outside_answers where place = ${place}` : [];
  const [mode] = x.ask && x.timer !== undefined && !kept ? await db`select 1 from settings where key = 'sandbox' and value ->> 'answers' = 'wait'` : [];
  await db`insert into outside_log ${db({
    kind: x.kind, target: x.to.slice(0, 2000), title: (x.title ?? '').slice(0, 500), body: (x.body ?? '').slice(0, 50_000), request_id: x.requestId ?? null, timer_id: x.timer ?? null, place,
    ask: db.json((x.ask ?? []) as never), state: kept ? 'answered' : mode ? 'waiting' : x.ask ? 'example' : 'shown', answer: kept ? db.json(kept.answer as never) : null, error: kept?.error ?? null, contact_id: x.contactId ?? null,
  })}`;
  push('all', 'copy');
  if (mode) return putOff(db, x.timer!);
  return back(kept ?? { answer: null, error: null });
}
async function putOff(db: Db, timer: number): Promise<never> {
  // Отметка started означала бы, что запрос уже мог дойти до сервиса.
  await db`update timers set fire_at = '9999-01-01', payload = payload - 'started' where id = ${timer} and done_at is null`;
  throw new Waits();
}

/** Человек отвечает за сервис. keep: отвечать так же и на следующие такие запросы. */
export async function answerOutside(tx: Db, id: number, a: { values: Record<string, Json>; error: string | null; keep: boolean }): Promise<void> {
  const [x] = await tx<{ state: string; ask: ExitAsk[]; place: string; timer_id: number | null }[]>`select state, ask, place, timer_id from outside_log where id = ${id} for update`;
  if (!x) throw missing('Такой записи нет');
  if (x.state === 'shown') throw bad('На это ответа никто не ждёт');
  if (x.state !== 'waiting' && !a.keep) throw conflict('Процесс уже пошёл дальше. Этот ответ можно запомнить для следующих таких же запросов');
  const odd = Object.keys(a.values).find((k) => !x.ask.some((f) => f.id === k));
  if (odd) throw bad(tr('Процесс не спрашивал «{name}»', { name: odd }));
  if (x.state === 'waiting') {
    await tx`update outside_log set state = 'answered', answer = ${tx.json(a.values as never)}, error = ${a.error} where id = ${id}`;
    await tx`update timers set fire_at = now() where id = ${x.timer_id} and done_at is null`;
  }
  if (a.keep) await tx`insert into outside_answers (place, answer, error) values (${x.place}, ${tx.json(a.values as never)}, ${a.error}) on conflict (place) do update set answer = excluded.answer, error = excluded.error, at = now()`;
}
