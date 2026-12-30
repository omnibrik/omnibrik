// Настройки шагов «Инструмент сервиса» и «ИИ».
import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { AI_FIELDS, AI_PRESETS, aiRefs, MAX_TALK, type AiPreset } from '@crm/shared/ai';
import type { FieldDef, FieldType, Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { textRefs, type AiStep, type Operand, type Ref, type ToolStep } from '@crm/shared/process';
import { answerPaths, toolFields, type ToolField, type ToolKind } from '@crm/shared/service';
import { api, useSend } from '../../../app/api';
import { useCan } from '../../../app/session';
import { Field, IconButton, NumberField, Picker, Pill, Radios, Select, TextField, Toggle } from '../../../ui/kit';
import { newField, uid } from '../model/edit';
import { useStore } from '../store';
import { useCtx } from './context';
import { DueField, LateField, RoleChips, WhoField } from './fields';
import { ViewField } from './sight/ViewField';
import { FieldShape, FormBuilder } from './FormBuilder';
import { OperandField, RefTags, TemplateField, ValueMenu } from './values';

const SAVE_TYPES: FieldType[] = ['text', 'long', 'number', 'money', 'date', 'datetime', 'bool', 'currency', 'url', 'email', 'phone'];
const TYPE_OF: Record<ToolKind, FieldType> = { text: 'text', number: 'number', integer: 'number', bool: 'bool', enum: 'text', list: 'text', json: 'long' };

// ——— Инструмент сервиса ———

type Input = ToolStep['inputs'][number];
/** Каким полем показать значение, которое не пишут словами. */
const shapeOf = (f: ToolField): FieldDef => ({
  id: f.path, name: f.name, type: f.kind === 'enum' ? 'list' : TYPE_OF[f.kind], ...(f.kind === 'enum' ? { options: (f.options ?? []).map((o) => ({ id: String(o), label: String(o) })) } : {}),
});

function ToolInput({ field, value, onChange, onRemove }: { field: ToolField; value: Input | undefined; onChange: (v: Input, key?: string) => void; onRemove?: () => void }) {
  const words = field.kind === 'text' || field.kind === 'json';
  const text = value && 'text' in value ? value.text : value && 'value' in value.value && typeof value.value.value === 'string' ? value.value.value : '';
  return (
    <div className="rule">
      <div className="rule-row between">
        <b>{field.name}{field.required && <i className="must">*</i>}</b>
        {onRemove && <IconButton label={tr('Не передавать «{name}»', { name: field.name })} side="left" onClick={onRemove}><X size={15} /></IconButton>}
      </div>
      {field.hint && <p className="hint">{field.hint}</p>}
      {words
        ? <TemplateField label={field.name} rows={field.kind === 'json' ? 3 : 2} placeholder={field.kind === 'json' ? '{"name": "…"}' : undefined} value={text} onChange={(text) => onChange({ path: field.path, text }, `in-${field.path}`)} />
        : <OperandField field={shapeOf(field)} value={value && 'value' in value ? value.value : undefined} onChange={(v: Operand) => onChange({ path: field.path, value: v }, `in-${field.path}`)} />}
      {field.kind === 'list' && <p className="hint">{tr('Несколько значений пишут через запятую')}</p>}
      {field.kind === 'json' && <p className="hint">{tr('Сервис ждёт здесь сложное значение, его пишут как JSON')}</p>}
    </div>
  );
}

export function ToolForm({ step }: { step: ToolStep }) {
  const patch = useStore((s) => s.patchStep);
  const set = (p: Partial<ToolStep>, key?: string) => patch(step.id, p, key);
  const { ctx } = useCtx();
  const may = useCan('settings');
  const service = ctx.services.find((s) => s.id === step.connectionId);
  const tool = service?.tools.find((t) => t.name === step.tool);
  const fields = toolFields(tool?.input);
  const given = (path: string) => step.inputs.find((x) => x.path === path);
  const shown = fields.filter((f) => f.required || given(f.path));
  const rest = fields.filter((f) => !shown.includes(f));
  const put = (v: Input, key?: string) => set({ inputs: given(v.path) ? step.inputs.map((x) => (x.path === v.path ? v : x)) : [...step.inputs, v] }, key);
  const lost = tool ? step.inputs.filter((x) => !fields.some((f) => f.path === x.path)) : [];
  const paths = answerPaths(tool).filter((p) => !step.save.some((s) => s.path === p.path));
  const save = (path: string, name = '', kind: ToolKind = 'text') => set({ save: [...step.save, { path, field: { ...newField(), name, type: TYPE_OF[kind] } }] });
  return (
    <>
      <Field q={tr('Какой сервис?')}>
        {ctx.services.length > 0 || step.connectionId ? (
          <Select label={tr('Сервис')} placeholder={step.connectionId ? tr('Сервис больше не подключён') : tr('Выберите сервис')} value={service?.id ?? null} options={ctx.services.map((s) => ({ value: s.id, label: s.name }))}
            onChange={(connectionId) => connectionId !== step.connectionId && set({ connectionId, tool: '', inputs: [] })} />
        ) : <p className="hint">{may ? tr('Пока не подключён ни один сервис.') : tr('Пока не подключён ни один сервис. Это делает администратор в «Настройках», «Сервисы».')}</p>}
        {may && <Link href="/settings/connections" className="link">{ctx.services.length ? tr('Подключить другой сервис') : tr('Подключить сервис')}</Link>}
      </Field>
      {service && (
        <Field q={tr('Что сделать?')}>
          {service.tools.length || step.tool ? (
            <Picker required label={tr('Инструмент')} placeholder={tr('Выберите действие')} value={tool ? [tool.name] : []} options={service.tools.map((t) => ({ value: t.name, label: t.title, hint: t.changes ? tr('меняет данные') : tr('только читает') }))}
              onChange={([name]) => name && name !== step.tool && set({ tool: name, inputs: [] })} />
          ) : <p className="hint">{tr('У сервиса пока не разрешён ни один инструмент.')} {may && <Link href="/settings/connections" className="link">{tr('Разрешить')}</Link>}</p>}
          {tool && (
            <>
              <div><Pill color={tool.changes ? 'orange' : 'green'}>{tool.changes ? tr('Меняет данные в сервисе') : tr('Только читает')}</Pill></div>
              {tool.about && <p className="hint about-tool">{tool.about}</p>}
            </>
          )}
        </Field>
      )}
      {tool && (fields.length > 0 || lost.length > 0) && (
        <Field q={tr('Что передать?')}>
          {shown.map((f) => <ToolInput key={f.path} field={f} value={given(f.path)} onChange={put} onRemove={f.required ? undefined : () => set({ inputs: step.inputs.filter((x) => x.path !== f.path) })} />)}
          {lost.map((x) => (
            <div key={x.path} className="rule-row between">
              <span>{tr('«{name}»: сервис это больше не принимает', { name: x.path })}</span>
              <IconButton label={tr('Убрать')} side="left" onClick={() => set({ inputs: step.inputs.filter((y) => y !== x) })}><X size={15} /></IconButton>
            </div>
          ))}
          {rest.length > 0 && (
            <Picker label={tr('Добавить необязательное поле')} placeholder={tr('Добавить необязательное поле')} value={[]} options={rest.map((f) => ({ value: f.path, label: f.name }))}
              onChange={([path]) => { const f = rest.find((x) => x.path === path); if (f) put(f.kind === 'text' || f.kind === 'json' ? { path, text: '' } : { path, value: { value: null } }); }} />
          )}
        </Field>
      )}
      {tool && (
        <Field q={tr('Что сохранить из ответа?')} hint={tool.output ? undefined : tr('Сервис не описал свой ответ. Нажмите «Попробовать» внизу: будет видно, что в нём есть. Простой текст лежит под именем text')}>
          {step.save.map((x, i) => (
            <div key={x.field.id} className="rule">
              <div className="rule-row">
                <TextField label={tr('Путь в ответе')} placeholder="text" value={x.path} onChange={(path) => set({ save: step.save.map((y, k) => (k === i ? { ...y, path } : y)) }, `path-${i}`)} />
                <IconButton label={tr('Не сохранять')} side="left" onClick={() => set({ save: step.save.filter((_, k) => k !== i) })}><X size={15} /></IconButton>
              </div>
              <FieldShape field={x.field} types={SAVE_TYPES} />
            </div>
          ))}
          {paths.length > 0 && (
            <Picker label={tr('Значение из ответа')} placeholder={tr('Добавить значение из ответа')} value={[]} options={paths.map((p) => ({ value: p.path, label: p.name, hint: p.path === p.name ? undefined : p.path }))}
              onChange={([path]) => { const p = paths.find((x) => x.path === path); if (p) save(p.path, p.name, p.kind); }} />
          )}
          <button type="button" className="add" onClick={() => save(tool.output ? '' : 'text')}><Plus size={15} /> {paths.length ? tr('Свой путь') : tr('Значение из ответа')}</button>
        </Field>
      )}
      {tool && (
        <>
          <Field q={tr('Сколько секунд ждать ответа?')}>
            <NumberField label={tr('Сколько секунд ждать ответа')} min={5} max={120} value={step.seconds} onChange={(seconds) => set({ seconds }, 'seconds')} />
          </Field>
          <Field q={tr('Если не получилось?')}>
            <Radios label={tr('Если не получилось')} value={step.onError} options={[{ value: 'stop', label: tr('Остановить заявку'), hint: tr('Её можно будет повторить с этого шага') }, { value: 'continue', label: tr('Идти дальше'), hint: tr('В условиях появится значение «сервис выполнил»') }]} onChange={(onError) => set({ onError })} />
          </Field>
          {may && <ToolTest key={tool.name} step={step} changes={tool.changes} />}
        </>
      )}
    </>
  );
}

const START: Partial<Record<FieldType, string>> = { number: '10', money: '1000', date: '2026-12-29', currency: 'USD' };
const show = (v: Json) => (v === null ? tr('не найдено в ответе') : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Настоящий вызов на значениях, которые вписал автор: видно, что ответит сервис и что из ответа сохранится. */
function ToolTest({ step, changes }: { step: ToolStep; changes: boolean }) {
  const { ctx } = useCtx();
  const text = JSON.stringify(step.inputs);
  const refs = ctx.values.filter((v) => text.includes(`{{${v.ref}}}`) || text.includes(`"ref":"${v.ref}"`) || text.includes(`{${v.ref}}`));
  const [typed, setTyped] = useState<Record<Ref, string>>({});
  const value = (v: (typeof refs)[number]) => typed[v.ref] ?? START[v.field.type] ?? tr('пример');
  const run = useSend(() => api.post<{ text: string; saved: { name: string; path: string; value: Json }[] }>('/connections/try', {
    step, values: Object.fromEntries(refs.map((v) => [v.ref, ['number', 'money'].includes(v.field.type) && value(v).trim() !== '' && !Number.isNaN(Number(value(v))) ? Number(value(v)) : value(v)])),
  }));
  return (
    <Field q={tr('Попробовать')} hint={changes ? tr('Вызов будет настоящим, и сервис действительно изменит данные') : tr('Вызов будет настоящим, но со значениями, которые вы впишете здесь')}>
      {refs.map((v) => (
        <label key={v.ref} className="run-field">
          <span>{v.field.name}</span>
          <TextField label={v.field.name} value={value(v)} onChange={(x) => setTyped({ ...typed, [v.ref]: x })} />
        </label>
      ))}
      <button type="button" className="btn" disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending ? tr('Ждём ответ…') : tr('Попробовать')}</button>
      {run.error && Object.keys(run.error.fields).length > 0 && <p className="form-error" role="alert">{run.error.message}</p>}
      {run.data && (
        <div className="http-reply" aria-live="polite">
          <b>{tr('Сервис ответил')}</b>
          {run.data.saved.map((s, i) => <p key={i}>{s.name || s.path}: {show(s.value)}</p>)}
          <pre>{run.data.text || tr('Пустой ответ')}</pre>
        </div>
      )}
    </Field>
  );
}

// ——— ИИ ———

const fromPreset = (p: AiPreset): Partial<AiStep> => ({
  task: tr(p.task), talk: p.talk, check: p.check,
  fill: p.fill.map((f) => ({ ...f, id: uid('f'), name: tr(f.name), ...(f.options ? { options: f.options.map((o) => ({ id: uid('o'), label: tr(o.label) })) } : {}) })).map((f, _, all) => (f.type === 'money' && all.some((x) => x.type === 'currency') ? { ...f, currencyField: all.find((x) => x.type === 'currency')!.id } : f)),
});

export function AiForm({ step }: { step: AiStep }) {
  const patch = useStore((s) => s.patchStep);
  const set = (p: Partial<AiStep>, key?: string) => patch(step.id, p, key);
  const { ctx } = useCtx();
  const may = useCan('settings');
  const inTask = textRefs(step.task).filter((r) => !step.give.includes(r));
  const start = !step.task.trim() && !step.fill.length;
  return (
    <>
      {may && ctx.world.aiOn === false ? <Link href="/settings/ai" className="link">{tr('Включить ИИ')}</Link> : may && ctx.world.aiReady === false && <Link href="/settings/ai" className="link">{tr('Подключить ИИ')}</Link>}
      {start && (
        <Field q={tr('С чего начать?')} hint={tr('Заготовку можно менять как угодно')}>
          <div className="presets-list">
            {AI_PRESETS.map((p) => <button key={p.id} type="button" className="preset" onClick={() => set(fromPreset(p))}><b>{tr(p.name)}</b><small>{tr(p.about)}</small></button>)}
          </div>
        </Field>
      )}
      <Field q={tr('Что нужно сделать?')} hint={tr('Напишите так, как объяснили бы новому сотруднику')}>
        <TemplateField label={tr('Задание')} rows={6} placeholder={tr('Например, определи тему обращения')} value={step.task} onChange={(task) => set({ task }, 'task')} />
      </Field>
      <Field q={tr('Что ИИ увидит?')} hint={tr('Только это. Остальное из заявки наружу не уходит')}>
        <RefTags value={step.give} onChange={(give) => set({ give })} />
        {inTask.length > 0 && <p className="hint">{tr('Вставлено в задание: {list}', { list: inTask.map((r) => ctx.field(r)?.name ?? '…').join(', ') })}</p>}
        <ValueMenu onPick={(v) => !step.give.includes(v.ref) && set({ give: [...step.give, v.ref] })}>
          <button type="button" className="add"><Plus size={15} /> {tr('Поле или файл')}</button>
        </ValueMenu>
        <Toggle on={step.talk > 0} onChange={(on) => set({ talk: on ? 20 : 0 })}>{tr('Переписка с клиентом')}</Toggle>
        {step.talk > 0 && (
          <label className="run-field">
            <span>{tr('Сколько последних сообщений')}</span>
            <NumberField label={tr('Сколько последних сообщений')} max={MAX_TALK} value={step.talk} onChange={(talk) => set({ talk }, 'talk')} />
          </label>
        )}
      </Field>
      <Field q={tr('Что заполнить?')} hint={tr('ИИ заполнит только эти поля. Другого он сделать не может')}>
        <FormBuilder form={step.fill} who={step.who} types={AI_FIELDS} onChange={(fill, key) => set({ fill }, key)} />
      </Field>
      <Field q={tr('Когда ответ проверяет человек?')}>
        <Radios label={tr('Когда ответ проверяет человек')} value={step.check}
          options={[
            { value: 'unsure', label: tr('Если ИИ не уверен'), hint: tr('Или если ответ не подошёл к полям') }, { value: 'always', label: tr('Всегда'), hint: tr('ИИ готовит черновик, сотрудник поправляет') },
            { value: 'never', label: tr('Никогда'), hint: tr('Неуверенный ответ остановит заявку') },
          ]}
          onChange={(check) => set({ check })} />
      </Field>
      <WhoField shift q={step.check === 'never' ? tr('Кто заполнит сам, если ИИ внутри CRM выключат?') : tr('Кто проверяет?')} who={step.who} onChange={(who, key) => set({ who }, key)} />
      {(step.check !== 'never' || step.who) && (
        <>
          <ViewField step={step} />
          <DueField due={step.due} onChange={(due, key) => set({ due }, key)} />
          {step.due && <LateField late={step.late} onChange={(late) => set({ late })} />}
          <Field q={tr('Кто ещё следит за шагом?')} hint={tr('Эти роли видят шаг на вкладке «Контроль»: кто работает, сколько времени и где просрочки')}>
            <RoleChips value={step.watchers} onChange={(watchers) => set({ watchers })} />
          </Field>
        </>
      )}
      {ctx.world.aiOn && ctx.world.aiReady && step.task.trim() && step.fill.length > 0 && <AiTest step={step} />}
    </>
  );
}

interface Trial {
  values: { name: string; value: string }[];
  why: string;
  sure: boolean;
  wrong: string[];
}
function AiTest({ step }: { step: AiStep }) {
  const { ctx } = useCtx();
  const processId = useStore((s) => s.item?.id);
  const refs = aiRefs(step).filter((r) => ctx.field(r)?.type !== 'file');
  const files = aiRefs(step).length > refs.length;
  const [typed, setTyped] = useState<Record<Ref, string>>({});
  const [talk, setTalk] = useState('');
  const name = (r: Ref) => ctx.field(r)?.name ?? '…';
  const run = useSend(() => api.post<Trial>('/ai/try', { processId, step, values: refs.map((ref) => ({ ref, name: name(ref), value: typed[ref] ?? '' })), talk: step.talk ? talk : '' }));
  const empty = !(step.talk && talk.trim()) && refs.every((r) => !typed[r]?.trim());
  return (
    <Field q={tr('Попробовать')} hint={tr('Впишите пример. Это настоящий запрос к ИИ, он стоит столько же, сколько в заявке')}>
      {refs.map((r) => (
        <label key={r} className="run-field">
          <span>{name(r)}</span>
          <TextField long={['long', 'text'].includes(ctx.field(r)?.type ?? '')} label={name(r)} value={typed[r] ?? ''} onChange={(v) => setTyped({ ...typed, [r]: v })} />
        </label>
      ))}
      {step.talk > 0 && <label className="run-field"><span>{tr('Что написал клиент')}</span><TextField long label={tr('Что написал клиент')} value={talk} onChange={setTalk} /></label>}
      {files && <p className="hint">{tr('Файлы в пробу не входят: проверьте их на настоящей заявке')}</p>}
      <button type="button" className="btn" disabled={run.isPending || empty} onClick={() => run.mutate()}>{run.isPending ? tr('ИИ думает…') : tr('Попробовать')}</button>
      {run.data && (
        <div className="http-reply" aria-live="polite">
          <b data-bad={!run.data.sure || run.data.wrong.length > 0 || undefined}>{run.data.sure && !run.data.wrong.length ? tr('ИИ уверен в ответе') : step.check === 'never' ? tr('ИИ не уверен: такой ответ остановит заявку') : tr('ИИ не уверен: такой ответ проверит человек')}</b>
          {run.data.values.map((v, i) => <p key={i}>{v.name}: {v.value || tr('пусто')}</p>)}
          {run.data.wrong.map((w) => <p key={w}>{w}</p>)}
          {run.data.why && <p className="hint">{run.data.why}</p>}
        </div>
      )}
    </Field>
  );
}
