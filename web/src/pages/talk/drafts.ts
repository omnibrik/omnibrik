// Черновики ответов. Лежат в браузере под именем сотрудника: переход на другую страницу, обрыв связи и закрытая вкладка их не теряют.
import { useState, useSyncExternalStore } from 'react';
import { tr } from '@crm/shared/i18n';
import { useMe } from '../../app/session';

export interface Attached {
  id: string;
  name: string;
  /** Нет у черновиков, начатых в прошлых версиях. */
  mime?: string;
}
export interface Saved {
  text: string;
  files: Attached[];
}
/** То, что относится к ответу клиенту: на что отвечаем и тема письма. */
export interface SavedReply {
  id: string;
  contactId: string;
  text: string;
}
interface Kept extends Saved {
  reply?: SavedReply | null;
  subject?: string;
}
const EMPTY: Saved = { text: '', files: [] };
const placeOf = (me: string, key: string): string => `crm-talk:${me}:${key}`;
function load(place: string): Kept {
  try {
    return { ...EMPTY, ...JSON.parse(localStorage.getItem(place) ?? '{}') };
  } catch {
    return EMPTY;
  }
}
const CHANGED = 'crm-draft';
/** Ответ и сам текст пишут в одно место по очереди: каждый меняет только своё. */
function keep(place: string, patch: Partial<Kept>): void {
  const next = { ...load(place), ...patch };
  if (next.text || next.files.length || next.reply || next.subject) localStorage.setItem(place, JSON.stringify(next));
  else localStorage.removeItem(place);
  dispatchEvent(new Event(CHANGED));
}

export function useDraft(key: string): [Saved, (next: Saved) => void] {
  const place = placeOf(useMe().id, key);
  const [value, setValue] = useState<Saved>(() => { const { text, files } = load(place); return { text, files }; });
  return [value, (next) => { setValue(next); keep(place, next); }];
}
export function useReply(key: string): { reply: SavedReply | null; subject: string; set: (patch: { reply?: SavedReply | null; subject?: string }) => void } {
  const place = placeOf(useMe().id, key);
  const [value, setValue] = useState(() => { const { reply, subject } = load(place); return { reply: reply ?? null, subject: subject ?? '' }; });
  return { ...value, set: (patch) => { setValue((now) => ({ ...now, ...patch })); keep(place, patch); } };
}
const listen = (changed: () => void) => {
  addEventListener(CHANGED, changed);
  // Черновик могли начать в соседней вкладке.
  addEventListener('storage', changed);
  return () => { removeEventListener(CHANGED, changed); removeEventListener('storage', changed); };
};
/** Начало черновика для списка диалогов. Пусто: черновика нет. */
export function useDraftText(key: string): string {
  const place = placeOf(useMe().id, key);
  return useSyncExternalStore(listen, () => {
    const d = localStorage.getItem(place) ? load(place) : EMPTY;
    return d.text.replace(/\s+/g, ' ').trim().slice(0, 120) || (d.files.length ? tr('Файл') : '');
  });
}
