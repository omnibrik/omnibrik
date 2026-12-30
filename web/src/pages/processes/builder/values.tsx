// Значения из заявки: выбор, тексты с подстановками, формулы.
import { Braces, ChevronDown, X } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { unlimited } from '@crm/shared/choose';
import { calc, exprError, ExprError, exprRefs, exprIn, FUNCTIONS, wordOf } from '@crm/shared/expr';
import { kindOf, toHuman, type FieldDef, type FieldType, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { currencyOf, toMinor } from '@crm/shared/money';
import type { Operand, Ref } from '@crm/shared/process';
import { VALUE_GROUPS, type ValueGroup, type ValueInfo } from '@crm/shared/values';
import { FieldInput } from '../../../ui/fields';
import { IconButton, Select } from '../../../ui/kit';
import { useRates } from '../model/context';
import { valueText } from '../model/text';
import { toNames, toRefs, type TokenKind } from '../model/tokens';
import { useCtx } from './context';

const GROUPS = Object.keys(VALUE_GROUPS) as ValueGroup[];

/** Значения подходящих типов. Те, что появятся только на следующих шагах, помечены. */
function useValues(types?: FieldType[]) {
  const { usable, later } = useCtx();
  return useMemo(() => {
    const type = kindOf;
    return usable.filter((v) => !types || types.includes(type(v.field))).map((v) => ({ ...v, later: later(v) }));
  }, [usable, later, types?.join()]);
}

/** Общее окно выбора значения с группами и поиском. */
export function ValueMenu({ types, onPick, extra = [], children }: { types?: FieldType[]; onPick: (v: { ref: Ref; name: string }) => void; extra?: { ref: string; name: string }[]; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const values = useValues(types);
  const words = text.trim().toLowerCase();
  const shown = values.filter((v) => !words || v.field.name.toLowerCase().includes(words));
  const pick = (ref: string, name: string) => {
    setOpen(false);
    setText('');
    onPick({ ref, name });
  };
  const item = (ref: string, name: string, hint?: string) => (
    <button key={ref} type="button" className="menu-item" onClick={() => pick(ref, name)}>
      <span>
        {name}
        {hint && <small>{hint}</small>}
      </span>
    </button>
  );
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="menu picker-menu value-menu" align="start" sideOffset={4} collisionPadding={8}>
          <input className="input" placeholder={tr('Найти значение')} aria-label={tr('Найти значение')} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && shown[0]) { e.preventDefault(); pick(shown[0].ref, shown[0].field.name); } }} />
          <div className="picker-list">
            {extra.map((x) => item(x.ref, x.name))}
            {GROUPS.map((g) => {
              const list = shown.filter((v) => v.group === g);
              return list.length > 0 && (
                <section key={g} aria-label={VALUE_GROUPS[g]}>
                  <h4>{VALUE_GROUPS[g]}</h4>
                  {list.map((v) => item(v.ref, v.field.name, v.later ? tr('заполнится позже этого шага') : undefined))}
                </section>
              );
            })}
            {!shown.length && !extra.length && <p className="hint pad">{words ? tr('Ничего не нашлось') : tr('Подходящих значений пока нет. Добавьте поле в форму запуска или в прошлый шаг')}</p>}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Одно значение из заявки: исполнитель, дата, сумма. */
export function RefField({ value, onChange, types, label, placeholder = tr('Выберите значение') }: { value: Ref | null; onChange: (ref: Ref) => void; types?: FieldType[]; label: string; placeholder?: string }) {
  const { ctx } = useCtx();
  return (
    <ValueMenu types={types} onPick={(v) => onChange(v.ref)}>
      <button type="button" className="input select" aria-label={label} data-empty={value ? undefined : true}>
        <span>{value ? (ctx.field(value)?.name ?? tr('Поле удалено, выберите другое')) : placeholder}</span>
        <ChevronDown size={16} className="select-arrow" />
      </button>
    </ValueMenu>
  );
}

