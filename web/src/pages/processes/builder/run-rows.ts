// Пробный запуск берёт поля выбранных строк так же, как настоящая заявка. Права те же, что в карточке строки.
import { useCallback, useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { SYSTEM_FIELDS, type RowData } from '@crm/shared/fields';
import { api } from '../../../app/api';
import { useDirectory } from '../../../app/session';
import { valueOf, type Row } from '../../bases/data';
import { pickedRows, type RunWorld } from '../model/run';

interface Card { baseId: string; row: Row }
type ReadRow = NonNullable<RunWorld['row']>;
const WAITING: ReadRow = () => undefined;

function useRows(picked: { id: string }[]): { row: ReadRow; loading: boolean } {
  const d = useDirectory();
  const ids = [...new Set(picked.map((x) => x.id))].sort().join();
  const cards = useQueries({
    queries: (ids ? ids.split(',') : []).map((id) => ({ queryKey: [`/rows/${id}`], queryFn: () => api.get<Card>(`/rows/${id}`), staleTime: 60_000, retry: false })),
    combine: useCallback((list: { data?: Card; isPending: boolean }[]) => list.map((q) => (q.isPending ? undefined : (q.data ?? null))), []),
  });
  return useMemo(() => {
    const found = new Map((ids ? ids.split(',') : []).map((id, i) => [id, cards[i]]));
    // Пустое поле записано явно: поля, которого здесь нет, человек не видит, и пробный запуск о нём спросит.
    const plain = (c: Card): RowData => Object.fromEntries([...(d.base(c.baseId)?.fields ?? []), ...SYSTEM_FIELDS].map((f) => [f.id, valueOf(c.row, f) ?? null]));
    const ready = new Map([...found].flatMap(([id, c]) => (c ? [[id, plain(c)] as const] : [])));
    return { row: (baseId, id) => { const c = found.get(id); return c === undefined ? undefined : c?.baseId === baseId ? ready.get(id)! : null; }, loading: cards.includes(undefined) };
  }, [ids, cards, d]);
}

/** Строки, выбранные в этом запуске и в форме, которую сейчас заполняют. loading: значения вот-вот придут. */
export function useRunRows(world: RunWorld, values: RowData): { world: RunWorld; loading: boolean } {
  const near = useRows(pickedRows({ ...world, row: WAITING }, values));
  // Строка, с которой началась заявка, сама ссылается на другие: их видно только после неё.
  const { row, loading } = useRows(pickedRows({ ...world, row: near.row }, values));
  return { world: useMemo(() => ({ ...world, row }), [world, row]), loading: near.loading || loading };
}
