// Настройка одного поля. Смена типа и валюты сначала показывает, что станет со значениями.
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useState } from 'react';
import { INITIAL, initialRef, inTotals, mayInitial, rowRefs, unlimited } from '@crm/shared/choose';
import { exprIn, FUNCTIONS, wordOf } from '@crm/shared/expr';
import { COLORS } from '@crm/shared/directory';
import { formulaProblem, formulaSample, formulaToIds, formulaToNames, usesRate } from '@crm/shared/formula';
import { COMPUTED, FIELD_TYPES, isComputed, isGathered, kindOf, MASK_TYPES, mayLead, type FieldDef, type FieldType, type ListOption } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { currencyList, currencyOf, mainCurrency, toMinor } from '@crm/shared/money';
import { newSlot, newStay, SLOT_NAME, STAY_NAME } from '@crm/shared/slots';
import { api, useGet, useSend, type ApiFail } from '../../app/api';
import { useDirectory } from '../../app/session';
import { ChoiceEditorRows, choiceBody, PeopleChoice } from '../../ui/ChoiceEditor';
import { currencyOptions, FieldInput, FieldValue, matchCurrencies } from '../../ui/fields';
import { ColorPicker, Dialog, IconButton, Picker, Radios, Select, Toggle } from '../../ui/kit';
import { SlotEditor } from '../../ui/SlotEditor';
import { StayEditor } from '../../ui/StayEditor';
import { say } from '../../ui/toast';
import { WhenEditor } from '../../ui/WhenEditor';
import { timeZone, useExprEnv, withUses, type Row } from './data';
import { GatherEditor, gatherBody, startGather, type LinkedField } from './Gather';
import { MaskEditor } from './MaskEditor';
import { rich } from '../../ui/rich';

export type Draft = FieldDef & { fresh?: boolean };
interface Preview { total: number; ok: number; lost: number; rounded: number; samples: { no: number; from: string; error: string }[]; newOptions: string[]; warnings: string[] }
/** «Время для записи» и «Бронь по дням» хранятся как обычные даты, но в списке видов стоят отдельно. */
const SLOT = 'slot';
const STAY = 'stay';
type Kind = FieldType | typeof SLOT | typeof STAY;
const TYPES = (Object.keys(FIELD_TYPES) as FieldType[]).flatMap((t) => [{ value: t as Kind, label: FIELD_TYPES[t] }, ...(t === 'datetime' ? [{ value: SLOT as Kind, label: tr(SLOT_NAME) }] : t === 'date' ? [{ value: STAY as Kind, label: tr(STAY_NAME) }] : [])]);
const NOT_UNIQUE: FieldType[] = ['long', 'multi', 'bool', 'file', 'link', ...COMPUTED];
let temp = 0;

function OptionsEditor({ field, onChange, onRemove }: { field: Draft; onChange: (options: ListOption[]) => void; onRemove: (o: ListOption) => void }) {
  const [text, setText] = useState('');
  const options = field.options ?? [];
  const add = () => {
    // Можно вставить сразу столбик из Excel.
    const labels = text.split(/\n|;/).map((x) => x.trim()).filter((x) => x && !options.some((o) => o.label.toLowerCase() === x.toLowerCase()));
    if (labels.length) onChange([...options, ...labels.map((label, i) => ({ id: `new${++temp}`, label, color: COLORS[(options.length + i) % COLORS.length] }))]);
    setText('');
  };
  const swap = (i: number, k: number) => onChange(options.map((o, n) => (n === i ? options[k] : n === k ? options[i] : o)));
  return (
    <div className="options">
      {options.map((o, i) => (
        <div key={o.id} className="option">
          <Popover.Root>
            <Popover.Trigger asChild><button type="button" className="icon-btn" aria-label={tr('Цвет: {label}', { label: o.label })}><i className="dot" data-color={o.color ?? 'slate'} /></button></Popover.Trigger>
            <Popover.Portal><Popover.Content className="menu color-menu" align="start"><ColorPicker value={o.color ?? 'slate'} onChange={(color) => onChange(options.map((x) => (x === o ? { ...o, color } : x)))} /></Popover.Content></Popover.Portal>
          </Popover.Root>
          <input className="input" aria-label={tr('Вариант {n}', { n: i + 1 })} value={o.label} onChange={(e) => onChange(options.map((x) => (x === o ? { ...o, label: e.target.value } : x)))} />
          <IconButton label={tr('Выше')} disabled={i === 0} onClick={() => swap(i, i - 1)}><ArrowUp size={14} /></IconButton>
          <IconButton label={tr('Ниже')} disabled={i === options.length - 1} onClick={() => swap(i, i + 1)}><ArrowDown size={14} /></IconButton>
          <IconButton label={tr('Убрать «{label}»', { label: o.label })} onClick={() => onRemove(o)}><X size={15} /></IconButton>
        </div>
      ))}
      <div className="option">
        <textarea className="input" rows={1} aria-label={tr('Новый вариант')} placeholder={tr('Новый вариант и Enter')} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); add(); } }} onBlur={add} />
      </div>
    </div>
  );
}

