// Правила поля «Время для записи»: у кого, когда, сколько длится и что может клиент. Одинаково для поля базы и для поля формы.
import './slot.css';
import { Plus, X } from 'lucide-react';
import { everything, kindOf, type FieldDef, type Filter } from '@crm/shared/fields';
import { weekOrder } from '@crm/shared/habits';
import { locale, tr } from '@crm/shared/i18n';
import { byShift, namesWho, newSlot, sameSlot, serviceProblem, slotProblem, type SlotHours, type SlotRules } from '@crm/shared/slots';
import { LAST_DAY } from '@crm/shared/zone';
import { useGet } from '../app/api';
import { useDirectory } from '../app/session';
import { FilterEditor } from './FilterEditor';
import { Chips, IconButton, NumberField, Picker, Radios, Select, Toggle } from './kit';

const week = () => weekOrder().map((n) => ({ value: String(n), label: new Date(Date.UTC(2024, 0, n)).toLocaleDateString(locale(), { weekday: 'short', timeZone: 'UTC' }) }));
const OWN = 'own';
const QUEUE = 'queue';
const CREW = 'crew';

function Hours({ value, onChange }: { value: SlotHours[]; onChange: (hours: SlotHours[]) => void }) {
  const set = (i: number, patch: Partial<SlotHours>) => onChange(value.map((h, k) => (k === i ? { ...h, ...patch } : h)));
  return (
    <div className="slot-hours">
      {value.map((h, i) => (
        <div key={i} className="slot-hour">
          <Chips options={week()} value={h.days.map(String)} onChange={(days) => set(i, { days: days.map(Number) })} />
          <div className="row">
            <input className="input" type="time" aria-label={tr('Начало')} value={h.from} onChange={(e) => e.target.value && set(i, { from: e.target.value })} />
            <span>–</span>
            {/* Полночь в конце дня поле времени показывает как 00:00. */}
            <input className="input" type="time" aria-label={tr('Конец')} value={h.to === '24:00' ? '00:00' : h.to} onChange={(e) => e.target.value && set(i, { to: e.target.value === '00:00' ? '24:00' : e.target.value })} />
            <IconButton label={tr('Убрать часы')} disabled={value.length === 1} onClick={() => onChange(value.filter((_, k) => k !== i))}><X size={15} /></IconButton>
          </div>
        </div>
      ))}
      <button type="button" className="add" onClick={() => onChange([...value, { days: [], from: '14:00', to: '18:00' }])}><Plus size={15} /> {tr('Ещё часы')}</button>
    </div>
  );
}

/** Условие на строки базы, к которым записывают. Поля нужны только здесь, поэтому и загружаются здесь. */
export function Where({ baseId, title, empty, where, onChange }: { baseId: string; title: string; empty: string; where: Filter | undefined; onChange: (where: Filter | undefined) => void }) {
  const { data } = useGet<{ fields: FieldDef[] }>(`/bases/${baseId}`);
  if (!data) return null;
  return (
    <div className="input-field">
      <span>{title}</span>
      <FilterEditor filter={where ?? everything} fields={data.fields.filter((f) => f.type !== 'secret')} empty={empty} onChange={(next) => onChange(next.items.length ? next : undefined)} />
    </div>
  );
}

