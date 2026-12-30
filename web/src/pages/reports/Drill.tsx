// Записи, из которых сложилось число.
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { isEmpty } from '@crm/shared/fields';
import { locale, tr } from '@crm/shared/i18n';
import type { DrillResult } from '@crm/shared/report';
import { api, type ApiFail } from '../../app/api';
import { FieldValue } from '../../ui/fields';
import { Dialog, Empty, Loading } from '../../ui/kit';
import { bodyOf, duration, type Place, type Range } from './data';
import type { Pick } from './Result';

const PAGE = 50;
export function Drill({ place, pick, period, onClose }: { place: Place; pick: Pick; period?: Range; onClose: () => void }) {
  const body = { ...bodyOf(place, period), measure: pick.measure, stage: pick.stage, keys: (pick.keys ?? []).map((k) => (k === undefined ? { any: true } : k)), limit: PAGE };
  const q = useInfiniteQuery<DrillResult, ApiFail, { pages: DrillResult[] }, unknown[], number>({
    queryKey: [`${place.url}/rows`, body], queryFn: ({ pageParam }) => api.post<DrillResult>(`${place.url}/rows`, { ...body, offset: pageParam }), initialPageParam: 0,
    getNextPageParam: (last, _, offset) => (offset + PAGE < last.total ? offset + PAGE : undefined),
  });
  const pages = q.data?.pages ?? [];
  const list = pages.flatMap((p) => p.items);
  const fields = pages[0]?.fields ?? [];
  const labels = Object.assign({}, ...pages.map((p) => p.labels)) as Record<string, string>;
  return (
    <Dialog side open onOpenChange={(o) => !o && onClose()} title={pick.title} about={pages[0] && tr('Записей: {n}', { n: pages[0].total })}>
      {q.error && <Empty title={tr('Записи не загрузились')} text={q.error.message} />}
      {q.isLoading && <Loading />}
      {q.data && !list.length && <p className="hint">{tr('Здесь пусто')}</p>}
      <ul className="rp-records">
        {list.map((x) => {
          const inside = (
            <>
              <b>{x.title}</b>
              <span className="rp-facts">
                {fields.filter((f) => !isEmpty(x.data[f.id])).map((f) => (
                  <span key={f.id}><small>{f.name}:</small> {f.unit === 'hours' ? duration(Number(x.data[f.id])) : labels[String(x.data[f.id])] ?? (f.type === 'datetime' ? new Date(String(x.data[f.id])).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : f.type === 'multi' || f.many ? <FieldValue plain field={{ ...f, type: f.type === 'user' ? 'text' : f.type }} value={x.data[f.id]} labels={labels} data={x.data} /> : <FieldValue plain field={f} value={x.data[f.id]} labels={labels} data={x.data} />)}</span>
                ))}
              </span>
            </>
          );
          return <li key={x.id}>{x.link ? <Link href={x.link} onClick={onClose}>{inside}</Link> : <div>{inside}</div>}</li>;
        })}
      </ul>
      {q.hasNextPage && <button type="button" className="btn" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? tr('Загружаем…') : tr('Показать ещё')}</button>}
    </Dialog>
  );
}
