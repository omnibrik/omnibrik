// Подстановки в шаблоне: человек видит названия, {{Почта}}, а хранятся ссылки, {{row.email}}. Так же пишутся метки в файле Word.
import { Bold, Braces, ChevronDown, Italic, List } from 'lucide-react';
import { Popover } from 'radix-ui';
import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { kindOf, type FieldType } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { PAPER_GROUPS, paperValues, splitRef, type PaperDef, type PaperGroup, type PaperValue, type PaperWorld, type RowsOf } from '@crm/shared/papers';
import { IconButton } from '../../ui/kit';

const GROUPS = Object.keys(PAPER_GROUPS) as PaperGroup[];
/** Без поиска показываем начало длинного списка: за связями стоят сотни полей. */
const SHORT = 40;

interface Sheet {
  def: PaperDef;
  world: PaperWorld;
}
const Context = createContext<Sheet | null>(null);
export const SheetContext = Context.Provider;
export const useSheet = () => useContext(Context)!;

export const useValues = (item?: RowsOf, pages = false): PaperValue[] => {
  const { def, world } = useSheet();
  return useMemo(() => paperValues(def, world, { item, pages }), [def, world, item, pages]);
};

const same = (token: string) => {
  const { ref, format } = splitRef(token);
  return format ? `${ref}|${format}` : ref;
};
export const nameOf = (token: string, values: PaperValue[]): string | undefined => values.find((v) => v.ref === same(token))?.field.name;
const LOST = /^(row|data|step|req|our|doc|item|table|page)\./;
export const toNames = (stored: string, values: PaperValue[]): string =>
  stored.replace(/\{\{([^{}]+)\}\}/g, (whole, token: string) => { const name = nameOf(token, values); return name ? `{{${name}}}` : LOST.test(token.trim()) ? `{{?${token.trim()}}}` : whole; });
/** loose: не различать большие и маленькие буквы. Во время набора нельзя, иначе прыгает курсор. */
export function toRefs(shown: string, values: PaperValue[], loose = false): string {
  const norm = (s: string) => (loose ? s.trim().toLowerCase() : s);
  return shown.replace(/\{\{([^{}]+)\}\}/g, (whole, name: string) => { const ref = name.startsWith('?') ? name.slice(1) : values.find((v) => norm(v.field.name) === norm(name))?.ref; return ref ? `{{${ref}}}` : whole; });
}

export function ValueMenu({ values, types, onPick, children }: { values: PaperValue[]; types?: FieldType[]; onPick: (v: PaperValue) => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const words = text.trim().toLowerCase();
  const shown = values.filter((v) => (!types || types.includes(kindOf(v.field))) && (!words || v.field.name.toLowerCase().includes(words)));
  const pick = (v: PaperValue) => {
    setOpen(false);
    setText('');
    onPick(v);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="menu picker-menu paper-menu" align="start" sideOffset={4} collisionPadding={8}>
          <input className="input" placeholder={tr('Найти значение')} aria-label={tr('Найти значение')} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && shown[0]) { e.preventDefault(); pick(shown[0]); } }} />
          <div className="picker-list">
            {GROUPS.map((g) => {
              const list = shown.filter((v) => v.group === g);
              return list.length > 0 && (
                <section key={g} aria-label={tr(PAPER_GROUPS[g])}>
                  <h4>{tr(PAPER_GROUPS[g])}</h4>
                  {list.slice(0, SHORT).map((v) => <button key={v.ref} type="button" className="menu-item" onClick={() => pick(v)}><span>{v.field.name}</span></button>)}
                  {list.length > SHORT && <p className="hint pad">{tr('И ещё {n}: найдите по названию', { n: list.length - SHORT })}</p>}
                </section>
              );
            })}
            {!shown.length && <p className="hint pad">{words ? tr('Ничего не нашлось') : tr('Подходящих полей нет')}</p>}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Текст со значениями. rich: ещё и с форматированием. */
export function PaperText({ value, onChange, label, placeholder, rows = 1, item, pages, rich }: { value: string; onChange: (v: string) => void; label: string; placeholder?: string; rows?: number; item?: RowsOf; pages?: boolean; rich?: boolean }) {
  const values = useValues(item, pages);
  const box = useRef<HTMLTextAreaElement>(null);
  const shown = toNames(value, values);
  const put = (make: (picked: string) => { text: string; from: number; to: number }) => {
    const el = box.current;
    const [from, to] = el ? [el.selectionStart, el.selectionEnd] : [shown.length, shown.length];
    const next = make(shown.slice(from, to));
    onChange(toRefs(shown.slice(0, from) + next.text + shown.slice(to), values));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(from + next.from, from + next.to);
    });
  };
  const wrap = (mark: string) => put((picked) => ({ text: `${mark}${picked}${mark}`, from: mark.length, to: mark.length + picked.length }));
  const list = () => put((picked) => { const text = (picked || '').split('\n').map((l) => `- ${l}`).join('\n'); return { text, from: text.length, to: text.length }; });
  return (
    <div className="paper-text">
      <textarea ref={box} className="input" rows={rows} aria-label={label} placeholder={placeholder} value={shown} onChange={(e) => onChange(toRefs(e.target.value, values))}
        onBlur={() => { const clean = toRefs(shown, values, true); if (clean !== value) onChange(clean); }} />
      <div className="row">
        <ValueMenu values={values} onPick={(v) => put(() => { const text = `{{${v.field.name}}}`; return { text, from: text.length, to: text.length }; })}>
          <button type="button" className="add"><Braces size={14} /> {tr('Вставить значение')}</button>
        </ValueMenu>
        {rich && (
          <>
            <span className="grow" />
            <IconButton label={tr('Жирный')} side="top" onClick={() => wrap('**')}><Bold size={15} /></IconButton>
            <IconButton label={tr('Курсив')} side="top" onClick={() => wrap('_')}><Italic size={15} /></IconButton>
            <IconButton label={tr('Список')} side="top" onClick={list}><List size={15} /></IconButton>
          </>
        )}
      </div>
    </div>
  );
}

export function ValuePick({ value, onChange, types, label, placeholder }: { value: string | null; onChange: (ref: string) => void; types?: FieldType[]; label: string; placeholder: string }) {
  const values = useValues();
  return (
    <ValueMenu values={values} types={types} onPick={(v) => onChange(v.ref)}>
      <button type="button" className="input select" aria-label={label} data-empty={value ? undefined : true}>
        <span>{value ? (nameOf(value, values) ?? tr('Поле удалено, выберите другое')) : placeholder}</span>
        <ChevronDown size={16} className="select-arrow" />
      </button>
    </ValueMenu>
  );
}
