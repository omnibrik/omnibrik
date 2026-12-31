import { tr } from '@crm/shared/i18n';
import { MAX_SOON } from '@crm/shared/fields';
import { NEXT_DAYS, PERIODS, type PeriodKind } from '@crm/shared/report';
import { LAST_DAY } from '@crm/shared/zone';
import { NumberField, Select } from '../../ui/kit';
import type { Range } from './data';

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** kinds: какие периоды предлагать. Без него все. */
export function PeriodPicker({ value, onChange, kinds = Object.keys(PERIODS) as PeriodKind[] }: { value: Range; onChange: (v: Range) => void; kinds?: PeriodKind[] }) {
  return (
    <div className="rp-period">
      <Select label={tr('Период')} value={value.kind} options={kinds.map((k) => ({ value: k, label: tr(PERIODS[k]) }))} onChange={(kind) => onChange(kind === 'custom' ? { kind, from: value.from ?? `${today().slice(0, 8)}01`, to: value.to ?? today() } : kind === 'next' ? { kind, days: value.days ?? NEXT_DAYS } : { kind })} />
      {value.kind === 'next' && <><NumberField label={tr('Сколько дней')} value={value.days ?? NEXT_DAYS} min={0} max={MAX_SOON} onChange={(days) => onChange({ ...value, days })} /><span className="hint">{tr('дней вперёд, начиная с сегодняшнего')}</span></>}
      {value.kind === 'custom' && (
        <>
          <input className="input" type="date" aria-label={tr('Начало периода')} value={value.from ?? ''} max={value.to ?? LAST_DAY} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} />
          <input className="input" type="date" max={LAST_DAY} aria-label={tr('Конец периода')} value={value.to ?? ''} min={value.from ?? undefined} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} />
        </>
      )}
    </div>
  );
}
