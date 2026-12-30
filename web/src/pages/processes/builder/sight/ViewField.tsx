// «Что показать исполнителю»: всё, что ему открыто, или только выбранное. Рядом карточка, какой он её увидит.
import './sight.css';
import { Plus } from 'lucide-react';
import { tr } from '@crm/shared/i18n';
import type { AiStep, ApprovalStep, CalculatorStep, Ref, TaskStep } from '@crm/shared/process';
import { viewOf } from '@crm/shared/sight';
import { formOf } from '@crm/shared/tree';
import { Field, Radios } from '../../../../ui/kit';
import { useStore } from '../../store';
import { useCtx } from '../context';
import { RefTags, ValueMenu } from '../values';
import { LookCard } from './look';

export function ViewField({ step }: { step: TaskStep | ApprovalStep | AiStep | CalculatorStep }) {
  const { usable, later } = useCtx();
  const patchStep = useStore((s) => s.patchStep);
  const view = viewOf(step);
  const own = new Set(formOf(step).map((f) => `data.${f.id}`));
  const set = (next: Ref[] | undefined) => patchStep(step.id, { view: next });
  // Сначала показано всё, что уже есть к этому шагу: убирать лишнее проще, чем собирать с нуля.
  const known = usable.filter((v) => v.ref.startsWith('data.') && v.ref.split('.').length === 2 && !own.has(v.ref) && !later(v)).map((v) => v.ref);
  return (
    <Field q={tr('Что показать исполнителю?')} hint={tr('Настройка только сужает: закрытое в таблице «Кто что видит» она не откроет')}>
      <Radios label={tr('Что показать исполнителю')} value={view ? 'some' : 'all'} options={[{ value: 'all', label: tr('Всё, что ему открыто') }, { value: 'some', label: tr('Только выбранное') }]} onChange={(v) => set(v === 'all' ? undefined : known)}
        extra={{
          some: view && (
            <>
              <RefTags value={view} onChange={set} />
              {!view.length && <p className="hint">{tr('Не выбрано ничего: исполнитель увидит только поля, которые заполняет сам')}</p>}
              <ValueMenu onPick={(v) => !view.includes(v.ref) && set([...view, v.ref])}>
                <button type="button" className="add"><Plus size={15} /> {tr('Поле заявки, строки или выданной строки')}</button>
              </ValueMenu>
            </>
          ),
        }} />
      <details className="view-look" open={!!view || undefined}>
        <summary>{tr('Так заявку увидит исполнитель')}</summary>
        <LookCard look={`step:${step.id}`} small />
      </details>
    </Field>
  );
}
