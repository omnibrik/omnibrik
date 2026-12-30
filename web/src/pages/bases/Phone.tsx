// Календарь в телефоне: личная ссылка, по которой Google, Apple и Outlook показывают мои задачи и даты из баз.
import '../me/me.css';
import { CalendarDays, Copy, RefreshCw, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../app/api';
import { Chips, ConfirmButton, Dialog, Empty, Loading, Toggle } from '../../ui/kit';
import { say } from '../../ui/toast';
import './bases.css';

interface State {
  on: boolean;
  readAt: string | null;
  tasks: boolean;
  shifts: boolean;
  views: string[];
  /** Роли разрешён вход только из сети компании: ссылку читают чужие серверы, поэтому её не дают. */
  closed: boolean;
  options: { id: string; name: string; baseId: string; base: string }[];
}
const PATH = '/calendar';
const when = (at: string) => new Date(at).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

function Content({ state, view }: { state: State; /** Вид, из которого открыли окно: он отмечен сразу. */ view?: string }) {
  const known = view && state.options.some((o) => o.id === view) ? [view] : [];
  const [tasks, setTasks] = useState(state.tasks);
  const [shifts, setShifts] = useState(state.shifts);
  const [views, setViews] = useState(state.on ? [...new Set([...state.views, ...known])] : known);
  const [url, setUrl] = useState('');
  const dirty = state.on && (tasks !== state.tasks || shifts !== state.shifts || JSON.stringify([...views].sort()) !== JSON.stringify([...state.views].sort()));
  const save = useSend(() => api.put(PATH, { tasks, shifts, views }), { refresh: [PATH], done: tr('Сохранено. Календарь подхватит изменения при следующем обновлении') });
  const link = useSend((fresh: boolean) => api.post<{ url: string }>(`${PATH}/link`, { fresh, tasks, shifts, views }), { refresh: [PATH], onDone: (r, fresh) => { setUrl(r.url); if (fresh) say(tr('Новая ссылка готова. По прежней календарь больше не откроется')); } });
  const off = useSend(() => api.del(`${PATH}/link`), { refresh: [PATH], onDone: () => { setUrl(''); say(tr('Ссылка выключена')); } });
  const copy = async () => {
    await navigator.clipboard.writeText(url);
    say(tr('Ссылка скопирована'));
  };
  if (state.closed) return <Empty title={tr('Для вашей роли ссылка закрыта')} text={tr('Войти в систему вы можете только из сети компании, а календарь читает ссылку с чужих серверов. Правило меняет администратор в способах входа.')} />;
  // Видам с одинаковыми названиями нужна база рядом.
  const options = state.options.map((o) => ({ value: o.id, label: `${o.base}: ${o.name}` }));
  return (
    <>
      <div className="phone-what">
        <Toggle on={tasks} onChange={setTasks}>{tr('Мои задачи со сроками')}</Toggle>
        <Toggle on={shifts} onChange={setShifts}>{tr('Мои смены из графика')}</Toggle>
        {options.length > 0 ? <div className="input-field"><span>{tr('Календари баз')}</span><Chips options={options} value={views} onChange={setViews} /></div> : <p className="hint">{tr('Календарей в базах пока нет. Создайте в базе вид «Календарь», и его можно будет добавить сюда.')}</p>}
        {dirty && <button type="button" className="btn primary" disabled={save.isPending} onClick={() => save.mutate()}>{tr('Сохранить')}</button>}
      </div>
      {!state.on ? (
        <button type="button" className="btn primary" disabled={link.isPending || (!tasks && !shifts && !views.length)} onClick={() => link.mutate(false)}><Smartphone size={15} /> {tr('Получить ссылку')}</button>
      ) : !url ? (
        <div className="row"><button type="button" className="btn" disabled={link.isPending} onClick={() => link.mutate(false)}>{tr('Показать ссылку')}</button><span className="hint">{state.readAt ? tr('Календарь обращался к ней {date}', { date: when(state.readAt) }) : tr('По ней ещё никто не обращался')}</span></div>
      ) : (
        <div className="phone-link">
          <input className="input" readOnly aria-label={tr('Ссылка на календарь')} value={url} onFocus={(e) => e.target.select()} />
          <div className="row">
            <button type="button" className="btn primary" onClick={() => void copy()}><Copy size={15} /> {tr('Скопировать')}</button>
            <a className="btn" href={url.replace(/^https?:/, 'webcal:')}><CalendarDays size={15} /> {tr('Открыть в календаре')}</a>
          </div>
          <ul className="phone-steps">
            <li><b>iPhone, Mac</b> {tr('«Открыть в календаре» и «Подписаться».')}</li>
            <li><b>Google</b> {tr('На компьютере: calendar.google.com, «Другие календари», плюс, «Добавить по URL». На телефоне появится сам.')}</li>
            <li><b>Outlook</b> {tr('«Добавить календарь», «Подписка из интернета», вставьте ссылку.')}</li>
          </ul>
        </div>
      )}
      <p className="hint">{tr('Google обновляет такие календари сам, обычно раз в несколько часов, и ускорить его нельзя. Новая задача появится в нём с задержкой. Apple и Outlook обновляют чаще.')}</p>
      <p className="hint">{tr('Ссылка личная: по ней видны названия задач и строк без входа в систему. Не пересылайте её. Если она попала к чужим, замените.')}</p>
      {state.on && (
        <div className="row">
          <ConfirmButton title={tr('Заменить ссылку?')} text={tr('Прежняя сразу перестанет работать на всех устройствах. Новую нужно будет добавить в календари заново.')} confirm={tr('Заменить')} onConfirm={() => link.mutate(true)}><RefreshCw size={15} /> {tr('Заменить ссылку')}</ConfirmButton>
          <ConfirmButton title={tr('Выключить ссылку?')} text={tr('Календари, которые на неё подписаны, перестанут обновляться.')} confirm={tr('Выключить')} onConfirm={() => off.mutate()}>{tr('Выключить')}</ConfirmButton>
        </div>
      )}
    </>
  );
}

export function PhoneCalendar({ view, onClose }: { view?: string; onClose: () => void }) {
  const { data, error } = useGet<State>(PATH);
  return (
    <Dialog open onOpenChange={onClose} title={tr('Календарь в телефоне')} about={tr('Задачи и даты из баз появятся в календаре телефона рядом с личными событиями.')}>
      <div className="phone-calendar">{error ? <Empty title={tr('Не загрузилось')} text={error.message} /> : data ? <Content state={data} view={view} /> : <Loading />}</div>
    </Dialog>
  );
}

/** Для личного кабинета: строка с кнопкой. */
export function PhoneCalendarBlock() {
  const [open, setOpen] = useState(false);
  const { data } = useGet<State>(PATH);
  if (!data || (data.closed && !data.on)) return null;
  return (
    <section className="me-part">
      <h2>{tr('Календарь в телефоне')}</h2>
      <p className="hint">{data.on ? tr('Ссылка включена. В календаре телефона видны выбранные задачи и даты.') : tr('Ваши задачи со сроками и даты из баз могут появляться в календаре телефона.')}</p>
      <button type="button" className="btn" onClick={() => setOpen(true)}><Smartphone size={15} /> {data.on ? tr('Настроить') : tr('Подключить')}</button>
      {open && <PhoneCalendar onClose={() => setOpen(false)} />}
    </section>
  );
}