const FIXED = 'fixed';
const BY_SERVICE = 'service';
/** Длительность и те, кто принимает, могут быть записаны у самой услуги. links: соседние связи, среди которых ищут услугу. Пустое значение: вопрос начат, но поле ещё не выбрано. */
function Service({ slot, links, by, onChange }: { slot: SlotRules; links: FieldDef[]; by?: FieldDef; onChange: (patch: Partial<SlotRules>) => void }) {
  const d = useDirectory();
  const service = links.find((f) => f.id === slot.service);
  const there = service ? (d.base(service.linkBaseId)?.fields ?? []) : [];
  const [timed, narrow] = [slot.serviceMinutes !== undefined, slot.serviceWho !== undefined];
  const base = (id: string) => d.base(id)?.fields;
  const numbers = there.filter((f) => kindOf(f) === 'number' && !f.personal);
  const doers = there.filter((f) => namesWho(f, by, base));
  /** Оба ответа держатся за одну услугу. Когда её не о чем спросить, она из правил уходит. */
  const ask = (patch: Partial<SlotRules>) => {
    const next = { ...slot, ...patch };
    const used = next.serviceMinutes !== undefined || next.serviceWho !== undefined;
    onChange({ ...patch, service: used ? (slot.service ?? links[0]?.id) : undefined });
  };
  if (!links.length && !timed && !narrow) return <small className="hint">{tr('Чтобы длительность зависела от услуги, сначала добавьте рядом поле «Связь с базой», в котором её выбирают.')}</small>;
  return (
    <>
      <div className="input-field">
        <span>{tr('Сколько длится запись?')}</span>
        <Radios label={tr('Сколько длится запись?')} value={timed ? BY_SERVICE : FIXED} onChange={(v) => ask({ serviceMinutes: v === BY_SERVICE ? '' : undefined, ...(v === FIXED ? { step: undefined } : {}) })} options={[{ value: FIXED, label: tr('Всегда одинаково') }, { value: BY_SERVICE, label: tr('Сколько указано у выбранной услуги') }]} />
      </div>
      {(by || byShift(slot)) && (
        <div className="input-field">
          <span>{tr('Кто это делает?')}</span>
          <Radios label={tr('Кто это делает?')} value={narrow ? BY_SERVICE : FIXED} onChange={(v) => ask({ serviceWho: v === BY_SERVICE ? [] : undefined })} options={[{ value: FIXED, label: tr('Любой, кто принимает') }, { value: BY_SERVICE, label: tr('Тот, кто указан у выбранной услуги') }]} />
        </div>
      )}
      {(timed || narrow) && (
        <div className="slot-pair">
          <div className="input-field"><span>{tr('Где выбирают услугу')}</span><Select label={tr('Где выбирают услугу')} placeholder={tr('Выберите поле')} value={service?.id ?? null} options={links.map((f) => ({ value: f.id, label: tr('В поле «{name}»', { name: f.name || tr('Без названия') }) }))}
            onChange={(id) => onChange({ service: id, ...(timed ? { serviceMinutes: '' } : {}), ...(narrow ? { serviceWho: [] } : {}) })} /></div>
          {timed && <div className="input-field"><span>{tr('Где у услуги минуты')}</span><Select label={tr('Где у услуги минуты')} placeholder={tr('Выберите поле')} value={slot.serviceMinutes || null} options={numbers.map((f) => ({ value: f.id, label: f.name }))} onChange={(serviceMinutes) => onChange({ serviceMinutes })} />
            {service && !numbers.length && <small className="hint">{tr('В этой базе нет числового поля. Добавьте его и впишите минуты каждой услуги.')}</small>}</div>}
          {narrow && <div className="input-field"><span>{tr('Где у услуги исполнители')}</span><Picker multiple label={tr('Где у услуги исполнители')} placeholder={tr('Выберите поле')} value={slot.serviceWho!} options={doers.map((f) => ({ value: f.id, label: f.name }))} onChange={(serviceWho) => onChange({ serviceWho })} />
            {service && !doers.length && <small className="hint">{by?.type === 'link' ? tr('В этой базе нет связи с той базой, к строкам которой записывают.') : tr('В этой базе нет поля «Сотрудник».')}</small>}</div>}
        </div>
      )}
      {timed && <small className="hint">{tr('Выбрали несколько услуг: минуты складываются. Ноль значит, что времени она не добавляет.')}</small>}
      {narrow && <small className="hint">{tr('Если у услуги никто не указан, подходят все.')}</small>}
    </>
  );
}

/** Чьи смены открывают запись: тех, кто стоит в соседнем поле, или любого из роли и команды. */
function Crew({ slot, by, people, onChange }: { slot: SlotRules; by?: FieldDef; people: FieldDef[]; onChange: (patch: Partial<SlotRules>) => void }) {
  const d = useDirectory();
  const own = by?.type === 'user';
  // У записи к строке базы соседнее поле уже занято самой строкой.
  const choice = by?.type !== 'link' && people.length > 0;
  return (
    <>
      {choice && (
        <div className="input-field"><span>{tr('Чьи смены считать')}</span><Select label={tr('Чьи смены считать')} value={own ? by.id : CREW} onChange={(v) => onChange(v === CREW ? { by: undefined } : { by: v, team: undefined })}
          options={[...people.map((f) => ({ value: f.id, label: tr('Сотрудник из поля «{name}»', { name: f.name || tr('Без названия') }) })), { value: CREW, label: tr('Роль или команда') }]} /></div>
      )}
      {!own && (
        <div className="slot-pair">
          <div className="input-field"><span>{tr('Роли на смене')}</span><Picker multiple label={tr('Роли на смене')} placeholder={tr('Любая роль')} value={slot.roles ?? []} options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} onChange={(roles) => onChange({ roles: roles.length ? roles : undefined })} /></div>
          <div className="input-field"><span>{tr('Команда')}</span><Picker label={tr('Команда')} placeholder={tr('Любая команда')} value={slot.team ? [slot.team] : []} options={d.teams.map((t) => ({ value: t.id, label: t.name }))} onChange={([team]) => onChange({ team })} /></div>
        </div>
      )}
      <small className="hint">{own ? tr('К сотруднику записывают, пока он на смене.') : tr('Свободных мест столько, сколько этих людей сейчас на смене.')} {tr('Берётся опубликованный график. Если смену отменят, запись останется, а ответственный получит уведомление.')}</small>
      {by?.type === 'link' && <Toggle on={!!slot.crowd} onChange={(crowd) => onChange({ crowd: crowd || undefined })}>{tr('Записей сразу может быть больше, чем людей на смене')}</Toggle>}
    </>
  );
}