function useTokens(value: string, onChange: (v: string) => void, kind: TokenKind) {
  const { ctx } = useCtx();
  const box = useRef<HTMLTextAreaElement>(null);
  const [first] = useState(value);
  // Чужую формулу показываем словами языка читающего, а свою, как только он начал её менять, ровно как он пишет.
  const own = toNames(value, ctx.values, kind);
  const shown = kind === 'expr' && value === first ? exprIn(own) : own;
  const put = (text: string, back = 0) => {
    const el = box.current;
    const [from, to] = el ? [el.selectionStart, el.selectionEnd] : [shown.length, shown.length];
    onChange(toRefs(shown.slice(0, from) + text + shown.slice(to), ctx.values, kind));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(from + text.length - back, from + text.length - back);
    });
  };
  const props = {
    ref: box, value: shown, spellCheck: kind === 'text',
    onChange: (e: { target: { value: string } }) => onChange(toRefs(e.target.value, ctx.values, kind)),
    onBlur: () => {
      const clean = toRefs(shown, ctx.values, kind, true);
      if (clean !== value && (kind === 'text' || value !== first)) onChange(clean);
    },
  };
  return { props, put };
}

/** Текст, в который можно вставить значения из заявки. */
export function TemplateField({ value, onChange, label, placeholder, rows = 2, secret, types }: { value: string; onChange: (v: string) => void; label: string; placeholder?: string; rows?: number; secret?: boolean; types?: FieldType[] }) {
  const { props, put } = useTokens(value, onChange, 'text');
  return (
    <div className="template">
      <textarea className="input" rows={rows} aria-label={label} placeholder={placeholder} {...props} />
      <ValueMenu types={types} extra={secret ? [{ ref: 'secret', name: tr('Секрет') }] : []} onPick={(v) => put(`{${v.name}}`)}>
        <button type="button" className="add"><Braces size={14} /> {tr('Вставить значение')}</button>
      </ValueMenu>
    </div>
  );
}

const SAMPLE: Partial<Record<FieldType, Json>> = { number: 10, date: '2026-12-29', datetime: '2026-12-29T10:00:00Z', bool: true, currency: 'USD', list: tr('вариант'), multi: tr('вариант') };

/** Формула с названиями полей, проверкой на лету и результатом на примере. */
export function ExprField({ value, onChange, label, result }: { value: string; onChange: (v: string) => void; label: string; result?: FieldDef }) {
  const { ctx } = useCtx();
  const env = useRates();
  const { props, put } = useTokens(value, onChange, 'expr');
  const [help, setHelp] = useState(false);
  const state = useMemo((): { error?: string; sample?: string } => {
    if (!value.trim()) return {};
    const wrong = exprError(value);
    if (wrong) return { error: wrong };
    const missing = exprRefs(value).find((r) => !ctx.field(r));
    if (missing) return { error: missing.includes('.') ? tr('В формуле есть поле, которого уже нет') : tr('Нет поля «{missing}»', { missing }) };
    const near: RowData = Object.fromEntries(ctx.values.filter((v) => v.field.type === 'currency').map((v) => [v.ref, 'USD']));
    const sample = (ref: string): Json => {
      const f = ctx.field(ref)!;
      const type = kindOf(f);
      return type === 'money' ? 1000 : (SAMPLE[type] ?? toHuman(f, tr('пример')));
    };
    try {
      const out = calc(value, sample, undefined, { rate: (a, b, s) => env.rate?.(a, b, s) ?? 1 });
      const stored = result?.type === 'money' && typeof out === 'number' ? toMinor(out, currencyOf(result, near)) : out;
      const names = exprRefs(value).map((r) => `${ctx.field(r)!.name} = ${sample(r)}`);
      return { sample: `${names.length ? tr('Если {list}, получится', { list: names.join(', ') }) : tr('Получится')} ${valueText(ctx, result, stored, near)}` };
    } catch (e) {
      if (e instanceof ExprError) return { error: e.message };
      throw e;
    }
  }, [value, ctx, env, result]);
  return (
    <div className="template">
      <textarea className="input formula" rows={2} aria-label={label} aria-invalid={!!state.error || undefined} placeholder={tr('Например, {Сумма} * 2%')} {...props} />
      {state.error && <small className="form-error" role="alert">{state.error}</small>}
      {state.sample && <small className="hint">{state.sample}</small>}
      <div className="row">
        <ValueMenu onPick={(v) => put(`{${v.name}}`)}>
          <button type="button" className="add"><Braces size={14} /> {tr('Вставить значение')}</button>
        </ValueMenu>
        <button type="button" className="add" aria-expanded={help} onClick={() => setHelp(!help)}>{tr('Функции')}</button>
      </div>
      {help && (
        <ul className="functions">
          {Object.entries(FUNCTIONS).map(([name, f]) => (
            <li key={name}>
              <button type="button" onClick={() => put(`${wordOf(name)}()`, f.args[1] ? 1 : 0)}>{f.about}</button>
            </li>
          ))}
          <li className="hint">{tr('Действия: + − * / ^ %, сравнение = <> > <, слова «и», «или», «не»')}</li>
        </ul>
      )}
    </div>
  );
}

