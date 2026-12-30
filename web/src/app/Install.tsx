// Как поставить CRM на главный экран телефона. Сама подсказка появляется один раз, потом это же окно открывают из меню.
import { MoreVertical, PlusSquare, Share, Smartphone, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { tr, trParts } from '@crm/shared/i18n';
import { Dialog } from '../ui/kit';
import { useBrand } from './brand';
import { canOffer, insideApp, install, installed, phoneKind } from './phone';

const SEEN = 'crm-install-seen';
/** Есть что предложить: это телефон, и CRM открыта в браузере. */
export const canInstall = (): boolean => !!phoneKind() && !installed();

const Step = ({ children }: { children: ReactNode }) => <li><span>{children}</span></li>;
const sign = (I: typeof Share) => <I size={18} className="install-sign" aria-hidden="true" />;

export function InstallDialog({ onClose }: { onClose: () => void }) {
  const { name, icon } = useBrand();
  const [ready] = useState(canOffer);
  const about = tr('Появится значок рядом с остальными приложениями, и CRM будет открываться на весь экран.');
  const steps = insideApp()
    ? [tr('Откройте меню этого окна и выберите «Открыть в браузере»'), tr('Дальше сделайте то же самое в браузере: отсюда на главный экран не добавить')]
    : phoneKind() === 'iphone'
      ? [
          trParts('Нажмите {sign} «Поделиться» внизу или вверху экрана', { sign: sign(Share) }),
          trParts('Пролистайте список и выберите {sign} «На экран „Домой“»', { sign: sign(PlusSquare) }),
          tr('Нажмите «Добавить»'),
        ]
      : [
          trParts('Откройте меню браузера {sign}', { sign: sign(MoreVertical) }),
          tr('Выберите «Добавить на главный экран» или «Установить приложение»'),
          tr('Нажмите «Добавить»'),
        ];
  return (
    <Dialog open onOpenChange={(on) => !on && onClose()} title={tr('CRM на экране телефона')}>
      <div className="install">
        <p className="install-look"><img src={icon} alt="" width={60} height={60} /><b>{name}</b></p>
        <p>{about}</p>
        {ready ? null : <ol>{steps.map((s, i) => <Step key={i}>{Array.isArray(s) ? s.map((x, k) => <span key={k}>{x}</span>) : s}</Step>)}</ol>}
        <div className="dialog-actions">
          <button type="button" className={ready ? 'btn' : 'btn primary'} onClick={onClose}>{ready ? tr('Не сейчас') : tr('Понятно')}</button>
          {ready && <button type="button" className="btn primary" onClick={() => void install().then(onClose)}>{tr('Добавить')}</button>}
        </div>
      </div>
    </Dialog>
  );
}

/** Строка над нижней полосой. Не на первой же секунде и больше никогда, если её закрыли или прочитали. */
export function InstallHint({ onOpen }: { onOpen: () => void }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!canInstall() || localStorage.getItem(SEEN)) return;
    const timer = setTimeout(() => setOn(true), 8000);
    return () => clearTimeout(timer);
  }, []);
  if (!on) return null;
  const close = () => { localStorage.setItem(SEEN, '1'); setOn(false); };
  return (
    <aside className="install-hint">
      <Smartphone size={20} aria-hidden="true" />
      <p>{tr('CRM можно держать на экране телефона, как приложение')}</p>
      <button type="button" className="btn" onClick={() => { close(); onOpen(); }}>{tr('Как?')}</button>
      <button type="button" className="icon-btn" aria-label={tr('Больше не показывать')} onClick={close}><X size={18} /></button>
    </aside>
  );
}