function FormulaEditor({ field, fields, sample, onChange, onText }: { field: Draft; fields: FieldDef[]; sample: Row | null; onChange: (patch: Partial<Draft>) => void; onText: (text: string) => void }) {
  const env = useExprEnv();
  const [text, setText] = useState(() => exprIn(formulaToNames(field.expr ?? '', fields)));
  // Секрет в формуле не участвует: результат видели бы все.
  const others = fields.filter((f) => f.id !== field.id && f.type !== 'secret');
  const write = (next: string) => {
    setText(next);
    onText(next);
    onChange({ expr: formulaToIds(next, fields) });
  };
  const expr = formulaToIds(text, fields);
  const problem = text.trim() ? formulaProblem(expr, [...others, { ...field, expr }], field.id) : null;
  const result = !problem && text.trim() && sample ? formulaSample(expr, fields, sample.data, env) : null;
  const shown = result && 'value' in result ? (field.resultType === 'money' && typeof result.value === 'number' ? toMinor(result.value, currencyOf(field, sample!.data)) : result.value) : null;
  return (
    <>
      <div className="input-field">
        <span>{tr('Формула')}</span>
        <textarea className="input formula" rows={2} spellCheck={false} aria-label={tr('Формула')} aria-invalid={!!problem || undefined} placeholder={field.resultType === 'text' ? tr('если({Сумма} > 1000; "Крупный"; "Обычный")') : field.resultType === 'date' ? tr('{Дата начала} + 14') : tr('{Сумма} * 2%')} value={text} onChange={(e) => write(e.target.value)} />
        {problem ? <small className="form-error" role="alert">{problem}</small>
          : result && 'error' in result ? <small className="form-error">{tr('На строке № {no}: {error}', { no: sample!.no, error: result.error })}</small>
          : result ? <small className="hint">{tr('На строке № {no} получится:', { no: sample!.no })} <b>{shown === null || shown === '' ? tr('пусто') : <FieldValue field={field} value={typeof shown === 'boolean' ? (shown ? tr('Да') : tr('Нет')) : shown} data={sample!.data} />}</b></small>
          : <small className="hint">{tr('Названия полей пишутся в фигурных скобках, текст в кавычках, значения разделяются точкой с запятой.')}</small>}
      </div>
      <div className="formula-help">
        <Picker label={tr('Вставить поле')} placeholder={tr('Вставить поле')} value={[]} options={others.map((f) => ({ value: f.name, label: f.name, hint: FIELD_TYPES[f.type] }))} onChange={([v]) => v && write(`${text}${text && !text.endsWith(' ') ? ' ' : ''}{${v}}`)} />
        <Picker label={tr('Вставить функцию')} placeholder={tr('Вставить функцию')} value={[]} options={Object.entries(FUNCTIONS).map(([name, f]) => ({ value: wordOf(name), label: wordOf(name), hint: f.about }))} onChange={([v]) => v && write(`${text}${text && !text.endsWith(' ') ? ' ' : ''}${v}(`)} />
      </div>
      <div className="input-field">
        <span>{tr('Что получается')}</span>
        <Select label={tr('Что получается')} value={field.resultType ?? 'number'} options={[{ value: 'number', label: tr('Число') }, { value: 'money', label: tr('Деньги') }, { value: 'text', label: tr('Текст') }, { value: 'date', label: tr('Дата') }]} onChange={(resultType) => onChange({ resultType })} />
      </div>
      {usesRate(expr) && (
        <div className="input-field">
          <span>{tr('Когда пересчитывать?')}</span>
          <Radios label={tr('Когда пересчитывать?')} value={field.daily ? 'daily' : 'edit'} onChange={(v) => onChange({ daily: v === 'daily' })}
            options={[
              { value: 'edit', label: tr('При правке строки'), hint: tr('Остаётся курс того дня, когда строку меняли последний раз') },
              { value: 'daily', label: tr('Ещё и раз в сутки по новому курсу'), hint: tr('Значения меняются сами во всей базе. В истории строк этого не видно, процессы от этого не запускаются') },
            ]} />
        </div>
      )}
    </>
  );
}

