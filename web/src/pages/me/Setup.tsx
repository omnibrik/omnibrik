// «Настройки → Личный кабинет»: что сотрудник видит о себе и что меняет, а рядом учёт рабочего времени.
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, Route, Switch } from 'wouter';
import { BLOCKS, MODES, OWN_FIELDS, type CabinetSettings, type CabinetSetup, type Line, type Mode } from '@crm/shared/cabinet';
import { tr } from '@crm/shared/i18n';
import type { TimeSettings } from '@crm/shared/worktime';
import { api, useGet, useSend } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { useDirectory, useIsAdmin } from '../../app/session';
import { ConfirmButton, Dialog, Empty, IconButton, Loading, NumberField, Picker, Select, Toggle } from '../../ui/kit';
import { SubNav } from '../people/SubNav';
import { ChoiceGroupList, useChoices } from '../settings/Choices';
import './me.css';

const EVERYONE = 'all';
const SAME = 'same';
type Kind = 'blocks' | 'fields';
interface Row {
  id: string;
  name: string;
  about?: string;
  modes: Mode[];
}

function Lines({ kind, rows, s, role, onChange }: { kind: Kind; rows: Row[]; s: CabinetSettings; role: string | null; onChange: (s: CabinetSettings) => void }) {
  const list = s[kind] as Line[];
  const own = role ? ((s.roles[role]?.[kind] ?? {}) as Record<string, Mode>) : null;
  const move = (i: number, by: number) => { const next = [...list]; [next[i], next[i + by]] = [next[i + by], next[i]]; onChange({ ...s, [kind]: next }); };
  const put = (id: string, mode: Mode | typeof SAME) => {
    if (!role) return onChange({ ...s, [kind]: list.map((x) => (x.id === id ? { ...x, mode } : x)) } as CabinetSettings);
    const { [id]: _, ...rest } = own!;
    onChange({ ...s, roles: { ...s.roles, [role]: { ...(s.roles[role] ?? { blocks: {}, fields: {} }), [kind]: mode === SAME ? rest : { ...rest, [id]: mode } } } });
  };
  return (
    <ul className="panel me-setup">
      {list.map((x, i) => {
        const r = rows.find((y) => y.id === x.id);
        if (!r) return null;
        const options = r.modes.map((m) => ({ value: m, label: tr(MODES[m]) }));
        return (
          <li key={x.id}>
            {!role && <span className="me-move"><IconButton label={tr('Выше: {name}', { name: r.name })} disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={16} /></IconButton><IconButton label={tr('Ниже: {name}', { name: r.name })} disabled={i === list.length - 1} onClick={() => move(i, 1)}><ArrowDown size={16} /></IconButton></span>}
            <span className="me-setup-name"><b>{r.name}</b>{r.about && <small>{r.about}</small>}</span>
            {r.modes.length < 2 ? <span className="hint me-always">{tr('Есть у всех')}</span> : role ? (
              <Select<Mode | typeof SAME> label={r.name} value={own![x.id] ?? SAME} onChange={(m) => put(x.id, m)} options={[{ value: SAME, label: tr('Как у всех: {mode}', { mode: tr(MODES[x.mode]).toLowerCase() }) }, ...options]} />
            ) : <Select<Mode> label={r.name} value={x.mode} onChange={(m) => put(x.id, m)} options={options} />}
          </li>
        );
      })}
    </ul>
  );
}

