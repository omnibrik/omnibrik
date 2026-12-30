// Черновик ответа на задачу или формы запуска. Хранится на сервере: продолжить можно с того же места на другом устройстве.
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { RowData } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { SavedDraft } from '@crm/shared/runtime';
import { api, ApiFail, queryClient, useGet } from '../../app/api';
import { useMe } from '../../app/session';
import { useLost } from '../../app/net';
import { dropKept, keepHere, markOpen, usePassed } from './kept';

/** К чему относится черновик: к задаче либо к запуску процесса с этой строкой. */
export interface DraftPlace {
  taskId?: string | null;
  processId?: string | null;
  rowId?: string | null;
}
export interface DraftBody {
  /** Только то, что человек поменял сам: остальное всегда берётся с сервера. */
  data: RowData;
  comment?: string;
  teamId?: string | null;
  /** Поле, на котором остановились. */
  last?: string | null;
}

export const placeQuery = (p: DraftPlace) => new URLSearchParams(Object.entries(p).flatMap(([k, v]) => (v ? [[k, v]] : []))).toString();
/** Каждое открытие формы читает черновик заново: его могли продолжить с телефона. */
export function useSavedDraft(place: DraftPlace | null) {
  const { ready, again } = usePassed(useMe().id, place);
  const q = useGet<{ draft: SavedDraft | null; /** Черновик могут прочитать те, кто следит за заявкой. */ open?: boolean }>(ready && place ? `/drafts/one?${placeQuery(place)}` : null, { staleTime: 0, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false });
  return { data: q.data, error: q.error, refetch: () => again().then(() => q.refetch()) };
}
export const draftsChanged = () => void queryClient.invalidateQueries({ queryKey: ['/drafts'], exact: true });

const PAUSE = 1000;
const RETRY = 5000;
export type SaveState = 'idle' | 'saving' | 'saved' | 'failed';

/** Сохраняет сама через секунду после ввода, а если страницу закрывают, то сразу. */
export function useAutosave(place: DraftPlace, onResumed?: () => void, /** Поля с секретами: на этом устройстве они не остаются. */ closed?: string[]) {
  const me = useMe();
  const [state, setState] = useState<SaveState>('idle');
  const box = useRef({ next: null as DraftBody | null, timer: 0, flight: null as Promise<boolean> | null, closed: false, place, onResumed });
  box.current.place = place;
  box.current.onResumed = onResumed;
  const hold = (body: DraftBody) => keepHere(me.id, box.current.place, body, closed);

  /** Отправляет один черновик. false: не сохранился, продолжать сейчас бесполезно. */
  const send = (body: DraftBody): Promise<boolean> => {
    const b = box.current;
    return api.put<{ resumed: boolean }>('/drafts', { ...b.place, ...body }).then(
      (r) => {
        setState(b.next ? 'saving' : 'saved');
        dropKept(me.id, b.place);
        draftsChanged();
        if (r.resumed) b.onResumed?.();
        return true;
      },
      (e: ApiFail) => {
        setState('failed');
        // Связь пропала: попробуем ещё раз. Отказ по существу повторять бесполезно.
        if (e.status === 0 || e.status >= 500) {
          b.next ??= body;
          hold(b.next);
          b.timer = window.setTimeout(() => void flush(), RETRY);
        }
        return false;
      },
    );
  };
  const flush = async (): Promise<void> => {
    const b = box.current;
    clearTimeout(b.timer);
    // Запросы идут по одному, иначе старый мог бы лечь поверх нового.
    while (b.flight || (b.next && !b.closed)) {
      if (!b.flight) {
        const body = b.next!;
        b.next = null;
        b.flight = send(body).finally(() => { b.flight = null; });
      }
      if (!(await b.flight)) return;
    }
  };
  const save = (body: DraftBody) => {
    const b = box.current;
    if (b.closed) return;
    b.next = body;
    // Связи уже нет: телефон может выгрузить страницу раньше, чем она вернётся.
    if (useLost.getState().lost) hold(body);
    setState('saving');
    clearTimeout(b.timer);
    b.timer = window.setTimeout(() => void flush(), PAUSE);
  };
  /** Работа отправлена: больше ничего не сохраняем. */
  const close = () => {
    box.current.closed = true;
    clearTimeout(box.current.timer);
    dropKept(me.id, box.current.place);
    draftsChanged();
  };
  useEffect(() => {
    const leave = () => {
      const b = box.current;
      if (!b.next || b.closed || document.visibilityState !== 'hidden') return;
      const last = b.next;
      const body = JSON.stringify({ ...b.place, ...last });
      hold(last);
      b.next = null;
      clearTimeout(b.timer);
      // Обычный запрос оборвётся вместе со страницей, этот браузер доведёт до конца.
      void fetch('/api/drafts', { method: 'PUT', keepalive: true, headers: { 'x-crm': '1', 'content-type': 'application/json' }, body }).then((r) => {
        if (r.ok && !b.next) dropKept(me.id, b.place);
        setState(r.ok ? 'saved' : 'failed');
      }, () => {
        // Свернули без связи. Вернутся на страницу, и она дошлёт сама.
        setState('failed');
        b.next ??= last;
        b.timer = window.setTimeout(() => void flush(), RETRY);
      });
    };
    document.addEventListener('visibilitychange', leave);
    const shut = markOpen(me.id, box.current.place);
    return () => {
      shut();
      document.removeEventListener('visibilitychange', leave);
      void flush();
    };
    // Нужны только появление и уход формы, всё изменчивое лежит в box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return { state, save, flush, close };
}

export const SAVE_TEXT: Record<SaveState, string> = { idle: '', saving: tr('Сохраняем…'), saved: tr('Черновик сохранён'), failed: tr('Черновик не сохранился, проверьте связь') };

/** Возвращает к полю, на котором остановились. */
export function useBackTo(box: RefObject<HTMLElement | null>, last: string | null | undefined): void {
  useEffect(() => {
    const el = last && box.current?.querySelector(`[data-field="${CSS.escape(last)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    // На телефоне фокус открыл бы клавиатуру и закрыл половину экрана.
    if (matchMedia('(pointer: fine)').matches) el.querySelector<HTMLElement>('input:not([hidden]), textarea, button')?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
/** Поле, которое сейчас поменяли. */
export const touched = (before: RowData, after: RowData): string | null =>
  Object.keys(after).find((id) => JSON.stringify(after[id] ?? null) !== JSON.stringify(before[id] ?? null)) ?? null;
