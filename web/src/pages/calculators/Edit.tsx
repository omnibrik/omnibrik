// Сборка калькулятора: поля, строки расчёта и живой результат рядом.
import { ArrowDown, ArrowUp, ChevronDown, Plus, Trash2, X } from 'lucide-react';
import { Popover } from 'radix-ui';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { CALC_FIELD_TYPES, CALC_LINE_TYPES, calcDefaults, calcFields, calculatorProblems, hasCode, SHOWS, type CalcCode, type CalcField, type CalcLine, type CalculatorDef, type CalculatorItem } from '@crm/shared/calculator';
import { CALCULATOR_SAMPLES, sampleDef } from '@crm/shared/calculator-samples';
import { exprIn, FUNCTIONS, wordOf } from '@crm/shared/expr';
import { FIELD_TYPES, isEmpty, parseValue, type FieldDef, type ListOption, type RowData } from '@crm/shared/fields';
import { formulaToIds, formulaToNames } from '@crm/shared/formula';
import { tr } from '@crm/shared/i18n';
import type { ViewGrant } from '@crm/shared/rights';
import { api, useGet, useSend } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { useCan, useDirectory } from '../../app/session';
import { FieldInput, FieldsForm } from '../../ui/fields';
import { Chips, Empty, Icon, IconButton, IconPicker, Loading, PageHead, Picker, Segmented, Select, TextField, Toggle } from '../../ui/kit';
import { codeName } from '../processes/builder/code/names';
import { uid } from '../processes/model/edit';
import { Results, useCalculated, type Answer } from './calc';
import './calculators.css';

const Editor = lazy(() => import('../processes/builder/code/Editor'));

interface Draft {
  name: string;
  about: string;
  icon: string;
  def: CalculatorDef;
  version: number;
}
const EMPTY: Draft = { name: '', about: '', icon: 'calculator', version: 0, def: { fields: [], lines: [], note: '' } };
const same = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