type Way = 'value' | 'ref' | 'expr';
/** Значение настройки: своё, из заявки или по формуле. */
export function OperandField({ field, value, onChange, near, formula = true }: { field: FieldDef; value: Operand | null | undefined; onChange: (o: Operand) => void; /** Соседние постоянные значения: из них берётся валюта. */ near?: RowData; formula?: boolean }) {
  const saved: Way = !value ? 'value' : 'ref' in value ? 'ref' : 'expr' in value ? 'expr' : 'value';
  // Способ «из заявки» выбран, а само значение ещё нет.
  const [waiting, setWaiting] = useState(false);
  const way: Way = waiting ? 'ref' : saved;
  const types: FieldType[] | undefined =
    field.type === 'money' ? ['money', 'number'] : field.type === 'number' ? ['number', 'money'] : field.type === 'date' || field.type === 'datetime' ? ['date', 'datetime']
      : ['user', 'team', 'currency', 'file', 'link', 'bool'].includes(field.type) ? [field.type] : undefined;
  return (
    <div className="operand">
      {way === 'value' && <FieldInput field={{ ...unlimited(field), required: false }} value={value && 'value' in value ? value.value : null} data={near} onChange={(v) => onChange({ value: v })} />}
      {way === 'ref' && <RefField label={field.name} types={types} value={value && 'ref' in value ? value.ref : null} onChange={(ref) => { setWaiting(false); onChange({ ref }); }} />}
      {way === 'expr' && <ExprField label={field.name} result={field} value={value && 'expr' in value ? value.expr : ''} onChange={(expr) => onChange({ expr })} />}
      <Select label={tr('Откуда взять: {name}', { name: field.name })} value={way}
        options={[{ value: 'value', label: tr('Своё значение') }, { value: 'ref', label: tr('Из заявки') }, ...(formula ? [{ value: 'expr' as const, label: tr('По формуле') }] : [])]}
        onChange={(w: Way) => {
          setWaiting(w === 'ref');
          if (w === way) return;
          onChange(w === 'expr' ? { expr: value && 'ref' in value ? `{${value.ref}}` : '' } : { value: null });
        }} />
    </div>
  );
}

/** Список выбранных ссылок с крестиками. */
export function RefTags({ value, onChange }: { value: Ref[]; onChange: (v: Ref[]) => void }) {
  const { ctx } = useCtx();
  if (!value.length) return null;
  return (
    <ul className="tags">
      {value.map((ref) => (
        <li key={ref}>
          {ctx.field(ref)?.name ?? tr('Удалённое поле')}
          <IconButton label={tr('Убрать')} side="top" onClick={() => onChange(value.filter((x) => x !== ref))}><X size={13} /></IconButton>
        </li>
      ))}
    </ul>
  );
}
export type { ValueInfo };
