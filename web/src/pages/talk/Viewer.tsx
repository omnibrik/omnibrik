// Картинки на весь экран: листаются стрелками и пальцем, скачиваются. Одно окно на всю переписку, а не новая вкладка на каждое фото.
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react';
import { Dialog as RDialog } from 'radix-ui';
import { createContext, useContext, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import type { TalkFile } from '@crm/shared/talk';
import { useBackCloses } from '../../ui/back';

/** Все картинки переписки по порядку. Без них листаются только картинки одного сообщения. */
export const Pictures = createContext<TalkFile[]>([]);
export const isPicture = (f: Pick<TalkFile, 'mime'>): boolean => /^image\/(png|jpeg|gif|webp|avif)$/.test(f.mime);
export const usePictures = (own: TalkFile[]): TalkFile[] => {
  const all = useContext(Pictures);
  return own.every((f) => all.some((x) => x.id === f.id)) ? all : own;
};

export function Viewer({ list, id, onShow, onClose }: { list: TalkFile[]; id: string; onShow: (id: string) => void; onClose: () => void }) {
  const at = list.findIndex((f) => f.id === id);
  const f = list[at];
  const from = useRef<{ x: number; y: number } | null>(null);
  useBackCloses(true, onClose);
  if (!f) return null;
  const turn = (by: number) => { const next = list[at + by]; if (next) onShow(next.id); };
  const url = `/api/files/${f.id}`;
  const onKey = (e: KeyboardEvent) => { if (e.key === 'ArrowLeft') turn(-1); else if (e.key === 'ArrowRight') turn(1); };
  // Провели пальцем в сторону: следующая картинка, вниз: закрыть. Увеличенную двумя пальцами не трогаем.
  const up = (e: PointerEvent) => {
    if (!from.current || (window.visualViewport?.scale ?? 1) > 1.05) return;
    const [dx, dy] = [e.clientX - from.current.x, e.clientY - from.current.y];
    from.current = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) turn(dx < 0 ? 1 : -1);
    else if (dy > 90 && dy > Math.abs(dx) * 1.5) onClose();
  };
  return (
    <RDialog.Root open onOpenChange={(o) => !o && onClose()}>
      <RDialog.Portal>
        <RDialog.Content className="viewer" aria-describedby={undefined} onKeyDown={onKey}>
          <header>
            <RDialog.Title>{f.name}</RDialog.Title>
            {list.length > 1 && <span>{tr('{n} из {all}', { n: at + 1, all: list.length })}</span>}
            <a href={url} download={f.name} aria-label={tr('Скачать')} title={tr('Скачать')}><Download size={20} /></a>
            <RDialog.Close aria-label={tr('Закрыть')} title={tr('Закрыть')}><X size={22} /></RDialog.Close>
          </header>
          <div className="viewer-stage" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} onPointerDown={(e) => { from.current = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY }; }} onPointerUp={up}>
            <img key={f.id} src={url} alt={f.name} draggable={false} />
          </div>
          {at > 0 && <button type="button" className="viewer-turn" data-side="left" aria-label={tr('Предыдущая картинка')} onClick={() => turn(-1)}><ChevronLeft size={28} /></button>}
          {at < list.length - 1 && <button type="button" className="viewer-turn" data-side="right" aria-label={tr('Следующая картинка')} onClick={() => turn(1)}><ChevronRight size={28} /></button>}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
