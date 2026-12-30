// Выбор часового пояса: рядом с каждым показано, который там час.
import { useMemo } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import { ownZone, zoneNames } from '@crm/shared/zone';
import { Picker } from '../ui/kit';

const zoneTime = (timeZone: string) => {
  try {
    return new Intl.DateTimeFormat(locale(), { timeZone, hour: '2-digit', minute: '2-digit' }).format(new Date());
  } catch {
    return '';
  }
};
export function ZonePicker({ value, saved, onChange }: { value: string; /** Уже выбранный: его может не быть в списке браузера. */ saved: string; onChange: (zone: string) => void }) {
  const zones = useMemo(() => [...new Set([saved, value, ...zoneNames()])].map((z) => ({ value: z, label: z.replaceAll('_', ' '), hint: tr('Сейчас {n}', { n: zoneTime(z) }) })), [saved, value]);
  return <Picker required label={tr('Часовой пояс')} value={[value]} options={zones} onChange={([v]) => onChange(v ?? ownZone())} />;
}
