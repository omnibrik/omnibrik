// «Настройки → ИИ-агенты»: подключения, просьбы и всё, что агенты изменили.
import { ChevronRight, Hand, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, Route, Switch } from 'wouter';
import type { AgentsReply } from '@crm/shared/agent';
import { tr } from '@crm/shared/i18n';
import { useGet } from '../../../app/api';
import { useDirectory, useMe } from '../../../app/session';
import { Empty, Loading, Toggle } from '../../../ui/kit';
import { ChoiceGroupList } from '../Choices';
import '../api/api.css';
import { KeyState, when, type KeysReply } from '../api/parts';
import './agents.css';
import { Ask } from './Ask';
import { Changes } from './Changes';
import { Connect } from './Connect';
import { Connection, Through } from './Connection';
import { EXAMPLES } from './guide';
import { agentText } from './Rights';

const Examples = () => (
  <div className="agent-examples">
    <h2>{tr('Что можно попросить')}</h2>
    <ul>{EXAMPLES.map((x) => <li key={x.text}>{tr('«{text}»', { text: tr(x.text) })}{x.data && <small>{tr('нужен доступ к данным')}</small>}</li>)}</ul>
  </div>
);

function List() {
  const me = useMe();
  const d = useDirectory();
  const keys = useGet<KeysReply>('/keys');
  const agents = useGet<AgentsReply>('/agents');
  const [open, setOpen] = useState<string | null>(null);
  const [old, setOld] = useState(false);
  const failed = keys.error ?? agents.error;
  if (failed) return <Empty title={tr('Подключения не загрузились')} text={failed.message} />;
  if (!keys.data || !agents.data) return <Loading />;
  const [data, info] = [keys.data, agents.data];
  const all = data.keys.filter((k) => k.source === 'agent');
  const gone = all.filter((k) => k.state === 'revoked');
  const list = old ? all : all.filter((k) => k.state !== 'revoked');
  const waiting = info.asks.filter((a) => a.state === 'waiting');
  const chosen = all.find((k) => k.id === open);
  const button = <button type="button" className="btn primary" onClick={() => setOpen('new')}><Plus size={16} /> {tr('Подключить')}</button>;
  return (
    <>
      {all.length ? (
        <>
          <div className="api-top"><p className="hint">{tr('Агент работает от имени человека и может только то, что ему разрешили. Каждое изменение видно ниже, и его можно вернуть.')}</p>{button}</div>
          {waiting.length > 0 && (
            <section className="agent-asks">
              <h2>{tr('Ждут вашего решения')}</h2>
              <div className="panel">
                {waiting.map((a) => (
                  <Link key={a.id} className="plain-row api-key" href={`/settings/agents/ask/${a.id}`}>
                    <Hand size={18} />
                    <span><b>{a.title}</b><small>{tr('{name}, {when}', { name: a.agent, when: when(a.createdAt) })}</small>{a.note && <small>{a.note}</small>}</span>
                    <ChevronRight size={16} />
                  </Link>
                ))}
              </div>
            </section>
          )}
          {list.length > 0 && (
            <div className="panel">
              {list.map((k) => (
                <button key={k.id} type="button" className="plain-row api-key" onClick={() => setOpen(k.id)}>
                  <span>
                    <b>{k.name}</b>
                    <small><Through k={k} info={info} />. {k.agent ? tr('Сотрудник-агент {name}', { name: d.user(k.userId)?.name ?? '' }) : k.userId === me.id ? tr('От вашего имени') : tr('От имени: {name}', { name: d.user(k.userId)?.name ?? '' })}{k.ownerId !== me.id && k.agent && <>, {tr('отвечает {name}', { name: d.user(k.ownerId)?.name ?? '' })}</>}</small>
                    <small>{agentText(k.rights, data.scopes)}</small>
                  </span>
                  <span className="api-side"><KeyState k={k} /><small>{k.seenAt ? tr('Обращался {when}', { when: when(k.seenAt) }) : tr('Ещё не обращался')}</small></span>
                  <ChevronRight size={16} />
                </button>
              ))}
            </div>
          )}
          {gone.length > 0 && <div className="below"><Toggle on={old} onChange={setOld}>{tr('Показать отозванные: {n}', { n: gone.length })}</Toggle></div>}
          <div className="settings-parts agent-rules"><ChoiceGroupList group="ai" title={tr('Правила для агентов')} /></div>
          <section className="agent-log"><h2>{tr('Что изменили агенты')}</h2><Changes /></section>
        </>
      ) : (
        <div className="agent-empty">
          <h2>{tr('Поручите настройку и рутину ИИ-агенту')}</h2>
          <p>{tr('Подключите Claude, ChatGPT или другую программу и просите обычными словами. Агент посмотрит, что уже есть, соберёт недостающее, проверит прогоном и оставит черновик. Всё, что он сделал, видно здесь и возвращается одной кнопкой.')}</p>
          {button}
          <Examples />
        </div>
      )}
      {open === 'new' && <Connect info={info} data={data} onClose={() => setOpen(null)} />}
      {chosen && <Connection key={chosen.id} k={chosen} info={info} data={data} onClose={() => setOpen(null)} />}
    </>
  );
}

export default function Agents() {
  return (
    <div className="api agents">
      <Switch>
        <Route path="/settings/agents/ask/:id">{({ id }) => <Ask key={id} id={id} />}</Route>
        <Route><List /></Route>
      </Switch>
    </div>
  );
}
