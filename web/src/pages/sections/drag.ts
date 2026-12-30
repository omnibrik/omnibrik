// Перетаскивание внутри списка. Пока тянут, список перестраивается на глазах; сохраняется, когда отпустили.
import { useState, type DragEvent, type HTMLAttributes } from 'react';

export function useDragOrder<T extends { id: string }>(source: T[], onDone: (next: T[]) => void) {
  const [state, setState] = useState<{ id: string; list: T[] } | null>(null);
  const [grabbed, setGrabbed] = useState<string | null>(null);
  const list = state ? state.list : source;
  const shift = (items: T[], from: number, to: number) => { const next = [...items]; const [x] = next.splice(from, 1); next.splice(to, 0, x); return next; };
  return {
    list,
    dragging: state?.id ?? null,
    move: (from: number, to: number) => { if (to >= 0 && to < source.length) onDone(shift(source, from, to)); },
    /** Тянуть можно только за ручку: иначе не выделить текст и не нажать кнопку. */
    grip: (i: number): HTMLAttributes<HTMLElement> => ({ onPointerDown: () => setGrabbed(list[i].id), onPointerUp: () => setGrabbed(null) }),
    row: (i: number): HTMLAttributes<HTMLElement> & { 'data-dragging'?: true } => ({
      draggable: grabbed === list[i].id, 'data-dragging': state?.id === list[i].id || undefined,
      onDragStart: (e: DragEvent) => { e.stopPropagation(); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); setState({ id: list[i].id, list: source }); },
      onDragOver: (e: DragEvent) => {
        if (!state) return;
        e.preventDefault();
        e.stopPropagation();
        const from = state.list.findIndex((x) => x.id === state.id);
        if (from === i || from < 0) return;
        // Меняемся местами, когда указатель прошёл середину: иначе блоки разного размера прыгали бы туда и обратно.
        const box = e.currentTarget.getBoundingClientRect();
        const past = from < i ? e.clientY > box.top + box.height / 2 || e.clientX > box.left + box.width / 2 : e.clientY < box.top + box.height / 2 || e.clientX < box.left + box.width / 2;
        if (past) setState({ id: state.id, list: shift(state.list, from, i) });
      },
      onDrop: (e: DragEvent) => { if (state) { e.preventDefault(); e.stopPropagation(); } },
      onDragEnd: (e: DragEvent) => { if (state && e.dataTransfer.dropEffect !== 'none' && state.list.some((x, k) => x.id !== source[k]?.id)) onDone(state.list); setState(null); setGrabbed(null); },
    }),
  };
}
