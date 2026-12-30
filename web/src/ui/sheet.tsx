// Конструкторы с телефона: настройки выезжают снизу и раскрываются на весь экран, а сверху сказано, что собирать целиком лучше за компьютером.
import { ChevronDown, ChevronUp, Monitor, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { usePhone } from './media';

/** Ручка выехавшей панели: тянут вверх, чтобы раскрыть, и вниз, чтобы убрать. То же самое делают кнопки. */
export function SheetBar({ full, onFull, onClose }: { full: boolean; onFull: (full: boolean) => void; onClose: () => void }) {
  const from = useRef<number | null>(null);
  const Turn = full ? ChevronDown : ChevronUp;
  return (
    <div className="sheet-bar"
      onPointerDown={(e) => { from.current = e.clientY; if (!(e.target as Element).closest('button')) e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerCancel={() => { from.current = null; }}
      onPointerUp={(e) => {
        const by = from.current === null ? 0 : e.clientY - from.current;
        from.current = null;
        if (by < -30) onFull(true);
        else if (by > 30) (full ? onFull(false) : onClose());
      }}>
      <button type="button" className="icon-btn" aria-label={full ? tr('Свернуть до половины экрана') : tr('Раскрыть на весь экран')} aria-expanded={full} onClick={() => onFull(!full)}><Turn size={20} /></button>
      <i aria-hidden="true" />
      <button type="button" className="icon-btn" aria-label={tr('Закрыть')} onClick={onClose}><X size={20} /></button>
    </div>
  );
}

const KEY = 'crm-desk-seen';
/** Одна строка над конструктором. Прочитал и закрыл: больше на этом телефоне не появится. */
export function DeskHint() {
  const phone = usePhone();
  const [seen, setSeen] = useState(() => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } });
  if (!phone || seen) return null;
  return (
    <p className="desk-hint">
      <Monitor size={18} aria-hidden="true" />
      <span>{tr('С телефона удобно смотреть и править мелочи. Собирать целиком лучше за компьютером.')}</span>
      <button type="button" className="icon-btn" aria-label={tr('Понятно, скрыть')} onClick={() => { try { localStorage.setItem(KEY, '1'); } catch { /* запрещено хранить: скроется до следующего захода */ } setSeen(true); }}><X size={18} /></button>
    </p>
  );
}
