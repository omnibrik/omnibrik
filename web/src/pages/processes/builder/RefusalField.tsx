// Что происходит с заявкой, когда на «Подтверждении» отказали.
import { tr } from '@crm/shared/i18n';
import type { ApprovalStep } from '@crm/shared/process';
import { Field, Radios, Select, type Option } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { newBranch } from '../model/edit';
import { useStore } from '../store';

type Way = 'close' | 'back' | 'branch';

/** earlier: шаги, на которые можно вернуть заявку. */
export function RefusalField({ step, earlier, set }: { step: ApprovalStep; earlier: Option[]; set: (p: Partial<ApprovalStep>) => void }) {
  const way: Way = step.branches ? 'branch' : step.reject ? 'back' : 'close';
  const pick = (v: Way) => {
    if (v === way) return;
    const lost = step.branches?.some((b) => b.steps.length);
    set({ reject: v === 'back' ? (earlier.at(-1)?.value ?? null) : null, branches: v === 'branch' ? [newBranch(tr('Подтверждено'), null), newBranch(tr('Отказ'), null)] : undefined, afterReject: undefined });
    if (lost) say(tr('Ветки удалены вместе с шагами'), () => useStore.getState().undo());
  };
  const after = step.afterReject ?? 'close';
  return (
    <Field q={tr('Если отказали?')} hint={tr('Причину отказа нужно написать всегда')}>
      <Radios label={tr('Если отказали')} value={way} onChange={pick}
        options={[
          { value: 'close', label: tr('Закрыть заявку') },
          ...(earlier.length || step.reject ? [{ value: 'back' as const, label: tr('Вернуть на шаг…') }] : []),
          { value: 'branch', label: tr('Пойти по ветке «Отказ»'), hint: tr('На схеме у шага появится второй выход со своими шагами. Например, сменить статус и написать клиенту') },
        ]}
        extra={{
          back: <Select label={tr('На какой шаг вернуть')} placeholder={tr('Шаг удалён, выберите другой')} value={step.reject} options={earlier} onChange={(reject) => set({ reject })} />,
          branch: (
            <div className="input-field">
              <span>{tr('Что потом, после шагов этой ветки')}</span>
              <Select label={tr('Что потом, после шагов этой ветки')} value={after} options={[{ value: 'close', label: tr('Закрыть заявку отказом') }, { value: 'next', label: tr('Продолжить дальше') }]} onChange={(v) => set({ afterReject: v === 'next' ? v : undefined })} />
              {after === 'next' && <p className="hint">{tr('Заявка пойдёт дальше так же, как после согласия. Что решили, можно проверить в условии: «решение»')}</p>}
            </div>
          ),
        }} />
    </Field>
  );
}
