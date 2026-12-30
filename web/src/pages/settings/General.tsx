import { ArrowRight, Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { weekOrder } from '@crm/shared/habits';
import { locale, tr } from '@crm/shared/i18n';
import { LAST_DAY } from '@crm/shared/zone';
import { api, useGet, useSend } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { BrandSettings } from '../../app/BrandSettings';
import { useCan } from '../../app/session';
import { ZonePicker } from '../../app/ZonePicker';
import { Chips, Empty, IconButton, Loading } from '../../ui/kit';
import { ChoiceGroupList } from './Choices';

export interface Workdays {
  days: number[];
  from: string;
  to: string;
  holidays: string[];
  timezone: string;
}
const DAYS = [tr('Пн'), tr('Вт'), tr('Ср'), tr('Чт'), tr('Пт'), tr('Сб'), tr('Вс')];
const week = () => weekOrder().map((n) => ({ value: String(n), label: DAYS[n - 1] }));

function WorkdaysForm({ saved }: { saved: Workdays }) {
  const [w, setW] = useState(saved);
  const [holiday, setHoliday] = useState('');
  const set = (patch: Partial<Workdays>) => setW({ ...w, ...patch });
  const save = useSend(() => api.put('/settings', { workdays: w }), { refresh: ['/settings'], done: tr('Сохранено') });
  const error = (k: string) => save.error?.fields[`workdays.${k}`] && <small className="form-error" role="alert">{save.error.fields[`workdays.${k}`]}</small>;
  const changed = JSON.stringify(w) !== JSON.stringify(saved);
  useUnsaved(changed);
  return (
    <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      <div className="input-field"><span>{tr('Рабочие дни')}</span><Chips options={week()} value={w.days.map(String)} onChange={(v) => set({ days: v.map(Number) })} />{error('days')}</div>
      <div className="pair">
        <label className="input-field"><span>{tr('Начало дня')}</span><input type="time" className="input" required value={w.from} onChange={(e) => set({ from: e.target.value })} />{error('from')}</label>
        <label className="input-field"><span>{tr('Конец дня')}</span><input type="time" className="input" required value={w.to} onChange={(e) => set({ to: e.target.value })} aria-invalid={!!error('to') || undefined} />{error('to')}</label>
      </div>
      <div className="input-field"><span>{tr('Часовой пояс')}</span><ZonePicker value={w.timezone} saved={saved.timezone} onChange={(timezone) => set({ timezone })} />{error('timezone')}</div>
      <div className="input-field">
        <span>{tr('Праздники')}</span>
        {w.holidays.length > 0 && (
          <div className="days">
            {w.holidays.map((h) => (
              <span key={h} className="day-off">
                {new Date(`${h}T00:00:00`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' })}
                <IconButton label={tr('Убрать')} onClick={() => set({ holidays: w.holidays.filter((x) => x !== h) })}><X size={14} /></IconButton>
              </span>
            ))}
          </div>
        )}
        <div className="row">
          <input type="date" max={LAST_DAY} className="input day-input" aria-label={tr('Дата праздника')} value={holiday} onChange={(e) => setHoliday(e.target.value)} />
          <button type="button" className="btn" disabled={!holiday} onClick={() => { set({ holidays: [...new Set([...w.holidays, holiday])].sort() }); setHoliday(''); }}><Plus size={15} /> {tr('Добавить день')}</button>
        </div>
        <small className="hint">{tr('По рабочим дням и часам считаются сроки задач. У уже поставленных задач срок не изменится.')}</small>
      </div>
      <div className="row">
        <button className="btn primary" disabled={!changed || !w.days.length || save.isPending}>{tr('Сохранить рабочее время')}</button>
        {changed && <button type="button" className="btn" onClick={() => setW(saved)}>{tr('Не менять')}</button>}
      </div>
    </form>
  );
}

export function General() {
  const money = useCan('finance_settings');
  const { data, error } = useGet<{ workdays: Workdays }>('/settings');
  if (error) return <Empty title={tr('Настройки не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  return (
    <div className="settings-parts">
      <section><h2>{tr('Название и логотип')}</h2><BrandSettings /></section>
      <section><h2>{tr('Рабочее время')}</h2><WorkdaysForm key={JSON.stringify(data.workdays)} saved={data.workdays} /></section>
      <ChoiceGroupList group="formats" />
      {money && (
        <section>
          <h2>{tr('Деньги')}</h2>
          <Link href="/finance/rates" className="settings-link"><span><b>{tr('Валюты и курсы')}</b><small>{tr('Какие валюты есть в системе и откуда берётся курс')}</small></span><ArrowRight size={17} /></Link>
        </section>
      )}
    </div>
  );
}
