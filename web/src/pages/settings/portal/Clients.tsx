// У кого из клиентов есть доступ, и кабинет глазами любого из них.
import { Eye } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import type { Json } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { PortalClient, PortalClients, PortalWorld } from '@crm/shared/portal';
import { api, useGet, useSend } from '../../../app/api';
import { FieldInput } from '../../../ui/fields';
import { IconButton, Loading, Segmented } from '../../../ui/kit';
import { LimitBar } from '../../bases/Limit';
import { when } from '../api/parts';

type Filter = 'all' | PortalClient['state'];
export function Clients({ world }: { world: PortalWorld }) {
  const { baseId } = world.settings;
  const [filter, setFilter] = useState<Filter>('all');
  const [pages, setPages] = useState(1);
  const [row, setRow] = useState<string | null>(null);
  const look = useSend((rowId: string) => api.post<{ url: string }>('/settings/portal/preview', { rowId }), { onDone: (r) => location.assign(r.url) });
  if (!baseId) return <p className="ps-none">{tr('Сначала выберите базу клиентов на вкладке «Кабинет» и сохраните.')}</p>;
  return (
    <div className="ps-parts">
      <section>
        <h2>{tr('Глазами клиента')}</h2>
        <p className="hint">{tr('Откроется кабинет ровно таким, каким его видит этот человек. Менять в нём ничего нельзя, прочитанным ничего не станет. Работает и до включения кабинета.')}</p>
        <div className="ps-look">
          <FieldInput field={{ id: 'client', name: tr('Клиент'), type: 'link', linkBaseId: baseId }} value={row ? [row] : null} onChange={(v: Json) => setRow(Array.isArray(v) && v.length ? String(v.at(-1)) : null)} />
          <button type="button" className="btn" disabled={!row || look.isPending} onClick={() => look.mutate(row!)}><Eye size={16} /> {tr('Посмотреть')}</button>
        </div>
      </section>
      <section>
        <div className="ps-bar">
          <h2>{tr('Доступ')}</h2>
          <Segmented<Filter> label={tr('Кого показать')} value={filter} options={[{ value: 'all', label: tr('Все') }, { value: 'invited', label: tr('Приглашены') }, { value: 'active', label: tr('Заходили') }, { value: 'closed', label: tr('Закрыты') }]} onChange={(v) => { setFilter(v); setPages(1); }} />
        </div>
        <p className="hint">{tr('Пригласить клиента или закрыть ему доступ можно в карточке его строки, кнопкой «Кабинет клиента».')} <Link href={`/bases/${baseId}`}>{tr('Открыть базу клиентов')}</Link></p>
        <div className="panel">{Array.from({ length: pages }, (_, i) => <Page key={`${filter}${i}`} filter={filter} n={i} last={i === pages - 1} baseId={baseId} onMore={() => setPages(pages + 1)} onLook={(id) => look.mutate(id)} busy={look.isPending} />)}</div>
      </section>
    </div>
  );
}
function Page({ filter, n, last, baseId, onMore, onLook, busy }: { filter: Filter; n: number; last: boolean; baseId: string; onMore: () => void; onLook: (id: string) => void; busy: boolean }) {
  const { data, error } = useGet<PortalClients>(`/portal-clients?offset=${n * 50}${filter === 'all' ? '' : `&state=${filter}`}`);
  if (error && !data) return <p className="ps-empty">{error.message}</p>;
  if (!data) return <Loading />;
  if (!data.items.length) return n ? null : <p className="ps-empty">{filter === 'all' ? tr('Пока никого не приглашали, и никто не входил.') : tr('Таких клиентов нет.')}</p>;
  const about = (c: PortalClient) => (c.state === 'closed' ? tr('Доступ закрыт') : c.state === 'invited' ? tr('Приглашение от {time}, входа ещё не было', { time: when(c.invitedAt!) }) : tr('Последний раз в кабинете: {time}', { time: when(c.seenAt!) }));
  return (
    <>
      {data.items.map((c) => (
        <div key={c.rowId} className="ps-process">
          <Link href={`/bases/${baseId}?row=${c.rowId}`} className="plain-row"><span><b>{c.name || tr('Без названия')}</b><small>{about(c)}</small></span></Link>
          <IconButton label={tr('Посмотреть глазами клиента: {name}', { name: c.name })} side="left" disabled={busy} onClick={() => onLook(c.rowId)}><Eye size={17} /></IconButton>
        </div>
      ))}
      <LimitBar text={data.limit?.text} />
      {last && data.more && !data.limit && <button type="button" className="btn ps-more" onClick={onMore}>{tr('Показать ещё')}</button>}
    </>
  );
}