export function SlotEditor({ field, siblings, sources = [], onChange }: {
  field: FieldDef;
  /** Соседние поля: среди них ищут, к кому запись. */
  siblings: FieldDef[];
  /** Поля «Время для записи» в базах. Только для формы процесса: правила и занятость можно взять оттуда. */
  sources?: { id: string; name: string; slot?: SlotRules }[];
  onChange: (slot: SlotRules) => void;
}) {
  const d = useDirectory();
  const slot = field.slot ?? newSlot();
  const set = (patch: Partial<SlotRules>) => onChange({ ...slot, ...patch });
  const near = siblings.filter((f) => f.id !== field.id && (f.type === 'user' || f.type === 'link'));
  const by = near.find((f) => f.id === slot.by);
  const links = near.filter((f) => f.type === 'link' && f.id !== slot.by);
  const whole = { ...field, type: 'datetime' as const, slot, name: field.name || tr('Без названия') };
  const problem = slotProblem(whole, siblings) ?? (slot.service && slot.serviceMinutes === '' ? tr('Выберите, в каком поле услуги записаны минуты') : slot.service && slot.serviceWho && !slot.serviceWho.length ? tr('Выберите, в каком поле услуги записаны исполнители') : null) ?? serviceProblem(whole, siblings, (id) => d.base(id)?.fields);
  const source = sources.find((s) => s.id === slot.same)?.slot;
  const asks = !!source?.service || (!!slot.same && !!slot.service);
  /** База услуг, по которой считает поле базы: минуты и исполнители записаны только в ней. */
  const offers = source?.service && d.base(sameSlot(slot.same!).baseId)?.fields.find((f) => f.id === source.service)?.linkBaseId;
  const fit = links.filter((f) => !offers || f.linkBaseId === offers || f.id === slot.service);
  return (
    <div className="slot-editor">
      {(sources.length > 0 || slot.same) && (
        <div className="input-field">
          <span>{tr('Откуда брать свободное время')}</span>
          <Select label={tr('Откуда брать свободное время')} value={slot.same ?? OWN} options={[...sources.map((s) => ({ value: s.id, label: s.name })), { value: OWN, label: tr('Свои правила этой формы') }]} onChange={(v) => set({ same: v === OWN ? undefined : v })} />
          {slot.same && <small className="hint">{tr('Часы, длительность и занятость общие с базой: запись из этой формы и из самой базы не пересекутся.')}</small>}
        </div>
      )}
      <div className="input-field">
        <span>{tr('К кому или к чему запись')}</span>
        <Select label={tr('К кому или к чему запись')} value={by ? by.id : QUEUE} options={[{ value: QUEUE, label: tr('Общая очередь: одно время для одного человека') }, ...near.map((f) => ({ value: f.id, label: tr('Из поля «{name}»', { name: f.name || tr('Без названия') }) }))]}
          onChange={(v) => set({ by: v === QUEUE ? undefined : v, roles: undefined, where: undefined, team: undefined, crowd: undefined, ...(slot.service === v ? { service: undefined, serviceMinutes: undefined } : {}), serviceWho: undefined })} />
        {!near.length && <small className="hint">{tr('Чтобы записывать к сотруднику, в кабинет или к другой строке, сначала добавьте рядом поле «Сотрудник» или «Связь с базой».')}</small>}
      </div>
      {slot.same && asks && (
        <div className="input-field">
          <span>{tr('Где выбирают услугу')}</span>
          <Select label={tr('Где выбирают услугу')} value={links.some((f) => f.id === slot.service) ? slot.service! : QUEUE} options={[{ value: QUEUE, label: tr('Здесь её не выбирают') }, ...fit.map((f) => ({ value: f.id, label: tr('В поле «{name}»', { name: f.name || tr('Без названия') }) }))]} onChange={(v) => set({ service: v === QUEUE ? undefined : v })} />
          <small className="hint">{tr('От услуги зависит, сколько длится запись и кто принимает. Поле должно вести в ту же базу, что и в самой базе записей.')}</small>
        </div>
      )}
      {!slot.same && (
        <>
          {by?.type === 'user' && (
            <div className="input-field">
              <span>{tr('Кто принимает')}</span>
              <Picker multiple label={tr('Роли')} placeholder={tr('Любой сотрудник')} value={slot.roles ?? []} options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} onChange={(roles) => set({ roles: roles.length ? roles : undefined })} />
            </div>
          )}
          {by?.type === 'link' && by.linkBaseId && <Where key={by.linkBaseId} baseId={by.linkBaseId} title={tr('К каким строкам записывают')} empty={tr('Ко всем строкам базы')} where={slot.where} onChange={(where) => set({ where })} />}
          <Service slot={slot} links={links} by={by} onChange={set} />
          <div className="slot-pair">
            <label className="input-field"><span>{slot.serviceMinutes === undefined ? tr('Длительность, минут') : tr('Если у услуги минут нет, то')}</span><NumberField label={tr('Длительность, минут')} min={5} max={1440} value={slot.minutes} onChange={(minutes) => set({ minutes })} /></label>
            <label className="input-field"><span>{tr('Перерыв после, минут')}</span><NumberField label={tr('Перерыв после, минут')} min={0} max={1440} value={slot.gap} onChange={(gap) => set({ gap })} /></label>
            {slot.serviceMinutes !== undefined && <label className="input-field"><span>{tr('Предлагать время каждые, минут')}</span><NumberField label={tr('Предлагать время каждые, минут')} min={5} max={1440} value={slot.step ?? Math.min(slot.minutes + slot.gap, 1440)} onChange={(step) => set({ step })} /></label>}
          </div>
          <div className="input-field">
            <span>{tr('Когда можно записаться?')}</span>
            <Radios label={tr('Когда можно записаться?')} value={byShift(slot) ? 'shift' : 'hours'} onChange={(when) => set(when === 'shift' ? { when } : { when: undefined, team: undefined, crowd: undefined, ...(by?.type === 'user' ? {} : { roles: undefined }) })}
              options={[{ value: 'hours', label: tr('В часы ниже') }, { value: 'shift', label: tr('Когда на смене сотрудник') }]}
              extra={{ hours: <Hours value={slot.hours} onChange={(hours) => set({ hours })} />, shift: <Crew slot={slot} by={by} people={near.filter((f) => f.type === 'user')} onChange={set} /> }} />
          </div>
          <Toggle on={slot.holidays} onChange={(holidays) => set({ holidays })}>{tr('В праздники компании записи нет')}</Toggle>
          <div className="input-field">
            <span>{tr('Дни без записи')}</span>
            {slot.off.map((day, i) => (
              <div key={i} className="row">
                <input className="input" type="date" max={LAST_DAY} aria-label={tr('День без записи')} value={day} onChange={(e) => e.target.value && set({ off: slot.off.map((x, k) => (k === i ? e.target.value : x)) })} />
                <IconButton label={tr('Убрать день')} onClick={() => set({ off: slot.off.filter((_, k) => k !== i) })}><X size={15} /></IconButton>
              </div>
            ))}
            <button type="button" className="add" onClick={() => set({ off: [...slot.off, new Date().toISOString().slice(0, 10)] })}><Plus size={15} /> {tr('День')}</button>
          </div>
          <div className="slot-pair">
            <label className="input-field"><span>{tr('Клиент записывается не позже чем за, часов')}</span><NumberField label={tr('За сколько часов')} min={0} max={8760} value={slot.notice} onChange={(notice) => set({ notice })} /></label>
            <label className="input-field"><span>{tr('И не дальше чем на, дней')}</span><NumberField label={tr('На сколько дней вперёд')} min={1} max={366} value={slot.ahead} onChange={(ahead) => set({ ahead })} /></label>
          </div>
          <Toggle on={slot.cancel !== null} onChange={(on) => set({ cancel: on ? 24 : null })}>{tr('Клиент может сам отменить запись в кабинете')}</Toggle>
          {slot.cancel !== null && <label className="input-field"><span>{tr('Не позже чем за, часов')}</span><NumberField label={tr('За сколько часов можно отменить')} min={0} max={8760} value={slot.cancel} onChange={(cancel) => set({ cancel })} /></label>}
          {by && <Toggle on={slot.choose} onChange={(choose) => set({ choose })}>{tr('Клиент сам выбирает, к кому записаться. Иначе его запишут к тому, кто свободен')}</Toggle>}
        </>
      )}
      {problem && <small className="form-error" role="alert">{problem}</small>}
    </div>
  );
}
