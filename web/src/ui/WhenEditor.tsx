// Когда поле показывать и когда оно обязательно. Одинаково для форм процесса и полей базы.
import { everything, type FieldDef, type Filter } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { FilterEditor } from './FilterEditor';
import { Select } from './kit';

export type WhenPatch = Pick<FieldDef, 'required' | 'showWhen' | 'requiredWhen'>;

export function WhenEditor({ field, others, formula, onChange }: { field: WhenPatch; /** Соседние поля, от которых может зависеть это. */ others: FieldDef[]; /** Формулу не заполняют, требовать её нельзя. */ formula?: boolean; onChange: (patch: WhenPatch, key?: string) => void }) {
  const must = field.required ? 'yes' : field.requiredWhen ? 'when' : 'no';
  const empty = tr('Добавьте условие на другие поля');
  const edit = (filter: Filter, save: (f: Filter) => void) => <FilterEditor filter={filter} fields={others.filter((f) => f.type !== 'secret')} empty={empty} onChange={save} />;
  return (
    <>
      {!formula && <div className="when">
        <Select label={tr('Обязательность')} value={must}
          options={[{ value: 'no', label: tr('Можно не заполнять') }, { value: 'yes', label: tr('Обязательно заполнить') }, ...(others.length || must === 'when' ? [{ value: 'when' as const, label: tr('Обязательно, когда…') }] : [])]}
          onChange={(v) => onChange({ required: v === 'yes' || undefined, requiredWhen: v === 'when' ? (field.requiredWhen ?? everything) : undefined })} />
        {field.requiredWhen && !field.required && edit(field.requiredWhen, (requiredWhen) => onChange({ requiredWhen }, 'required-when'))}
      </div>}
      {(others.length > 0 || field.showWhen) && (
        <div className="when">
          <Select label={tr('Когда показывать поле')} value={field.showWhen ? 'when' : 'always'}
            options={[{ value: 'always', label: tr('Показывать всегда') }, { value: 'when', label: tr('Показывать, когда…') }]}
            onChange={(v) => onChange({ showWhen: v === 'when' ? (field.showWhen ?? everything) : undefined })} />
          {field.showWhen && edit(field.showWhen, (showWhen) => onChange({ showWhen }, 'show-when'))}
        </div>
      )}
    </>
  );
}