function CabinetForm({ data }: { data: CabinetSetup }) {
  const d = useDirectory();
  const [s, setS] = useState(data.settings);
  const [role, setRole] = useState<string>(EVERYONE);
  useEffect(() => setS(data.settings), [data.settings]);
  const save = useSend(() => api.put('/settings/cabinet', s), { refresh: ['/settings/cabinet', '/cabinet'], done: tr('Сохранено') });
  const changed = JSON.stringify(s) !== JSON.stringify(data.settings);
  useUnsaved(changed);
  const pick = role === EVERYONE ? null : role;
  const special = d.roles.filter((r) => { const x = s.roles[r.id]; return x && Object.keys(x.blocks).length + Object.keys(x.fields).length > 0; });
  const asks = [...s.fields.map((f) => f.mode), ...Object.values(s.roles).flatMap((r) => Object.values(r.fields))].includes('ask');
  const blocks = (Object.keys(BLOCKS) as (keyof typeof BLOCKS)[]).map((id): Row => ({ id, name: tr(BLOCKS[id].name), about: tr(BLOCKS[id].about), modes: BLOCKS[id].modes }));
  const fields = data.fields.map(({ field, modes }): Row => ({ id: field.id, name: OWN_FIELDS.some((f) => f.id === field.id) ? tr(field.name) : field.name, modes }));
  return (
    <div className="me-setup-page">
      <div className="me-tools">
        <div className="me-for"><span>{tr('Для кого')}</span><Select label={tr('Для кого')} value={role} onChange={setRole} options={[{ value: EVERYONE, label: tr('Все сотрудники') }, ...d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))]} /></div>
        {pick ? <p className="hint">{tr('Здесь только отличия этой роли. Если у человека несколько ролей, действует самое широкое.')}</p> : special.length > 0 && <p className="hint">{tr('Свои правила у ролей: {names}', { names: special.map((r) => r.name).join(', ') })}</p>}
      </div>
      <section className="me-part"><h2>{tr('Вкладки и блоки')}</h2><Lines kind="blocks" rows={blocks} s={s} role={pick} onChange={setS} /></section>
      <section className="me-part">
        <h2>{tr('Поля профиля')}</h2>
        <p className="hint">{tr('Поля берутся из базы «Сотрудники». Логин, роли, команду и ставку сотрудник не меняет никогда.')}</p>
        <Lines kind="fields" rows={fields} s={s} role={pick} onChange={setS} />
        {asks && (
          <p className={data.process && !data.process.working ? 'me-warn' : 'hint me-under'}>
            {!data.process ? tr('Когда вы сохраните настройку, появится процесс «Изменение данных сотрудника»: по нему изменения придут в отдел кадров.')
              : <><span>{data.process.working ? tr('Изменения подтверждают процессом «{name}».', { name: data.process.name }) : tr('Процесс «{name}» выключен, и отправить изменения на подтверждение нельзя.', { name: data.process.name })}</span> <Link href={`/processes/${data.process.id}`}>{tr('Открыть в конструкторе')}</Link></>}
          </p>
        )}
      </section>
      <div className="me-save"><button type="button" className="btn primary" disabled={!changed || save.isPending} onClick={() => save.mutate()}>{tr('Сохранить')}</button>{changed && <button type="button" className="btn" onClick={() => setS(data.settings)}>{tr('Вернуть как было')}</button>}</div>
    </div>
  );
}

