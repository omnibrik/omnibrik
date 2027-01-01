import { X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { tr } from '@crm/shared/i18n';
import { freeSpot } from './spot';

interface ToastState {
  toast: { n: number; text: string; act?: () => void; label?: string } | null;
}
const useToast = create<ToastState>()(() => ({ toast: null }));

/** Короткое сообщение внизу экрана или там, где оно не закрывает кнопок. act добавляет кнопку: «Вернуть» или с подписью label. */
export const say = (text: string, act?: () => void, label?: string) => useToast.setState((s) => ({ toast: { n: (s.toast?.n ?? 0) + 1, text, act, label } }));
export const hush = () => useToast.setState({ toast: null });

export function ToastZone() {
  const toast = useToast((s) => s.toast);
  const zone = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x: 0, y: 0 });
  // Пока сообщение видно, экран под ним меняется: открылся следующий шаг мастера, появилась кнопка.
  useLayoutEffect(() => {
    if (!toast) return;
    let last = { x: 0, y: 0 };
    setAt(last);
    const look = () => {
      if (!zone.current) return;
      const next = freeSpot(zone.current, last);
      if (next.x !== last.x || next.y !== last.y) setAt((last = next));
    };
    const first = requestAnimationFrame(look);
    const timer = setInterval(look, 400);
    return () => { cancelAnimationFrame(first); clearInterval(timer); };
  }, [toast]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(hush, 6000);
    return () => clearTimeout(timer);
  }, [toast]);
  return (
    <div className="toast-zone" role="status" ref={zone} style={at.x || at.y ? { translate: `${at.x}px ${at.y}px` } : undefined}>
      {toast && (
        <div className="toast" key={toast.n}>
          <span>{toast.text}</span>
          {toast.act && (
            <button type="button" className="link" onClick={() => { toast.act?.(); hush(); }}>
              {toast.label ?? tr('Вернуть⟨отменить действие⟩')}
            </button>
          )}
          <button type="button" className="icon-btn" aria-label={tr('Скрыть')} onClick={hush}>
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
