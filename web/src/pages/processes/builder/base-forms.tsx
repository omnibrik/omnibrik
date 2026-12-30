// Шаги, которые работают со многими строками базы, и ожидание ответа другого сервиса.
import { Copy, Plus, X } from 'lucide-react';
import { everything, isDyn, isEmpty, kindOf, needsValue, OPS, SYSTEM_FIELDS, type FieldDef, type Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { AnswerStep, EachStep, TotalStep } from '@crm/shared/process';
import { ANSWER_URL } from '@crm/shared/values';
import { useCan, useDirectory } from '../../../app/session';
import { FilterEditor } from '../../../ui/FilterEditor';
import { Field, IconButton, NumberField, Select, TextField, Toggle } from '../../../ui/kit';
import { newField } from '../model/edit';
import { useStore } from '../store';
import { useCtx } from './context';
import { DueRow, useConditionValues } from './fields';
import { CurrencyOfField, FieldShape } from './FormBuilder';
import { copyText } from './process-forms';

type Set<T> = (p: Partial<T>, key?: string) => void;
function useSet<T extends { id: string }>(step: T): Set<T> {
  const patch = useStore((s) => s.patchStep);
  return (p, key) => patch(step.id, p, key);
}
const typeOf = kindOf;
const countable = (f: FieldDef) => ['number', 'money'].includes(typeOf(f));

function BaseSelect({ value, onChange }: { value: string | null; onChange: (id: string) => void }) {
  const d = useDirectory();
  return <Select label={tr('База')} placeholder={tr('Выберите базу')} value={value} options={d.bases.map((b) => ({ value: b.id, label: b.name }))} onChange={(id) => id !== value && onChange(id)} />;
}

/** Складывать ли суммы в разных валютах и по какому курсу. */
function RatesChoice({ value, onChange }: { value: { setId: string | null } | null | undefined; onChange: (v: { setId: string | null } | null) => void }) {
  const d = useDirectory();
  const main = d.rateSets.find((s) => s.key === 'main');
  const picked = value && (value.setId ?? main?.id ?? 'main');
  return (
    <>
      <Select label={tr('Если суммы в разных валютах')} value={picked ?? 'none'} placeholder={tr('Набор курсов удалён, выберите другой')}
        options={[{ value: 'none', label: tr('Разные валюты не складывать') }, ...d.rateSets.map((s) => ({ value: s.id, label: tr('Пересчитать по курсу «{name}»', { name: s.name }) }))]}
        onChange={(v) => onChange(v === 'none' ? null : { setId: v === main?.id ? null : v })} />
      {!value && <p className="hint">{tr('Встретятся две валюты: заявка остановится и объяснит, что курс не выбран.')}</p>}
    </>
  );
}

export function EachForm({ step }: { step: EachStep }) {
  const set = useSet(step);
  const d = useDirectory();
  const { ctx } = useCtx();
  const { dyn } = useConditionValues();
  const fields = d.base(step.baseId)?.fields ?? [];
  const byField = step.order !== 'old' && step.order !== 'new';
  const sums = ctx.values.filter((v) => v.inside === step.id && countable(v.field));
  const sum = sums.find((v) => v.ref === step.sum);
  return (
    <>
      <Field q={tr('Строки какой базы пройти?')}>
        <BaseSelect value={step.baseId} onChange={(baseId) => set({ baseId, filter: everything, order: 'old', orderDesc: undefined, sum: null, rates: undefined })} />
      </Field>
      {step.baseId && (
        <>
          <Field q={tr('Какие строки подходят?')} hint={tr('Список составляется, когда заявка приходит на этот шаг. Каждая строка обрабатывается один раз')}>
            <FilterEditor filter={step.filter} fields={[...fields, ...SYSTEM_FIELDS]} dyn={dyn} empty={tr('Подходят все строки базы')} onChange={(filter) => set({ filter }, 'filter')} />
          </Field>
          <Field q={tr('В каком порядке и сколько?')}>
            <Select label={tr('Порядок строк')} placeholder={tr('Поле удалено, выберите другой порядок')} value={step.order}
              options={[{ value: 'old', label: tr('Сначала старые') }, { value: 'new', label: tr('Сначала новые') }, ...fields.filter((f) => f.type !== 'file').map((f) => ({ value: f.id, label: tr('По полю «{name}»', { name: f.name }) }))]}
              onChange={(order) => set({ order, orderDesc: undefined })} />
            {byField && <Toggle on={!!step.orderDesc} onChange={(on) => set({ orderDesc: on || undefined })}>{tr('Сначала большие значения')}</Toggle>}
            <div className="row">
              <span>{tr('Не больше')}</span>
              <NumberField label={tr('Сколько строк за один раз')} min={1} max={10_000} value={step.limit} onChange={(limit) => set({ limit }, 'limit')} />
              <span>{tr('{n|строки|строк|строк}, до 10 000', { n: step.limit })}</span>
            </div>
          </Field>
        </>
      )}
      <Field q={tr('Что сделать с каждой строкой?')} hint={tr('Поставьте шаги на схеме под этим шагом. В них видны поля текущей строки. Ошибка на одной строке не останавливает остальные')}>
        <p className="hint">{tr('Если со строкой должны поработать люди, вынесите это в отдельный процесс и запустите его здесь шагом «Другой процесс».')}</p>
      </Field>
      {step.baseId && (
        <Field q={tr('Что сложить по удачным строкам?')} hint={tr('Дальше в процессе можно взять сумму, а ещё сколько строк обработано, сколько с ошибкой и сколько пропущено')}>
          <Select label={tr('Что сложить')} placeholder={tr('Поле удалено, выберите другое')} value={step.sum ?? '-'} options={[{ value: '-', label: tr('Ничего') }, ...sums.map((v) => ({ value: v.ref, label: v.field.name }))]}
            onChange={(v) => set({ sum: v === '-' ? null : v, rates: undefined })} />
          {sum && typeOf(sum.field) === 'money' && <RatesChoice value={step.rates} onChange={(rates) => set({ rates })} />}
        </Field>
      )}
    </>
  );
}

export function TotalForm({ step }: { step: TotalStep }) {
  const set = useSet(step);
  const d = useDirectory();
  const { ctx } = useCtx();
  const { dyn } = useConditionValues();
  const fields = d.base(step.baseId)?.fields ?? [];
  const fits = (op: TotalStep['op'], f: FieldDef) => (op === 'first' || op === 'last' ? f.type !== 'file' : countable(f) || ((op === 'min' || op === 'max') && ['date', 'datetime'].includes(typeOf(f))));
  const list = fields.filter((f) => fits(step.op, f));
  const of = fields.find((f) => f.id === step.of);
  /** Поле результата подстраивается под то, что считаем. */
  const setOf = (op: TotalStep['op'], f: FieldDef | undefined) => {
    const type = op === 'count' || !f ? 'number' : typeOf(f);
    const { options, linkBaseId, pick, currency } = f ?? {};
    useStore.getState().patchField(step.field.id, { type, options: type === 'list' || type === 'multi' ? options : undefined, linkBaseId: type === 'link' ? linkBaseId : undefined, pick: type === 'text' ? pick : undefined, currency: type === 'money' ? currency : undefined, currencyField: undefined }, 'shape');
    set({ op, of: op === 'count' ? null : (f?.id ?? null), order: op === 'first' || op === 'last' ? step.order : undefined, rates: undefined }, 'shape');
  };
  const money = !!of && step.op !== 'count' && typeOf(of) === 'money';
  return (
    <>
      <Field q={tr('Что посчитать?')}>
        <Select label={tr('Что посчитать')} value={step.op}
          options={[
            { value: 'count', label: tr('Сколько строк') }, { value: 'sum', label: tr('Сумму') }, { value: 'avg', label: tr('Среднее') }, { value: 'min', label: tr('Наименьшее значение') }, { value: 'max', label: tr('Наибольшее значение') },
            { value: 'first', label: tr('Значение из первой строки') }, { value: 'last', label: tr('Значение из последней строки') },
          ]}
          onChange={(op) => op !== step.op && setOf(op, of && fits(op, of) ? of : undefined)} />
        <BaseSelect value={step.baseId} onChange={(baseId) => { setOf(step.op, undefined); set({ baseId, filter: everything, order: undefined }, 'shape'); }} />
        {step.baseId && step.op !== 'count' && (list.length
          ? <Select label={tr('По какому полю')} placeholder={step.of && !of ? tr('Поле удалено, выберите другое') : tr('Выберите поле')} value={of ? of.id : null} options={list.map((f) => ({ value: f.id, label: f.name }))} onChange={(id) => setOf(step.op, fields.find((f) => f.id === id))} />
          : <p className="hint">{tr('В этой базе нет подходящих полей.')}</p>)}
        {step.baseId && (step.op === 'first' || step.op === 'last') && (
          <Select label={tr('Какая строка первая')} placeholder={tr('Поле удалено, выберите другой порядок')} value={step.order ?? '@created'} options={[{ value: '@created', label: tr('По дате создания строки') }, ...fields.filter((f) => f.type !== 'file').map((f) => ({ value: f.id, label: tr('По полю «{name}»', { name: f.name }) }))]}
            onChange={(v) => set({ order: v === '@created' ? undefined : v })} />
        )}
      </Field>
      {step.baseId && (
        <Field q={tr('По каким строкам?')}>
          <FilterEditor filter={step.filter} fields={[...fields, ...SYSTEM_FIELDS]} dyn={dyn} empty={tr('По всем строкам базы')} onChange={(filter) => set({ filter }, 'filter')} />
        </Field>
      )}
      {money && (
        <Field q={tr('В какой валюте результат?')}>
          <CurrencyOfField field={step.field} siblings={ctx.values.filter((v) => v.group === 'data' && v.ref.split('.').length === 2).map((v) => ({ ...v.field, id: v.ref.slice(5) }))} onChange={(patch) => useStore.getState().patchField(step.field.id, patch)} />
          <RatesChoice value={step.rates} onChange={(rates) => set({ rates })} />
        </Field>
      )}
      <Field q={tr('Как назвать результат?')} hint={tr('Станет полем заявки: его можно использовать дальше')}>
        <TextField label={tr('Название результата')} placeholder={tr('Например, Заказов за месяц')} value={step.field.name} onChange={(name) => useStore.getState().patchField(step.field.id, { name }, 'name')} />
      </Field>
    </>
  );
}

const ANSWER_OPS = ['eq', 'ne', 'has', 'gt', 'gte', 'lt', 'lte', 'filled', 'empty'] as const;
const plain = (v: unknown) => (isEmpty(v as Json) ? '' : String(v));

export function AnswerForm({ step }: { step: AnswerStep }) {
  const set = useSet(step);
  const d = useDirectory();
  const { ctx } = useCtx();
  const { dyn } = useConditionValues();
  const settings = useCan('settings');
  const url = ctx.field(`step.${step.id}.${ANSWER_URL.id}`)?.name;
  const edit = (i: number, p: Partial<AnswerStep['accept'][number]>, key?: string) => set({ accept: step.accept.map((x, k) => (k === i ? { ...x, ...p } : x)) }, key);
  return (
    <>
      <Field q={tr('Куда сервису прислать ответ?')} hint={tr('У каждой заявки свой адрес. Вставьте его в шаг «Запрос в сервис», который стоит раньше: например, в поле callback или webhook')}>
        {url && (
          <div className="row">
            <code className="token">{`{${url}}`}</code>
            <IconButton label={tr('Скопировать')} side="left" onClick={() => void copyText(`{${url}}`, tr('Скопировано. Вставьте в адрес или тело запроса'))}><Copy size={15} /></IconButton>
          </div>
        )}
        <p className="hint">{tr('Ответ может прийти и раньше, чем заявка дойдёт до этого шага: он дождётся.')}</p>
      </Field>
      <Field q={tr('Какой ответ подходит?')} hint={tr('Путь пишется через точку, например data.status. На неподходящий ответ заявка не реагирует и ждёт дальше')}>
        {!step.accept.length && <p className="hint">{tr('Подходит любой ответ')}</p>}
        {step.accept.map((x, i) => {
          const ref = isDyn(x.value) ? x.value.ref : null;
          return (
            <div key={i} className="rule">
              <div className="rule-row">
                <TextField label={tr('Путь в ответе')} placeholder="status" value={x.path} onChange={(path) => edit(i, { path }, `accept-${i}`)} />
                <IconButton label={tr('Убрать условие')} side="left" onClick={() => set({ accept: step.accept.filter((_, k) => k !== i) })}><X size={15} /></IconButton>
              </div>
              <div className="rule-row">
                <Select label={tr('Сравнение')} value={x.op} options={ANSWER_OPS.map((o) => ({ value: o as typeof x.op, label: OPS[o] }))} onChange={(op) => edit(i, { op, value: needsValue(op) ? x.value : undefined })} />
                {needsValue(x.op) && dyn.length > 0 && <Select label={tr('Откуда значение')} value={ref ?? '='} options={[{ value: '=', label: tr('Своё значение') }, ...dyn.map((v) => ({ value: v.ref, label: v.label }))]} onChange={(v) => edit(i, { value: v === '=' ? undefined : { ref: v } })} />}
              </div>
              {needsValue(x.op) && ref === null && <TextField label={tr('Значение')} placeholder="paid" value={plain(x.value)} onChange={(value) => edit(i, { value }, `value-${i}`)} />}
            </div>
          );
        })}
        <button type="button" className="add" onClick={() => set({ accept: [...step.accept, { path: '', op: 'eq' }] })}><Plus size={15} /> {tr('Условие')}</button>
      </Field>
      <Field q={tr('Что взять из ответа?')} hint={tr('Сумму и статус оплаты надёжнее перепроверить: поставьте следом «Запрос в сервис», который спросит их у самого сервиса')}>
        {step.save.map((x, i) => (
          <div key={x.field.id} className="rule">
            <div className="rule-row">
              <TextField label={tr('Путь в ответе')} placeholder="data.amount" value={x.path} onChange={(path) => set({ save: step.save.map((y, k) => (k === i ? { ...y, path } : y)) }, `path-${i}`)} />
              <IconButton label={tr('Не сохранять')} side="left" onClick={() => set({ save: step.save.filter((_, k) => k !== i) })}><X size={15} /></IconButton>
            </div>
            <FieldShape field={x.field} types={['text', 'long', 'number', 'money', 'date', 'datetime', 'bool', 'currency', 'url']} />
          </div>
        ))}
        <button type="button" className="add" onClick={() => set({ save: [...step.save, { path: '', field: newField() }] })}><Plus size={15} /> {tr('Значение из ответа')}</button>
      </Field>
      <Field q={tr('Проверять подпись?')} hint={tr('Сервис подписывает ответ общим секретом (HMAC). Без верной подписи ответ не принимается')}>
        <Toggle on={!!step.sign} onChange={(on) => set({ sign: on ? { secret: d.secrets[0] ?? '', header: 'X-Signature', algo: 'sha256' } : null })}>{tr('Принимать только подписанные ответы')}</Toggle>
        {step.sign && (
          <>
            {d.secrets.length ? <Select label={tr('Секрет')} placeholder={step.sign.secret ? tr('Секрета больше нет, выберите другой') : tr('Выберите секрет')} value={step.sign.secret || null} options={d.secrets.map((s) => ({ value: s, label: s }))} onChange={(secret) => set({ sign: { ...step.sign!, secret } })} />
              : <p className="hint">{settings ? tr('Секретов пока нет. Добавьте его в «Настройках», раздел «Секреты».') : tr('Секретов пока нет. Их добавляет администратор в «Настройках».')}</p>}
            <TextField label={tr('Заголовок с подписью')} placeholder="X-Signature" value={step.sign.header} onChange={(header) => set({ sign: { ...step.sign!, header } }, 'header')} />
            <Select label={tr('Способ подписи')} value={step.sign.algo} options={[{ value: 'sha256', label: 'HMAC SHA-256' }, { value: 'sha512', label: 'HMAC SHA-512' }, { value: 'sha1', label: 'HMAC SHA-1' }]} onChange={(algo) => set({ sign: { ...step.sign!, algo } })} />
          </>
        )}
      </Field>
      <Field q={tr('Сколько ждать?')}>
        <Select label={tr('Срок ожидания')} value={step.due ? 'due' : 'any'} options={[{ value: 'due', label: tr('Ограниченное время') }, { value: 'any', label: tr('Сколько потребуется') }]} onChange={(v) => set({ due: v === 'due' ? { n: 3, unit: 'day' } : null })} />
        {step.due && (
          <>
            <DueRow due={step.due} onChange={(due, key) => set({ due }, key)} />
            <p className="hint">{tr('Не дождались: заявка пойдёт по ветке «{name}».', { name: step.branches[1]?.label ?? tr('Не ответили') })}</p>
          </>
        )}
      </Field>
    </>
  );
}
