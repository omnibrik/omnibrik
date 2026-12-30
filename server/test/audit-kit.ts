// Общее для проверок безопасности: список всех маршрутов так, как их видит сам сервер.
import type { TestApp } from './helpers.ts';

export interface Route { method: string; url: string }

/** Все адреса сервера с именами параметров: /api/bases/:id. */
export function routesOf(t: TestApp): Route[] {
  const out: Route[] = [];
  const path: string[] = [];
  for (const line of t.app.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = /^([│\s]*)[├└]── (.*?)(?: \(([A-Z, ]+)\))?$/.exec(line);
    if (!m) continue;
    path.length = m[1].length / 4;
    path.push(m[2]);
    for (const method of (m[3] ?? '').split(', ').filter((x) => x && x !== 'HEAD' && x !== 'OPTIONS')) out.push({ method, url: path.join('') });
  }
  return out;
}
export const NOWHERE = '00000000-0000-4000-8000-000000000000';
