// Смена по кнопке: карточка в «Моей работе», пункт в меню и предупреждение, что учёт ведётся.
import { Coffee, Play, Square, TimerReset } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { clockText, minutesText, type ShiftView } from '@crm/shared/worktime';
import { api, useSend } from '../../app/api';
import { atClock, TIME, useTick, useTimeNow } from './data';
import './me.css';

type Act = 'start' | 'pause' | 'resume' | 'end';
const usePress = () => useSend((act: Act) => api.post('/time/shift', { act }), { refresh: TIME });

/** Идущая смена на эту минуту: ответ сервера плюс время, прошедшее с него. */
function useRunning() {
  const { data, dataUpdatedAt } = useTimeNow();
  const shift = data?.shift ?? null;
  const last = shift?.breaks.at(-1);
  const pause = last && !last.to ? last : null;
  const now = useTick(!!shift);
  const passed = Math.max(0, Math.floor((now - dataUpdatedAt) / 60_000));
  return { on: !!data?.shifts, shift, pause, timezone: data?.timezone ?? 'UTC', minutes: (shift?.minutes ?? 0) + (pause ? 0 : passed) };
}

export const restText = (s: Pick<ShiftView, 'rest'>) => (s.rest ? tr('перерыв {time}', { time: minutesText(s.rest) }) : tr('без перерыва'));

export function ShiftCard() {
  const { on, shift, pause, timezone, minutes } = useRunning();
  const press = usePress();
  if (!on) return null;
  const button = (act: Act, text: string, I: typeof Play, primary?: boolean) => <button type="button" className={primary ? 'btn primary' : 'btn'} disabled={press.isPending} onClick={() => press.mutate(act)}><I size={16} aria-hidden="true" /> {text}</button>;
  return (
    <section className="panel me-shift" data-on={!!shift && !pause || undefined} aria-label={tr('Смена')}>
      <div>
        <p className="me-shift-time">{shift ? minutesText(minutes) : tr('Смена не начата')}</p>
        <p className="hint">{!shift ? tr('Нажмите, когда приступите к работе. В табель попадёт время от начала до конца смены без перерывов.') : pause ? tr('Перерыв с {time}. Смена началась в {start}', { time: atClock(pause.from, timezone), start: atClock(shift.from, timezone) }) : tr('Смена идёт с {time}, {rest}', { time: atClock(shift.from, timezone), rest: restText(shift) })}</p>
      </div>
      <div className="me-shift-actions">
        {!shift ? button('start', tr('Начать смену'), Play, true) : pause ? button('resume', tr('Вернуться к работе'), TimerReset, true) : button('pause', tr('Перерыв'), Coffee)}
        {shift && button('end', tr('Закончить'), Square, !pause)}
      </div>
    </section>
  );
}

/** Пункт бокового меню. Кнопка под рукой на любой странице: иначе смену забывают и начать, и закончить. */
export function ShiftItem() {
  const { on, shift, pause, minutes } = useRunning();
  const press = usePress();
  if (!on) return null;
  if (!shift) return <button type="button" className="nav-item" disabled={press.isPending} onClick={() => press.mutate('start')}><Play size={18} /><span>{tr('Начать смену')}</span></button>;
  const item = (act: Act, text: string, I: typeof Play) => <DropdownMenu.Item className="menu-item" onSelect={() => press.mutate(act)}><I size={16} /> {text}</DropdownMenu.Item>;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="nav-item">
          {pause ? <Coffee size={18} /> : <i className="me-live" aria-hidden="true" />}
          <span>{pause ? tr('Перерыв') : tr('Смена идёт')}</span>
          <b className="me-nav-time num-text">{clockText(minutes)}</b>
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" side="top" align="start" sideOffset={6} collisionPadding={12}>
          {pause ? item('resume', tr('Вернуться к работе'), TimerReset) : item('pause', tr('Перерыв'), Coffee)}
          {item('end', tr('Закончить смену'), Square)}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Пока человек не прочитал, что его время учитывают, строка стоит над каждой страницей. */
export function TimeNotice() {
  const { data } = useTimeNow();
  const known = useSend(() => api.post('/time/known'), { refresh: TIME });
  if (!data || data.known || !(data.activity || data.shifts)) return null;
  return (
    <div className="me-notice" role="status">
      <p>{data.activity ? tr('В системе ведётся учёт рабочего времени: записываются минуты, когда вы работаете с открытой страницей. Нажатия, экран и посещённые страницы не записываются.') : tr('В системе ведётся учёт рабочего времени: вы отмечаете начало, перерыв и конец смены кнопкой.')} <Link href="/me/work">{tr('Подробнее')}</Link></p>
      <button type="button" className="btn" disabled={known.isPending} onClick={() => known.mutate()}>{tr('Понятно')}</button>
    </div>
  );
}
