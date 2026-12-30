// «Агент просит доступ»: программа с ИИ открывает эту страницу, человек решает, что ей можно.
import { useEffect, useState } from 'react';
import type { AgentConsent } from '@crm/shared/agent';
import { tr } from '@crm/shared/i18n';
import type { KeyRights } from '@crm/shared/operations';
import { api, useGet, useSend } from '../../app/api';
import { BrandMark } from '../../app/brand';
import { useMe } from '../../app/session';
import { Empty, Loading } from '../../ui/kit';
import '../settings/api/api.css';
import '../settings/agents/agents.css';
import { WHO_HINTS } from '../settings/agents/Connect';
import { rightsFor, unfinished } from '../settings/agents/Full';
import { AgentRights, startRights } from '../settings/agents/Rights';
import { TermField, Who, yearAhead } from '../settings/api/KeyDialog';
import { FieldError, Note, type KeysReply } from '../settings/api/parts';

function Form({ ask, query }: { ask: Extract<AgentConsent, { ok: true }>; query: Record<string, string> }) {
  const me = useMe();
  const { program, known } = ask;
  const { data } = useGet<KeysReply>('/keys');
  const [name, setName] = useState(known?.name ?? program.name);
  const [agentId, setAgentId] = useState<string | null | undefined>(null);
  const [rights, setRights] = useState<KeyRights>(known?.rights ?? startRights());
  const [expiresAt, setExpiresAt] = useState<string | null>(yearAhead);
  // Код живёт минуту, поэтому возвращаемся в программу сразу.
  const leave = (r: { to: string }) => location.replace(r.to);
  const allow = useSend(() => api.post<{ to: string }>('/oauth/allow', { query, name, rights: rightsFor(rights, !agentId), agentId, expiresAt }), { onDone: leave });
  const deny = useSend(() => api.post<{ to: string }>('/oauth/deny', { query }), { onDone: leave });
  if (!data) return <Loading />;
  const busy = allow.isPending || deny.isPending || allow.isSuccess || deny.isSuccess;
  const error = (k: string) => <FieldError fields={allow.error?.fields} k={k} />;
  return (
    <form className="consent-card api-card" onSubmit={(e) => { e.preventDefault(); allow.mutate(); }}>
      <BrandMark big />
      <div>
        <h1>{tr('«{name}» просит доступ к CRM', { name: program.name })}</h1>
        <p className="hint">{tr('Вы вошли как {name}. Программа сможет только то, что вы разрешите ниже, и никогда больше, чем можете вы сами.', { name: me.name })}</p>
      </div>
      <dl className="facts-list">
        <div><dt>{tr('Программа⟨которую подключают⟩')}</dt><dd>{program.site ? tr('{name}, её описание лежит на {site}', { name: program.name, site: program.site }) : tr('{name}. Так она назвала себя сама, CRM это не проверяла', { name: program.name })}</dd></div>
        <div><dt>{tr('Доступ получит')}</dt><dd>{program.returns}</dd></div>
      </dl>
      {program.local
        ? <Note kind="warn">{tr('Ответ уйдёт программе на этом компьютере. Разрешайте, только если вы сами только что начали подключение.')}</Note>
        : <Note kind="warn">{tr('Проверьте адрес {host}: он должен принадлежать программе, которую вы подключаете.', { host: program.returns })}</Note>}
      {known && <p className="hint">{tr('Эта программа уже подключена. Разрешения ниже заменят прежние.')}</p>}
      <label className="input-field"><span>{tr('Название подключения')}</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} />{error('name')}</label>
      <div className="input-field"><span>{tr('От чьего имени работает')}</span><Who data={data} value={agentId} onChange={setAgentId} hints={WHO_HINTS()} /></div>
      <AgentRights rights={rights} scopes={data.scopes} extras={data.extras} own={!agentId} onChange={setRights} />
      <div className="input-field"><span>{rights.full ? tr('Срок самого подключения') : tr('Срок⟨сколько действует⟩')}</span><TermField value={expiresAt} year onChange={setExpiresAt} />{error('expiresAt')}</div>
      <div className="consent-buttons">
        <button type="button" className="btn" disabled={busy} onClick={() => deny.mutate()}>{tr('Отказать⟨в доступе⟩')}</button>
        <button className="btn primary" disabled={busy || !name.trim() || agentId === undefined || expiresAt === '' || unfinished(rights)}>{busy ? tr('Возвращаемся в программу…') : tr('Разрешить')}</button>
      </div>
      <small className="hint">{tr('Изменить или отозвать доступ можно в любой момент: «Настройки», «ИИ-агенты».')}</small>
    </form>
  );
}

export default function Authorize() {
  // Меню здесь нет, а тему ставит оно.
  useEffect(() => {
    document.documentElement.dataset.theme = localStorage.getItem('crm-theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  }, []);
  const [query] = useState(() => Object.fromEntries(new URLSearchParams(location.search)));
  const { data, error } = useGet<AgentConsent>(`/oauth/ask?${new URLSearchParams(query)}`, { staleTime: Infinity, refetchOnWindowFocus: false });
  if (error) return <main className="consent"><Empty title={tr('Просьба не открылась')} text={error.message} /></main>;
  if (!data) return <Loading />;
  if (!data.ok) {
    return <main className="consent"><Empty title={tr('Подключить не получилось')} text={data.text}>{data.back && <a className="btn" href={data.back}>{tr('Вернуться в программу')}</a>}</Empty></main>;
  }
  if (!data.may) return <main className="consent"><Empty title={tr('Подключить агента вы не можете')} text={tr('Для этого нужно право «Подключать ИИ-агентов». Попросите администратора.')} /></main>;
  return <main className="consent"><Form ask={data} query={query} /></main>;
}
