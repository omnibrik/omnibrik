// Настройки шага «Код»: что взять из заявки, сам код, куда записать ответ и проба.
import { Braces, Maximize2, Play, Plus, X } from 'lucide-react';
import { lazy, Suspense, useMemo, useState } from 'react';
import { ExprError } from '@crm/shared/expr';
import { kindOf, parseValue, toHuman, type FieldDef, type FieldType, type Json, type RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { mainCurrency } from '@crm/shared/money';
import type { CodeStep } from '@crm/shared/process';
import { useSend } from '../../../../app/api';
import { useCan } from '../../../../app/session';
import { FieldInput } from '../../../../ui/fields';
import { Dialog, Field, IconButton, Loading, TextField } from '../../../../ui/kit';
import { newField } from '../../model/edit';
import { codeOutputs, plainValue } from '../../model/run';
import { operandText, valueText } from '../../model/text';
import { useStore } from '../../store';
import { useCtx } from '../context';
import { FieldShape } from '../FormBuilder';
import { OperandField, ValueMenu } from '../values';
import './code.css';
import { CODE_SAMPLES, codeName, exampleOf, type CodeSample } from './names';
import { tryStep } from './remote';

const Editor = lazy(() => import('./Editor'));
const RESULT_TYPES: FieldType[] = ['text', 'long', 'number', 'money', 'date', 'datetime', 'bool', 'currency', 'list', 'multi', 'url', 'phone', 'email'];

function Code({ step, onChange, readOnly }: { step: CodeStep; onChange: (code: string) => void; readOnly?: boolean }) {
  const [wide, setWide] = useState(false);
  const editor = (tall?: boolean) => (
    <Suspense fallback={<Loading />}>
      <Editor label={tr('Код')} value={step.code} onChange={onChange} readOnly={readOnly} tall={tall} />
    </Suspense>
  );
  return (
    <>
      {editor()}
      <button type="button" className="add" onClick={() => setWide(true)}><Maximize2 size={14} /> {tr('Открыть в большом окне')}</button>
      <Dialog wide open={wide} onOpenChange={setWide} title={step.title || tr('Код')} about={step.inputs.length ? tr('Доступно: {list}', { list: step.inputs.map((x) => `input.${x.name}`).join(', ') }) : undefined}>
        {editor(true)}
      </Dialog>
    </>
  );
}

/** Поле, в которое автор вписывает вымышленное значение. */
function trialField(name: string, f: FieldDef | undefined): FieldDef {
  if (!f) {
    const example = exampleOf(name);
    return { id: name, name: `input.${name}`, type: typeof example === 'number' ? 'number' : 'text' };
  }
  const type = kindOf(f);
  const plain = f.pick || ['user', 'team', 'link', 'file', 'phone', 'email', 'url'].includes(type);
  return { id: name, name: f.name, type: plain ? 'text' : type, options: f.options, currency: f.currency };
}
function trialValue(f: FieldDef, known: boolean): Json {
  const example = known ? undefined : exampleOf(f.id);
  if (example !== undefined) return example;
  const today = new Date().toISOString();
  switch (f.type) {
    case 'number': return 10;
    case 'money': return '1000';
    case 'bool': return true;
    case 'date': return today.slice(0, 10);
    case 'datetime': return today;
    case 'currency': return mainCurrency();
    case 'list': return f.options?.[0]?.id ?? null;
    case 'multi': return f.options?.slice(0, 2).map((o) => o.id) ?? null;
    default: return tr('пример');
  }
}
const guessType = (v: Json): FieldType => (typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'bool' : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? 'date' : 'text');

function Trial({ step, onAdd }: { step: CodeStep; onAdd: (key: string, type: FieldType) => void }) {
  const { ctx } = useCtx();
  const [typed, setTyped] = useState<RowData>({});
  const asked = step.inputs.flatMap((x) => {
    if ('value' in x.value) return [];
    const ref = 'ref' in x.value ? ctx.field(x.value.ref) : undefined;
    const field = trialField(x.name, ref);
    return [{ x, field, value: Object.hasOwn(typed, x.name) ? typed[x.name] : trialValue(field, !!ref) }];
  });
  const send = useSend(async () => {
    const input = Object.fromEntries(step.inputs.map((x): [string, Json] => {
      const a = asked.find((y) => y.x === x);
      if (!a) return [x.name, 'value' in x.value ? x.value.value : null];
      const r = parseValue(a.field, a.value);
      return [x.name, r.ok ? plainValue(a.field, r.value, {}) : toHuman(a.field, a.value)];
    }));
    return tryStep(step, input);
  });
  const near = useMemo((): RowData => Object.fromEntries(ctx.values.filter((v) => v.field.type === 'currency').map((v) => [v.ref, mainCurrency()])), [ctx]);
  const reply = send.data;
  const result = useMemo((): { error?: string; set?: RowData; extra: string[] } => {
    if (!reply) return { extra: [] };
    if (reply.error !== null) return { error: reply.error, extra: [] };
    const extra = typeof reply.value === 'object' && reply.value !== null && !Array.isArray(reply.value) ? Object.keys(reply.value).filter((k) => !step.outputs.some((o) => o.key === k)) : [];
    try {
      return { set: codeOutputs(ctx, near, step.outputs, reply.value), extra };
    } catch (e) {
      if (e instanceof ExprError) return { error: e.message, extra };
      throw e;
    }
  }, [reply, step.outputs, ctx, near]);
  return (
    <Field q={tr('Попробовать')} hint={tr('Код выполнится на вымышленных значениях, заявка не создаётся')}>
      {asked.map(({ x, field, value }) => (
        <label key={x.name} className="run-field">
          <span>{field.name}</span>
          <FieldInput field={field} value={value} onChange={(v) => setTyped({ ...typed, [x.name]: v })} />
        </label>
      ))}
      <button type="button" className="btn" disabled={send.isPending || !step.code.trim()} onClick={() => send.mutate()}>
        <Play size={14} /> {send.isPending ? tr('Выполняется…') : tr('Попробовать')}
      </button>
      {reply && (
        <div className="code-reply" aria-live="polite">
          {result.error ? <p role="alert">{result.error}</p> : (
            <dl>
              {step.outputs.map((o) => (
                <div key={o.field.id}>
                  <dt>{o.field.name || o.key || tr('Без названия')}</dt>
                  <dd>{valueText(ctx, ctx.field(`data.${o.field.id}`) ?? o.field, result.set?.[`data.${o.field.id}`], { ...near, ...result.set })}</dd>
                </div>
              ))}
            </dl>
          )}
          {result.extra.map((k) => (
            <button key={k} type="button" className="add" onClick={() => onAdd(k, guessType((reply.value as Record<string, Json>)[k]))}><Plus size={14} /> {tr('Сохранять и «{key}»', { key: k })}</button>
          ))}
          {reply.log.length > 0 && <pre className="code-out" aria-label={tr('Вывод кода')}>{reply.log.join('\n')}</pre>}
          <small>{tr('Время работы: {ms} мс', { ms: reply.ms })}</small>
        </div>
      )}
    </Field>
  );
}

/** Без права на код шаг виден целиком, но изменить в нём можно только название. */
function Look({ step }: { step: CodeStep }) {
  const { ctx } = useCtx();
  return (
    <>
      <p className="hint">{tr('Менять код может тот, у кого есть право «Добавлять код в процессы». Остальные шаги этого процесса вы можете менять и публиковать.')}</p>
      <Field q={tr('Что код берёт из заявки?')}>
        <ul className="code-wires">{step.inputs.map((x) => <li key={x.name}><code>input.{x.name}</code> {operandText(ctx, undefined, x.value)}</li>)}</ul>
      </Field>
      <Field q={tr('Код')}><Code step={step} readOnly onChange={() => {}} /></Field>
      <Field q={tr('Что сохраняется в заявку?')}>
        <ul className="code-wires">{step.outputs.map((x) => <li key={x.field.id}><code>{x.key}</code> {x.field.name}</li>)}</ul>
      </Field>
    </>
  );
}

export function CodeForm({ step }: { step: CodeStep }) {
  const may = useCan('code');
  const patch = useStore((s) => s.patchStep);
  const set = (p: Partial<CodeStep>, key?: string) => patch(step.id, p, key);
  const names = step.inputs.map((x) => x.name);
  const title = (
    <Field q={tr('Что делает этот код?')} hint={tr('Так шаг называется на схеме и в истории заявки')}>
      <TextField label={tr('Что делает этот код')} placeholder={tr('Например, Считает рейтинг клиента')} value={step.title ?? ''} onChange={(t) => set({ title: t || undefined }, 'title')} />
    </Field>
  );
  if (!may) return <>{title}<Look step={step} /></>;
  const start = (s: CodeSample) => set({
    title: step.title || tr(s.name), code: s.code, inputs: s.inputs.map((x) => ({ name: x.name, value: { ref: '' } })), outputs: s.outputs.map((o) => ({ key: o.key, field: newField(o.type, tr(o.name)) })),
  });
  const input = (i: number, p: Partial<CodeStep['inputs'][number]>, key?: string) => set({ inputs: step.inputs.map((x, k) => (k === i ? { ...x, ...p } : x)) }, key);
  return (
    <>
      {title}
      {!step.code.trim() && !step.outputs.length && (
        <Field q={tr('С чего начать?')} hint={tr('Возьмите пример и поправьте под себя или сразу пишите свой код ниже')}>
          <div className="code-samples">
            {CODE_SAMPLES.map((s) => <button key={s.id} type="button" onClick={() => start(s)}><b>{tr(s.name)}</b><small>{tr(s.about)}</small></button>)}
          </div>
        </Field>
      )}
      <Field q={tr('Что взять из заявки?')} hint={step.inputs.length ? tr('Суммы приходят обычным числом, варианты списка текстом, даты строкой ГГГГ-ММ-ДД') : tr('Код видит только то, что вы передадите ему здесь')}>
        {step.inputs.map((x, i) => (
          <div key={i} className="rule">
            <div className="rule-row">
              <label className="code-name"><span>input.</span><TextField label={tr('Имя в коде')} value={x.name} onChange={(name) => input(i, { name: name.trim() }, `name-${i}`)} /></label>
              <IconButton label={tr('Не передавать')} side="left" onClick={() => set({ inputs: step.inputs.filter((_, k) => k !== i) })}><X size={15} /></IconButton>
            </div>
            <OperandField field={{ id: x.name, name: x.name || tr('Значение'), type: 'text' }} value={x.value} onChange={(value) => input(i, { value }, `value-${i}`)} />
          </div>
        ))}
        <ValueMenu onPick={(v) => set({ inputs: [...step.inputs, { name: codeName(v.name, names), value: { ref: v.ref } }] })}>
          <button type="button" className="add"><Braces size={14} /> {tr('Вставить значение')}</button>
        </ValueMenu>
      </Field>
      <Field q={tr('Код')} hint={tr('JavaScript. Значения лежат в input, ответ верните объектом: return { итог: 5 }. Работает до одной секунды, без интернета и доступа к файлам')}>
        <Code step={step} onChange={(code) => set({ code }, 'code')} />
      </Field>
      <Field q={tr('Что сохранить в заявку?')} hint={tr('Ключ из ответа кода и поле, в которое он попадёт. Остальное из ответа отбрасывается')}>
        {step.outputs.map((x, i) => (
          <div key={x.field.id} className="rule">
            <div className="rule-row">
              <label className="code-name"><TextField label={tr('Ключ в ответе кода')} placeholder="score" value={x.key} onChange={(key) => set({ outputs: step.outputs.map((y, k) => (k === i ? { ...y, key: key.trim() } : y)) }, `key-${i}`)} /></label>
              <IconButton label={tr('Не сохранять')} side="left" onClick={() => set({ outputs: step.outputs.filter((_, k) => k !== i) })}><X size={15} /></IconButton>
            </div>
            <FieldShape field={x.field} types={RESULT_TYPES} />
          </div>
        ))}
        <button type="button" className="add" onClick={() => set({ outputs: [...step.outputs, { key: '', field: newField() }] })}><Plus size={15} /> {tr('Значение из ответа')}</button>
      </Field>
      <Trial step={step} onAdd={(key, type) => set({ outputs: [...step.outputs, { key, field: newField(type, key) }] })} />
    </>
  );
}
