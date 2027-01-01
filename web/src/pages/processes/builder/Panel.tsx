import { ArrowDown, ArrowUp, Blocks, Copy, Play, Plus, SlidersHorizontal, Trash2, TriangleAlert, X } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { everything, type FieldDef } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { ApprovalStep, Branch, ConditionStep, EndStep, GotoStep, NotifyStep, ParallelStep, Step, TaskStep } from '@crm/shared/process';
import { allSteps, locate, loopOf } from '@crm/shared/tree';
import type { Issue } from '@crm/shared/validate';
import { api } from '../../../app/api';
import { useCan } from '../../../app/session';
import { FilterEditor } from '../../../ui/FilterEditor';
import { KIND_ICON } from '../../../ui/icons';
import { Field, IconButton, Radios, Select, TextField, Toggle } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { PaperForm } from '../../papers/StepForm';
import { MailForm } from '../../settings/mail/StepForm';
import { GuideForm } from '../../talk/GuideForm';
import { MessageForm } from '../../talk/MessageForm';
import { KIND_NAME } from '../model/catalog';
import { extractBlock, newBranch } from '../model/edit';
import { describe, joinParts, sentence } from '../model/text';
import { useStore } from '../store';
import { AnswerForm, EachForm, TotalForm } from './base-forms';
import { CalculatorForm } from './code/CalculatorForm';
import { CodeForm } from './code/CodeForm';
import { useCtx } from './context';
import { ActionForm, CalcForm, ConvertForm, HttpForm, MoneyForm, RecordForm, SubprocessForm } from './data-forms';
import { DueField, LateField, RoleChips, useConditionValues, WhoField } from './fields';
import { FormBuilder } from './FormBuilder';
import { IssueForm } from './IssueForm';
import { ProcessForm, StartForm } from './process-forms';
import { RefusalField } from './RefusalField';
import { RevealField } from './RevealField';
import { ViewField } from './sight/ViewField';
import { AiForm, ToolForm } from './service-forms';
import { OperandField, TemplateField } from './values';
import { WaitForm } from './WaitForm';

export function useSet<T extends Step>(step: T) {
  const patch = useStore((s) => s.patchStep);
  return (p: Partial<T>, key?: string) => patch(step.id, p, key);
}

/** Шаги, на которые можно вернуть заявку: всё, что стоит раньше. */
function useEarlier(id: string) {
  const { ctx } = useCtx();
  return useMemo(() => {
    const list = allSteps(ctx.def.steps);
    return list
      .slice(0, list.findIndex((s) => s.id === id))
      .filter((s) => (s.kind === 'task' || s.kind === 'approval' || s.kind === 'issue') && !loopOf(ctx.def.steps, s.id))
      .map((s) => ({ value: s.id, label: joinParts(sentence(s, ctx)) }));
  }, [ctx, id]);
}

function Watchers({ step }: { step: TaskStep | ApprovalStep }) {
  const set = useSet<TaskStep | ApprovalStep>(step);
  return (
    <Field q={tr('Кто ещё следит за шагом?')} hint={tr('Эти роли видят шаг на вкладке «Контроль»: кто работает, сколько времени и где просрочки')}>
      <RoleChips value={step.watchers} onChange={(watchers) => set({ watchers })} />
    </Field>
  );
}

function TaskForm({ step }: { step: TaskStep }) {
  const set = useSet(step);
  return (
    <>
      <WhoField q={tr('Кто делает?')} external shift who={step.who} onChange={(who, key) => set(who.kind === 'external' ? { who } : { who, reveal: undefined }, key)} />
      <Field q={tr('Что нужно сделать?')}>
        <TemplateField label={tr('Действие')} placeholder={tr('Например, проверяет оплату')} value={step.action} onChange={(action) => set({ action }, 'action')} />
      </Field>
      <Field q={tr('Что заполнить?')} hint={step.form.length ? undefined : tr('Без полей сотрудник просто нажмёт «Готово»')}>
        <FormBuilder form={step.form} who={step.who} outside={step.who?.kind === 'external'} onChange={(form, key) => set({ form }, key)} />
      </Field>
      {step.who?.kind === 'external' && (
        <RevealField q={tr('Показать покупателю на странице заказа')} value={step.reveal ?? []} onChange={(reveal) => set({ reveal })}
          hint={tr('Он откроет значение кнопкой, пока этот шаг не закончен. Выдача один раз отметится в истории заявки')} />
      )}
      {step.who?.kind !== 'external' && <ViewField step={step} />}
      <DueField due={step.due} onChange={(due, key) => set({ due }, key)} />
      {step.due && <LateField rows late={step.late} onChange={(late) => set({ late })} />}
      <Watchers step={step} />
    </>
  );
}

