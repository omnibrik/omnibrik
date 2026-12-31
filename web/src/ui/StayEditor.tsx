// Правила поля «Бронь по дням»: до какого дня, какое место занимают и что может клиент. Одинаково для поля базы и для поля формы.
import './slot.css';
import { Plus, X } from 'lucide-react';
import type { FieldDef } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import { newStay, stayProblem, type StayRules } from '@crm/shared/slots';
import { LAST_DAY } from '@crm/shared/zone';
import { IconButton, NumberField, Radios, Select, Toggle } from './kit';
import { Where } from './SlotEditor';

const OWN = 'own';
const ALONE = 'alone';
const NEW = '+';

export function StayEditor({ field, siblings, sources = [], onAdd, onChange }: {
  field: FieldDef;
  /** Соседние поля: среди них последний день и место. */
  siblings: FieldDef[];
  /** Поля «Бронь по дням» в базах. Только для формы процесса: правила и занятость можно взять оттуда. */
  sources?: { id: string; name: string }[];
  /** Добавить рядом поле «Дата» для последнего дня. */
  onAdd?: () => void;
  onChange: (stay: StayRules) => void;
}) {
  const stay = field.stay ?? newStay();
  const set = (patch: Partial<StayRules>) => onChange({ ...stay, ...patch });
  const dates = siblings.filter((f) => f.id !== field.id && f.type === 'date' && !f.stay);
  const links = siblings.filter((f) => f.id !== field.id && f.type === 'link');
  const by = links.find((f) => f.id === stay.by);
  const problem = stayProblem({ ...field, type: 'date', stay, name: field.name || tr('Без названия') }, siblings);
  const named = (f: FieldDef) => tr('Из поля «{name}»', { name: f.name || tr('Без названия') });
  const days = stay.turn ? tr('суток') : tr('дней');
  return (
    <div className="slot-editor">
      {(sources.length > 0 || stay.same) && (
        <div className="input-field">
          <span>{tr('Откуда брать свободные дни')}</span>
          <Select label={tr('Откуда брать свободные дни')} value={stay.same ?? OWN} options={[...sources.map((s) => ({ value: s.id, label: s.name })), { value: OWN, label: tr('Свои правила этой формы') }]} onChange={(v) => set({ same: v === OWN ? undefined : v })} />
          {stay.same && <small className="hint">{tr('Правила и занятые дни общие с базой: бронь из этой формы и из самой базы не пересекутся.')}</small>}
        </div>
      )}
      <div className="input-field">
        <span>{tr('До какого дня бронь')}</span>
        <Select label={tr('До какого дня бронь')} placeholder={tr('Выберите поле')} value={dates.some((f) => f.id === stay.until) ? stay.until : null} options={[...dates.map((f) => ({ value: f.id, label: named(f) })), ...(onAdd ? [{ value: NEW, label: tr('Новое поле «До»') }] : [])]} onChange={(v) => (v === NEW ? onAdd!() : set({ until: v }))} />
        <small className="hint">{tr('Это поле хранит первый день, а последний лежит в соседнем поле «Дата». В форме оба дня выбирают в одном календаре.')}</small>
      </div>
      <div className="input-field">
        <span>{tr('Что бронируют')}</span>
        <Select label={tr('Что бронируют')} value={by ? by.id : ALONE} options={[{ value: ALONE, label: tr('Одно место на всех: занял один, остальные ждут') }, ...links.map((f) => ({ value: f.id, label: named(f) }))]} onChange={(v) => set({ by: v === ALONE ? undefined : v, where: undefined })} />
        {!links.length && <small className="hint">{tr('Чтобы бронировать квартиры, машины или вещи из базы, сначала добавьте рядом поле «Связь с базой».')}</small>}
      </div>
      {!stay.same && (
        <>
          {by?.linkBaseId && <Where key={by.linkBaseId} baseId={by.linkBaseId} title={tr('Какие строки можно бронировать')} empty={tr('Любые строки базы')} where={stay.where} onChange={(where) => set({ where })} />}
          <div className="input-field">
            <span>{tr('Последний день брони')}</span>
            <Radios label={tr('Последний день брони')} value={stay.turn ? 'turn' : 'whole'} onChange={(v) => set({ turn: v === 'turn' })} options={[
              { value: 'turn', label: tr('Свободен для следующей'), hint: tr('Квартира или номер: выезд и новый заезд в один день') }, { value: 'whole', label: tr('Тоже занят'), hint: tr('Вещь напрокат: бронь бывает и на один день') },
            ]} />
          </div>
          <div className="slot-pair">
            <label className="input-field"><span>{tr('Не меньше, {days}', { days })}</span><NumberField label={tr('Самая короткая бронь')} min={1} max={366} value={stay.min} onChange={(min) => set({ min })} /></label>
            <label className="input-field"><span>{tr('Не больше, {days}', { days })}</span><NumberField label={tr('Самая длинная бронь')} min={1} max={366} value={stay.max} onChange={(max) => set({ max })} /></label>
          </div>
          <div className="input-field">
            <span>{tr('Дни без брони')}</span>
            {stay.off.map((day, i) => (
              <div key={i} className="row">
                <input className="input" type="date" max={LAST_DAY} aria-label={tr('День без брони')} value={day} onChange={(e) => e.target.value && set({ off: stay.off.map((x, k) => (k === i ? e.target.value : x)) })} />
                <IconButton label={tr('Убрать день')} onClick={() => set({ off: stay.off.filter((_, k) => k !== i) })}><X size={15} /></IconButton>
              </div>
            ))}
            <button type="button" className="add" onClick={() => set({ off: [...stay.off, new Date().toISOString().slice(0, 10)] })}><Plus size={15} /> {tr('День')}</button>
          </div>
          <div className="slot-pair">
            <label className="input-field"><span>{tr('Клиент бронирует не позже чем за, дней')}</span><NumberField label={tr('За сколько дней')} min={0} max={365} value={stay.notice} onChange={(notice) => set({ notice })} /></label>
            <label className="input-field"><span>{tr('И не дальше чем на, дней')}</span><NumberField label={tr('На сколько дней вперёд')} min={1} max={731} value={stay.ahead} onChange={(ahead) => set({ ahead })} /></label>
          </div>
          <Toggle on={stay.cancel !== null} onChange={(on) => set({ cancel: on ? 1 : null })}>{tr('Клиент может сам отменить бронь в кабинете')}</Toggle>
          {stay.cancel !== null && <label className="input-field"><span>{tr('Не позже чем за, дней')}</span><NumberField label={tr('За сколько дней можно отменить')} min={0} max={365} value={stay.cancel} onChange={(cancel) => set({ cancel })} /></label>}
          {by && <Toggle on={stay.choose} onChange={(choose) => set({ choose })}>{tr('Клиент сам выбирает место. Иначе ему достанется любое свободное')}</Toggle>}
        </>
      )}
      {problem && <small className="form-error" role="alert">{problem}</small>}
    </div>
  );
}
