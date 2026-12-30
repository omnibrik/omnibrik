// Что получатель видит в выданной строке: у каждого поля базы свой ответ.
import './sight.css';
import { tr } from '@crm/shared/i18n';
import type { IssueStep } from '@crm/shared/process';
import { SHOW_IDS, SHOWN, type Show } from '@crm/shared/sight';
import { useDirectory } from '../../../../app/session';
import { Field, Select } from '../../../../ui/kit';
import { useStore } from '../../store';

export function IssueSee({ step }: { step: IssueStep }) {
  const patch = useStore((s) => s.patchStep);
  const fields = useDirectory().base(step.baseId)?.fields ?? [];
  const set = (id: string, show: Show | 'usual') => {
    const rest = (step.see ?? []).filter((x) => x.field !== id);
    const next = show === 'usual' ? rest : [...rest, { field: id, show }];
    patch(step.id, { see: next.length ? next : undefined });
  };
  const own = step.see?.filter((x) => fields.some((f) => f.id === x.field)).length ?? 0;
  return (
    <Field q={tr('Что получатель видит в строке?')} hint={own ? tr('Отдельно настроено: {n}', { n: own }) : tr('Всё, как в самой базе: скрытое точками, остальное целиком')}>
      <details className="view-look" open={own > 0 || undefined}>
        <summary>{tr('Настроить по полям')}</summary>
        <div className="see-own">
          {fields.map((f) => (
            <div key={f.id} className="see-row">
              <span>{f.name}</span>
              <Select label={tr('Что видно: {name}', { name: f.name })} value={step.see?.find((x) => x.field === f.id)?.show ?? 'usual'} options={[{ value: 'usual' as Show | 'usual', label: tr('Как в базе') }, ...SHOW_IDS.map((id) => ({ value: id as Show | 'usual', label: tr(SHOWN[id]) }))]} onChange={(v) => set(f.id, v)} />
            </div>
          ))}
        </div>
      </details>
    </Field>
  );
}