function ApprovalForm({ step }: { step: ApprovalStep }) {
  const set = useSet(step);
  const earlier = useEarlier(step.id);
  return (
    <>
      <WhoField q={tr('Кто подтверждает?')} external shift who={step.who} onChange={(who, key) => set({ who }, key)} />
      <Field q={tr('Что подтверждает?')}>
        <TemplateField label={tr('Что подтверждает')} placeholder={tr('Например, утверждает выплату')} value={step.action} onChange={(action) => set({ action }, 'action')} />
      </Field>
      {step.who?.kind === 'role' && (
        <Field q={tr('Если таких людей несколько?')}>
          <Select label={tr('Как решают')} value={step.mode}
            options={[{ value: 'one', label: tr('Достаточно одного решения') }, { value: 'all', label: tr('Решают все по очереди') }, { value: 'majority', label: tr('Решает большинство') }]}
            onChange={(mode) => set({ mode })} />
        </Field>
      )}
      <RefusalField step={step} earlier={earlier} set={set} />
      <Field q={tr('Что заполнить при решении?')} hint={step.form.length ? undefined : tr('Обычно ничего: достаточно кнопок «Подтвердить» и «Отказать»')}>
        <FormBuilder form={step.form} who={step.who} outside={step.who?.kind === 'external'} onChange={(form, key) => set({ form }, key)} />
      </Field>
      {step.who?.kind !== 'external' && <ViewField step={step} />}
      <DueField due={step.due} onChange={(due, key) => set({ due }, key)} />
      <Watchers step={step} />
    </>
  );
}

const PERCENT: FieldDef = { id: 'share', name: tr('Сколько процентов'), type: 'number' };

function ConditionForm({ step }: { step: ConditionStep }) {
  const set = useSet(step);
  const { fields, dyn } = useConditionValues();
  const last = step.branches.length - 1;
  const edit = (id: string, p: Partial<Branch>, key?: string) => set({ branches: step.branches.map((b) => (b.id === id ? { ...b, ...p } : b)) }, key);
  return (
    <>
      <Field q={tr('Что проверяем?')}>
        <TextField long label={tr('Вопрос')} placeholder={tr('Например, Оплата пришла?')} value={step.question} onChange={(question) => set({ question }, 'question')} />
      </Field>
      <Field q={tr('Какие есть варианты?')} hint={tr('Заявка пойдёт по первой ветке, где условие выполнено')}>
        {step.branches.map((b, i) => (
          <div key={b.id} className="branch-card">
            <div className="row">
              <TextField label={tr('Название ветки')} value={b.label} onChange={(label) => edit(b.id, { label }, `label-${b.id}`)} />
              {i !== last && step.branches.length > 2 && (
                <IconButton label={tr('Удалить ветку')} side="left" onClick={() => { set({ branches: step.branches.filter((x) => x.id !== b.id) }); say(tr('Ветка «{label}» удалена', { label: b.label }), () => useStore.getState().undo()); }}>
                  <X size={15} />
                </IconButton>
              )}
            </div>
            {i === last ? <p className="hint">{tr('Во всех остальных случаях')}</p> : (
              <>
                <FilterEditor filter={b.rule ?? everything} fields={fields} dyn={dyn} empty={b.share ? tr('Условия нет: подходит любая заявка') : tr('Добавьте условие, при котором заявка пойдёт сюда')} onChange={(rule) => edit(b.id, { rule }, `rule-${b.id}`)} />
                <Toggle on={!!b.share} onChange={(on) => edit(b.id, { share: on ? { value: 10 } : undefined })}>{tr('Только случайная часть таких заявок')}</Toggle>
                {b.share && (
                  <>
                    <div className="input-field"><span>{tr('Сколько процентов, от 0 до 100')}</span><OperandField field={PERCENT} value={b.share} onChange={(share) => edit(b.id, { share }, `share-${b.id}`)} /></div>
                    <p className="hint">{tr('Остальные пойдут дальше по списку веток. Чтобы доля зависела от поля, выберите «По формуле», например если({Новичок}; 100; 10). При повторе шага ветка не меняется.')}</p>
                  </>
                )}
              </>
            )}
          </div>
        ))}
        <button type="button" className="add" onClick={() => set({ branches: [...step.branches.slice(0, last), newBranch(tr('Вариант {n}', { n: last + 1 }), everything), step.branches[last]] })}>
          <Plus size={15} /> {tr('Добавить вариант')}
        </button>
      </Field>
    </>
  );
}

