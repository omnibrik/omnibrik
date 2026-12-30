// Выбор основной валюты. Первый возможен всегда: деньги могли ходить и до него, тогда прошлое входит в итоги сразу.
// Сменить выбранную можно, пока денег ещё не было: все итоги, ведомости и комиссии посчитаны от неё.
import { tr } from '@crm/shared/i18n';
import { findRate } from '@crm/shared/money';
import { bad, conflict } from '../../core/errors.ts';
import { emit } from '../../core/events.ts';
import { fillMain } from '../../core/ledger.ts';
import { rateBook } from '../../core/rates.ts';
import type { Db } from '../../db.ts';
import { rescalePlain } from './plain-sums.ts';

/** Курсы хранятся к основной валюте. Последние пересчитываются через курс новой, прежние больше ничего не считают. */
async function turnRates(tx: Db, before: string, next: string): Promise<void> {
  const book = rateBook();
  const last = await tx<{ set_id: string; code: string; at: Date; created_by: string | null; source: string | null; as_of: string | null; checked_at: Date | null }[]>`
    select * from (select distinct on (set_id, code) set_id, code, rate, at, created_by, source, as_of, checked_at from rates order by set_id, code, at desc) q where rate is not null`;
  const turned = last.flatMap((r) => {
    // Курс самой новой валюты становится курсом прежней.
    const code = r.code === next ? before : r.code;
    const rate = findRate(book, code, next, r.set_id);
    if (rate) return [{ ...r, code, rate: Number(rate.toPrecision(15)) }];
    if (!r.source) throw bad(tr('Нет курса {next} к {before}, поэтому курсы, которые вы ввели, не пересчитать. Сначала введите его в разделе «Финансы», «Курсы»', { next, before }));
    return [];
  });
  await tx`delete from rates`;
  await tx`delete from rate_doubts`;
  for (const r of turned) await tx`insert into rates ${tx(r)} on conflict do nothing`;
}

/** before: что было. Возвращает его же; null: валюту выбрали впервые. */
export async function chooseMain(tx: Db, next: string): Promise<{ before: string | null; same: boolean }> {
  // Новые операции, начисления и курсы ждут, пока валюта меняется.
  await tx`lock table operations, accruals, rates in share row exclusive mode`;
  const [old] = await tx<{ value: string | null }[]>`select value from settings where key = 'currency' for update`;
  const before = old?.value ?? null;
  if (before === next) return { before, same: true };
  if (before) {
    const [has] = await tx`select exists (select 1 from operations) as operations, exists (select 1 from accruals) or exists (select 1 from advances) or exists (select 1 from payroll_items) as accruals`;
    const why = [has.operations && tr('операции'), has.accruals && tr('начисления')].filter(Boolean).join(', ');
    if (why) throw conflict(tr('Основную валюту уже не сменить: в системе есть {why}. Отчёт можно смотреть в любой валюте, она выбирается в его настройках', { why }));
  }
  // Счета из начального наполнения и шаблонов ждали этого выбора. Счёт, которому валюту выбрал человек, и счёт с деньгами остаются при своей.
  const waiting = before ? [] : await tx<{ id: string }[]>`select id from accounts a where opening = 0 and currency <> ${next} and not exists (select 1 from operations where a.id in (account_id, to_account_id))
    and not exists (select 1 from audit_log l where l.entity = 'account' and l.entity_id = a.id::text and coalesce(l.data->>'currency', l.data->'after'->>'currency') is not null) for update`;
  await rescalePlain(tx, before, next, new Set(waiting.map((a) => a.id)));
  if (before) await turnRates(tx, before, next);
  await tx`insert into settings (key, value) values ('currency', ${tx.json(next)}) on conflict (key) do update set value = excluded.value`;
  await tx`update accounts set currency = ${next} where id = any(${waiting.map((a) => a.id)}::uuid[])`;
  await tx`update accounts set opening_main = case when opening = 0 then 0 when currency = ${next} then opening end`;
  return { before, same: false };
}
/** Прошлое после первого выбора: операции за все месяцы и суммы закрытых заявок. */
export async function countPast(tx: Db, next: string): Promise<void> {
  await fillMain(tx, null, { main: next, closed: true });
  await emit(tx, 'main_chosen', { first: true });
}
