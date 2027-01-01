// Настройки шагов с данными, деньгами, другими процессами и сервисами.
import { Plus, X } from 'lucide-react';
import { inWords } from '@crm/shared/cast';
import { isComputed, kindOf, ownerFieldOf, SYSTEM_FIELDS, type FieldDef, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { currencyOf } from '@crm/shared/money';
import type { ActionStep, CalcStep, ConvertStep, FormField, HttpStep, MoneyStep, Operand, RecordStep, RecordValue, SubprocessStep } from '@crm/shared/process';
import { allSteps, loopOf } from '@crm/shared/tree';
import { useCan, useDirectory } from '../../../app/session';
import { FilterEditor } from '../../../ui/FilterEditor';
import { Field, IconButton, Radios, Select, TextField, Toggle } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { matchInputs, newBranch, newField } from '../model/edit';
import { joinParts, sentence } from '../model/text';
import { useStore } from '../store';
import { useCtx } from './context';
import { useConditionValues, WhoField } from './fields';
import { FieldShape } from './FormBuilder';
import { HttpTest } from './HttpTest';
import { ExprField, OperandField, TemplateField } from './values';

type Set<T> = (p: Partial<T>, key?: string) => void;
function useSet<T extends { id: string }>(step: T): Set<T> {
  const patch = useStore((s) => s.patchStep);
  return (p, key) => patch(step.id, p, key);
}
/** Постоянные значения набора: из них соседние суммы берут валюту. */
const constants = (list: [string, Operand][]): RowData => Object.fromEntries(list.flatMap(([k, o]) => ('value' in o && o.value !== null ? [[k, o.value]] : [])));

const NUMBER: FieldDef = { id: 'rate', name: tr('Курс'), type: 'number' };

/** В поле пишут значение или очищают его. Число и сумму можно ещё прибавить или отнять и не дать им стать меньше границы. */
function HowField({ field, row, moves, near, onChange }: { field: FieldDef; row: RecordValue; /** Строка уже есть, поэтому к ней можно прибавить. */ moves: boolean; near: RowData; onChange: (row: RecordValue, key?: string) => void }) {
  const counts = field.type === 'number' || field.type === 'money';
  const op = row.op ?? 'set';
  // Новая строка и так пустая: очищать в ней есть что, только если поле заполняется само.
  if (op === 'set' && !moves && !field.initial) return <OperandField field={field} near={near} value={row.value} onChange={(value) => onChange({ ...row, value }, 'value')} />;
  const how = (
    <Select label={tr('Что сделать с «{name}»', { name: field.name })} value={op}
      options={[{ value: 'set', label: tr('Записать значение') }, ...(counts && (moves || op === 'add' || op === 'sub') ? [{ value: 'add' as const, label: tr('Прибавить') }, { value: 'sub' as const, label: tr('Отнять') }] : []), { value: 'clear', label: tr('Очистить') }]}
      onChange={(next) => onChange(next === 'clear' ? { fieldId: row.fieldId, op: next, value: { value: null } } : { ...row, op: next === 'set' ? undefined : next })} />
  );
  if (op === 'clear') return <>{how}<p className={field.required ? 'error' : 'hint'}>{field.required ? tr('Это поле обязательное, очистить его нельзя') : moves ? tr('Поле станет пустым') : tr('Начальное значение не подставится, поле останется пустым')}</p></>;
  return (
    <>
      {how}
      <OperandField field={field} near={near} value={row.value} onChange={(value) => onChange({ ...row, value }, 'value')} />
      {counts && moves && (row.min ? (
        <>
          <div className="rule-row between">
            <b>{tr('Не меньше чем')}</b>
            <IconButton label={tr('Убрать границу')} side="left" onClick={() => onChange({ ...row, min: undefined })}><X size={15} /></IconButton>
          </div>
          <OperandField field={{ ...field, name: tr('Не меньше чем') }} near={near} value={row.min} onChange={(min) => onChange({ ...row, min }, 'min')} />
        </>
      ) : <button type="button" className="add" onClick={() => onChange({ ...row, min: { value: 0 } })}><Plus size={15} /> {tr('Не меньше чем…')}</button>)}
    </>
  );
}

export function RecordForm({ step }: { step: RecordStep }) {
  const patch = useSet(step);
  const d = useDirectory();
  const { ctx } = useCtx();
  /** Ветка «Не хватило» без границы не сработает никогда: пустая уходит вместе с последней границей. */
  const set: typeof patch = (p, key) => {
    const next = { ...step, ...p };
    const idle = !!next.branches && next.branches.every((b) => !b.steps.length) && (next.op !== 'update' || !next.set.some((x) => x.min));
    patch(idle ? { ...p, branches: undefined } : p, key);
  };
  const { dyn } = useConditionValues();
  const fields = d.base(step.baseId)?.fields ?? [];
  const writable = fields.filter((f) => !isComputed(f));
  /** Поле, за которым ответственный следует сам: шаг его заполняет, и спрашивать уже не о чем. */
  const lead = ownerFieldOf(fields);
  const led = !!lead && step.set.some((x) => x.fieldId === lead.id);
  const { start, steps } = ctx.def;
  const loop = loopOf(steps, step.id);
  const targetsIn = (baseId: string | null) => [
    ...(loop && loop.baseId === baseId ? [{ value: `step:${loop.id}`, label: tr('Текущая строка прохода') }] : []),
    ...((start.kind === 'row' || start.kind === 'client' || start.kind === 'date') && start.baseId === baseId ? [{ value: 'source', label: start.kind === 'client' ? tr('Строка клиента') : tr('Строка, с которой началась заявка') }] : []),
    ...(allSteps(steps).some((s) => s.kind === 'issue' && s.baseId === baseId) ? [{ value: 'issued', label: tr('Выданные строки') }] : []),
    ...allSteps(steps).filter((s) => s.kind === 'record' && s.id !== step.id && s.baseId === baseId).map((s) => ({ value: `step:${s.id}`, label: tr('Из шага «{n}»', { n: joinParts(sentence(s, ctx)) }) })),
    // Одна строка из шага, который нашёл несколько, встречается в готовых шаблонах: её видно, пока она выбрана.
    ...ctx.values.filter((v) => v.field.type === 'link' && v.field.linkBaseId === baseId && (v.group !== 'step' || step.target === `ref:${v.ref}`)).map((v) => ({ value: `ref:${v.ref}`, label: tr('Из поля «{name}»', { name: v.field.name }) })),
    { value: 'filter', label: tr('Найти по условию') },
  ];
  const targets = targetsIn(step.baseId);
  const near = constants(step.set.map((x) => [x.fieldId, x.value]));
  /** Вместе с постоянной валютой меняется запись сумм, которые в ней указаны. */
  const change = (at: number, next: RecordValue): RecordValue[] =>
    step.set.map((x, k) => {
      const f = fields.find((y) => y.id === x.fieldId);
      if (k === at || !f || f.type !== 'money' || f.currencyField !== next.fieldId || JSON.stringify(next.value) === JSON.stringify(step.set[at].value)) return k === at ? next : x;
      const was = currencyOf(f, near);
      return { ...x, value: inWords(x.value, was), ...(x.min ? { min: inWords(x.min, was) } : {}) };
    });
  return (
    <>
      <Field q={tr('Что сделать со строкой?')}>
        <Select label={tr('Действие')} value={step.op} options={[{ value: 'create', label: tr('Создать новую') }, { value: 'update', label: tr('Изменить') }, { value: 'find', label: tr('Найти') }]} onChange={(op) => set({ op, ...(op === 'find' ? { owner: undefined } : {}), ...(op === 'update' && step.baseId && !targets.some((t) => t.value === step.target) ? { target: targets[0].value } : {}) })} />
      </Field>
      <Field q={tr('В какой базе?')}>
        <Select label={tr('База')} placeholder={tr('Выберите базу')} value={step.baseId} options={d.bases.map((b) => ({ value: b.id, label: b.name }))}
          onChange={(baseId) => baseId !== step.baseId && set({ baseId, set: [], filter: { match: 'all', items: [] }, target: targetsIn(baseId)[0].value })} />
      </Field>
      {step.baseId && step.op === 'update' && (
        <Field q={tr('Какую строку изменить?')}>
          <Select label={tr('Какую строку')} placeholder={tr('Выберите строку')} value={step.target} options={targets} onChange={(target) => set({ target })} />
        </Field>
      )}
      {step.baseId && (step.op === 'find' || (step.op === 'update' && step.target === 'filter')) && (
        <Field q={tr('Какую строку искать?')} hint={tr('Берётся первая подходящая. Дальше её поля можно использовать в условиях и текстах')}>
          <FilterEditor filter={step.filter} fields={[...fields, ...SYSTEM_FIELDS]} dyn={dyn} empty={tr('Добавьте условие поиска')} onChange={(filter) => set({ filter }, 'filter')} />
        </Field>
      )}
      {step.baseId && step.op !== 'find' && (
        <Field q={tr('Какие значения записать?')}>
          {step.set.map((row, i) => {
            const field = writable.find((f) => f.id === row.fieldId);
            return (
              <div key={i} className="rule">
                <div className="rule-row">
                  <Select label={tr('Поле')} placeholder={row.fieldId ? tr('Поле удалено') : tr('Поле')} value={field ? field.id : null}
                    options={writable.filter((f) => f.id === row.fieldId || !step.set.some((x) => x.fieldId === f.id)).map((f) => ({ value: f.id, label: f.required ? `${f.name} *` : f.name }))}
                    onChange={(fieldId) => set({ set: step.set.map((x, k) => (k === i ? { fieldId, value: { value: null } } : x)) })} />
                  <IconButton label={tr('Убрать поле')} side="left" onClick={() => set({ set: step.set.filter((_, k) => k !== i) })}><X size={15} /></IconButton>
                </div>
                {field && <HowField field={field} row={row} moves={step.op === 'update'} near={near} onChange={(next, key) => set({ set: change(i, next) }, key && `${key}-${i}`)} />}
              </div>
            );
          })}
          <button type="button" className="add" onClick={() => set({ set: [...step.set, { fieldId: '', value: { value: null } }] })}><Plus size={15} /> {tr('Добавить поле')}</button>
          {step.op === 'create' && writable.some((f) => f.required && !step.set.some((x) => x.fieldId === f.id)) && (
            <p className="hint">{tr('Обязательные поля: {list}', { list: writable.filter((f) => f.required && !step.set.some((x) => x.fieldId === f.id)).map((f) => f.name).join(', ') })}</p>
          )}
        </Field>
      )}
      {step.baseId && step.op !== 'find' && (led && !step.owner ? <p className="hint">{tr('Отвечать за строку будет тот, кто записан в поле «{name}»', { name: lead!.name })}</p> : (
        <WhoField q={tr('Кто отвечает за строку?')} who={step.owner ?? null} onChange={(owner, key) => set({ owner }, key)}
          row={{ keep: step.op === 'create' ? tr('Как обычно: автор заявки') : tr('Не менять'), onKeep: () => set({ owner: undefined }) }} />
      ))}
      {((step.op === 'update' && step.set.some((x) => x.min)) || step.branches) && (
        <Field q={tr('Что делать, если не хватает?')} hint={tr('Строка останется как была. Две заявки сразу последнее не заберут: они считаются по очереди')}>
          <Radios label={tr('Если не хватает')} value={step.branches ? 'branch' : 'stop'}
            options={[{ value: 'stop', label: tr('Остановить заявку'), hint: tr('В ней будет написано, чего и сколько не хватило. Шаг можно повторить') }, { value: 'branch', label: tr('Пойти по отдельной ветке'), hint: tr('На схеме появятся ветки «Хватило» и «Не хватило»') }]}
            onChange={(v) => {
              if (v === 'branch') return patch({ branches: [newBranch(tr('Хватило'), null), newBranch(tr('Не хватило'), null)] });
              const lost = step.branches?.some((b) => b.steps.length);
              patch({ branches: undefined });
              if (lost) say(tr('Ветки удалены вместе с шагами'), () => useStore.getState().undo());
            }} />
        </Field>
      )}
    </>
  );
}

export function MoneyForm({ step }: { step: MoneyStep }) {
  const set = useSet(step);
  const d = useDirectory();
  const { ctx } = useCtx();
  const account = d.account(step.accountId);
  const constant = step.currency && 'value' in step.currency ? String(step.currency.value ?? '') : '';
  const own = step.amount && 'ref' in step.amount ? currencyName(ctx.field(step.amount.ref), (ref) => ctx.field(ref)?.name) : null;
  const currency = !step.currency ? 'auto' : 'ref' in step.currency ? `ref:${step.currency.ref}` : constant;
  /** В какой валюте написана постоянная сумма. */
  const codeOf = (x: Pick<MoneyStep, 'op' | 'accountId' | 'currency'>) => (x.currency && 'value' in x.currency ? String(x.currency.value ?? '') : '') || (x.op === 'accrual' ? undefined : d.account(x.accountId)?.currency);
  const move = (p: Partial<Pick<MoneyStep, 'op' | 'accountId' | 'currency' | 'categoryId'>>) => {
    const was = codeOf(step);
    set(was === codeOf({ ...step, ...p }) ? p : { ...p, amount: inWords(step.amount, was) });
  };
  const mayDiffer = !!account && (currency === 'auto' ? !!own && own !== account.currency : currency !== account.currency);
  return (
    <>
      <Field q={tr('Что записать?')}>
        <Radios label={tr('Вид операции')} value={step.op}
          options={[{ value: 'income', label: tr('Доход') }, { value: 'expense', label: tr('Расход') }, { value: 'accrual', label: tr('Начисление к зарплате'), hint: tr('Попадёт в ведомость сотрудника за месяц') }]}
          onChange={(op) => move({ op, categoryId: op === step.op ? step.categoryId : null })} />
      </Field>
      {step.op === 'accrual' ? <WhoField q={tr('Кому начислить?')} pay who={step.who} onChange={(who, key) => set({ who }, key)} /> : (
        <>
          <Field q={tr('По какой статье?')}>
            <Select label={tr('Статья')} placeholder={tr('Выберите статью')} value={step.categoryId} options={d.categories.filter((c) => c.kind === step.op).map((c) => ({ value: c.id, label: c.name }))} onChange={(categoryId) => set({ categoryId })} />
          </Field>
          <Field q={step.op === 'income' ? tr('На какой счёт?') : tr('С какого счёта?')} hint={d.accounts.length ? undefined : tr('Счетов пока нет. Их создают в разделе «Финансы»')}>
            <Select label={tr('Счёт')} placeholder={tr('Выберите счёт')} value={step.accountId} options={d.accounts.map((a) => ({ value: a.id, label: `${a.name}, ${a.currency}` }))} onChange={(accountId) => move({ accountId })} />
          </Field>
        </>
      )}
      <Field q={tr('Какая сумма?')}>
        <OperandField field={{ id: 'amount', name: tr('Сумма'), type: 'money', currency: codeOf(step) }} value={step.amount} onChange={(amount) => set({ amount }, 'amount')} />
      </Field>
      <Field q={tr('В какой валюте эта сумма?')} hint={mayDiffer ? tr('Сумма пересчитается в валюту счёта, {currency}, по курсу на день операции', { currency: account.currency }) : undefined}>
        <Select label={tr('Валюта суммы')} value={currency}
          options={[
            { value: 'auto', label: own ? tr('Как у поля суммы, {own}', { own }) : step.op === 'accrual' ? tr('Основная валюта') : tr('Валюта счёта') },
            ...ctx.values.filter((v) => v.field.type === 'currency').map((v) => ({ value: `ref:${v.ref}`, label: tr('Из поля «{name}»', { name: v.field.name }) })),
            ...d.currencies.map((c) => ({ value: c.code, label: c.code })),
          ]}
          onChange={(v) => move({ currency: v === 'auto' ? null : v.startsWith('ref:') ? { ref: v.slice(4) } : { value: v } })} />
        {step.op !== 'accrual' && mayDiffer && <RateSet value={step.rateSetId ?? null} onChange={(rateSetId) => set({ rateSetId })} />}
      </Field>
      {step.op !== 'accrual' && (
        <Field q={tr('Каким днём провести?')} hint={tr('Пусто: сегодня. Если месяц уже закрыт, тоже сегодня')}>
          <OperandField field={{ id: 'day', name: tr('День операции'), type: 'date' }} value={step.day ?? null} onChange={(day) => set({ day }, 'day')} />
        </Field>
      )}
      <Field q={tr('Комментарий к операции')}>
        <TemplateField label={tr('Комментарий')} placeholder={tr('Например, Оплата заказа')} value={step.comment} onChange={(comment) => set({ comment }, 'comment')} />
      </Field>
    </>
  );
}
const currencyName = (f: FieldDef | undefined, name: (ref: string) => string | undefined): string | null =>
  !f || kindOf(f) !== 'money' ? null : f.currencyField ? tr('из поля «{currencyField}»', { currencyField: name(f.currencyField) ?? '…' }) : currencyOf(f);

function RateSet({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const d = useDirectory();
  const main = d.rateSets.find((s) => s.key === 'main');
  return (
    <Select label={tr('Набор курсов')} value={value ?? main?.id ?? null} placeholder={tr('Набор курсов удалён, выберите другой')} options={d.rateSets.map((s) => ({ value: s.id, label: tr('Курс «{name}»', { name: s.name }) }))}
      onChange={(id) => onChange(id === main?.id ? null : id)} />
  );
}

export function CalcForm({ step }: { step: CalcStep }) {
  const set = useSet(step);
  const { ctx } = useCtx();
  return (
    <>
      <Field q={tr('Что посчитать?')}>
        <ExprField label={tr('Формула')} value={step.expr} result={ctx.field(`data.${step.field.id}`) ?? step.field} onChange={(expr) => set({ expr }, 'expr')} />
      </Field>
      <Field q={tr('Куда записать результат?')} hint={tr('Станет полем заявки: его можно использовать дальше')}>
        <FieldShape field={step.field} types={['number', 'money', 'text', 'date', 'bool']} />
      </Field>
    </>
  );
}

export function ConvertForm({ step }: { step: ConvertStep }) {
  const set = useSet(step);
  const d = useDirectory();
  const { ctx } = useCtx();
  const source = step.amount && 'ref' in step.amount ? ctx.field(step.amount.ref) : undefined;
  const currencies = ctx.values.filter((v) => v.field.type === 'currency');
  const options = (group: typeof currencies) => [...group.map((v) => ({ value: `ref:${v.ref}`, label: tr('Из поля «{name}»', { name: v.field.name }) })), ...d.currencies.map((c) => ({ value: c.code, label: c.name === c.code ? c.code : `${c.code}, ${c.name}` }))];
  const show = (o: Operand | null) => (!o ? null : 'ref' in o ? `ref:${o.ref}` : 'value' in o ? String(o.value) : null);
  const read = (v: string): Operand => (v.startsWith('ref:') ? { ref: v.slice(4) } : { value: v });
  /** Валюта поля результата всегда совпадает с выбранной. */
  const setTo = (v: string) => {
    const to = read(v);
    const currency = 'ref' in to ? { currency: undefined, currencyField: to.ref.slice(5) } : { currency: v, currencyField: undefined };
    useStore.getState().patchField(step.field.id, currency);
    set({ to }, 'to');
  };
  const from = step.from && 'value' in step.from ? String(step.from.value) : undefined;
  return (
    <>
      <Field q={tr('Какую сумму пересчитать?')}>
        <OperandField field={{ id: 'amount', name: tr('Сумма'), type: 'money', currency: from }} value={step.amount} onChange={(amount) => set({ amount }, 'amount')} />
      </Field>
      <Field q={tr('Из какой валюты?')}>
        <Select label={tr('Из какой валюты')} value={show(step.from) ?? 'own'} options={[{ value: 'own', label: !source ? tr('Основная валюта') : currencyName(source, (r) => ctx.field(r)?.name) ? tr('Валюта поля, {currency}', { currency: currencyName(source, (r) => ctx.field(r)?.name)! }) : tr('Валюта поля, основная') }, ...options(currencies)]}
          onChange={(v) => set({ from: v === 'own' ? null : read(v), amount: inWords(step.amount, from) })} />
      </Field>
      <Field q={tr('В какую валюту?')}>
        <Select label={tr('В какую валюту')} placeholder={tr('Выберите валюту')} value={show(step.to)} options={options(currencies.filter((v) => v.group === 'data'))} onChange={setTo} />
      </Field>
      <Field q={tr('По какому курсу?')}>
        <Radios label={tr('Курс')} value={step.rate.kind} options={[{ value: 'set', label: tr('Из набора курсов') }, { value: 'value', label: tr('Свой курс'), hint: tr('Сколько новой валюты стоит единица прежней') }]}
          onChange={(kind) => set({ rate: kind === 'set' ? { kind, setId: null } : { kind, value: { value: null } } })}
          extra={{
            set: step.rate.kind === 'set' && <RateSet value={step.rate.setId} onChange={(setId) => set({ rate: { kind: 'set', setId } })} />,
            value: step.rate.kind === 'value' && <OperandField field={NUMBER} value={step.rate.value} onChange={(value) => set({ rate: { kind: 'value', value } }, 'rate')} />,
          }} />
        <Percent value={step.markup} onChange={(markup) => set({ markup }, 'markup')} />
      </Field>
      <Field q={tr('Как назвать результат?')} hint={tr('Станет полем заявки: его можно использовать дальше')}>
        <TextField label={tr('Название суммы')} placeholder={tr('Например, К оплате')} value={step.field.name} onChange={(name) => useStore.getState().patchField(step.field.id, { name }, 'name')} />
        <Toggle on={!!step.rateField} onChange={(on) => set({ rateField: on ? newField('number', tr('Курс сделки')) : null })}>{tr('Сохранить использованный курс')}</Toggle>
        {step.rateField && <TextField label={tr('Название курса')} value={step.rateField.name} onChange={(name) => useStore.getState().patchField(step.rateField!.id, { name }, 'name')} />}
      </Field>
    </>
  );
}
function Percent({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <label className="row">
      <span>{tr('Наценка к курсу')}</span>
      <input className="input num" type="number" step="0.1" min={-99} max={10_000} aria-label={tr('Наценка к курсу в процентах')} defaultValue={value} onChange={(e) => { const n = e.target.valueAsNumber; if (Number.isFinite(n) && n > -100 && n <= 10_000) onChange(n); }} />
      <span>%</span>
    </label>
  );
}

export function HttpForm({ step }: { step: HttpStep }) {
  const set = useSet(step);
  const d = useDirectory();
  const may = useCan('settings');
  const head = (i: number, p: Partial<HttpStep['headers'][number]>, key?: string) => set({ headers: step.headers.map((h, k) => (k === i ? { ...h, ...p } : h)) }, key);
  return (
    <>
      <Field q={tr('Куда отправить запрос?')}>
        <Select label={tr('Вид запроса')} value={step.method} options={[{ value: 'GET', label: tr('GET: получить данные') }, { value: 'POST', label: tr('POST: отправить данные') }, { value: 'PUT', label: tr('PUT: заменить данные') }, { value: 'PATCH', label: tr('PATCH: изменить часть') }, { value: 'DELETE', label: tr('DELETE: удалить') }]} onChange={(method) => set({ method })} />
        <TemplateField label={tr('Адрес')} placeholder="https://" secret value={step.url} onChange={(url) => set({ url: url.replace(/\n/g, '') }, 'url')} />
      </Field>
      <Field q={tr('Какие заголовки добавить?')}>
        {step.headers.map((h, i) => (
          <div key={i} className="rule">
            <div className="rule-row">
              <TextField label={tr('Имя заголовка')} placeholder={tr('Например, Authorization')} value={h.name} onChange={(name) => head(i, { name }, `name-${i}`)} />
              <IconButton label={tr('Убрать заголовок')} side="left" onClick={() => set({ headers: step.headers.filter((_, k) => k !== i) })}><X size={15} /></IconButton>
            </div>
            <TemplateField label={tr('Значение заголовка')} rows={1} placeholder={tr('Значение')} secret value={h.value} onChange={(value) => head(i, { value }, `value-${i}`)} />
          </div>
        ))}
        <button type="button" className="add" onClick={() => set({ headers: [...step.headers, { name: '', value: '' }] })}><Plus size={15} /> {tr('Заголовок⟨http⟩')}</button>
      </Field>
      {step.method !== 'GET' && (
        <Field q={tr('Что отправить?')}>
          <TemplateField label={tr('Тело запроса')} rows={4} placeholder={tr('{"sum": {Сумма}}')} secret value={step.body} onChange={(body) => set({ body }, 'body')} />
        </Field>
      )}
      <Field q={tr('Нужен секретный ключ?')} hint={tr('Ключи хранятся в настройках. В тексте ключ вставляют значением «Секрет», в журнал он не попадает')}>
        <Select label={tr('Секрет')} value={step.secret ?? '-'} options={[{ value: '-', label: tr('Не нужен') }, ...d.secrets.map((s) => ({ value: s, label: s }))]} onChange={(v) => set({ secret: v === '-' ? null : v })} />
      </Field>
      <Field q={tr('Что сохранить из ответа?')} hint={tr('Путь пишется через точку, например data.rate или items.0.name')}>
        {step.save.map((x, i) => (
          <div key={x.field.id} className="rule">
            <div className="rule-row">
              <TextField label={tr('Путь в ответе')} placeholder="data.rate" value={x.path} onChange={(path) => set({ save: step.save.map((y, k) => (k === i ? { ...y, path } : y)) }, `path-${i}`)} />
              <IconButton label={tr('Не сохранять')} side="left" onClick={() => set({ save: step.save.filter((_, k) => k !== i) })}><X size={15} /></IconButton>
            </div>
            <FieldShape field={x.field} types={['text', 'long', 'number', 'money', 'date', 'datetime', 'bool', 'currency', 'url']} />
          </div>
        ))}
        <button type="button" className="add" onClick={() => set({ save: [...step.save, { path: '', field: newField() }] })}><Plus size={15} /> {tr('Значение из ответа')}</button>
      </Field>
      <Field q={tr('Если сервис не ответил?')}>
        <Radios label={tr('Если сервис не ответил')} value={step.onError} options={[{ value: 'stop', label: tr('Остановить заявку'), hint: tr('Её можно будет повторить с этого шага') }, { value: 'continue', label: tr('Идти дальше без ответа') }]} onChange={(onError) => set({ onError })} />
      </Field>
      {may && <HttpTest step={step} />}
    </>
  );
}

function Inputs({ form, value, onChange }: { form: FieldDef[]; value: (id: string) => Operand | undefined; onChange: (id: string, o: Operand | undefined) => void }) {
  const near = constants(form.flatMap((f) => (value(f.id) ? [[f.id, value(f.id)!]] : [])));
  return form.map((f) => {
    const o = value(f.id);
    return (
      <div key={f.id} className="rule">
        <div className="rule-row between">
          <b>{f.name}{f.required && <i className="must">*</i>}</b>
          {o && !f.required && <IconButton label={tr('Не передавать «{name}»', { name: f.name })} side="left" onClick={() => onChange(f.id, undefined)}><X size={15} /></IconButton>}
        </div>
        {f.hint && <p className="hint">{f.hint}</p>}
        {o || f.required ? <OperandField field={f} near={near} value={o} onChange={(v) => onChange(f.id, v)} /> : (
          <button type="button" className="add" onClick={() => onChange(f.id, { value: null })}><Plus size={15} /> {tr('Заполнить')}</button>
        )}
      </div>
    );
  });
}

export function SubprocessForm({ step }: { step: SubprocessStep }) {
  const set = useSet(step);
  const d = useDirectory();
  const { usable } = useCtx();
  const own = useStore((s) => s.item?.id);
  const options = d.processes.filter((p) => p.published && p.id !== own).map((p) => ({ value: p.id, label: p.name }));
  const form: FormField[] = d.process(step.processId)?.form ?? [];
  return (
    <>
      <Field q={tr('Какой процесс запустить?')}>
        <Select label={tr('Процесс')} placeholder={step.processId ? tr('Процесс не опубликован, выберите другой') : tr('Выберите процесс')} value={step.processId} options={options}
          onChange={(processId) => set({ processId, inputs: matchInputs(d.process(processId)?.form ?? [], usable) })} />
        <Toggle on={step.wait} onChange={(wait) => set({ wait })}>{tr('Ждать, пока он завершится')}</Toggle>
      </Field>
      {form.length > 0 && (
        <Field q={tr('Чем заполнить его форму?')}>
          <Inputs form={form} value={(id) => step.inputs.find((x) => x.fieldId === id)?.value}
            onChange={(id, value) => set({ inputs: [...step.inputs.filter((x) => x.fieldId !== id), ...(value ? [{ fieldId: id, value }] : [])] }, `input-${id}`)} />
        </Field>
      )}
    </>
  );
}

export function ActionForm({ step }: { step: ActionStep }) {
  const set = useSet(step);
  const { ctx } = useCtx();
  const info = ctx.world.action(step.action);
  const said = info?.template ? step.inputs[info.template] : undefined;
  return (
    <>
      <Field q={tr('Что должна сделать система?')} hint={ctx.actions.length ? info?.about : tr('Системных действий пока нет: их добавляют разделы «Финансы» и «Сотрудники»')}>
        <Select label={tr('Действие')} placeholder={step.action ? tr('Такого действия больше нет') : tr('Выберите действие')} value={step.action || null} options={ctx.actions.filter((a) => !a.off || a.id === step.action).map((a) => ({ value: a.id, label: a.name }))} onChange={(action) => set({ action, inputs: {} })} />
      </Field>
      {!!info?.inputs.length && (
        <Field q={tr('С чем работать?')}>
          <Inputs form={info.inputs.filter((f) => f.id !== info.template)} value={(id) => step.inputs[id]} onChange={(id, value) => {
            const { [id]: _, ...rest } = step.inputs;
            set({ inputs: value ? { ...rest, [id]: value } : rest }, `input-${id}`);
          }} />
        </Field>
      )}
      {info?.template && (
        <Field q={tr('Какой текст?')}>
          <TemplateField label={tr('Текст')} rows={4} value={said && 'value' in said ? String(said.value ?? '') : ''} onChange={(value) => set({ inputs: { ...step.inputs, [info.template!]: { value } } }, `input-${info.template}`)} />
        </Field>
      )}
      {!!info?.outputs.length && <p className="hint">{tr('Дальше можно использовать: {list}', { list: info.outputs.map((o) => o.name.toLowerCase()).join(', ') })}</p>}
    </>
  );
}