function ParallelForm({ step }: { step: ParallelStep }) {
  const set = useSet(step);
  return (
    <>
      <Field q={tr('Что идёт одновременно?')}>
        {step.branches.map((b) => (
          <div key={b.id} className="row">
            <TextField label={tr('Название ветки')} value={b.label} onChange={(label) => set({ branches: step.branches.map((x) => (x.id === b.id ? { ...x, label } : x)) }, `label-${b.id}`)} />
            {step.branches.length > 2 && (
              <IconButton label={tr('Удалить ветку')} side="left" onClick={() => { set({ branches: step.branches.filter((x) => x.id !== b.id) }); say(tr('Ветка «{label}» удалена', { label: b.label }), () => useStore.getState().undo()); }}>
                <X size={15} />
              </IconButton>
            )}
          </div>
        ))}
        <button type="button" className="add" onClick={() => set({ branches: [...step.branches, newBranch(tr('Ветка {n}', { n: step.branches.length + 1 }), null)] })}>
          <Plus size={15} /> {tr('Добавить ветку')}
        </button>
      </Field>
      <Field q={tr('Когда идти дальше?')}>
        <Radios label={tr('Когда идти дальше')} value={step.join}
          options={[{ value: 'all', label: tr('Когда готовы все ветки') }, { value: 'first', label: tr('Когда готова первая ветка'), hint: tr('Остальные ветки остановятся') }]}
          onChange={(join) => set({ join })} />
      </Field>
    </>
  );
}

function NotifyForm({ step }: { step: NotifyStep }) {
  const set = useSet(step);
  return (
    <>
      <WhoField q={tr('Кому сообщить?')} who={step.who} onChange={(who, key) => set({ who }, key)} />
      <Field q={tr('Что написать?')}>
        <TemplateField label={tr('Текст уведомления')} placeholder={tr('Например, Заявка готова')} value={step.text} onChange={(text) => set({ text }, 'text')} />
      </Field>
    </>
  );
}


function GotoForm({ step }: { step: GotoStep }) {
  const set = useSet(step);
  const earlier = useEarlier(step.id);
  return (
    <Field q={tr('На какой шаг вернуть?')} hint={tr('Исполнитель получит заявку снова вместе с комментарием')}>
      <Select label={tr('Шаг')} placeholder={tr('Выберите шаг')} value={step.target} options={earlier} onChange={(target) => set({ target })} />
    </Field>
  );
}

function EndForm({ step }: { step: EndStep }) {
  const set = useSet(step);
  return (
    <>
      <Field q={tr('С каким итогом закрыть заявку?')}>
        <TextField label={tr('Итог')} placeholder={tr('Например, Сервис отклонён')} value={step.label} onChange={(label) => set({ label }, 'label')} />
      </Field>
      <Field q={tr('Это успех или неудача?')}>
        <Radios label={tr('Успех или неудача')} value={step.outcome}
          options={[{ value: 'ok', label: tr('Успешно'), hint: tr('Выданные строки считаются обработанными') }, { value: 'fail', label: tr('Неудачно') }]}
          onChange={(outcome) => set({ outcome })} />
      </Field>
      <Toggle on={!!step.show} onChange={(on) => set({ show: on || undefined })}>{tr('Показать этот итог тому, кто подал заявку по ссылке')}</Toggle>
    </>
  );
}

function StepForm({ step }: { step: Step }): ReactNode {
  switch (step.kind) {
    case 'task': return <TaskForm step={step} />;
    case 'approval': return <ApprovalForm step={step} />;
    case 'issue': return <IssueForm step={step} />;
    case 'record': return <RecordForm step={step} />;
    case 'money': return <MoneyForm step={step} />;
    case 'calc': return <CalcForm step={step} />;
    case 'calculator': return <CalculatorForm step={step} />;
    case 'code': return <CodeForm step={step} />;
    case 'convert': return <ConvertForm step={step} />;
    case 'each': return <EachForm step={step} />;
    case 'answer': return <AnswerForm step={step} />;
    case 'total': return <TotalForm step={step} />;
    case 'http': return <HttpForm step={step} />;
    case 'tool': return <ToolForm step={step} />;
    case 'ai': return <AiForm step={step} />;
    case 'condition': return <ConditionForm step={step} />;
    case 'parallel': return <ParallelForm step={step} />;
    case 'wait': return <WaitForm step={step} />;
    case 'notify': return <NotifyForm step={step} />;
    case 'message': return <MessageForm step={step} />;
    case 'mail': return <MailForm step={step} />;
    case 'paper': return <PaperForm step={step} />;
    case 'subprocess': return <SubprocessForm step={step} />;
    case 'action': return <ActionForm step={step} />;
    case 'goto': return <GotoForm step={step} />;
    case 'end': return <EndForm step={step} />;
  }
}

