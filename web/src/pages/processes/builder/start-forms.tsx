// Старт по расписанию и по дате из строки базы.
import { everything, kindOf } from '@crm/shared/fields';
import { weekOrder } from '@crm/shared/habits';
import { tr } from '@crm/shared/i18n';
import type { DateStart, ScheduleStart } from '@crm/shared/process';
import { useDirectory } from '../../../app/session';
import { FilterEditor } from '../../../ui/FilterEditor';
import { Chips, NumberField, Select, Toggle } from '../../../ui/kit';

const week = () => {
  const names = [tr('Пн'), tr('Вт'), tr('Ср'), tr('Чт'), tr('Пт'), tr('Сб'), tr('Вс')];
  return weekOrder().map((n) => ({ value: String(n), label: names[n - 1] }));
};

function TimeInput({ value, onChange }: { value: string; onChange: (time: string) => void }) {
  return <input className="input" type="time" required aria-label={tr('Время')} value={value} onChange={(e) => e.target.value && onChange(e.target.value)} />;
}

export function ScheduleForm({ start, onChange }: { start: ScheduleStart; onChange: (s: ScheduleStart, key?: string) => void }) {
  const { every } = start;
  const often = every === 'min' || every === 'hour';
  const days = start.days ?? (every === 'week' ? [start.day] : []);
  const which = start.workdays ? 'work' : start.days ? 'days' : 'all';
  const pick = <Chips options={week()} value={days.map(String)} onChange={(v) => onChange({ ...start, days: v.map(Number) })} />;
  const [least, most] = every === 'min' ? [5, 720] : [1, 24];
  return (
    <>
      <Select label={tr('Как часто')} value={every}
        options={[{ value: 'min', label: tr('Каждые несколько минут') }, { value: 'hour', label: tr('Каждые несколько часов') }, { value: 'day', label: tr('Каждый день') }, { value: 'week', label: tr('По дням недели') }, { value: 'month', label: tr('Каждый месяц') }]}
        onChange={(v) => onChange({ kind: 'schedule', every: v, day: 1, time: start.time || '10:00', ...(v === 'min' ? { n: 15 } : v === 'hour' ? { n: 1 } : v === 'week' ? { days: [1] } : {}) })} />
      {often && (
        <div className="row">
          <span>{tr('Раз в')}</span>
          <NumberField label={every === 'min' ? tr('Сколько минут') : tr('Сколько часов')} min={least} max={most} value={start.n ?? least} onChange={(n) => onChange({ ...start, n }, 'n')} />
          <span>{every === 'min' ? tr('{n|минуту|минуты|минут}, от 5 до 720', { n: start.n ?? least }) : tr('{n|час|часа|часов}, от 1 до 24', { n: start.n ?? least })}</span>
        </div>
      )}
      {every === 'week' && pick}
      {every === 'month' && (
        <div className="row">
          <Select label={tr('Какой день месяца')} value={start.last ? 'last' : 'day'} options={[{ value: 'day', label: tr('Число') }, { value: 'last', label: tr('Последний день') }]} onChange={(v) => onChange({ ...start, last: v === 'last' || undefined })} />
          {!start.last && <NumberField label={tr('Число месяца')} min={1} max={28} value={start.day} onChange={(day) => onChange({ ...start, day }, 'day')} />}
        </div>
      )}
      {!often && (
        <div className="row">
          <span>{tr('в')}</span>
          <TimeInput value={start.time} onChange={(time) => onChange({ ...start, time }, 'time')} />
        </div>
      )}
      {(often || every === 'day') && (
        <Select label={tr('По каким дням')} value={which}
          options={[{ value: 'all', label: tr('Во все дни') }, { value: 'work', label: tr('Только в рабочие дни') }, ...(often || start.days ? [{ value: 'days' as const, label: tr('В выбранные дни недели') }] : [])]}
          onChange={(v) => onChange({ ...start, workdays: v === 'work' || undefined, days: v === 'days' ? [1, 2, 3, 4, 5] : undefined })} />
      )}
      {(often || every === 'day') && which === 'days' && pick}
      {every === 'month' && (
        <>
          <Toggle on={!!start.workdays} onChange={(on) => onChange({ ...start, workdays: on || undefined })}>{tr('Только в рабочий день')}</Toggle>
          {start.workdays && <p className="hint">{start.last ? tr('Если последний день месяца выходной, запуск будет в последний рабочий') : tr('Если это число выходной, запуск будет в следующий рабочий день')}</p>}
        </>
      )}
    </>
  );
}

const typeOf = kindOf;

