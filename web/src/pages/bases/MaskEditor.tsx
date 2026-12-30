// Скрытая часть значения: сколько последних знаков видно, с примером.
import { MASK_TYPES, MAX_MASK, maskText, type FieldDef } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { Select, Toggle } from '../../ui/kit';

const EXAMPLE: Record<string, string> = { phone: '+12025550123', email: 'ivanov@example.com', text: 'AB 1234567' };

export function MaskEditor({ field, onChange }: { field: FieldDef; onChange: (patch: { mask?: number; unique?: boolean }) => void }) {
  if (!MASK_TYPES.includes(field.type) || field.pick) return null;
  const on = field.mask !== undefined && field.mask !== null;
  return (
    <div className="mask-editor">
      <Toggle on={on} onChange={(v) => onChange({ mask: v ? 4 : undefined })}>{tr('Скрывать часть значения')}</Toggle>
      {on && (
        <>
          <Select label={tr('Сколько знаков видно')} value={String(field.mask)} onChange={(v) => onChange({ mask: Number(v) })}
            options={Array.from({ length: MAX_MASK + 1 }, (_, n) => ({ value: String(n), label: n ? tr('Видно {n} {n|знак|знака|знаков}', { n }) : tr('Не видно ничего') }))} />
          <small className="hint">{tr('Например: {example}. Целиком значение открывается кнопкой тем, у кого есть право «Открывать скрытое», и каждое открытие попадает в журнал. Остальные не смогут искать по части и упорядочивать, но найдут строку по целому значению.', { example: maskText(field, EXAMPLE[field.type]) })}</small>
        </>
      )}
    </div>
  );
}