const freeName = (fields: FieldDef[], name: string): string => (fields.some((f) => f.name.toLowerCase() === name.toLowerCase()) ? freeName(fields, `${name} 2`) : name);

function CurrencyEditor({ baseId, field, fields, onChange, reload }: { baseId: string; field: Draft; fields: FieldDef[]; onChange: (patch: Partial<Draft>) => void; reload: () => Promise<unknown> }) {
  const sources = fields.filter((f) => f.type === 'currency');
  const way = field.currencyField ? 'row' : field.currency ? 'fixed' : 'main';
  const make = useSend(() => api.post<FieldDef>(`/bases/${baseId}/fields`, { name: freeName(fields, tr('Валюта')), type: 'currency' }), {
    done: tr('Поле «Валюта» добавлено'),
    onDone: async (f) => { await reload(); onChange({ currencyField: f.id, currency: undefined }); },
  });
  return (
    <div className="input-field">
      <span>{tr('В какой валюте?')}</span>
      <Radios
        label={tr('В какой валюте?')}
        value={way}
        onChange={(w) => {
          if (w === 'main') onChange({ currency: undefined, currencyField: undefined });
          if (w === 'fixed') onChange({ currency: field.currency ?? mainCurrency() ?? currencyList()[0]?.code, currencyField: undefined });
          if (w === 'row') {
            if (sources.length) onChange({ currency: undefined, currencyField: sources[0].id });
            else if (!make.isPending) make.mutate();
          }
        }}
        options={[
          { value: 'main', label: mainCurrency() ? tr('В основной: {currency}', { currency: mainCurrency()! }) : tr('В основной') },
          { value: 'fixed', label: tr('Всегда в одной') },
          { value: 'row', label: tr('Выбирают в каждой строке'), hint: sources.length ? undefined : tr('Рядом появится поле «Валюта»') },
        ]}
        extra={{
          fixed: <Picker required label={tr('Валюта')} value={field.currency ? [field.currency] : []} options={currencyOptions()} match={matchCurrencies} onChange={([v]) => v && onChange({ currency: v })} />,
          row: <Select label={tr('Поле с валютой')} value={field.currencyField ?? null} options={sources.map((f) => ({ value: f.id, label: f.name }))} onChange={(currencyField) => onChange({ currencyField })} />,
        }}
      />
    </div>
  );
}

