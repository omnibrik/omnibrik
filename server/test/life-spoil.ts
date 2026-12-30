// Сверка чего-то стоит, только если замечает поломку. Здесь базу портят нарочно, каждый раз в транзакции, которую потом отменяют.
import type { World } from './life-world.ts';
import { books, compare } from './life-checks.ts';

type Sql = World['L']['sql'];
const SPOILS: [name: string, sees: RegExp, spoil: (sql: Sql, w: World) => Promise<{ count: number | null }>][] = [
  ['операция заявки проведена дважды', /шагов с деньгами/, (sql) => sql`insert into operations (kind, date, account_id, amount, category_id, request_id, created_by, comment) select kind, date, account_id, amount, category_id, request_id, created_by, comment from operations where request_id is not null and kind <> 'transfer' limit 1`],
  ['операция человека проведена дважды', /дело ⟦op#/, (sql) => sql`insert into operations (kind, date, account_id, to_account_id, amount, to_amount, category_id, created_by, comment) select kind, date, account_id, to_account_id, amount, to_amount, category_id, created_by, comment from operations where comment ~ '⟦op#' limit 1`],
  ['счёт показывает не то', /на экране/, (sql) => sql`update operations set amount = amount + 1 where id = (select id from operations where cancelled_at is null and kind = 'income' limit 1)`],
  ['закрытый месяц изменили', /закрытый месяц .* изменился/, async (sql, w) => {
    // Месяц закрывают здесь же, запоминают и отменяют в нём одну операцию.
    const done = await sql`insert into closed_months (month) select date_trunc('month', date)::date from operations where cancelled_at is null order by date limit 1 on conflict do nothing`;
    await books(w);
    const spoiled = await sql`update operations set cancelled_at = now() where id = (select o.id from operations o join closed_months c on c.month = date_trunc('month', o.date)::date where o.cancelled_at is null limit 1)`;
    return { count: spoiled.count || done.count };
  }],
  ['задача пропала', /дела и срока для неё нет/, (sql) => sql`update tasks set status = 'cancelled' where id = (select id from tasks where status = 'open' limit 1)`],
  ['срок пропал', /дела и срока для неё нет/, (sql) => sql`update timers set done_at = now() where id = (select id from timers where done_at is null and kind in ('time', 'answer') limit 1)`],
  ['задача у закрытой заявки', /у закрытой заявки .* открыта задача/, (sql) => sql`update tasks set status = 'open' where id = (select t.id from tasks t join requests r on r.id = t.request_id where r.status not in ('active', 'error') limit 1)`],
  ['строка не вернулась', /осталась выданная строка/, (sql) => sql`update issued_rows set status = 'active' where id = (select i.id from issued_rows i join requests r on r.id = i.request_id where r.status not in ('active', 'error') and not exists (select 1 from issued_rows x where x.row_id = i.row_id and x.status = 'active') limit 1)`],
  ['остаток сбился', /остаток товара/, (sql, w) => sql`update rows set data = jsonb_set(data, '{sk_left}', to_jsonb((data ->> 'sk_left')::numeric + 1)) where id = (select id from rows where base_id = ${w.id['bases.stock_goods']} limit 1)`],
  ['событие выброшено', /событие .* проба/, (sql) => sql`insert into outbox (kind, payload, done_at, error) values ('проба', '{}', now(), 'сломалось')`],
  ['закрытие заявки не посчитано', /событие о закрытии потерялось/, (sql) => sql`with old as (update requests set finished_at = now() - interval '2 hours' where id = (select id from requests where status = 'done' limit 1) returning id) delete from counted_requests using old where request_id = old.id`],
  ['расписание сработало дважды', /процесс nightly начался/, async (sql, w) => {
    // Обычный день: в день смены пояса и после прыжка часов лишний запуск бывает законным.
    const list = await sql<{ id: string; at: Date }[]>`select id, created_at as at from requests where process_id = ${w.id['processes.nightly']}`;
    const day = list.find((x) => !w.shifted.has(w.dayOf(x.at))) ?? list[0];
    return sql`insert into requests (process_id, version, title, status, state, created_at, finished_at) select process_id, version, title, status, state, created_at, finished_at from requests cross join generate_series(1, 2) where id = ${day?.id ?? null}`;
  }],
  ['время занято дважды', /записаны двое/, (sql) => sql`insert into slot_bookings (spot, starts_at, ends_at, minutes, row_id, row_field) select spot, starts_at + interval '1 minute', ends_at, 119, (select id from rows limit 1), 'проба' from slot_bookings limit 1`],
];

/** Какие поломки сверка пропустила. */
export async function blind(w: World): Promise<string[]> {
  const { sql } = w.L;
  const out: string[] = [];
  const kept = w.problems;
  for (const [name, sees, spoil] of SPOILS) {
    w.problems = [];
    await sql.unsafe('begin');
    try {
      const { count } = await spoil(sql, w);
      if (!count) { out.push(`${name}: портить нечего`); continue; }
      await compare(w);
      if (!w.problems.some((p) => sees.test(p))) out.push(`${name}: не замечено, а найдено ${JSON.stringify(w.problems).slice(0, 300)}`);
    } catch (e) {
      out.push(`${name}: ${(e as Error).message}`);
    } finally {
      await sql.unsafe('rollback');
    }
  }
  w.problems = kept;
  return out;
}
