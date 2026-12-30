// Окна поверх любой страницы: «Подтвердите, что это вы» и запасные коды. Отдельно от их вида, чтобы запросы не зависели от страниц.
import { create } from 'zustand';

export const useProof = create<{ done: ((ok: boolean) => void) | null }>(() => ({ done: null }));
let asking: Promise<boolean> | null = null;
let turns = 0;
/** Просит войти ещё раз. Несколько запросов сразу ждут одного ответа. */
export function askProof(): Promise<boolean> {
  asking ??= new Promise<boolean>((resolve) => useProof.setState({ done: (ok) => { if (ok) turns++; resolve(ok); } })).finally(() => {
    asking = null;
    useProof.setState({ done: null });
  });
  return asking;
}
/** Сколько раз вход уже подтвердили: после каждого у браузера новый ключ, а прежний сервер не узнаёт. */
export const proofs = () => turns;
/** Ключ сменился, пока запрос был в пути. Отказ мог обогнать ответ на само подтверждение, поэтому открытому окну даём секунду. */
export async function turned(since: number): Promise<boolean> {
  if (turns === since && asking) await Promise.race([asking, new Promise((r) => setTimeout(r, 1000))]);
  return turns !== since;
}

export const useCodes = create<{ codes: string[] | null }>(() => ({ codes: null }));
export const showCodes = (codes: string[] | null) => codes && useCodes.setState({ codes });
