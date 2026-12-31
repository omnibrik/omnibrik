// Редактор условий: фильтры баз, выдача строк, ветки процессов, отчёты.
import { Plus, X } from 'lucide-react';
import { unlimited } from '@crm/shared/choose';
import { isDyn, isGroup, kindOf, MAX_SOON, needsValue, soonDays, sumShown, OPS, opsFor, opsOpen, type Condition, type FieldDef, type Filter, type Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { FieldInput } from './fields';
import { Chips, IconButton, NumberField, Picker, Select } from './kit';

let counter = 0;
const newId = () => `c${Date.now().toString(36)}${(++counter).toString(36)}`;
export const newCondition = (): Condition => ({ id: newId(), field: '', op: 'eq' });

export interface DynOption {
  /** Ссылка, которую поймёт сервер: data.x, row.x, me, my.team, today. */
  ref: string;
  label: string;
}

function ConditionRow({ value: c, near, fields, dyn, open, still, onChange, onRemove }: { value: Condition; near: Filter; fields: FieldDef[]; dyn: DynOption[]; open: boolean; still?: boolean; onChange: (c: Condition) => void; onRemove: () => void }) {
  const field = fields.find((f) => f.id === c.field);
  const ops = opsOpen(field, open).filter((o) => !still || o !== 'soon');
  const dynamic = isDyn(c.value) ? c.value.ref : null;
  // Искать по скрытому можно только целым значением, и пишет его сам человек: закрывать ввод точками незачем.
  const sum = field && sumShown(near, c, field);
  const typed = field && { ...unlimited(sum!.field), required: false, name: tr('Значение'), mask: undefined, slot: undefined, type: field.type === 'secret' ? ('text' as const) : kindOf(field) === 'multi' ? ('list' as const) : kindOf(sum!.field) };
  return (
    <div className="rule">
      <div className="rule-row">
        <Picker label={tr('Поле')} placeholder={tr('Поле')} value={c.field ? [c.field] : []} options={fields.map((f) => ({ value: f.id, label: f.name }))}
          onChange={([id]) => onChange({ id: c.id, field: id ?? '', op: opsFor(fields.find((f) => f.id === id))[0] })} />
        <IconButton label={tr('Убрать условие')} side="left" onClick={onRemove}>
          <X size={15} />
        </IconButton>
      </div>
      {field && (
        <div className="rule-row">
          <Select label={tr('Сравнение')} value={ops.includes(c.op) ? c.op : ops[0]} options={ops.map((o) => ({ value: o, label: OPS[o] }))}
            onChange={(op) => onChange({ ...c, op, value: op === 'in' ? [] : op === 'soon' ? 7 : c.op === 'in' || c.op === 'soon' ? undefined : c.value })} />
          {needsValue(c.op) && c.op !== 'soon' && dyn.length > 0 && (
            <Select label={tr('Откуда значение')} value={dynamic ?? '='} options={[{ value: '=', label: tr('Своё значение') }, ...dyn.map((x) => ({ value: x.ref, label: x.label }))]}
              onChange={(v) => onChange({ ...c, value: v === '=' ? undefined : { ref: v } })} />
          )}
        </div>
      )}
      {typed && needsValue(c.op) && dynamic === null && (
        c.op === 'soon' ? (
          <>
            <NumberField label={tr('Сколько дней')} value={soonDays(c.value) ?? 0} min={0} max={MAX_SOON} onChange={(value) => onChange({ ...c, value })} />
            <p className="hint">{tr('Считается с сегодняшнего дня. 0: только сегодня')}</p>
          </>
        ) : c.op === 'in' ? (
          <Chips options={(field.options ?? []).map((o) => ({ value: o.id, label: o.label, color: o.color }))} value={Array.isArray(c.value) ? c.value.map(String) : []} onChange={(v) => onChange({ ...c, value: v })} />
        ) : kindOf(field) === 'bool' ? (
          <Select label={tr('Значение')} value={c.value === true ? 'yes' : c.value === false ? 'no' : null} options={[{ value: 'yes', label: tr('Да') }, { value: 'no', label: tr('Нет') }]} onChange={(v) => onChange({ ...c, value: v === 'yes' })} />
        ) : (
          <FieldInput field={typed} value={sum!.value as Json | undefined} onChange={(v) => onChange({ ...c, value: v })} />
        )
      )}
    </div>
  );
}

/**
 * Число и деньги во время ввода хранятся строкой. Перед отправкой на сервер пропусти фильтр через cleanFilter.
 */
export function FilterEditor({ filter, fields, onChange, dyn = [], empty = tr('Условий нет: подходит всё'), nested, open = true, still }: {
  filter: Filter;
  fields: FieldDef[];
  onChange: (filter: Filter) => void;
  dyn?: DynOption[];
  empty?: string;
  nested?: boolean;
  /** false: скрытая часть этому человеку не открыта, по ней можно искать только целиком. */
  open?: boolean;
  /** Условие считают не каждый день: «ближайшие дни» в нём устарели бы. */
  still?: boolean;
}) {
  const set = (i: number, x: Condition | Filter) => onChange({ ...filter, items: filter.items.map((y, k) => (k === i ? x : y)) });
  const drop = (i: number) => onChange({ ...filter, items: filter.items.filter((_, k) => k !== i) });
  return (
    <div className="filter" data-nested={nested || undefined}>
      {!filter.items.length && <p className="hint">{empty}</p>}
      {filter.items.length > 1 && (
        <Select label={tr('Как сочетать условия')} value={filter.match} options={[{ value: 'all', label: tr('Должны выполниться все') }, { value: 'any', label: tr('Достаточно любого') }]} onChange={(match) => onChange({ ...filter, match })} />
      )}
      {filter.items.map((x, i) =>
        isGroup(x) ? (
          <div key={i} className="filter-group">
            <FilterEditor nested filter={x} fields={fields} dyn={dyn} open={open} still={still} onChange={(g) => (g.items.length ? set(i, g) : drop(i))} />
          </div>
        ) : (
          <ConditionRow key={x.id} value={x} near={filter} fields={fields} dyn={dyn} open={open} still={still} onChange={(c) => set(i, c)} onRemove={() => drop(i)} />
        ),
      )}
      <div className="row">
        <button type="button" className="add" onClick={() => onChange({ ...filter, items: [...filter.items, newCondition()] })}>
          <Plus size={15} /> {tr('Условие')}
        </button>
        {!nested && filter.items.length > 0 && (
          <button type="button" className="add" onClick={() => onChange({ ...filter, items: [...filter.items, { match: 'any', items: [newCondition(), newCondition()] }] })}>
            <Plus size={15} /> {tr('Группа')}
          </button>
        )}
      </div>
    </div>
  );
}
