// Чаты сотрудников глазами администратора. Открыты, только если компания так решила: участники об этом знают, а каждое чтение в журнале.
import '../company/company.css';
import { ArrowLeft, Paperclip } from 'lucide-react';
import { useState } from 'react';
import { Link, useRoute } from 'wouter';
import type { OpenChat, OpenChatPage } from '@crm/shared/company';
import { tr } from '@crm/shared/i18n';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Empty, Loading } from '../../ui/kit';
import { MessageText, clock } from '../talk/parts';
import { ChoiceGroupList, useChoices } from './Choices';

const useName = () => {
  const d = useDirectory();
  return (c: Pick<OpenChat, 'kind' | 'name' | 'userIds'>) => (c.kind === 'direct' ? c.userIds.map((id) => d.user(id)?.name ?? '').filter(Boolean).join(', ') || tr('Личный чат') : c.name);
};

function One({ id }: { id: string }) {
  const d = useDirectory();
  const name = useName();
  const { data, error } = useGet<OpenChatPage>(`/chats/open/${id}`, { staleTime: Infinity });
  const [old, setOld] = useState<OpenChatPage[]>([]);
  const last = old.at(-1) ?? data;
  const more = useSend(() => api.get<OpenChatPage>(`/chats/open/${id}?before=${last!.messages[0].id}`), { onDone: (r) => setOld((o) => [...o, r]) });
  if (error && !data) return <Empty title={tr('Чат не открылся')} text={error.message} />;
  if (!data) return <Loading />;
  return (
    <section className="open-chat">
      <Link href="/settings/chats" className="link co-backlink"><ArrowLeft size={15} /> {tr('Все чаты')}</Link>
      <h2>{name(data.chat)}</h2>
      <div className="panel">
        {last?.more && <button type="button" className="btn small" disabled={more.isPending} onClick={() => more.mutate()}>{tr('Показать раньше')}</button>}
        {[...old].reverse().concat(data).flatMap((p) => p.messages).map((m) => (
          <article key={m.id}>
            <header><b>{d.user(m.userId)?.name ?? tr('Неизвестно')}</b> <time className="hint" dateTime={m.at}>{clock(m.at)}</time></header>
            {m.text && <MessageText text={m.text} mentions={[]} />}
            {m.files.map((f, i) => <small key={i} className="hint"><Paperclip size={13} aria-hidden="true" /> {f}</small>)}
          </article>
        ))}
      </div>
      <p className="hint">{tr('Сами файлы открывают только участники чата.')}</p>
    </section>
  );
}
function All() {
  const name = useName();
  const { data, error } = useGet<OpenChat[]>('/chats/open');
  if (error && !data) return <Empty title={tr('Чаты не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  if (!data.length) return <Empty title={tr('Читать пока нечего')} text={tr('Здесь появятся чаты, в которых написали после того, как вы их открыли.')} />;
  return (
    <div className="panel">
      {data.map((c) => (
        <Link key={c.id} href={`/settings/chats/${c.id}`} className="plain-row">
          <span><b>{name(c)}</b><small>{tr('{n} {n|участник|участника|участников}', { n: c.userIds.length })}, {tr('{n} {n|сообщение|сообщения|сообщений}', { n: c.messages })}</small></span>
          <time className="hint" dateTime={c.lastAt}>{clock(c.lastAt)}</time>
        </Link>
      ))}
    </div>
  );
}
export function OpenChats() {
  const [, params] = useRoute('/settings/chats/:id');
  const on = useChoices().data?.values.chatsOpen;
  if (on && params?.id) return <One key={params.id} id={params.id} />;
  return (
    <div className="settings-parts">
      <ChoiceGroupList group="talk" only={(id) => id === 'chatsOpen'} title={tr('Кому открыты чаты')} />
      {on && <section><h2>{tr('Что можно прочитать')}</h2><p className="hint">{tr('Только написанное, пока чаты открыты. Каждое чтение видно в журнале.')}</p><All /></section>}
    </div>
  );
}
