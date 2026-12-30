// Несохранённая правка: что сейчас правят и на какой странице. Страницы говорят об этом сами через useUnsaved, окно с формой следит за вводом само (Dialog в kit.tsx).
import { useCallback, useEffect, useRef, type RefObject } from 'react';

/** null: черновик переживёт переход и обновление страницы, а закрытую вкладку нет. */
const edits = new Map<object, string | null>();
export const blocked = (path: string): boolean => [...edits.values()].some((at) => at !== null && at !== path);
export const editing = (): string | null => [...edits.values()].find((at) => at !== null) ?? null;
export const unsaved = (): boolean => edits.size > 0;
export const forget = (): void => edits.clear();

/** Возвращает функцию «уже сохранено»: её зовут перед переходом, который делает сама страница после записи. kept: страница сама хранит черновик, пока открыта вкладка. */
export function useUnsaved(changed: boolean, kept = false): () => void {
  const key = useRef({}).current;
  useEffect(() => {
    if (!changed) return;
    edits.set(key, kept ? null : location.pathname);
    return () => void edits.delete(key);
  }, [changed, kept, key]);
  return useCallback(() => void edits.delete(key), [key]);
}

const FIELDS = 'input:not([type=hidden], [type=search]), textarea, button.select, [aria-pressed], [role=radio], [role=switch]';
const PRESSED = '[role=option], [aria-pressed], [role=radio], [role=switch]';
/** Короткую форму проще заполнить заново, чем отвечать на вопрос. Длинный текст жалко и один. */
const FEW = 2;
const LONG = 40;

/** Формы, которые отправили и ждут ответа. Дошло: введённое уже не потеряется. Не дошло: спрашиваем как раньше. */
const sent = new Map<object, { done: () => void; again: () => void }>();
export function landed(ok: boolean): void {
  for (const x of sent.values()) x[ok ? 'done' : 'again']();
  sent.clear();
}

const fieldsOf = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>(FIELDS)].filter((e) => e.closest('form') && !e.closest('[data-kept]'));
const valueOf = (e: HTMLElement): string =>
  e instanceof HTMLInputElement && (e.type === 'checkbox' || e.type === 'radio') ? String(e.checked)
    : e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement ? e.value
      : (e.getAttribute('aria-pressed') ?? e.getAttribute('aria-checked') ?? e.textContent ?? '');
const look = (box: HTMLElement): string => JSON.stringify(fieldsOf(box).map(valueOf));

/** Ввод в форме окна. events ставят на само окно, lost() говорит, пропадёт ли что-то, если закрыть его сейчас. */
export function useTyped(box: RefObject<HTMLElement | null>, on: boolean) {
  const key = useRef({}).current;
  const was = useRef<{ first: string; typed: boolean; form: Element | null; clear: () => void }>({ first: '', typed: false, form: null, clear: () => { was.typed = false; edits.delete(key); } }).current;
  useEffect(() => {
    if (on) return () => { was.clear(); sent.delete(key); };
  }, [on, was, key]);
  // Пока ничего не ввели, форма ещё может дозагрузиться: точкой отсчёта служит её вид прямо перед первым вводом.
  const before = () => { if (on && !was.typed && box.current) was.first = look(box.current); };
  const lost = (): boolean => {
    const el = box.current;
    // Форму сменила другая, например с готовым ключом: терять уже нечего.
    if (!on || !was.typed || !el || (was.form && !was.form.isConnected) || look(el) === was.first) return false;
    const fields = fieldsOf(el);
    return fields.length > FEW || fields.some((e) => (e instanceof HTMLTextAreaElement || e instanceof HTMLInputElement) && e.value.length > LONG);
  };
  const own = (e: { target: EventTarget }): Element | null => (e.target instanceof Element && box.current?.contains(e.target) ? e.target : null);
  const after = (from: Element | null) => {
    if (!on) return;
    was.typed = true;
    was.form = from?.closest('form') ?? was.form;
    // Значение списка и кнопки поменяется только после отрисовки.
    setTimeout(mark);
  };
  const mark = () => { if (lost()) edits.set(key, location.pathname); else edits.delete(key); };
  // Варианты списка рисуются поверх окна, а не внутри него.
  const press = (e: { target: EventTarget }) => { if (e.target instanceof Element && e.target.closest(PRESSED)) after(own(e)); };
  return {
    lost,
    events: {
      onPointerDownCapture: before,
      onKeyDownCapture: (e: { key: string; target: EventTarget }) => { before(); if (e.key === 'Enter' || e.key === ' ') press(e); },
      onPointerUpCapture: press,
      onInputCapture: (e: { target: EventTarget }) => { const el = own(e); if (el) after(el); },
      // После отправки окно часто само уводит на новую страницу: спрашивать там не о чем.
      onSubmitCapture: (e: { target: EventTarget }) => { if (own(e)) { edits.delete(key); sent.set(key, { done: was.clear, again: mark }); } },
    },
  };
}