/** Для каких видов предлагаем ссылку. Остальным её можно задать через агента или файл настройки. */
const LEADERS: FieldType[] = ['text', 'long', 'number', 'money', 'date', 'datetime', 'list'];
/** Слово, за которым стоит ссылка: имя открывает профиль, номер заказа открывает страницу доставки. */
function LeadEditor({ baseId, field, fields, onChange, reload }: { baseId: string; field: Draft; fields: FieldDef[]; onChange: (patch: Partial<Draft>) => void; reload: () => Promise<unknown> }) {
  const sources = fields.filter((f) => f.id !== field.id && kindOf(f) === 'url');
  const now = sources.find((f) => f.id === field.urlField);
  const make = useSend(() => api.post<FieldDef>(`/bases/${baseId}/fields`, { name: freeName(fields, tr('Ссылка')), type: 'url' }), {
    done: tr('Поле «Ссылка» добавлено'),
    onDone: async (f) => { await reload(); onChange({ urlField: f.id }); },
  });
  return (
    <div className="input-field">
      <span>{tr('Что открывает нажатие на значение')}</span>
      <Select label={tr('Что открывает нажатие на значение')} value={now?.id ?? '-'}
        options={[{ value: '-', label: tr('Ничего') }, ...sources.map((f) => ({ value: f.id, label: tr('Ссылку из поля «{name}»', { name: f.name }) })), { value: '+', label: tr('Ссылку из нового поля') }]}
        onChange={(v) => { if (v !== '+') onChange({ urlField: v === '-' ? undefined : v }); else if (!make.isPending) make.mutate(); }} />
      {now && <small className="hint">{tr('Адрес для каждой строки впишите в поле «{name}». Его колонку можно скрыть.', { name: now.name })}</small>}
    </div>
  );
}

/** Что стоит в новой строке, пока человек не выбрал другое. */
function InitialEditor({ field, error, onChange }: { field: Draft; error?: string; onChange: (patch: Partial<Draft>) => void }) {
  const moving = initialRef(field.type);
  const now = field.initial;
  const way = !now ? 'none' : 'ref' in now ? 'ref' : 'value';
  return (
    <div className="input-field">
      <span>{tr('Начальное значение')}</span>
      <Select label={tr('Начальное значение')} value={way} options={[{ value: 'none', label: tr('Пусто') }, ...(moving ? [{ value: 'ref' as const, label: INITIAL[moving] }] : []), { value: 'value', label: tr('Своё значение') }]}
        onChange={(v) => onChange({ initial: v === 'none' ? undefined : v === 'ref' ? { ref: moving! } : { value: null } })} />
      {now && 'value' in now && <FieldInput field={{ ...unlimited(field), name: tr('Своё значение'), required: field.type === 'bool', hint: undefined, mask: undefined }} value={now.value} onChange={(value) => onChange({ initial: { value } })} />}
      {error ? <small className="form-error" role="alert">{error}</small> : now && <small className="hint">{tr('Его получит каждая новая строка, если поле не заполнили: руками, импортом, по API или из процесса. Старые строки не изменятся.')}</small>}
    </div>
  );
}

/** Правила брони вместе с кнопкой, которая заводит поле для последнего дня. */
function StayRulesEditor({ baseId, field, fields, onChange, reload }: { baseId: string; field: Draft; fields: FieldDef[]; onChange: (patch: Partial<Draft>) => void; reload: () => Promise<unknown> }) {
  const make = useSend(() => api.post<FieldDef>(`/bases/${baseId}/fields`, { name: freeName(fields, tr('До')), type: 'date' }), {
    done: tr('Поле «До» добавлено'),
    onDone: async (f) => { await reload(); onChange({ stay: { ...(field.stay ?? newStay()), until: f.id } }); },
  });
  return <StayEditor field={field} siblings={fields} onAdd={() => void (make.isPending || make.mutate())} onChange={(stay) => onChange({ stay })} />;
}

const money = (f: FieldDef) => [f.currency ?? null, f.currencyField ?? null].join();

