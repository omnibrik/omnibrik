// Один процесс глазами клиента: название, что видно, на что он отвечает и какими словами читает состояние.
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { GOODS, STATE_IDS, STATE_WORDS, type Goods, type PortalProcess, type PortalWorldProcess, type StateWords } from '@crm/shared/portal';
import { Chips, Dialog, Picker, Radios, Select, Toggle } from '../../../ui/kit';
import { Fields } from './Fields';
import { Risk } from './Risk';

const NONE = '-';
export function ProcessDialog({ value, about, baseId, onClose, onSave }: { value: PortalProcess; about: PortalWorldProcess; baseId: string | null; onClose: () => void; onSave: (p: PortalProcess) => void }) {
  const [p, setP] = useState(value);
  const set = (patch: Partial<PortalProcess>) => setP({ ...p, ...patch });
  const word = (id: string) => p.states.find((x) => x.id === id)?.name ?? '';
  const say = (id: string, name: string) => set({ states: [...p.states.filter((x) => x.id !== id), ...(name ? [{ id, name }] : [])] });
  const links = about.fields.filter((f) => f.type === 'link' && f.linkBaseId === baseId);
  const asks = about.steps.filter((x) => x.ask);
  const state = (id: string, title: string, usual: string) => <label key={id} className="ps-state"><span>{title}</span><input className="input" maxLength={80} placeholder={usual} value={word(id)} onChange={(e) => say(id, e.target.value)} /></label>;
  return (
    <Dialog open wide onOpenChange={(o) => !o && onClose()} title={tr('«{name}» для клиента', { name: about.name })}>
      <form className="ps-form" onSubmit={(e) => { e.preventDefault(); onSave({ ...p, name: p.name.trim(), about: p.about.trim() }); }}>
        <div className="ps-pair">
          <label className="input-field"><span>{tr('Название для клиента')}</span><input className="input" maxLength={120} placeholder={about.name} value={p.name} onChange={(e) => set({ name: e.target.value })} /></label>
          <label className="input-field"><span>{tr('Пояснение')}</span><input className="input" maxLength={500} placeholder={tr('Например: привезём на следующий день')} value={p.about} onChange={(e) => set({ about: e.target.value })} /></label>
        </div>
        <div className="ps-toggles">
          {about.start ? <Toggle on={p.start} onChange={(start) => set({ start })}>{tr('Клиент создаёт такую заявку сам')}</Toggle> : <p className="hint">{tr('Сам создать её клиент не может: процесс запускается событием. Но свою заявку он увидит.')}</p>}
          <Toggle on={p.talk} onChange={(talk) => set({ talk })}>{tr('Переписка прямо в заявке')}</Toggle>
          <Toggle on={p.cancel} onChange={(cancel) => set({ cancel })}>{tr('Клиент может отменить открытую заявку')}</Toggle>
          {p.cancel && about.steps.length > 0 && <div className="input-field ps-under"><span>{tr('На каких шагах ещё можно отменить')}</span><Picker multiple label={tr('На каких шагах ещё можно отменить')} placeholder={tr('Пока заявка открыта')} value={p.cancelSteps} options={about.steps.map((x) => ({ value: x.id, label: x.name }))} onChange={(cancelSteps) => set({ cancelSteps })} /></div>}
        </div>
        {links.length > 0 && (
          <div className="input-field">
            <span>{tr('В каком поле стоит клиент')}</span>
            <Select label={tr('В каком поле стоит клиент')} value={p.by ?? NONE} options={[{ value: NONE, label: tr('Ни в каком') }, ...links.map((f) => ({ value: f.id, label: f.name }))]} onChange={(v) => set({ by: v === NONE ? null : v })} />
            <small className="hint">{tr('По этому полю клиент увидит и те заявки, которые создали сотрудники.')}</small>
          </div>
        )}
        <section>
          <h3>{tr('Что видит клиент')}</h3>
          <p className="hint">{tr('Остальные поля и обсуждения сотрудников в кабинет не попадают.')}</p>
          <Fields list={p.fields} all={about.fields} add={(id) => ({ id, name: '', show: 'same' })} onChange={(fields) => set({ fields })} />
          {p.fields.some((x) => x.show === 'full' && about.fields.some((f) => f.id === x.id && f.masked)) && <Risk>{tr('Поле закрыто точками даже у сотрудников, а клиент увидит его целиком.')}</Risk>}
        </section>
        {asks.length > 0 && (
          <section>
            <h3>{tr('На какие шаги отвечает клиент')}</h3>
            <p className="hint">{tr('Это шаги для людей без входа в систему. Отметьте те, которые предназначены самому клиенту, а не, например, поставщику.')}</p>
            <Chips options={asks.map((x) => ({ value: x.id, label: x.name }))} value={p.answers} onChange={(answers) => set({ answers })} />
          </section>
        )}
        <section>
          <h3>{tr('Как клиент читает состояние')}</h3>
          <Radios<StateWords> label={tr('Как клиент читает состояние')} value={p.stateWords} options={(Object.keys(STATE_WORDS) as StateWords[]).map((id) => ({ value: id, label: tr(STATE_WORDS[id]), ...(id === 'none' ? { hint: tr('Клиент узнает только то, что ждут его ответа и что заявка закрыта') } : {}) }))} onChange={(stateWords) => set({ stateWords })} extra={{ steps: <Risk>{tr('Названия шагов пишут для своих. Проверьте, что в них нет лишнего.')}</Risk> }} />
          <div className="ps-states">{Object.entries(STATE_IDS).filter(([id]) => p.stateWords !== 'none' || id === '@wait').map(([id, name]) => state(id, tr(name), tr(name)))}</div>
          {about.steps.length > 0 && (p.stateWords === 'words' || p.stateWords === 'steps') && <details><summary>{tr('Свои слова для отдельных шагов')}</summary><div className="ps-states">{about.steps.map((x) => state(x.id, x.name, x.ask ? tr(STATE_IDS['@wait']) : tr(STATE_IDS['@active'])))}</div></details>}
        </section>
        <details>
          <summary>{tr('Дополнительно')}</summary>
          <div className="ps-more-list">
            <div className="input-field">
              <span>{tr('Сколько дней видна закрытая заявка')}</span>
              <input className="input ps-num" inputMode="numeric" aria-label={tr('Сколько дней видна закрытая заявка')} placeholder={tr('Всегда')} value={p.closedDays ?? ''} onChange={(e) => { const text = e.target.value.replace(/\D/g, '').slice(0, 4); set({ closedDays: text ? Math.min(3650, Number(text)) : null }); }} />
              <small className="hint">{tr('Пусто: всегда. 0: закрытая заявка сразу пропадает. Заявка с будущей записью на время остаётся на виду.')}</small>
            </div>
            {asks.length > 0 && <div className="input-field"><span>{tr('Когда клиент может открыть купленное')}</span><Select<Goods> label={tr('Когда клиент может открыть купленное')} value={p.goods} options={(Object.keys(GOODS) as Goods[]).map((id) => ({ value: id, label: tr(GOODS[id]) }))} onChange={(goods) => set({ goods })} /><small className="hint">{tr('Ключи, коды и пароли, которые показывает шаг клиента.')}</small></div>}
            <Toggle on={p.reason} onChange={(reason) => set({ reason })}>{tr('Показывать причину отказа и отмены')}</Toggle>
            {p.reason && <Risk>{tr('Клиент прочитает её дословно, как написал сотрудник. Предупредите об этом тех, кто отказывает.')}</Risk>}
          </div>
        </details>
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>{tr('Отмена')}</button><button className="btn primary">{tr('Готово')}</button></div>
      </form>
    </Dialog>
  );
}