function sampleDraft(id: string | null): Draft {
  const s = CALCULATOR_SAMPLES.find((x) => x.id === id);
  if (s) return { ...EMPTY, name: tr(s.name), about: tr(s.about), icon: s.icon, def: sampleDef(s) };
  return { ...EMPTY, def: { fields: [{ id: uid('f'), name: tr('Сумма'), type: 'money', required: true }], lines: [{ id: uid('l'), name: tr('Результат'), type: 'money', expr: '', show: 'big' }], note: '' } };
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => <div className="input-field"><span>{label}</span>{children}</div>;

/** Валюта суммы: основная, своя или из поля, где её выбирают. */
function CurrencyOf({ field, fields, onChange }: { field: Pick<FieldDef, 'id' | 'currency' | 'currencyField'>; fields: CalcField[]; onChange: (p: Pick<FieldDef, 'currency' | 'currencyField'>) => void }) {
  const d = useDirectory();
  return (
    <Row label={tr('Валюта')}>
      <Select label={tr('Валюта суммы')} value={field.currencyField ? `field:${field.currencyField}` : (field.currency ?? 'main')}
        options={[
          { value: 'main', label: d.currency ? tr('Основная, {code}', { code: d.currency }) : tr('Основная валюта') },
          ...fields.filter((f) => f.type === 'currency').map((f) => ({ value: `field:${f.id}`, label: tr('Из поля «{name}»', { name: f.name || '…' }) })),
          ...d.currencies.map((c) => ({ value: c.code, label: c.name === c.code ? c.code : `${c.code}, ${c.name}` })),
        ]}
        onChange={(v) => onChange(v === 'main' ? { currency: undefined, currencyField: undefined } : v.startsWith('field:') ? { currency: undefined, currencyField: v.slice(6) } : { currency: v, currencyField: undefined })} />
    </Row>
  );
}

function Options({ options, onChange }: { options: ListOption[]; onChange: (o: ListOption[]) => void }) {
  return (
    <Row label={tr('Варианты')}>
      {options.map((o, i) => (
        <div key={o.id} className="row">
          <TextField label={tr('Вариант {n}', { n: i + 1 })} placeholder={tr('Название варианта')} value={o.label} onChange={(label) => onChange(options.map((x) => (x.id === o.id ? { ...x, label } : x)))} />
          <IconButton label={tr('Убрать вариант')} side="left" onClick={() => onChange(options.filter((x) => x.id !== o.id))}><X size={15} /></IconButton>
        </div>
      ))}
      <button type="button" className="add" onClick={() => onChange([...options, { id: uid('o'), label: '' }])}><Plus size={15} /> {tr('Вариант')}</button>
    </Row>
  );
}

interface CardProps {
  title: string;
  about: string;
  open: boolean;
  problem?: string;
  first: boolean;
  last: boolean;
  onOpen: () => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  children: ReactNode;
}
function Card({ title, about, open, problem, first, last, onOpen, onMove, onRemove, children }: CardProps) {
  return (
    <li className="calc-card" data-open={open || undefined} data-bad={!!problem || undefined}>
      <button type="button" className="calc-card-head" aria-expanded={open} onClick={onOpen}>
        <span><b>{title || tr('Без названия')}</b><small>{problem ?? about}</small></span>
        <ChevronDown size={16} />
      </button>
      {open && (
        <div className="calc-card-body">
          {children}
          <div className="row calc-card-acts">
            <IconButton label={tr('Выше')} side="top" disabled={first} onClick={() => onMove(-1)}><ArrowUp size={15} /></IconButton>
            <IconButton label={tr('Ниже')} side="top" disabled={last} onClick={() => onMove(1)}><ArrowDown size={15} /></IconButton>
            <IconButton label={tr('Удалить')} side="top" onClick={onRemove}><Trash2 size={15} /></IconButton>
          </div>
        </div>
      )}
    </li>
  );
}

function FieldBody({ field, fields, set }: { field: CalcField; fields: CalcField[]; set: (p: Partial<CalcField>) => void }) {
  const start = parseValue(field, field.default);
  return (
    <>
      <Row label={tr('Название')}><TextField label={tr('Название поля')} value={field.name} onChange={(name) => set({ name })} /></Row>
      <Row label={tr('Что вводят')}>
        <Select label={tr('Тип поля')} value={field.type} options={CALC_FIELD_TYPES.map((t) => ({ value: t as string, label: tr(FIELD_TYPES[t]) }))}
          onChange={(t) => set({ type: t as CalcField['type'], default: undefined, currency: undefined, currencyField: undefined, options: t === 'list' ? [{ id: uid('o'), label: '' }, { id: uid('o'), label: '' }] : undefined })} />
      </Row>
      {field.type === 'list' && <Options options={field.options ?? []} onChange={(options) => set({ options, default: undefined })} />}
      {field.type === 'money' && <CurrencyOf field={field} fields={fields} onChange={set} />}
      <Row label={tr('Начальное значение')}>
        <FieldInput field={{ ...field, name: tr('Начальное значение'), required: false, hint: undefined }} value={field.default} data={calcDefaults({ fields, lines: [], note: '' })} onChange={(v) => set({ default: v ?? undefined })} />
        {!start.ok && <small className="form-error" role="alert">{start.error}</small>}
      </Row>
      <Row label={tr('Подсказка')}><TextField label={tr('Подсказка под полем')} value={field.hint ?? ''} onChange={(hint) => set({ hint: hint || undefined })} /></Row>
      <Toggle on={!!field.required} onChange={(on) => set({ required: on || undefined })}>{tr('Без этого поля не считать')}</Toggle>
    </>
  );
}

/** Формула с названиями. В калькуляторе она хранится по id, поэтому поле можно переименовать. */
function Formula({ value, onChange, fields, above }: { value: string; onChange: (expr: string) => void; fields: FieldDef[]; above: FieldDef[] }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(() => exprIn(formulaToNames(value, fields)));
  const [help, setHelp] = useState(false);
  const names = JSON.stringify(fields.map((f) => [f.id, f.name]));
  useEffect(() => {
    setText((t) => (formulaToIds(t, fields) === value ? t : exprIn(formulaToNames(value, fields))));
    // Набранный текст меняем, только если поле переименовали или формулу заменили снаружи.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, names]);
  const change = (next: string) => {
    setText(next);
    onChange(formulaToIds(next, fields));
  };
  const put = (piece: string, back = 0) => {
    const el = box.current;
    const [from, to] = el ? [el.selectionStart, el.selectionEnd] : [text.length, text.length];
    change(text.slice(0, from) + piece + text.slice(to));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(from + piece.length - back, from + piece.length - back);
    });
  };
  return (
    <Row label={tr('Формула')}>
      <textarea ref={box} className="input" rows={2} aria-label={tr('Формула')} spellCheck={false} placeholder={tr('Например, {Сумма} * 2%')} value={text} onChange={(e) => change(e.target.value)} />
      <div className="calc-insert">
        {above.map((f) => <button key={f.id} type="button" className="chip" onClick={() => put(`{${f.name}}`)}>{f.name || '…'}</button>)}
        <button type="button" className="add" aria-expanded={help} onClick={() => setHelp(!help)}>{tr('Функции')}</button>
      </div>
      {help && (
        <ul className="calc-functions">
          {Object.entries(FUNCTIONS).map(([name, f]) => <li key={name}><button type="button" onClick={() => put(`${wordOf(name)}()`, f.args[1] ? 1 : 0)}>{f.about}</button></li>)}
          <li className="hint">{tr('Действия: + − * / ^ %, сравнение = <> > <, слова «и», «или», «не»')}</li>
        </ul>
      )}
    </Row>
  );
}

function CodeBody({ code, above, onChange, may }: { code: CalcCode; above: FieldDef[]; onChange: (c: CalcCode) => void; may: boolean }) {
  const names = code.inputs.map((x) => x.name);
  const name = (ref: string) => above.find((f) => f.id === ref)?.name ?? tr('удалённое поле');
  return (
    <Row label={tr('Код на JavaScript')}>
      <p className="hint">{may ? tr('Верните одно значение, например: return input.sum * 2. Считает сервер, поэтому ответ приходит с небольшой задержкой') : tr('Менять код может тот, у кого есть право «Добавлять код в процессы»')}</p>
      {code.inputs.map((x, i) => (
        <div key={i} className="row calc-wire">
          <TextField label={tr('Имя в коде')} value={x.name} onChange={(next) => may && onChange({ ...code, inputs: code.inputs.map((y, k) => (k === i ? { ...y, name: next.trim() } : y)) })} />
          <span>{name(x.ref)}</span>
          {may && <IconButton label={tr('Не передавать')} side="left" onClick={() => onChange({ ...code, inputs: code.inputs.filter((_, k) => k !== i) })}><X size={15} /></IconButton>}
        </div>
      ))}
      {may && above.some((f) => !code.inputs.some((x) => x.ref === f.id)) && (
        <Picker label={tr('Передать в код')} placeholder={tr('Передать в код поле или строку')} value={[]} options={above.filter((f) => !code.inputs.some((x) => x.ref === f.id)).map((f) => ({ value: f.id, label: f.name }))}
          onChange={([ref]) => ref && onChange({ ...code, inputs: [...code.inputs, { name: codeName(name(ref), names), ref }] })} />
      )}
      <Suspense fallback={<Loading />}><Editor label={tr('Код')} value={code.text} readOnly={!may} onChange={(text) => onChange({ ...code, text })} /></Suspense>
    </Row>
  );
}

function LineBody({ line, def, set }: { line: CalcLine; def: CalculatorDef; set: (p: Partial<CalcLine>) => void }) {
  const may = useCan('code');
  const all = calcFields(def);
  const above = [...def.fields, ...calcFields({ ...def, fields: [], lines: def.lines.slice(0, def.lines.indexOf(line)) })];
  return (
    <>
      <Row label={tr('Название')}><TextField label={tr('Название строки')} value={line.name} onChange={(name) => set({ name })} /></Row>
      <div className="calc-pair">
        <Row label={tr('Что получится')}>
          <Select label={tr('Тип результата')} value={line.type} options={CALC_LINE_TYPES.map((t) => ({ value: t, label: tr(FIELD_TYPES[t]) }))} onChange={(type) => set({ type, currency: undefined, currencyField: undefined })} />
        </Row>
        <Row label={tr('Как показать')}>
          <Select label={tr('Как показать')} value={line.show} options={(Object.keys(SHOWS) as CalcLine['show'][]).map((s) => ({ value: s, label: tr(SHOWS[s]) }))} onChange={(show) => set({ show })} />
        </Row>
      </div>
      {line.type === 'money' && <CurrencyOf field={line} fields={def.fields} onChange={set} />}
      {may && (
        <Segmented label={tr('Чем считать')} value={line.code ? 'code' : 'expr'} options={[{ value: 'expr', label: tr('Формулой') }, { value: 'code', label: tr('Кодом') }]}
          onChange={(way) => set({ code: way === 'code' ? { inputs: above.reduce<CalcCode['inputs']>((list, f) => [...list, { name: codeName(f.name, list.map((x) => x.name)), ref: f.id }], []), text: '' } : undefined })} />
      )}
      {line.code ? <CodeBody code={line.code} above={above} may={may} onChange={(code) => set({ code })} /> : <Formula value={line.expr} fields={all} above={above} onChange={(expr) => set({ expr })} />}
      <Row label={tr('Пояснение')}><TextField label={tr('Пояснение к строке')} value={line.hint ?? ''} onChange={(hint) => set({ hint: hint || undefined })} /></Row>
    </>
  );
}

function Access({ id }: { id: string }) {
  const d = useDirectory();
  const url = `/grants?object=calculator&objectId=${id}`;
  const grants = useGet<{ roleId: string; objectId: string; rights: ViewGrant }[]>(url);
  const save = useSend((v: { roleId: string; view: boolean }) => api.put('/grants', { roleId: v.roleId, object: 'calculator', objectId: id, rights: { view: v.view } }), { refresh: [url, '/calculators'] });
  const sees = (roleId: string) => {
    const own = (objectId: string) => grants.data?.find((g) => g.roleId === roleId && g.objectId === objectId)?.rights.view;
    return own(id) ?? own('*') ?? false;
  };
  const roles = d.roles.filter((r) => r.key !== 'admin');
  const on = roles.filter((r) => sees(r.id)).map((r) => r.id);
  return (
    <section className="calc-panel">
      <h2>{tr('Кому открыт')}</h2>
      <p className="hint">{tr('Выбранные роли видят калькулятор в меню «Калькуляторы». Шаг процесса открывает его и остальным. Сохраняется сразу')}</p>
      {grants.error ? <p className="hint">{grants.error.message}</p> : !grants.data ? <Loading /> : (
        <Chips options={roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} value={on}
          onChange={(next) => {
            const changed = roles.find((r) => next.includes(r.id) !== on.includes(r.id));
            if (changed && !save.isPending) save.mutate({ roleId: changed.id, view: next.includes(changed.id) });
          }} />
      )}
    </section>
  );
}

function Preview({ def }: { def: CalculatorDef }) {
  const [typed, setTyped] = useState<RowData>({});
  const data = { ...calcDefaults(def), ...typed };
  const may = useCan('code');
  const coded = hasCode(def);
  const written = def.lines.every((l) => !l.code || l.code.text.trim());
  const state = useCalculated(def, data, coded && (!may || !written) ? null : (clean) => api.post<Answer>('/calculators/try', { def, data: clean }));
  return (
    <section className="calc-panel calc-preview">
      <h2>{tr('Как это выглядит')}</h2>
      {def.fields.length > 0 && <FieldsForm fields={def.fields} values={data} errors={state.wrong} onChange={setTyped} />}
      {coded && !may ? <p className="hint">{tr('В калькуляторе есть код. Проверить его расчёт можно после сохранения')}</p> : !written ? <p className="hint">{tr('Результат появится, когда вы напишете код')}</p> : <Results def={def} state={state} all />}
      {!!state.answer?.log?.length && <pre className="calc-log" aria-label={tr('Вывод кода')}>{state.answer.log.join('\n')}</pre>}
      {def.note && <p className="calc-note">{def.note}</p>}
    </section>
  );
}

/** Суммы, списки и даты начальных значений приводятся к виду для хранения. */
function tidy(def: CalculatorDef): CalculatorDef {
  const near = calcDefaults(def);
  return {
    ...def, fields: def.fields.map((f) => {
      const r = parseValue(f, f.default, near);
      return { ...f, name: f.name.trim(), default: r.ok ? r.value : f.default };
    }),
    lines: def.lines.map((l) => ({ ...l, name: l.name.trim() })),
  };
}

function Form({ id, start }: { id: string | null; start: Draft }) {
  const [, go] = useLocation();
  const box = `crm-calculator-${id ?? 'new'}`;
  const [draft, setDraft] = useState<Draft>(() => {
    try {
      const kept = JSON.parse(sessionStorage.getItem(box) ?? 'null') as Draft | null;
      if (kept && (id || !new URLSearchParams(location.search).get('sample'))) return kept;
    } catch {
      sessionStorage.removeItem(box);
    }
    return start;
  });
  const dirty = !same(draft, start);
  const stale = !!id && draft.version !== start.version;
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const { def } = draft;
  useEffect(() => {
    if (dirty) sessionStorage.setItem(box, JSON.stringify(draft));
    else sessionStorage.removeItem(box);
  }, [box, draft, dirty]);
  const saved = useUnsaved(dirty, true);
  const set = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  const setDef = (p: Partial<CalculatorDef>) => setDraft((d) => ({ ...d, def: { ...d.def, ...p } }));

  const problems = useMemo(() => {
    const out = calculatorProblems(def);
    for (const f of def.fields) {
      const r = parseValue(f, f.default, calcDefaults(def));
      if (!r.ok && !isEmpty(f.default)) out[f.id] ??= tr('Начальное значение: {error}', { error: r.error });
    }
    return out;
  }, [def]);
  const save = useSend(() => {
    const body = { name: draft.name, about: draft.about, icon: draft.icon, def: tidy(def) };
    return id ? api.patch<{ id: string; version: number }>(`/calculators/${id}`, { ...body, version: draft.version }) : api.post<{ id: string; version: number }>('/calculators', body);
  }, {
    refresh: ['/calculators'], done: tr('Калькулятор сохранён'),
    onDone: (r) => {
      sessionStorage.removeItem(box);
      saved();
      if (id) go(`/calculators/${id}`);
      // Новому калькулятору ещё нужно открыть доступ, поэтому остаёмся в настройках.
      else go(`/calculators/${r.id}/edit`, { replace: true });
    },
  });
  const served = save.error?.fields ?? {};
  const problem = (key: string) => (shown ? (problems[key] ?? served[key]) : undefined);
  const submit = () => {
    setShown(true);
    const [first] = Object.keys(problems);
    if (first) return first !== '_' && setOpen(first);
    if (draft.name.trim() && !save.isPending) save.mutate();
  };

  const list = <T extends { id: string }>(items: T[], put: (next: T[]) => void) => ({
    patch: (key: string, p: Partial<T>) => put(items.map((x) => (x.id === key ? { ...x, ...p } : x))),
    move: (i: number, by: -1 | 1) => {
      const next = [...items];
      [next[i], next[i + by]] = [next[i + by], next[i]];
      put(next);
    },
    remove: (key: string) => put(items.filter((x) => x.id !== key)),
    add: (x: T) => {
      put([...items, x]);
      setOpen(x.id);
    },
  });
  const fields = list(def.fields, (next) => setDef({ fields: next }));
  const lines = list(def.lines, (next) => setDef({ lines: next }));
  const nameOf = (f: FieldDef) => tr(FIELD_TYPES[f.type]) + (f.required ? `, ${tr('обязательное')}` : '');

  return (
    <div className="page calc-page">
      <PageHead title={id ? draft.name || tr('Калькулятор') : tr('Новый калькулятор')}
        actions={(
          <>
            {dirty && id && <button type="button" className="btn" onClick={() => { setDraft(start); setShown(false); }}>{tr('Отменить правки')}</button>}
            <Link href={id ? `/calculators/${id}` : '/calculators'} className="btn">{tr('Закрыть')}</Link>
            <button type="button" className="btn primary" disabled={save.isPending || (!dirty && !!id) || stale} onClick={submit}>{save.isPending ? tr('Сохраняем…') : tr('Сохранить')}</button>
          </>
        )} />
      {stale && (
        <p className="calc-alert" role="alert">
          <span>{tr('Пока вы правили, калькулятор изменил кто-то другой. Ваши правки не записаны.')}</span>
          <button type="button" className="btn small" onClick={() => setDraft(start)}>{tr('Открыть свежую версию')}</button>
        </p>
      )}
      {shown && Object.keys({ ...problems, ...served }).length > 0 && (
        <p className="calc-alert" role="alert">{problems._ ?? served._ ?? tr('Исправьте отмеченное, и калькулятор можно будет сохранить')}</p>
      )}
      <div className="calc-board calc-edit">
        <div className="calc-column">
          <section className="calc-panel">
            <Row label={tr('Название')}>
              <div className="row">
                <Popover.Root>
                  <Popover.Trigger asChild><button type="button" className="calc-pick" aria-label={tr('Выбрать значок')}><Icon name={draft.icon} /></button></Popover.Trigger>
                  <Popover.Portal><Popover.Content className="menu calc-icons" align="start" sideOffset={6} collisionPadding={12}><IconPicker value={draft.icon} onChange={(icon) => set({ icon })} /></Popover.Content></Popover.Portal>
                </Popover.Root>
                <TextField label={tr('Название калькулятора')} placeholder={tr('Например, Обмен валюты')} value={draft.name} onChange={(name) => set({ name })} />
              </div>
              {shown && !draft.name.trim() && <small className="form-error" role="alert">{tr('Напишите название')}</small>}
            </Row>
            <Row label={tr('Описание')}><TextField long label={tr('Описание')} placeholder={tr('Что он считает и когда пригодится')} value={draft.about} onChange={(about) => set({ about })} /></Row>
          </section>
          <section className="calc-panel">
            <h2>{tr('Что вводит человек')}</h2>
            {def.fields.length > 0 && (
              <ul className="calc-cards">
                {def.fields.map((f, i) => (
                  <Card key={f.id} title={f.name} about={nameOf(f)} problem={problem(f.id)} open={open === f.id} onOpen={() => setOpen(open === f.id ? null : f.id)} first={i === 0} last={i === def.fields.length - 1} onMove={(by) => fields.move(i, by)} onRemove={() => fields.remove(f.id)}>
                    <FieldBody field={f} fields={def.fields} set={(p) => fields.patch(f.id, p)} />
                  </Card>
                ))}
              </ul>
            )}
            <button type="button" className="add" onClick={() => fields.add({ id: uid('f'), name: '', type: 'number' })}><Plus size={15} /> {tr('Добавить поле')}</button>
          </section>
          <section className="calc-panel">
            <h2>{tr('Что считается')}</h2>
            <p className="hint">{tr('Строки считаются сверху вниз. В формуле можно использовать поля и строки, которые стоят выше')}</p>
            {def.lines.length > 0 && (
              <ul className="calc-cards">
                {def.lines.map((l, i) => (
                  <Card key={l.id} title={l.name} about={l.code ? tr('Считается кодом') : exprIn(formulaToNames(l.expr, calcFields(def))) || tr('Формулы пока нет')} problem={problem(l.id)} open={open === l.id} onOpen={() => setOpen(open === l.id ? null : l.id)} first={i === 0} last={i === def.lines.length - 1} onMove={(by) => lines.move(i, by)} onRemove={() => lines.remove(l.id)}>
                    <LineBody line={l} def={def} set={(p) => lines.patch(l.id, p)} />
                  </Card>
                ))}
              </ul>
            )}
            <button type="button" className="add" onClick={() => lines.add({ id: uid('l'), name: '', type: 'number', expr: '', show: 'row' })}><Plus size={15} /> {tr('Добавить строку')}</button>
          </section>
          <section className="calc-panel">
            <Row label={tr('Пояснение под расчётом')}><TextField long label={tr('Пояснение под расчётом')} placeholder={tr('Например, откуда берётся курс')} value={def.note} onChange={(note) => setDef({ note })} /></Row>
          </section>
          {id && <Access id={id} />}
        </div>
        <Preview def={def} />
      </div>
    </div>
  );
}

export function CalculatorEdit({ id }: { id: string | null }) {
  const sections = useCan('sections');
  const processes = useCan('processes');
  const builds = sections || processes;
  const sample = new URLSearchParams(useSearch()).get('sample');
  const { data, error } = useGet<CalculatorItem>(id && `/calculators/${id}`);
  const fresh = useMemo(() => sampleDraft(sample), [sample]);
  if (!builds) return <Empty title={tr('Менять калькуляторы вам нельзя')} text={tr('Это делает тот, кто настраивает разделы меню или процессы.')}><Link href="/calculators" className="btn">{tr('Все калькуляторы')}</Link></Empty>;
  if (error) return <Empty title={tr('Калькулятор недоступен')} text={error.message}><Link href="/calculators" className="btn">{tr('Все калькуляторы')}</Link></Empty>;
  if (!id) return <Form id={null} start={fresh} />;
  if (!data) return <Loading />;
  if (data.archived) return <Empty title={tr('Калькулятор в архиве')} text={tr('Верните его из архива, чтобы менять.')}><Link href="/calculators" className="btn">{tr('Все калькуляторы')}</Link></Empty>;
  return <Form id={id} start={{ name: data.name, about: data.about, icon: data.icon, def: data.def, version: data.version }} />;
}