export function Notice({ issues }: { issues: Issue[] }) {
  if (!issues.length) return null;
  return (
    <ul className="notice">
      {issues.map((i) => <li key={i.text}><TriangleAlert size={15} /> {i.text}</li>)}
    </ul>
  );
}

/** Сохраняет шаг вместе с ветками как свой блок и сразу публикует, если замечаний нет. */
function useSaveBlock() {
  const { ctx } = useCtx();
  const kindId = useStore((s) => s.doc!.kindId);
  return async (step: Step) => {
    const name = joinParts(describe(step, ctx).title).slice(0, 100);
    try {
      const { id } = await api.post<{ id: string }>('/processes', { kindId, name: tr('Блок: {name}', { name }), isBlock: true, icon: 'box', def: extractBlock(step, ctx.def, ctx.values) });
      try {
        await api.post(`/processes/${id}/publish`, { rev: 1 });
        say(tr('Блок готов, он появился в списке шагов слева'));
      } catch {
        say(tr('Блок сохранён черновиком. Откройте его в разделе «Процессы», исправьте замечания и опубликуйте'));
      }
    } catch (e) {
      say((e as Error).message);
    }
  };
}

/** Настройки выбранного шага, старта или всего процесса. */
export function SettingsPanel() {
  const { ctx, issues } = useCtx();
  const selected = useStore((s) => s.selected);
  const canCreate = useCan('processes');
  const saveBlock = useSaveBlock();
  const { nudge, duplicate, remove, patchStep } = useStore.getState();
  const place = selected && selected !== 'start' ? locate(ctx.def.steps, selected) : null;

  if (selected === 'start') {
    return (
      <div className="side-body" key="start">
        <header className="side-head"><Play size={17} /><h2>{tr('Старт')}</h2></header>
        <Notice issues={issues.filter((i) => i.stepId === 'start')} />
        <StartForm />
      </div>
    );
  }
  if (!place) {
    return (
      <div className="side-body" key="process">
        <header className="side-head"><SlidersHorizontal size={17} /><h2>{tr('Настройки процесса')}</h2></header>
        <ProcessForm />
      </div>
    );
  }

  const { step, index, list } = place;
  const Icon = KIND_ICON[step.kind];
  const simple = step.kind !== 'goto' && step.kind !== 'end';
  return (
    <div className="side-body" key={step.id}>
      <header className="side-head">
        <Icon size={17} />
        <h2>{KIND_NAME[step.kind]}</h2>
        <div className="side-actions">
          <IconButton label={tr('Поднять выше')} disabled={index === 0} onClick={() => nudge(step.id, -1)}><ArrowUp size={16} /></IconButton>
          <IconButton label={tr('Опустить ниже')} disabled={index === list.length - 1} onClick={() => nudge(step.id, 1)}><ArrowDown size={16} /></IconButton>
          <IconButton label={tr('Сделать копию')} onClick={() => duplicate(step.id)}><Copy size={15} /></IconButton>
          {canCreate && simple && <IconButton label={tr('Сохранить как блок')} onClick={() => void saveBlock(step)}><Blocks size={15} /></IconButton>}
          <IconButton label={tr('Удалить шаг')} onClick={() => remove(step.id)}><Trash2 size={15} /></IconButton>
        </div>
      </header>
      <Notice issues={issues.filter((i) => i.stepId === step.id)} />
      <StepForm step={step} />
      {(step.kind === 'task' || step.kind === 'approval' || step.kind === 'calculator') && <GuideForm guide={step.guide} stepId={step.id} onChange={(guide, key) => patchStep(step.id, { guide }, key)} />}
      {simple && step.kind !== 'condition' && step.kind !== 'parallel' && step.kind !== 'code' && (
        <Field q={tr('Подпись на схеме')} hint={tr('Если оставить пустым, она составится сама')}>
          <TextField label={tr('Подпись на схеме')} placeholder={joinParts(describe({ ...step, title: undefined } as Step, ctx).title)} value={step.title ?? ''} onChange={(title) => patchStep(step.id, { title: title || undefined }, 'title')} />
        </Field>
      )}
    </div>
  );
}
