// Черновик, который не дошёл до сервера: связи нет, а телефон выгружает свёрнутую страницу. Копия лежит в браузере, пока сервер её не примет.
import { useEffect, useState } from 'react';
import type { SavedDraft } from '@crm/shared/runtime';
import { api, ApiFail, queryClient } from '../../app/api';
import { useLost } from '../../app/net';
import { placeQuery, type DraftBody, type DraftPlace } from './draft';

interface Kept {
  place: DraftPlace;
  body: DraftBody;
  at: number;
}
const START = 'crm-draft:';
const nameOf = (userId: string, place: DraftPlace): string => `${START}${userId}:${placeQuery(place)}`;
const names = (start: string): string[] => { try { return Object.keys(localStorage).filter((k) => k.startsWith(start)); } catch { return []; } };
const readKept = (name: string): Kept | null => { try { return JSON.parse(localStorage.getItem(name) ?? 'null') as Kept | null; } catch { return null; } };

/** closed: поля с секретами. На телефоне их значения не оставляем, как и сервер не держит их в черновике. */
export function keepHere(userId: string, place: DraftPlace, body: DraftBody, closed: string[] = []): void {
  const data = Object.fromEntries(Object.entries(body.data).filter(([id]) => !closed.includes(id)));
  try { localStorage.setItem(nameOf(userId, place), JSON.stringify({ place, body: { ...body, data }, at: Date.now() } satisfies Kept)); } catch { /* места нет или хранить запрещено: остаётся то, что на экране */ }
}
export const dropKept = (userId: string, place: DraftPlace): void => { try { localStorage.removeItem(nameOf(userId, place)); } catch { /* хранить запрещено, значит и убирать нечего */ } };
/** Человек вышел: следующему за этим телефоном его черновики не нужны. */
export const dropAllKept = (): void => { for (const name of names(START)) localStorage.removeItem(name); };

/** Формы, открытые сейчас: они досылают своё сами. */
const open = new Set<string>();
export function markOpen(userId: string, place: DraftPlace): () => void {
  const name = nameOf(userId, place);
  open.add(name);
  return () => void open.delete(name);
}

async function pass(name: string): Promise<void> {
  const kept = readKept(name);
  if (!kept) return;
  try {
    const { draft } = await api.get<{ draft: SavedDraft | null }>(`/drafts/one?${placeQuery(kept.place)}`);
    // Работу продолжили на другом устройстве: там свежее.
    if (!draft || Date.parse(draft.at) < kept.at) await api.put('/drafts', { ...kept.place, ...kept.body });
  } catch (e) {
    if (!(e instanceof ApiFail) || e.status === 0 || e.status === 401 || e.status >= 500) throw e;
    // Задачу закрыли или процесс убрали: досылать некуда.
  }
  localStorage.removeItem(name);
}

/** Перед открытием формы её копия с телефона уходит на сервер, и дальше черновик один. */
export function usePassed(userId: string, place: DraftPlace | null): { ready: boolean; again: () => Promise<void> } {
  const name = place && nameOf(userId, place);
  const [tried, setTried] = useState<string | null>(null);
  const waits = !!name && tried !== name && !open.has(name) && !!readKept(name);
  useEffect(() => {
    if (waits) void pass(name).catch(() => {}).finally(() => setTried(name));
  }, [waits, name]);
  return { ready: !waits, again: async () => { if (name && !open.has(name)) await pass(name).catch(() => {}); } };
}

/** Остальные копии досылаем при входе и когда связь вернулась: черновик сразу виден в «Продолжить» и на другом устройстве. */
export function usePassKept(userId: string | undefined): void {
  const lost = useLost((s) => s.lost);
  useEffect(() => {
    if (!userId || lost) return;
    const mine = names(`${START}${userId}:`).filter((name) => !open.has(name));
    if (mine.length) void Promise.allSettled(mine.map(pass)).then(() => queryClient.invalidateQueries({ queryKey: ['/drafts'], exact: true }));
  }, [userId, lost]);
}
