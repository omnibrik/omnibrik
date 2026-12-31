// Конструктор полей: формы шагов, форма запуска, результаты расчётов и запросов.
import { ArrowDown, ArrowUp, ChevronDown, Plus, Trash2, X } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useState } from 'react';
import { Link } from 'wouter';
import type { AccessRow } from '@crm/shared/builder';
import { COMPUTED, FIELD_TYPES, PICKS, type FieldDef, type FieldType, type ListOption } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { Executor, FormField } from '@crm/shared/process';
import { newSlot, newStay, SLOT_NAME, STAY_NAME } from '@crm/shared/slots';
import { requestFields } from '@crm/shared/tree';
import { useGet } from '../../../app/api';
import { useCan, useDirectory } from '../../../app/session';
import { OutsideRowsChoice, PeopleChoice, RowsChoice } from '../../../ui/ChoiceEditor';
import { ColorPicker, IconButton, Picker, Select, TextField, Toggle } from '../../../ui/kit';
import { SlotEditor } from '../../../ui/SlotEditor';
import { StayEditor } from '../../../ui/StayEditor';
import { WhenEditor } from '../../../ui/WhenEditor';
import { cannotSee, type BaseGrantRow } from '../model/access';
import { newField, uid, usesOf } from '../model/edit';
import { useStore } from '../store';
import { useCtx } from './context';
import { MaskEditor } from '../../bases/MaskEditor';
import { SeeBlock, Suggest, useAutoRule } from './sight/Rule';
import { OperandField } from './values';

/** Формулу в форме заменяет шаг «Расчёт»: он считает один раз и виден на схеме. */
const TYPES = (Object.keys(FIELD_TYPES) as FieldType[]).filter((t) => !COMPUTED.includes(t));
/** Группы в Телеграме выбирает шаг процесса, а не человек в форме. */
const PICK_TYPES = Object.entries(PICKS).filter(([id]) => id !== 'chat').map(([id, name]) => ({ value: `pick:${id}`, label: tr('Из справочника: {name}', { name: name.toLowerCase() }) }));
/** Связь с базой человеку снаружи дать можно, но только с разрешения автора: см. OutsideRowsChoice. */
const INSIDE_ONLY = new Set<string>(['user', 'team']);

export const typeName = (f: FieldDef) => (f.pick ? PICKS[f.pick] : f.slot ? tr(SLOT_NAME) : f.stay ? tr(STAY_NAME) : FIELD_TYPES[f.type]);

