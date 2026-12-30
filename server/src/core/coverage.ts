// Весь файл без перевода: эти слова видят только разработчики, в проверке agent-coverage.test.ts.
// Карта полноты: у каждого маршрута, который что-то меняет, записано, как то же самое делает ИИ-агент.
// Новый маршрут без записи роняет server/test/agent-coverage.test.ts. Свои записи часть держит у себя рядом с маршрутами.
import type { FastifyInstance } from 'fastify';

export type Cover =
  /** Операция из registerOperation. Несколько: маршрут делает то, что у агента разложено на части. */
  | { op: string | string[] }
  /** Раздел единого документа настройки: агент меняет его через apply_config. */
  | { part: string | string[] }
  /** Отдельный инструмент агента, например publish_process. */
  | { tool: string }
  /** Только человек. Причина целой фразой: её читают и агент, и владелец. */
  | { human: string }
  /** Агенту не нужно: маршрут ничего не меняет в работе компании. Почему, одной фразой. */
  | { none: string }
  /** Часть ещё делается. Запись заменяют настоящей, когда часть готова. */
  | { soon: string };
type Entry = [cover: Cover, ...routes: string[]];

/** Имена параметров не важны: сервер печатает «:month|:id», если под одним адресом их два. */
const plain = (route: string) => route.replace(/:[^/]+/g, ':');
const map = new Map<string, { route: string; cover: Cover }>();
/** Начало адреса: всё, что под ним, ещё делается. Настоящая запись важнее. */
const later: { start: string; cover: Cover }[] = [];

/** coverRoutes([{ op: 'rows.create' }, 'POST /bases/:id/rows'], [{ human: 'Почему.' }, 'POST /login']). */
export function coverRoutes(...entries: Entry[]): void {
  for (const [cover, ...routes] of entries) for (const route of routes) map.set(plain(route), { route, cover });
}
export const coverLater = (part: string, ...starts: string[]): void => void later.push(...starts.map((start) => ({ start, cover: { soon: part } })));

const coverOf = (route: string): Cover | undefined => {
  const url = route.slice(route.indexOf(' ') + 1);
  return map.get(plain(route))?.cover ?? later.find((x) => url === x.start || url.startsWith(`${x.start}/`))?.cover;
};
export const covered = (): [route: string, cover: Cover][] => [...map.values()].map((x) => [x.route, x.cover]);

/** Операции, которые меняют устройство системы, а не ведут работу в ней. */
const SETUP = ['trash.restore', 'processes.versions', 'brand.logo', 'telegram.connect'];
/**
 * Меняет ли маршрут настройку. Показ таблицы, новая строка и запуск заявки её не меняют, и сравнивать настройку до и после них незачем.
 * Маршрут без решения считается меняющим: лучше сравнить лишний раз, чем потерять правку из истории.
 */
export function changesSetup(route: string): boolean {
  const c = coverOf(route);
  return !c || 'part' in c || 'tool' in c || 'soon' in c || ('op' in c && [c.op].flat().some((id) => SETUP.includes(id)));
}

/** Все меняющие маршруты по дереву, которое печатает сам сервер: «POST /rows/:id/restore». */
export function changingRoutes(app: FastifyInstance): string[] {
  const out: string[] = [];
  const path: string[] = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = /^([│\s]*)[├└]── (.*?)(?: \(([A-Z, ]+)\))?$/.exec(line);
    if (!m) continue;
    const depth = m[1].length / 4;
    path.length = depth;
    path[depth] = m[2];
    const url = path.join('');
    if (url.startsWith('/api/')) for (const method of (m[3] ?? '').split(', ')) if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) out.push(`${method} ${url.slice(4)}`);
  }
  return out.sort();
}

export interface Known {
  ops: Set<string>;
  parts: Set<string>;
  tools: Set<string>;
}
const HOW = `Добавьте запись рядом со своими маршрутами: coverRoutes([решение, 'МЕТОД /адрес', …]) из core/coverage.ts.
Решения: { op: 'имя' } операция, { part: 'ключ' } раздел настройки, { tool: 'имя' } инструмент агента, { human: 'Почему только человек.' }, { none: 'Почему агенту не нужно.' }.
Правило такое: всё, что человек делает мышкой, может сделать и ИИ-агент.`;
/** Что не сходится, понятными словами. Пусто: всё решено. */
export function coverProblems(routes: string[], known: Known): string[] {
  const out: string[] = [];
  const lost = routes.filter((r) => !coverOf(r));
  if (lost.length) out.push(`Нет решения, как это делает ИИ-агент:\n${lost.map((r) => `  ${r}`).join('\n')}\n${HOW}`);
  const live = new Set(routes.map(plain));
  for (const [route, c] of covered()) {
    if (!live.has(plain(route))) out.push(`Маршрута «${route}» больше нет, а решение осталось. Уберите его или поправьте адрес`);
    const check = (kind: keyof Known, names: string | string[], what: string) => { for (const n of [names].flat()) if (!known[kind].has(n)) out.push(`${route}: ${what} «${n}» не существует`); };
    if ('op' in c) check('ops', c.op, 'операция');
    else if ('part' in c) check('parts', c.part, 'раздел настройки');
    else if ('tool' in c) check('tools', c.tool, 'инструмент');
    else if (!Object.values(c)[0].trim()) out.push(`${route}: напишите причину`);
  }
  return out;
}