interface TimeReply {
  settings: TimeSettings;
  stored: number;
  known: number;
  people: number;
}
function TimeForm({ data }: { data: TimeReply }) {
  const d = useDirectory();
  // Правило компании «Кто может стереть накопленные отметки активности?».
  const eraser = useChoices().data?.values.timeErase;
  const admin = useIsAdmin() || eraser === 'settings';
  const [s, setS] = useState(data.settings);
  const [asking, setAsking] = useState(false);
  useEffect(() => setS(data.settings), [data.settings]);
  const save = useSend(() => api.put('/settings/time', s), { refresh: ['/settings/time', '/time', '/cabinet'], done: tr('Сохранено'), onDone: () => setAsking(false) });
  const erase = useSend(() => api.post('/settings/time/erase'), { refresh: ['/settings/time', '/time'], done: tr('Отметки стёрты') });
  const changed = JSON.stringify(s) !== JSON.stringify(data.settings);
  useUnsaved(changed);
  const was = data.settings;
  // Учёт начинается за теми, за кем его не было: тут нужен осознанный ответ, а не случайное нажатие.
  const starts = (s.activity && !was.activity) || (s.shifts && !was.shifts) || ((s.activity || s.shifts) && was.off.some((r) => !s.off.includes(r)));
  const on = s.activity || s.shifts;
  return (
    <div className="me-setup-page">
      <p className="me-warn">{tr('Во многих странах о таком учёте нужно письменно сообщить сотрудникам до его начала, а иногда и получить их согласие. Проверьте это с юристом. Система сама предупредит каждого, но письменное уведомление это не заменяет.')}</p>
      <div className="panel me-time-form">
        <Toggle on={s.activity} onChange={(activity) => setS({ ...s, activity })}><b>{tr('Считать активную работу')}</b><small>{tr('Минуты, когда страница на экране и человек недавно двигал мышью, печатал или нажимал. Нажатия, экран и посещённые страницы не записываются.')}</small></Toggle>
        <Toggle on={s.shifts} onChange={(shifts) => setS({ ...s, shifts })}><b>{tr('Смены по кнопке')}</b><small>{tr('Сотрудник сам отмечает начало, перерыв и конец. Тогда в табель и зарплату идут смены, а активность остаётся для сравнения.')}</small></Toggle>
        {s.shifts && <div className="me-inline"><span>{tr('Закрывать забытую смену через')}</span><NumberField label={tr('Закрывать забытую смену через, часов')} value={s.maxShift} min={4} max={24} onChange={(maxShift) => setS({ ...s, maxShift })} /><span>{tr('ч')}</span></div>}
        <div className="input-field">
          <span>{tr('За кем время не учитывать')}</span>
          <Picker multiple label={tr('За кем время не учитывать')} placeholder={tr('Учитывать за всеми')} value={s.off} onChange={(off) => setS({ ...s, off })} options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} />
          <small className="hint">{tr('Достаточно одной такой роли, чтобы время человека не записывалось совсем.')}</small>
        </div>
      </div>
      <div className="me-save"><button type="button" className="btn primary" disabled={!changed || save.isPending} onClick={() => (starts ? setAsking(true) : save.mutate())}>{tr('Сохранить')}</button>{changed && <button type="button" className="btn" onClick={() => setS(was)}>{tr('Вернуть как было')}</button>}</div>
      <section className="me-part">
        <h2>{tr('Что видят люди')}</h2>
        <p className="hint">{tr('Сотрудник видит о себе те же цифры, что и руководитель. Руководитель видит свою команду, остальные по праву «Видеть учёт времени всех сотрудников». Часы одобряет руководитель, и только одобренные попадают в зарплату.')}</p>
        {(was.activity || was.shifts) && <p className="hint me-under">{tr('Прочитали предупреждение об учёте: {known} из {people}. Кто ещё нет, видно в табеле.', { known: data.known, people: data.people })}</p>}
        <p className="me-under"><Link href="/me/team" className="btn as-link">{tr('Открыть табель')}</Link></p>
      </section>
      <div className="settings-parts me-part"><ChoiceGroupList group="people" title={tr('Кто исправляет и одобряет')} /></div>
      {data.stored > 0 && (
        <section className="me-part">
          <h2>{tr('Накопленные отметки')}</h2>
          <p className="hint">{was.activity ? tr('Чтобы стереть отметки активности, сначала выключите её учёт.') : tr('Хранится {n} {n|запись|записи|записей}. Смены и одобренные часы останутся: за них платят.', { n: data.stored })}</p>
          {!was.activity && admin && <p className="me-under"><ConfirmButton title={tr('Стереть отметки активности?')} text={tr('Когда и сколько люди работали в системе, восстановить будет нельзя.')} confirm={tr('Стереть')} disabled={erase.isPending} onConfirm={() => erase.mutate()}>{tr('Стереть отметки')}</ConfirmButton></p>}
        </section>
      )}
      <Dialog open={asking} onOpenChange={setAsking} title={on && !(was.activity || was.shifts) ? tr('Начать учёт времени?') : tr('Учитывать время ещё у кого-то?')}>
        <p>{tr('Учёт начнётся сразу. Каждый, кого он касается, получит уведомление и увидит сообщение над страницей, пока не нажмёт «Понятно».')}</p>
        <p>{tr('Если закон требует письменного уведомления или согласия, оформите их до того, как включать учёт.')}</p>
        <div className="dialog-actions"><button type="button" className="btn" onClick={() => setAsking(false)}>{tr('Отмена')}</button><button type="button" className="btn primary" disabled={save.isPending} onClick={() => save.mutate()}>{tr('Начать учёт')}</button></div>
      </Dialog>
    </div>
  );
}

function CabinetPart() {
  const { data, error } = useGet<CabinetSetup>('/settings/cabinet');
  if (error) return <Empty title={tr('Настройка не загрузилась')} text={error.message} />;
  return data ? <CabinetForm data={data} /> : <Loading />;
}
function TimePart() {
  const { data, error } = useGet<TimeReply>('/settings/time');
  if (error) return <Empty title={tr('Настройка не загрузилась')} text={error.message} />;
  return data ? <TimeForm data={data} /> : <Loading />;
}
export function Setup() {
  return (
    <>
      <div className="me-sub"><SubNav label={tr('Личный кабинет')} tabs={[{ path: '/settings/profile', name: tr('Кабинет'), show: true }, { path: '/settings/profile/time', name: tr('Учёт времени'), show: true }]} /></div>
      <Switch>
        <Route path="/settings/profile"><CabinetPart /></Route>
        <Route path="/settings/profile/time"><TimePart /></Route>
        <Route><Empty title={tr('Такой страницы нет')} text={tr('Возможно, ссылка неполная.')} /></Route>
      </Switch>
    </>
  );
}
