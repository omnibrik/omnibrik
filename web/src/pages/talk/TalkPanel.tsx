// Блок на страницах заявки и задачи: обсуждение внутри и отдельной вкладкой переписка с клиентом.
import './talk.css';
import { useState } from 'react';
import { Link, useSearch } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { RequestClient, Talk } from '@crm/shared/talk';
import { useGet } from '../../app/api';
import { Segmented } from '../../ui/kit';
import { ClientChat } from './ClientChat';
import { Discussion } from './Discussion';

export function TalkPanel({ requestId }: { requestId: string }) {
  const asked = new URLSearchParams(useSearch()).get('tab');
  const talk = useGet<Talk>(`/talk/requests/${requestId}`);
  const client = useGet<RequestClient>(`/inbox/request/${requestId}`);
  const [tab, setTab] = useState<'talk' | 'client'>(asked === 'client' ? 'client' : 'talk');
  const c = client.data;
  const shown = tab === 'client' && c?.available ? 'client' : 'talk';
  const unread = talk.data?.unread ?? 0;
  return (
    <section className="tk-block talk-panel" data-tab={shown} aria-label={tr('Обсуждение и переписка')}>
      <header>
        {c?.available ? (
          <Segmented label={tr('С кем разговор')} value={shown} onChange={setTab}
            options={[{ value: 'talk', label: unread ? tr('Обсуждение, новых: {n}', { n: unread }) : tr('Обсуждение') }, { value: 'client', label: tr('Клиент') }]} />
        ) : <h2>{tr('Обсуждение')}{unread > 0 && <span className="count">{unread}</span>}</h2>}
        {shown === 'client' && c?.dialogId && <Link href={`/inbox/${c.dialogId}`} className="link">{tr('Открыть во «Входящих»')}</Link>}
      </header>
      {shown === 'talk' ? <Discussion kind="requests" id={requestId} /> : (
        <ClientChat id={`request:${requestId}`} url={`/inbox/request/${requestId}`} target={{ requestId }} dialogId={c!.dialogId} contacts={c!.contacts} messages={c!.messages} replyVia={c!.replyVia} first={c!.canWrite ? c!.first : []} canWrite={c!.canWrite}
          why={c!.canWrite ? undefined : tr('Писать клиенту могут те, кто работает с заявкой.')} empty={c!.first.length ? tr('Клиент ещё не писал. Можно написать первыми: адрес взят из его строки.') : tr('По этой заявке переписки ещё не было.')} />
      )}
    </section>
  );
}