export function FieldEditor({ baseId, field, saved, fields, linked, sample, locked, onChange, onDone, reload }: {
  baseId: string;
  field: Draft;
  /** Как поле сохранено сейчас; null у нового. */
  saved: FieldDef | null;
  fields: FieldDef[];
  linked: LinkedField[];
  sample: Row | null;
  /** Поле, на которое опирается система: тип не меняется. */
  locked: boolean;
  onChange: (field: Draft) => void;
  onDone: () => void;
  reload: () => Promise<unknown>;
}) {
  const d = useDirectory();
  const [replace, setReplace] = useState<Record<string, string | null>>({});
  const [asking, setAsking] = useState<{ option: ListOption; used: number; to: string | null } | null>(null);
  const [auto, setAuto] = useState(true);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [firstText] = useState(() => exprIn(formulaToNames(field.expr ?? '', fields)));
  const [formulaText, setFormulaText] = useState(firstText);
  const patch = (p: Partial<Draft>) => onChange({ ...field, ...p });
  /** Кого коснётся «Он и отвечает за строку»: сказать об этом нужно до сохранения. */
  const { data: follow } = useGet<{ rows: number; gone: number; closed: string[] }>(field.owner && saved?.type === 'user' ? `/fields/${saved.id}/follow` : null, { staleTime: 0 });
  const leads = !!field.owner && !saved?.owner;

  const converts = !!saved && (saved.type !== field.type || (field.type === 'money' && money(saved) !== money(field)));
  const body = () => {
    const { id: _, fresh: __, ...f } = field;
    if (isGathered(f)) return { type: f.type, name: f.name.trim(), personal: !!f.personal, showWhen: f.showWhen ?? null, total: f.total ?? null, urlField: f.urlField ?? null, ...gatherBody(field) };
    return { ...f, urlField: mayLead(f) ? (f.urlField ?? null) : null, slot: f.type === 'datetime' ? (f.slot ?? null) : undefined, stay: f.type === 'date' ? (f.stay ?? null) : undefined, required: !!f.required, mask: MASK_TYPES.includes(f.type) && !f.pick ? (f.mask ?? null) : undefined, showWhen: f.showWhen ?? null, requiredWhen: f.requiredWhen ?? null, ...choiceBody(field), owner: f.type === 'user' && !!f.owner, onlyYes: f.type === 'bool' && !!f.onlyYes, initial: mayInitial(field) ? (f.initial ?? null) : null, total: f.total ?? null, name: f.name.trim(), expr: f.type === 'formula' ? (formulaText === firstText && field.expr ? field.expr : formulaToIds(formulaText, fields)) : undefined, daily: f.type === 'formula' ? !!f.daily : undefined, options: f.options?.map((o) => ({ ...o, label: o.label.trim() })) };
  };
  const save = useSend(async (apply: Preview | null) => {
    const { type, ...rest } = body();
    if (!saved) return api.post(`/bases/${baseId}/fields`, { type, ...rest });
    if (converts) {
      const { name, ...settings } = rest;
      const isList = type === 'list' || type === 'multi';
      const ask = { type, ...settings, autoOptions: isList && auto, tz: timeZone };
      if (!apply) {
        const seen = await api.post<Preview>(`/fields/${saved.id}/convert`, ask);
        // Пустое поле переносить не из чего, лишний вопрос не нужен.
        if (seen.total) return seen;
      }
      const { tight } = await api.post<{ tight?: number }>(`/fields/${saved.id}/convert`, { ...ask, apply: true, lost: apply?.lost ?? 0 });
      if (name !== saved.name) await api.patch(`/fields/${saved.id}`, { name });
      return { tight };
    }
    return api.patch(`/fields/${saved.id}`, { ...rest, currency: undefined, currencyField: undefined, ...(type === 'formula' ? { currency: field.currency ?? null, currencyField: field.currencyField ?? null } : {}), ...(isGathered(field) ? {} : { replace }) });
  }, {
    onDone: async (r, apply) => {
      if (r && typeof r === 'object' && 'samples' in r && !apply) return setPreview(r as Preview);
      setPreview(null);
      await reload();
      const cut = saved?.options?.some((o) => !field.options?.some((x) => x.id === o.id));
      const tight = (r as { tight?: number } | null)?.tight;
      if (tight) say(tr('Поле сохранено. По новым правилам {n} {n|записи|записям|записям} не хватает времени, рядом уже кто-то записан. Проверьте их в календаре', { n: tight }));
      else say(!saved ? tr('Поле добавлено') : converts || cut ? await withUses(tr('Поле сохранено'), saved.id) : tr('Поле сохранено'));
      onDone();
    },
  });
  /** Убранный вариант не может остаться начальным значением. */
  const forget = (id: string) => (field.initial && 'value' in field.initial && [field.initial.value].flat().includes(id) ? { initial: undefined } : {});
  const removeOption = async (o: ListOption) => {
    const drop = () => patch({ options: field.options?.filter((x) => x.id !== o.id), ...forget(o.id) });
    if (!saved || o.id.startsWith('new')) return drop();
    const usage = await api.get<Record<string, number>>(`/fields/${saved.id}/usage`).catch((e: Error) => (say(e.message), null));
    if (!usage) return;
    if (!usage[o.id]) return drop();
    setAsking({ option: o, used: usage[o.id], to: null });
  };
  const errors = (save.error as ApiFail | null)?.fields ?? {};
  const isList = field.type === 'list' || field.type === 'multi';
  const isMoney = field.type === 'money' || (field.type === 'formula' && field.resultType === 'money');

  return (
    <form className="field-editor" onSubmit={(e) => { e.preventDefault(); if (!save.isPending) save.mutate(null); }}>
      <div className="field-pair">
        <label className="input-field">
          <span>{tr('Название')}</span>
          <input className="input" autoFocus={!saved} value={field.name} aria-invalid={!!errors.name || undefined} onChange={(e) => patch({ name: e.target.value })} placeholder={tr('Например, Телефон')} />
          {errors.name && <small className="form-error" role="alert">{errors.name}</small>}
        </label>
        <div className="input-field">
          <span>{tr('Тип')}</span>
          {locked ? <span className="locked">{FIELD_TYPES[field.type]}</span> : (
            <Select label={tr('Тип поля')} value={field.type === 'datetime' && field.slot ? SLOT : field.type === 'date' && field.stay ? STAY : field.type} options={TYPES.filter((t) => t.value === SLOT || t.value === STAY || !saved || saved.type === t.value || !COMPUTED.includes(t.value))}
              onChange={(v) => {
                const type = v === SLOT ? 'datetime' : v === STAY ? 'date' : v;
                const slot = v === SLOT ? newSlot() : undefined;
                const own = { stay: v === STAY ? newStay(fields.find((f) => f.id !== field.id && f.type === 'date' && !f.stay)?.id) : undefined, where: undefined, people: undefined, owner: undefined, onlyYes: undefined, initial: undefined, total: undefined };
                patch(isGathered({ type }) ? { ...own, ...startGather(type, field, fields, linked) } : isGathered(field) ? { ...own, type, slot, options: undefined, resultType: undefined, currency: undefined, currencyField: undefined } : { ...own, type, slot });
              }} />
          )}
        </div>
      </div>
      {isList && (
        <div className="input-field">
          <span>{tr('Варианты')}</span>
          <OptionsEditor field={field} onChange={(options) => patch({ options })} onRemove={(o) => void removeOption(o)} />
          {converts && saved?.type !== 'list' && saved?.type !== 'multi' && <Toggle on={auto} onChange={setAuto}>{tr('Добавить варианты из уже введённых значений')}</Toggle>}
          {errors.options && <small className="form-error" role="alert">{errors.options}</small>}
        </div>
      )}
      {field.type === 'link' && (
        <div className="input-field">
          <span>{tr('С какой базой связать')}</span>
          <Picker label={tr('База')} value={field.linkBaseId ? [field.linkBaseId] : []} options={d.bases.map((b) => ({ value: b.id, label: b.name }))} onChange={([linkBaseId]) => patch({ linkBaseId, where: undefined })} />
          {errors.linkBaseId && !field.linkBaseId && <small className="form-error" role="alert">{errors.linkBaseId}</small>}
        </div>
      )}
      {field.type === 'link' && field.linkBaseId && <ChoiceEditorRows key={field.linkBaseId} field={field} baseId={field.linkBaseId} dyn={rowRefs(fields, field, (id) => d.base(id)?.fields).map((f) => ({ ref: f.id, label: f.name }))} onChange={patch} />}
      {field.type === 'user' && <PeopleChoice field={field} onChange={patch} />}
      {field.type === 'formula' && <FormulaEditor field={field} fields={fields} sample={sample} onChange={patch} onText={setFormulaText} />}
      {isGathered(field) && <GatherEditor field={field} fields={fields} linked={linked} errors={errors} onChange={patch} />}
      {field.type === 'secret' && <p className="hint">{tr('Для паролей, ключей, карт и цифровых товаров. Хранится зашифрованным: в списках, поиске, отчётах и выгрузке видно только «Заполнено». Открывают его кнопкой те, у кого есть право «Открывать скрытое», и каждое открытие попадает в журнал.')}</p>}
      {field.type === 'datetime' && field.slot && <SlotEditor field={field} siblings={fields} onChange={(slot) => patch({ slot })} />}
      {field.type === 'date' && field.stay && <StayRulesEditor baseId={baseId} field={field} fields={fields} onChange={patch} reload={reload} />}
      <MaskEditor field={field} onChange={patch} />
      {isMoney && <CurrencyEditor baseId={baseId} field={field} fields={fields} onChange={patch} reload={reload} />}
      {mayLead(field) && (LEADERS.includes(kindOf(field)) || field.urlField) && <LeadEditor baseId={baseId} field={field} fields={fields} onChange={patch} reload={reload} />}
      {field.type === 'url' && <p className="hint">{tr('Адрес нажимается прямо в таблице. Чтобы вместо него видеть слово, например имя, откройте поле с этим словом и выберите, что открывает нажатие.')}</p>}
      {!isComputed(field) && (
        <label className="input-field">
          <span>{tr('Подсказка')}</span>
          <input className="input" value={field.hint ?? ''} onChange={(e) => patch({ hint: e.target.value })} placeholder={tr('Появится под полем в форме')} />
        </label>
      )}
      {mayInitial(field) && !field.unique && <InitialEditor field={field} error={errors.initial} onChange={patch} />}
      <div className="field-flags">
        {field.type === 'user' && (
          <div>
            <Toggle on={!!field.owner} onChange={(owner) => patch({ owner })}>{tr('Он и отвечает за строку')}</Toggle>
            {field.owner && <p className="hint">{tr('Кого выберут в этом поле, тот станет ответственным, и строка перейдёт в его команду. Так будет и в карточке, и при переносе из таблицы, и в процессах. Где поле пустое, ответственный остаётся прежним.')}</p>}
            {leads && !!follow?.rows && <p className="hint">{tr('После сохранения ответственный сменится в {n} {n|строке|строках|строках}. Прежний ответственный с доступом «Свои» перестанет их видеть. Если потом снять отметку, он не вернётся: его имя останется только в истории строки.', { n: follow.rows })}</p>}
            {leads && !!follow?.gone && <p className="hint">{tr('В {n} {n|строке|строках|строках} записан тот, кто уже не работает. Там ответственный останется прежним.', { n: follow.gone })}</p>}
            {field.owner && !!follow?.closed.length && <p className="hint">{tr('Поле скрыто, но кого в нём записали, всё равно видно: он отвечает за строку. Это касается {list}.', { list: follow.closed.join(', ') })}</p>}
          </div>
        )}
        <WhenEditor field={field} others={fields.filter((f) => f.id !== field.id)} formula={isComputed(field)} onChange={patch} />
        {field.type === 'bool' && (field.required || field.requiredWhen || field.onlyYes) && <Toggle on={!!field.onlyYes} onChange={(onlyYes) => patch({ onlyYes })}>{tr('Подходит только «Да»: например, согласие с условиями')}</Toggle>}
        {['number', 'money'].includes(kindOf(field)) && <Toggle on={inTotals(field)} onChange={(total) => patch({ total })}>{tr('Складывать в итогах внизу таблицы')}</Toggle>}
        {!NOT_UNIQUE.includes(field.type) && <Toggle on={!!field.unique} onChange={(unique) => patch({ unique })}>{tr('Значения не повторяются')}</Toggle>}
        <Toggle on={!!field.personal} onChange={(personal) => patch({ personal })}>{tr('Личные данные: видны только ролям с этим правом')}</Toggle>
      </div>
      {save.error && (isGathered(field) || !Object.keys(errors).some((k) => ['name', 'options', 'linkBaseId', 'initial'].includes(k))) && <p className="form-error" role="alert">{save.error.message}</p>}
      <div className="row">
        <button type="submit" className="btn primary" disabled={!field.name.trim() || save.isPending}>{save.isPending ? tr('Сохраняем…') : converts ? tr('Проверить и сохранить') : saved ? tr('Сохранить поле') : tr('Добавить поле')}</button>
        <button type="button" className="btn" onClick={onDone}>{tr('Отмена')}</button>
      </div>

      <Dialog open={!!asking} onOpenChange={() => setAsking(null)} title={tr('Убрать вариант «{label}»?', { label: asking?.option.label ?? '' })} about={asking ? tr('Он стоит в базе: {n} {n|строка|строки|строк}. Выберите, что поставить вместо него.', { n: asking.used }) : undefined}>
        <Radios label={tr('Чем заменить')} value={asking?.to ?? ''} onChange={(to) => setAsking((a) => a && { ...a, to: to || null })} options={[{ value: '', label: tr('Оставить поле пустым') }, ...(field.options ?? []).filter((o) => o.id !== asking?.option.id && !o.id.startsWith('new')).map((o) => ({ value: o.id, label: o.label }))]} />
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => setAsking(null)}>{tr('Отмена')}</button>
          <button type="button" className="btn primary" onClick={() => {
            const { option, to } = asking!;
            // Ранее выбранная замена могла вести на вариант, который убирают теперь.
            setReplace((r) => ({ ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === option.id ? to : v])), [option.id]: to }));
            patch({ options: field.options?.filter((o) => o.id !== option.id), ...forget(option.id) });
            setAsking(null);
          }}>{tr('Убрать вариант')}</button>
        </div>
      </Dialog>

      <Dialog open={!!preview} onOpenChange={() => setPreview(null)} title={saved?.type === field.type ? tr('Смена валюты') : tr('Смена типа поля')} about={saved?.type === field.type ? tr('Сами суммы не меняются и не пересчитываются по курсу: 1 500,50 останется 1 500,50, но в другой валюте.') : saved ? `${FIELD_TYPES[saved.type]} → ${FIELD_TYPES[field.type]}` : undefined}>
        {preview && (
          <>
            <p>{rich('Перенесётся: <b>{n} {n|значение|значения|значений}</b> из {total}', { b: (text) => <b>{text}</b> }, { n: preview.ok, total: preview.total })}</p>
            {preview.warnings.map((w) => <p key={w}>{w}.</p>)}
            {preview.rounded > 0 && <p className="form-error">{tr('Округлятся: {n} {n|значение|значения|значений}. В новой валюте меньше знаков после запятой.', { n: preview.rounded })}</p>}
            {preview.newOptions.length > 0 && <p>{preview.newOptions.length > 12 ? tr('Появятся варианты: {list} и ещё {n}', { list: preview.newOptions.slice(0, 12).join(', '), n: preview.newOptions.length - 12 }) : tr('Появятся варианты: {list}', { list: preview.newOptions.join(', ') })}</p>}
            {preview.lost > 0 && (
              <div className="problems">
                <p><b>{tr('Пропадёт: {n} {n|значение|значения|значений}', { n: preview.lost })}</b></p>
                <div className="problems-list">{preview.samples.map((s, i) => <p key={i}><span className="hint">{tr('Строка № {no}:', { no: s.no })}</span> {tr('«{from}». {error}', { from: s.from, error: s.error })}</p>)}</div>
              </div>
            )}
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setPreview(null)}>{tr('Отмена')}</button>
              <button type="button" className={preview.lost ? 'btn danger' : 'btn primary'} disabled={save.isPending} onClick={() => save.mutate(preview)}>{save.isPending ? tr('Переносим…') : preview.lost ? tr('Сменить и потерять {n} {n|значение|значения|значений}', { n: preview.lost }) : saved?.type === field.type ? tr('Сменить валюту') : tr('Сменить тип')}</button>
            </div>
          </>
        )}
      </Dialog>
    </form>
  );
}