export function DateStartForm({ start, onChange }: { start: DateStart; onChange: (s: DateStart, key?: string) => void }) {
  const d = useDirectory();
  const base = d.base(start.baseId);
  const dates = (base?.fields ?? []).filter((f) => typeOf(f) === 'date' || typeOf(f) === 'datetime');
  const field = dates.find((f) => f.id === start.field);
  const exact = !!field && typeOf(field) === 'datetime';
  const { n, unit, dir } = start.shift;
  const units = [
    ...(exact ? [{ value: 'min' as const, label: tr('{n|минута|минуты|минут}', { n }) }, { value: 'hour' as const, label: tr('{n|час|часа|часов}', { n }) }] : []),
    { value: 'day' as const, label: tr('{n|день|дня|дней}', { n }) }, { value: 'workday' as const, label: tr('{n|рабочий день|рабочих дня|рабочих дней}', { n }) }, { value: 'week' as const, label: tr('{n|неделя|недели|недель}', { n }) }, { value: 'month' as const, label: tr('{n|месяц|месяца|месяцев}', { n }) },
  ];
  const setField = (id: string) => {
    const day = typeOf(dates.find((f) => f.id === id)!) === 'date';
    onChange({ ...start, field: id, time: start.time ?? (day ? '10:00' : null), shift: day && (unit === 'min' || unit === 'hour') ? { ...start.shift, unit: 'day' } : start.shift });
  };
  return (
    <>
      <Select label={tr('База')} placeholder={tr('Выберите базу')} value={start.baseId} options={d.bases.map((b) => ({ value: b.id, label: b.name }))} onChange={(baseId) => baseId !== start.baseId && onChange({ ...start, baseId, field: '', filter: everything })} />
      {base && (dates.length
        ? <Select label={tr('Дата')} placeholder={start.field ? tr('Поле удалено, выберите другое') : tr('Выберите поле с датой')} value={field ? field.id : null} options={dates.map((f) => ({ value: f.id, label: f.name }))} onChange={setField} />
        : <p className="hint">{tr('В этой базе нет полей с датой. Добавьте поле типа «Дата» в настройках базы.')}</p>)}
      {field && (
        <>
          <Select label={tr('Когда запускать')} value={n ? dir : 'same'}
            options={[{ value: 'same', label: tr('В саму дату') }, { value: 'before', label: tr('Раньше этой даты') }, { value: 'after', label: tr('Позже этой даты') }]}
            onChange={(v) => onChange({ ...start, shift: v === 'same' ? { n: 0, unit: 'day', dir: 'before' } : { n: n || 3, unit, dir: v } })} />
          {n > 0 && (
            <div className="row">
              <span>{dir === 'before' ? tr('за') : tr('через')}</span>
              <NumberField label={tr('Сколько')} min={1} max={1000} value={n} onChange={(x) => onChange({ ...start, shift: { ...start.shift, n: x } }, 'shift')} />
              <Select label={tr('Единица времени')} value={unit} options={units} onChange={(u) => onChange({ ...start, shift: { ...start.shift, unit: u } })} />
            </div>
          )}
          {exact && <Select label={tr('Во сколько')} value={start.time === null ? 'same' : 'set'} options={[{ value: 'same', label: tr('В то же время, что в поле') }, { value: 'set', label: tr('В заданное время') }]} onChange={(v) => onChange({ ...start, time: v === 'same' ? null : '10:00' })} />}
          {start.time !== null && (
            <div className="row">
              <span>{tr('в')}</span>
              <TimeInput value={start.time} onChange={(time) => onChange({ ...start, time }, 'time')} />
              <span className="hint">{tr('по часам компании')}</span>
            </div>
          )}
          <Toggle on={!!start.yearly} onChange={(on) => onChange({ ...start, yearly: on || undefined })}>{tr('Каждый год, например в день рождения')}</Toggle>
          {(!start.yearly || dir === 'before') && (
            <>
              <Toggle on={!!start.missed} onChange={(on) => onChange({ ...start, missed: on || undefined })}>{tr('Не пропускать опоздавшие строки')}</Toggle>
              <p className="hint">{dir === 'before' ? tr('Строку добавили, когда этот момент уже прошёл: заявка начнётся сразу, пока не прошла сама дата.') : tr('Строку добавили или изменили, когда этот день уже прошёл: заявка начнётся сразу.')}</p>
            </>
          )}
          <FilterEditor filter={start.filter} fields={base!.fields} empty={tr('Подходит каждая строка, где дата заполнена')} onChange={(filter) => onChange({ ...start, filter }, 'filter')} />
          <p className="hint">{tr('Для каждой строки и даты заявка начинается один раз. Если дату перенесут, она начнётся снова в новый срок.')}</p>
        </>
      )}
    </>
  );
}
