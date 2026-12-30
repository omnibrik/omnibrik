// «Кто что открывал»: сигналы, пределы, сегодняшний день и журнал просмотров.
import { useInfiniteQuery } from '@tanstack/react-query';
import { BellRing, Bot, Check, Download, Gauge, KeyRound, Users } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearch } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import { SEEN_KINDS, VIEW_KINDS, type SeenKind, type ViewKind } from '@crm/shared/rights';
import { LAST_DAY } from '@crm/shared/zone';
import { api, useGet, useSend, type ApiFail } from '../../../app/api';
import { useDirectory, useMe } from '../../../app/session';
import { Empty, IconButton, Loading, Picker, Select } from '../../../ui/kit';
import { ChoiceGroupList } from '../Choices';
import { NewFields } from './NewFields';

export interface LimitHit {
  id: string; userId: string; user: string; baseId: string; base: string; kind: ViewKind; day: string; at: string; used: number; hour: number | null; dayLimit: number | null; extra: number;
  raisedBy: string | null; today: boolean; mayRaise: boolean;
}
type Reason = { at: string } & ({ kind: 'night'; base: string; n: number } | { kind: 'much'; what: ViewKind; n: number; usual: number } | { kind: 'strangers'; base: string; n: number } | { kind: 'guess'; base: string });
interface Summary {
  today: { userId: string; person: string; list: number; card: number; reveal: number }[];
  alerts: { id: string; userId: string; person: string; reasons: Reason[]; at: string; seenBy: string | null }[];
  limits: LimitHit[];
}
interface Entry {
  at: string; userId: string; person: string; kind: SeenKind; baseId: string | null; base: string | null; rowId: string | null; no: number | null; ownerId: string | null;
  requestId: string | null; requestNo: number | null; field: string | null; n: number | null;
  /** Открыл не сам человек, а его ИИ-агент или программа по ключу. */
  via: Via | null;
}
interface Via { id: string; name: string; agent: boolean }
const when = (at: string) => new Date(at).toLocaleString(locale(), { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
const number = (n: number) => n.toLocaleString(locale());
const reasonText = (r: Reason): string => {
  if (r.kind === 'night') return tr('Ночью выгружена база «{base}», {n} {n|строка|строки|строк}', { base: r.base, n: r.n });
  if (r.kind === 'strangers') return tr('Подряд раскрыты скрытые значения в {n} {n|чужой строке|чужих строках|чужих строках} базы «{base}»', { base: r.base, n: r.n });
  if (r.kind === 'guess') return tr('Файл за файлом сверяет со скрытым полем базы «{base}». Так подбирают скрытые значения', { base: r.base });
  return tr('Открыто намного больше обычного. {what}: {n}, обычно около {usual} в день', { what: tr(VIEW_KINDS[r.what]), n: number(r.n), usual: number(r.usual) });
};
export const limitWords = (h: LimitHit): string => [h.hour && tr('{n} в час', { n: number(h.hour) }), h.dayLimit && tr('{n} в день', { n: number(h.dayLimit) })].filter(Boolean).join(', ');

function Today({ data }: { data: Summary }) {
  const me = useMe();
  const seen = useSend((id: string) => api.post(`/guard/alerts/${id}/seen`), { refresh: ['/guard/summary'] });
  const fresh = data.alerts.filter((a) => !a.seenBy);
  const old = data.alerts.filter((a) => a.seenBy);
  const alert = (a: Summary['alerts'][number]) => (
    <li key={a.id} data-new={!a.seenBy || undefined}>
      <BellRing size={16} aria-hidden="true" />
      <div>
        <b>{a.person}</b> <time dateTime={a.at}>{when(a.at)}</time>
        {a.reasons.map((r, i) => <p key={i}>{reasonText(r)}</p>)}
      </div>
      {!a.seenBy && a.userId !== me.id && <button type="button" className="btn small" disabled={seen.isPending} onClick={() => seen.mutate(a.id)}><Check size={14} /> {tr('Разобрались')}</button>}
    </li>
  );
  return (
    <>
      {data.alerts.length > 0 && (
        <section className="guard-block" aria-label={tr('Необычная активность')}>
          <h2>{tr('Необычная активность за месяц')}</h2>
          <ul className="panel guard-list">{fresh.map(alert)}{old.slice(0, 10).map(alert)}</ul>
        </section>
      )}
      {data.limits.length > 0 && (
        <section className="guard-block" aria-label={tr('Пределы')}>
          <h2>{tr('Сегодня достигли предела')}</h2>
          <ul className="panel guard-list">
            {data.limits.map((h) => (
              <li key={h.id}>
                <Gauge size={16} aria-hidden="true" />
                <div>
                  <b>{h.user}</b> <time dateTime={h.at}>{when(h.at)}</time>
                  <p>{tr('База «{base}». {what}: {used}, предел {limit}', { base: h.base, what: tr(VIEW_KINDS[h.kind]), used: number(h.used), limit: limitWords(h) || tr('снят') })}{h.extra > 0 && `. ${tr('Сегодня добавили {n}', { n: number(h.extra) })}`}</p>
                </div>
                {h.mayRaise && <Link href={`/guard/${h.id}`} className="btn small">{tr('Поднять на сегодня')}</Link>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="guard-block" aria-label={tr('Сегодня')}>
        <h2>{tr('Кто сколько открыл сегодня')}</h2>
        {data.today.length ? (
          <div className="guard-wrap">
            <table className="guard-table">
              <thead><tr><th>{tr('Сотрудник')}</th>{(['list', 'card', 'reveal'] as const).map((k) => <th key={k}>{tr(VIEW_KINDS[k])}</th>)}</tr></thead>
              <tbody>{data.today.map((x) => <tr key={x.userId}><th scope="row">{x.person}</th><td>{number(x.list)}</td><td>{number(x.card)}</td><td>{number(x.reveal)}</td></tr>)}</tbody>
            </table>
          </div>
        ) : <p className="hint">{tr('Сегодня базы ещё не открывали.')}</p>}
      </section>
    </>
  );
}

const EMPTY = { userId: '', baseId: '', rowId: '', kind: '', key: '', from: '', to: '' };
export function Guard() {
  const d = useDirectory();
  const asked = new URLSearchParams(useSearch());
  const [f, setF] = useState({ ...EMPTY, userId: asked.get('user') ?? '', baseId: asked.get('base') ?? '', rowId: asked.get('row') ?? '' });
  const set = (patch: Partial<typeof EMPTY>) => setF({ ...f, ...patch });
  const summary = useGet<Summary>('/guard/summary');
  const keys = useGet<(Via & { owner: string })[]>('/guard/keys').data ?? [];
  const day = (s: string, plus = 0) => { const x = new Date(`${s}T00:00:00`); x.setDate(x.getDate() + plus); return x.toISOString(); };
  const query = new URLSearchParams(Object.entries({ ...f, from: f.from && day(f.from), to: f.to && day(f.to, 1) }).filter(([, v]) => v)).toString();
  const list = useInfiniteQuery<{ items: Entry[]; more: boolean }, ApiFail, { pages: { items: Entry[]; more: boolean }[] }, string[], string>({
    queryKey: [`/guard/log?${query}`, 'pages'],
    queryFn: ({ pageParam }) => api.get(`/guard/log?${query}${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => (last.more ? last.items.at(-1)!.at : undefined),
    placeholderData: (old) => old,
  });
  const items = list.data?.pages.flatMap((p) => p.items);
  const row = f.rowId && items?.find((x) => x.rowId === f.rowId);
  if (!summary.data && !summary.error) return <Loading />;
  return (
    <>
      {summary.data ? <Today data={summary.data} /> : <p className="hint">{summary.error?.message}</p>}
      <div className="settings-parts guard-block">
        <ChoiceGroupList group="guard" only={(id) => id.startsWith('alert')} title={tr('Что считать необычным')} />
        <ChoiceGroupList group="guard" only={(id) => !id.startsWith('alert')} title={tr('Кому что открыто')} />
        <NewFields />
      </div>
      <section className="guard-block" aria-label={tr('Журнал просмотров')}>
        <div className="guard-head">
          <h2>{tr('Журнал просмотров')}</h2>
          <a className="btn small" href={`/api/guard/log/export?${query}`} download><Download size={14} aria-hidden="true" /> Excel</a>
        </div>
        <div className="audit-filters">
          <div className="input-field"><span>{tr('Кто')}</span><Picker label={tr('Кто')} placeholder={tr('Все')} value={f.userId ? [f.userId] : []} onChange={([v]) => set({ userId: v ?? '' })} options={d.users.map((u) => ({ value: u.id, label: u.name }))} /></div>
          <div className="input-field"><span>{tr('База')}</span><Picker label={tr('База')} placeholder={tr('Все')} value={f.baseId ? [f.baseId] : []} onChange={([v]) => set({ baseId: v ?? '' })} options={d.bases.map((b) => ({ value: b.id, label: b.name }))} /></div>
          <div className="input-field"><span>{tr('Что делал')}</span><Select label={tr('Что делал')} value={f.kind || 'all'} onChange={(v) => set({ kind: v === 'all' ? '' : v })} options={[{ value: 'all', label: tr('Всё') }, ...Object.entries(SEEN_KINDS).map(([value, label]) => ({ value, label }))]} /></div>
          <div className="input-field"><span>{tr('Чем открыто')}</span><Picker label={tr('Чем открыто')} placeholder={tr('Не важно')} value={f.key ? [f.key] : []} onChange={([v]) => set({ key: v ?? '' })} options={[
            { value: 'none', label: tr('Сам человек') }, { value: 'any', label: tr('Любой агент или программа') },
            ...keys.map((k) => ({ value: k.id, label: k.agent ? tr('Агент «{name}», {owner}', { name: k.name, owner: k.owner }) : tr('Ключ «{name}», {owner}', { name: k.name, owner: k.owner }) })),
          ]} /></div>
          <label className="input-field"><span>{tr('С')}</span><input type="date" className="input" value={f.from} max={f.to || LAST_DAY} onChange={(e) => set({ from: e.target.value })} /></label>
          <label className="input-field"><span>{tr('По')}</span><input type="date" max={LAST_DAY} className="input" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} /></label>
        </div>
        {f.rowId && <p className="hint">{row ? tr('Только строка № {no} базы «{base}».', { no: row.no ?? '', base: row.base ?? '' }) : tr('Только одна строка.')} <button type="button" className="link" onClick={() => set({ rowId: '' })}>{tr('Показать все')}</button></p>}
        {list.error && !items ? <Empty title={tr('Журнал не загрузился')} text={list.error.message} /> : !items ? <Loading /> : items.length ? (
          <>
            <ul className="panel guard-log" aria-busy={list.isFetching}>
              {items.map((x, i) => (
                <li key={`${x.at}${i}`}>
                  <time dateTime={x.at}>{when(x.at)}</time>
                  <span className="audit-who">{x.person}</span>
                  <span>
                    <b>{SEEN_KINDS[x.kind]}</b>
                    {x.base && <> · {x.base}</>}
                    {x.rowId && <>, <Link href={`/bases/${x.baseId}?row=${x.rowId}`}>{tr('№ {no}', { no: x.no ?? '' })}</Link></>}
                    {x.requestId && <> · <Link href={`/requests/${x.requestId}`}>{tr('заявка № {no}', { no: x.requestNo ?? '' })}</Link></>}
                    {x.field && <>: {x.field}</>}
                    {x.n !== null && <span className="hint"> {tr('{n} {n|строка|строки|строк}', { n: x.n })}</span>}
                    {x.via && <span className="guard-via">{x.via.agent ? <Bot size={13} aria-hidden="true" /> : <KeyRound size={13} aria-hidden="true" />} {x.via.agent ? tr('через агента «{name}»', { name: x.via.name }) : tr('по ключу «{name}»', { name: x.via.name })}</span>}
                    {x.ownerId && x.ownerId !== x.userId && x.kind !== 'list' && <span className="hint"> {tr('отвечает {name}', { name: d.user(x.ownerId)?.name ?? '…' })}</span>}
                  </span>
                  {x.rowId && !f.rowId && <IconButton label={tr('Кто ещё открывал эту строку')} onClick={() => setF({ ...EMPTY, rowId: x.rowId!, baseId: x.baseId ?? '' })}><Users size={15} /></IconButton>}
                </li>
              ))}
            </ul>
            {list.hasNextPage && <div className="below"><button type="button" className="btn" disabled={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>{tr('Показать ещё')}</button></div>}
          </>
        ) : <Empty title={tr('Таких записей нет')} text={tr('Измените даты или фильтры.')}><button type="button" className="btn" onClick={() => setF(EMPTY)}>{tr('Сбросить фильтры')}</button></Empty>}
      </section>
    </>
  );
}