function OptionsEditor({ options, onChange }: { options: ListOption[]; onChange: (o: ListOption[], key?: string) => void }) {
  const set = (id: string, patch: Partial<ListOption>, key?: string) => onChange(options.map((o) => (o.id === id ? { ...o, ...patch } : o)), key);
  const add = () => onChange([...options, { id: uid('o'), label: '' }]);
  return (
    <div className="options">
      {options.map((o, i) => (
        <div key={o.id} className="row">
          <Popover.Root>
            <Popover.Trigger asChild>
              <button type="button" className="swatch" data-color={o.color ?? 'slate'} aria-label={tr('Цвет варианта «{label}»', { label: o.label })} />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content className="menu colors" side="left" sideOffset={6} collisionPadding={12}>
                <ColorPicker value={o.color ?? 'slate'} onChange={(color) => set(o.id, { color })} />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          <input className="input" aria-label={tr('Вариант {n}', { n: i + 1 })} placeholder={tr('Название варианта')} value={o.label} autoFocus={!o.label && i === options.length - 1 && i > 0}
            onChange={(e) => set(o.id, { label: e.target.value }, `option-${o.id}`)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
          <IconButton label={tr('Убрать вариант')} side="left" onClick={() => onChange(options.filter((x) => x.id !== o.id))}><X size={15} /></IconButton>
        </div>
      ))}
      <button type="button" className="add" onClick={add}><Plus size={15} /> {tr('Вариант')}</button>
    </div>
  );
}

/** Валюта денежного поля: основная, постоянная или из соседнего поля. */
export function CurrencyOfField({ field, siblings, onChange }: { field: FieldDef; siblings: FieldDef[]; onChange: (patch: Pick<FieldDef, 'currency' | 'currencyField'>) => void }) {
  const d = useDirectory();
  return (
    <Select label={tr('Валюта суммы')} value={field.currencyField ? `field:${field.currencyField}` : (field.currency ?? 'main')}
      options={[
        { value: 'main', label: d.currency ? tr('Основная, {currency}', { currency: d.currency }) : tr('Основная валюта') },
        ...siblings.filter((f) => f.type === 'currency' && f.id !== field.id).map((f) => ({ value: `field:${f.id}`, label: tr('Из поля «{name}»', { name: f.name || tr('без названия') }) })),
        ...d.currencies.map((c) => ({ value: c.code, label: c.name === c.code ? c.code : `${c.code}, ${c.name}` })),
      ]}
      onChange={(v) => onChange(v === 'main' ? { currency: undefined, currencyField: undefined } : v.startsWith('field:') ? { currency: undefined, currencyField: v.slice(6) } : { currency: v, currencyField: undefined })} />
  );
}

/** Строку выбирают только из тех, что сотрудник видит сам, поэтому автору заранее показываем, кому база закрыта. */
function LinkAccess({ baseId, who }: { baseId: string; who: Executor | 'start' | null }) {
  const d = useDirectory();
  const { ctx } = useCtx();
  const [bases, roles] = [useCan('bases'), useCan('roles')];
  const processId = useStore((s) => s.item!.id);
  const known = bases || roles;
  const access = useGet<AccessRow[]>(known ? `/processes/${processId}/access` : null).data;
  const grants = useGet<BaseGrantRow[]>(known ? `/grants?object=base&objectId=${baseId}` : null).data;
  const blocked = access && grants ? cannotSee(who, baseId, ctx.def, d, access, grants) : [];
  return (
    <p className="hint">
      {tr('Сотрудник выберет только ту строку, которую видит сам.')}
      {blocked.length > 0 && <> {tr('Базу «{name}» не видят: {list}.', { name: d.base(baseId)?.name ?? '', list: blocked.join(', ') })}{bases && <> <Link href={`/bases/${baseId}/settings`} className="link">{tr('Открыть доступ в настройках базы')}</Link></>}</>}
    </p>
  );
}

/** Название, тип и то, что зависит от типа. Правка действует везде, где поле используется. */
export function FieldShape({ field, types = TYPES, outside, form, onAdd }: { /** Добавить в эту форму ещё одно поле. */ onAdd?: (f: FormField) => void; field: FormField; types?: FieldType[]; /** Форму заполняет человек без входа в CRM. */ outside?: boolean; /** Остальные поля этой же формы: среди них ищут, к кому записать на время. */ form?: FormField[] }) {
  const d = useDirectory();
  const { ctx } = useCtx();
  const patchField = useStore((s) => s.patchField);
  const named = useAutoRule(field);
  const set = (patch: Partial<FormField>, key?: string) => patchField(field.id, patch, key);
  // К кому запись, решает поле «Сотрудник» или «Связь» этой же формы, поэтому рядом с выбором времени эти поля разрешены и человеку снаружи: сам он их не увидит.
  const booked = form?.some((f) => f.slot);
  const allowed = types.filter((t) => !outside || booked || !INSIDE_ONLY.has(t) || t === field.type).flatMap((t) => [{ value: t as string, label: FIELD_TYPES[t] }, ...(t === 'datetime' && form ? [{ value: 'slot', label: tr(SLOT_NAME) }] : t === 'date' && form ? [{ value: 'stay', label: tr(STAY_NAME) }] : [])]);
  const sources = d.bases.flatMap((b) => b.fields.filter((f) => f.slot).map((s) => ({ id: `${b.id}.${s.id}`, name: `${b.name}: ${s.name}`, slot: s.slot })));
  const homes = d.bases.flatMap((b) => b.fields.filter((f) => f.stay).map((s) => ({ id: `${b.id}.${s.id}`, name: `${b.name}: ${s.name}` })));
  const until = form?.find((f) => f.id !== field.id && f.type === 'date' && !f.stay)?.id;
  return (
    <>
      <div onBlur={named}><TextField label={tr('Название поля')} placeholder={tr('Название поля')} value={field.name} onChange={(name) => set({ name }, 'name')} /></div>
      <Suggest field={field} />
      <Select label={tr('Тип поля')} value={field.pick ? `pick:${field.pick}` : field.slot ? 'slot' : field.stay ? 'stay' : field.type} options={[...allowed, ...(types === TYPES && (!outside || field.pick) ? PICK_TYPES : [])]}
        onChange={(v) => {
          const pick = v.startsWith('pick:') ? (v.slice(5) as FieldDef['pick']) : undefined;
          const type = pick ? 'text' : v === 'slot' ? 'datetime' : v === 'stay' ? 'date' : (v as FieldType);
          set({ type, pick, outside: undefined, stay: v === 'stay' ? { ...newStay(until), ...(homes[0] ? { same: homes[0].id } : {}) } : undefined, where: undefined, people: undefined, onlyYes: undefined, slot: v === 'slot' ? { ...newSlot(), ...(sources[0] ? { same: sources[0].id } : {}) } : undefined, mask: undefined, default: undefined, linkBaseId: undefined, currency: undefined, currencyField: undefined, options: type === 'list' || type === 'multi' ? (field.options ?? [{ id: uid('o'), label: '' }, { id: uid('o'), label: '' }]) : undefined });
        }} />
      {(field.type === 'list' || field.type === 'multi') && <OptionsEditor options={field.options ?? []} onChange={(options, key) => set({ options, default: undefined }, key)} />}
      {field.type === 'link' && <Select label={tr('С какой базой связать')} placeholder={tr('Выберите базу')} value={field.linkBaseId ?? null} options={d.bases.map((b) => ({ value: b.id, label: b.name }))} onChange={(linkBaseId) => set({ linkBaseId, where: undefined, outside: undefined, default: undefined })} />}
      {field.type === 'secret' && <p className="hint">{tr('Хранится зашифрованным. В истории и уведомлениях его нет никогда, а кому открыть в заявке, решаете вы.')}</p>}
      {field.slot && <SlotEditor field={field} siblings={form ?? []} sources={sources} onChange={(slot) => set({ slot })} />}
      {field.stay && <StayEditor field={field} siblings={form ?? []} sources={homes} onChange={(stay) => set({ stay })} onAdd={onAdd && (() => { const f = { ...newField(), name: tr('До'), type: 'date' as const, required: field.required }; onAdd(f); set({ stay: { ...field.stay!, until: f.id } }); })} />}
      <MaskEditor field={field} onChange={(patch) => set(patch)} />
      {field.type === 'money' && <CurrencyOfField field={field} siblings={requestFields(ctx.def)} onChange={(patch) => set({ ...patch, default: undefined })} />}
      <SeeBlock field={field} />
    </>
  );
}

function FieldCard({ field, form, others, who, open, onOpen, onPatch, onRemove, onMove, onAdd, first, last, outside, types }: {
  onAdd: (f: FormField) => void;
  types?: FieldType[]; form: FormField[];
  field: FormField; /** Поля, от которых может зависеть показ этого. */ others: FieldDef[]; who: Executor | 'start' | null; open: boolean; onOpen: () => void;
  /** Обязательность и начальное значение у каждого шага свои. */
  onPatch: (patch: Partial<FormField>, key?: string) => void;
  onRemove: () => void; onMove: (by: -1 | 1) => void; first: boolean; last: boolean; outside?: boolean;
}) {
  const { ctx, usable } = useCtx();
  const patchField = useStore((s) => s.patchField);
  const uses = usesOf(ctx.def, field.id);
  const d = useDirectory();
  const base = d.base(field.linkBaseId);
  // При запуске известны только поля этой же формы и строка запуска: шаги ещё впереди.
  const compared = usable.filter((v) => !v.ref.startsWith(`data.${field.id}`) && (form !== ctx.def.form || !v.stepId)).map((v) => ({ ref: v.ref, label: v.field.name }));
  return (
    <li className="form-field" data-open={open || undefined}>
      <button type="button" className="form-field-head" aria-expanded={open} onClick={onOpen}>
        <span>{field.name || tr('Без названия')}{field.required && <i className="must">*</i>}</span>
        <small>{typeName(field)}</small>
        <ChevronDown size={15} />
      </button>
      {open && (
        <div className="form-field-body">
          <FieldShape field={field} form={form} outside={outside} types={types} onAdd={onAdd} />
          {field.type === 'link' && field.linkBaseId && !outside && <LinkAccess baseId={field.linkBaseId} who={who} />}
          {field.type === 'link' && field.linkBaseId && <RowsChoice field={field} there={d.base(field.linkBaseId)?.fields ?? []} dyn={compared} onChange={onPatch} />}
          {field.type === 'link' && base && (outside || who === 'start' || field.outside) && <OutsideRowsChoice field={field} base={base} alone={form.some((f) => [f.slot?.by, f.stay?.by].includes(field.id))} onChange={onPatch} />}
          {field.type === 'user' && <PeopleChoice field={field} onChange={onPatch} />}
          {uses > 1 && <p className="hint">{tr('Это поле заполняют в нескольких местах процесса. Название и тип меняются везде')}</p>}
          <WhenEditor field={field} others={others} onChange={onPatch} />
          {field.type === 'bool' && (field.required || field.requiredWhen || field.onlyYes) && <Toggle on={!!field.onlyYes} onChange={(on) => onPatch({ onlyYes: on || undefined })}>{tr('Подходит только «Да»: например, согласие с условиями')}</Toggle>}
          <TextField label={tr('Подсказка')} placeholder={tr('Подсказка под полем')} value={field.hint ?? ''} onChange={(hint) => patchField(field.id, { hint: hint || undefined }, 'hint')} />
          {field.type !== 'file' && field.type !== 'secret' && !field.slot && !field.stay && (
            field.default ? (
              <div className="default">
                <span className="hint">{tr('Начальное значение')}</span>
                <OperandField field={field} value={field.default} onChange={(v) => onPatch({ default: v }, 'default')} />
                <button type="button" className="link" onClick={() => onPatch({ default: undefined })}>{tr('Убрать начальное значение')}</button>
              </div>
            ) : (
              <button type="button" className="add" onClick={() => onPatch({ default: { value: null } })}><Plus size={15} /> {tr('Начальное значение')}</button>
            )
          )}
          <div className="row end">
            <IconButton label={tr('Выше')} side="top" disabled={first} onClick={() => onMove(-1)}><ArrowUp size={15} /></IconButton>
            <IconButton label={tr('Ниже')} side="top" disabled={last} onClick={() => onMove(1)}><ArrowDown size={15} /></IconButton>
            <IconButton label={tr('Убрать поле из формы')} side="top" onClick={onRemove}><Trash2 size={15} /></IconButton>
          </div>
        </div>
      )}
    </li>
  );
}

export function FormBuilder({ form, who, onChange, outside, types }: { /** Какие типы полей подходят. Нет значения: любые. */ types?: FieldType[]; form: FormField[]; /** Кто заполняет: исполнитель шага или те, кто запускает процесс. */ who: Executor | 'start' | null; onChange: (form: FormField[], key?: string) => void; outside?: boolean }) {
  const { ctx } = useCtx();
  const [open, setOpen] = useState<string | null>(null);
  const all = requestFields(ctx.def).filter((f) => f.name);
  const ready = all.filter((f) => !form.some((x) => x.id === f.id) && (!types || (!f.pick && types.includes(f.type))));
  // При запуске поля следующих шагов ещё пусты, поэтому форма запуска зависит только от самой себя.
  const pool = form === ctx.def.form ? form.filter((f) => f.name) : all;
  const add = (f: FormField) => {
    onChange([...form, f]);
    setOpen(f.id);
  };
  const move = (i: number, by: -1 | 1) => {
    const next = [...form];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  return (
    <>
      {form.length > 0 && (
        <ul className="form-fields">
          {form.map((f, i) => (
            <FieldCard key={f.id} field={f} form={form} others={pool.filter((x) => x.id !== f.id)} who={who} open={open === f.id} onOpen={() => setOpen(open === f.id ? null : f.id)} first={i === 0} last={i === form.length - 1} outside={outside} types={types}
              onPatch={(patch, key) => onChange(form.map((x) => (x.id === f.id ? { ...x, ...patch } : x)), key && `${f.id}-${key}`)}
              onRemove={() => onChange(form.filter((x) => x.id !== f.id))} onMove={(by) => move(i, by)} onAdd={(x) => onChange([...form.slice(0, i + 1), x, ...form.slice(i + 1)])} />
          ))}
        </ul>
      )}
      <button type="button" className="add" onClick={() => add(newField())}><Plus size={15} /> {tr('Новое поле')}</button>
      {ready.length > 0 && (
        <Picker label={tr('Поле, которое уже есть в процессе')} placeholder={tr('Добавить поле, которое уже есть')} value={[]} options={ready.map((f) => ({ value: f.id, label: f.name, hint: typeName(f) }))}
          onChange={([id]) => { const f = ready.find((x) => x.id === id); if (f) onChange([...form, { ...f, default: undefined }]); }} />
      )}
    </>
  );
}
