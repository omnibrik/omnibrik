// «Звук и клавиши»: что удобно мне. Открывается из «Входящих», и тот же блок стоит в личном кабинете, в «Уведомлениях».
import { Volume2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { inboxScope } from '@crm/shared/rights';
import type { InboxHabits } from '@crm/shared/talk';
import { installed, phoneKind } from '../../app/phone';
import { useMe } from '../../app/session';
import { Dialog, Loading, Radios, Toggle } from '../../ui/kit';
import { isTouch } from '../../ui/media';
import { canPopup, chime } from './Alerts';
import { useHabits, useSetHabits } from './habits';
import './talk.css';

const blocked = () => canPopup() && Notification.permission === 'denied';
function Popups({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const [refused, setRefused] = useState(blocked);
  if (!canPopup()) return <p className="hint">{phoneKind() === 'iphone' && !installed() ? tr('Чтобы на iPhone появлялись уведомления, сначала добавьте CRM на главный экран.') : tr('Этот браузер уведомлений не показывает.')}</p>;
  const turn = async (next: boolean) => {
    // Спросить разрешение можно только в ответ на нажатие.
    if (next && Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') return setRefused(true);
    setRefused(false);
    onChange(next);
  };
  const works = on && Notification.permission === 'granted';
  return (
    <>
      <Toggle on={works} onChange={(next) => void turn(next)}><b>{tr('Уведомление на экране')}</b><small>{tr('Когда CRM свёрнута или открыта другая вкладка. Нажатие откроет диалог.')}</small></Toggle>
      {refused && <p className="form-error" role="alert">{tr('Браузер запретил уведомления этому сайту. Разрешите их в настройках сайта, рядом с адресом страницы, и включите снова.')}</p>}
      {on && !works && !refused && <p className="hint">{tr('На этом устройстве браузер ещё не разрешил уведомления: включите их здесь.')}</p>}
    </>
  );
}
function Fields({ h }: { h: InboxHabits }) {
  const set = useSetHabits();
  return (
    <div className="habits">
      <div className="habits-sound">
        <Toggle on={h.sound} onChange={(sound) => set.mutate({ sound })}><b>{tr('Звук, когда клиент написал')}</b><small>{tr('Если диалог ведёте вы или его ещё никто не взял.')}</small></Toggle>
        <button type="button" className="link" onClick={() => void chime().catch(() => {})}><Volume2 size={15} /> {tr('Послушать')}</button>
      </div>
      <Popups on={h.popup} onChange={(popup) => set.mutate({ popup })} />
      {!isTouch() && (
        <div className="input-field">
          <span>{tr('Чем отправлять сообщение')}</span>
          <Radios label={tr('Чем отправлять сообщение')} value={h.enter} onChange={(enter) => set.mutate({ enter })}
            options={[{ value: 'ctrl', label: 'Ctrl + Enter', hint: tr('Enter начинает новую строку') }, { value: 'enter', label: 'Enter', hint: tr('Новую строку начинает Shift + Enter') }]} />
        </div>
      )}
    </div>
  );
}
export function HabitsDialog({ onClose }: { onClose: () => void }) {
  const h = useHabits();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Звук и клавиши')} about={tr('Только для вас. Коллеги выбирают себе сами.')}>
      {h ? <Fields h={h} /> : <Loading />}
      <p className="hint"><Link className="link" href="/me/notices">{tr('Остальные уведомления')}</Link></p>
    </Dialog>
  );
}
/** Блок личного кабинета. Без «Входящих» не виден. */
export function InboxNotices() {
  const open = inboxScope(useMe().access) !== 'none';
  const h = useHabits();
  if (!open || !h) return null;
  return <section className="panel me-inbox"><h2>{tr('Сообщения клиентов')}</h2><Fields h={h} /></section>;
}
