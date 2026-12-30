// Суммы без указанной валюты. Они хранятся в минимальных единицах основной: у доллара 100 = 1,00, у иены 100 = 100.
// Когда у новой основной валюты другая точность, меняется запись, а не деньги: 1 500 остаётся 1 500.
import { isObj } from '@crm/shared/config/doc';
import { digitsOf } from '@crm/shared/money';
import type { ProcessDef } from '@crm/shared/process';
import { requestFields } from '@crm/shared/tree';
import { getAction } from '../../core/actions.ts';
import type { Db } from '../../db.ts';
import { isMoney } from '../motivation/rules.ts';

/** Где лежат условия и постоянные суммы. Документы настройки и шаблоны хранят суммы в основных единицах, их не трогаем. */
const SAVED = [['views', 'config'], ['reports', 'config'], ['webhooks', 'filter'], ['commission_rule_versions', 'def'], ['paper_versions', 'def']] as const;
const tail = (ref: string) => ref.slice(ref.lastIndexOf('.') + 1);

/** ids: денежные поля без своей валюты. accounts: счета, которые вместе с основной валютой перешли на неё. */
function scaler(k: number, ids: Set<string>, accounts: Set<string>) {
  const number = (v: unknown): unknown => (typeof v === 'number' ? Math.round(v * k) : Array.isArray(v) ? v.map(number) : v);
  /** Порог условия: рядом могла быть выбрана другая валюта, и её копейки не должны пропасть. */
  const bound = (v: unknown): unknown => (typeof v === 'number' ? Number((v * k).toPrecision(15)) : Array.isArray(v) ? v.map(bound) : v);
  /** { value: сумма }. Ссылки и формулы не меняются: в них валюта видна. */
  const operand = (v: unknown): unknown => (isObj(v) && 'value' in v ? { ...v, value: number(v.value) } : v);
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!isObj(v)) return v;
    const out: Record<string, unknown> = Object.fromEntries(Object.entries(v).map(([key, x]) => [key, walk(x)]));
    const field = typeof v.field === 'string' ? tail(v.field) : typeof v.fieldId === 'string' ? v.fieldId : null;
    if (field && ids.has(field)) {
      if ('value' in v) out.value = isObj(v.value) ? operand(v.value) : bound(v.value);
      if (isObj(v.min)) out.min = operand(v.min);
    }
    if (v.type === 'money' && !v.currency && v.default) out.default = operand(v.default);
    const fixed = (x: unknown) => isObj(x) && typeof x.value === 'string';
    const own = !v.currency && typeof v.accountId === 'string' && v.op !== 'accrual' && !accounts.has(v.accountId);
    if (v.kind === 'money' && !fixed(v.currency) && !own) out.amount = operand(v.amount);
    if (v.kind === 'convert' && !fixed(v.from)) out.amount = operand(v.amount);
    if (v.kind === 'action' && typeof v.action === 'string' && isObj(v.inputs)) {
      const plain = new Set(getAction(v.action)?.inputs.filter((f) => isMoney(f) && !f.currency).map((f) => f.id));
      out.inputs = Object.fromEntries(Object.entries(v.inputs).map(([key, x]) => [key, plain.has(key) ? operand(x) : x]));
    }
    return out;
  };
  return walk;
}

/** Переписывает все суммы без валюты под точность новой основной. Вызывать до смены основной валюты. */
export async function rescalePlain(tx: Db, from: string | null, to: string, accounts: Set<string>): Promise<void> {
  const power = digitsOf(to) - digitsOf(from);
  if (!power) return;
  // Пока суммы переписываются, новых быть не должно: их записали бы со старой точностью.
  await tx`lock table rows, requests, processes, process_versions, budgets in share row exclusive mode`;
  const k = 10 ** power;
  const scaled = (v: unknown) => tx`round((${v as never})::numeric * ${String(k)}::numeric)`;

  const fields = await tx<{ id: string; base_id: string; near: string | null }[]>`select id, base_id, config->>'currencyField' as near from fields where (type = 'money' or config->>'resultType' = 'money') and config->>'currency' is null`;
  for (const f of fields) {
    await tx`update rows set data = jsonb_set(data, array[${f.id}], to_jsonb(${scaled(tx`data->>${f.id}`)})) where base_id = ${f.base_id} and jsonb_typeof(data->${f.id}) = 'number' and coalesce(data->>${f.near}, '') = ''`;
    // У поля с валютой в соседней графе неизвестно, какой она была в тот день.
    if (f.near) continue;
    const side = (i: number) => tx`case when jsonb_typeof(h.changes->${f.id}->${i}::int) = 'number' then to_jsonb(${scaled(tx`h.changes->${f.id}->>${i}::int`)}) else h.changes->${f.id}->${i}::int end`;
    await tx`update row_history h set changes = jsonb_set(h.changes, array[${f.id}], jsonb_build_array(${side(0)}, ${side(1)})) from rows r where r.id = h.row_id and r.base_id = ${f.base_id} and jsonb_typeof(h.changes->${f.id}) = 'array'`;
  }

  const plain = (def: ProcessDef) => requestFields(def).filter((f) => isMoney(f) && !f.currency);
  const versions = await tx<{ id: string; version: number; def: ProcessDef }[]>`select process_id as id, version, def from process_versions`;
  const drafts = await tx<{ id: string; draft: ProcessDef }[]>`select id, draft from processes`;
  const [base, every] = [new Set(fields.map((f) => f.id)), new Set(fields.map((f) => f.id))];
  const renew = (def: ProcessDef) => scaler(k, new Set([...base, ...plain(def).map((f) => f.id)]), accounts)(def) as ProcessDef;
  for (const v of versions) {
    for (const f of plain(v.def)) {
      every.add(f.id);
      await tx`update requests set data = jsonb_set(data, array[${f.id}], to_jsonb(${scaled(tx`data->>${f.id}`)})) where process_id = ${v.id} and version = ${v.version} and jsonb_typeof(data->${f.id}) = 'number' and coalesce(data->>${f.currencyField ?? null}, '') = ''`;
    }
    const next = renew(v.def);
    if (JSON.stringify(next) !== JSON.stringify(v.def)) await tx`update process_versions set def = ${tx.json(next as never)} where process_id = ${v.id} and version = ${v.version}`;
  }
  for (const p of drafts) {
    const next = renew(p.draft);
    // Открытый в другой вкладке черновик со старыми суммами сохранить уже нельзя.
    if (JSON.stringify(next) !== JSON.stringify(p.draft)) await tx`update processes set draft = ${tx.json(next as never)}, draft_rev = draft_rev + 1 where id = ${p.id}`;
  }
  const walk = scaler(k, every, accounts);
  for (const [table, column] of SAVED) {
    for (const r of await tx`select ctid::text as at, ${tx(column)} as saved from ${tx(table)} where ${tx(column)} is not null for update`) {
      const next = walk(r.saved);
      if (JSON.stringify(next) !== JSON.stringify(r.saved)) await tx`update ${tx(table)} set ${tx(column)} = ${tx.json(next as never)} where ctid = ${r.at}::tid`;
    }
  }
  await tx`update accruals set amount = ${scaled(tx`amount`)} where currency is null and ${scaled(tx`amount`)} <> 0`;
  await tx`update budgets set amount = ${scaled(tx`amount`)}`;
}
