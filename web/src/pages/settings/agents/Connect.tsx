import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import type { AgentsReply } from '@crm/shared/agent';
import { tr } from '@crm/shared/i18n';
import type { KeyRights } from '@crm/shared/operations';
import { api, useSend } from '../../../app/api';
import { Dialog, Radios, Segmented } from '../../../ui/kit';
import { TermField, Who, yearAhead } from '../api/KeyDialog';
import { Code, Copy, FieldError, Note, type KeysReply } from '../api/parts';
import { EXAMPLES, PROGRAMS, type Program } from './guide';
import { rightsFor, unfinished } from './Full';
import { AgentRights, startRights } from './Rights';

/** Адрес, который вставляют в программу. */
export function Address({ url }: { url: string }) {
  return <div className="agent-url"><code>{url}</code><Copy text={url} label={tr('Скопировать адрес')} /></div>;
}
const Request = ({ text }: { text: string }) => <div className="agent-url"><p>{text}</p><Copy text={text} /></div>;
const claudeCommand = (url: string, token?: string) => `claude mcp add --transport http --scope user crm ${url}${token ? ` --header "Authorization: Bearer ${token}"` : ''}`;
const config = (url: string, token: string) => JSON.stringify({ mcpServers: { crm: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);

function KeyForm({ data, onMade }: { data: KeysReply; onMade: (token: string) => void }) {
  const [name, setName] = useState('');
  const [agentId, setAgentId] = useState<string | null | undefined>(null);
  const [rights, setRights] = useState<KeyRights>(startRights);
  const [expiresAt, setExpiresAt] = useState<string | null>(yearAhead);
  const save = useSend(() => api.post<{ token: string }>('/keys', { name, rights: rightsFor(rights, !agentId), expiresAt, agentId, source: 'agent' }), { refresh: ['/keys', '/agents'], onDone: (r) => onMade(r.token) });
  const error = (k: string) => <FieldError fields={save.error?.fields} k={k} />;
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <label className="input-field"><span>{tr('Название подключения')}</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('Например, Claude на ноутбуке')} />{error('name')}</label>
      <div className="input-field"><span>{tr('От чьего имени работает')}</span><Who data={data} value={agentId} onChange={setAgentId} hints={WHO_HINTS()} /></div>
      <AgentRights rights={rights} scopes={data.scopes} extras={data.extras} own={!agentId} onChange={setRights} />
      <div className="input-field"><span>{rights.full ? tr('Срок самого подключения') : tr('Срок⟨сколько действует⟩')}</span><TermField value={expiresAt} year onChange={setExpiresAt} />{error('expiresAt')}</div>
      <div className="dialog-actions"><button className="btn primary" disabled={!name.trim() || save.isPending || agentId === undefined || expiresAt === '' || unfinished(rights)}>{tr('Создать ключ')}</button></div>
    </form>
  );
}
export const WHO_HINTS = () => ({ me: tr('Может только то, что можете вы. В истории видно, что это сделал ваш агент'), agent: tr('Своё имя, роли и задачи: он получает работу, как сотрудник') });

export function Connect({ info, data, onClose }: { info: AgentsReply; data: KeysReply; onClose: () => void }) {
  const [program, setProgram] = useState<Program>('claude');
  const [way, setWay] = useState<'login' | 'key'>('login');
  const [token, setToken] = useState<string | null>(null);
  const p = PROGRAMS[program];
  const keys = !p.cloud;
  const pick = (x: Program) => {
    setProgram(x);
    setToken(null);
    setWay('login');
  };
  return (
    <Dialog side open onOpenChange={(o) => !o && onClose()} title={tr('Подключить агента')}>
      <div className="api-card agent-card">
        <Radios label={tr('Программа⟨которую подключают⟩')} value={program} onChange={pick} options={(Object.keys(PROGRAMS) as Program[]).map((id) => ({ value: id, label: tr(PROGRAMS[id].name), hint: tr(PROGRAMS[id].about) }))} />
        {p.cloud && !info.reachable && <Note kind="warn">{tr('{name} подключается к CRM из интернета, а ваш адрес {url} оттуда не открывается. Нужен домен с https. Пока его нет, подойдёт Claude Code на этом компьютере.', { name: p.name, url: info.url })}</Note>}
        {keys && <Segmented label={tr('Способ входа')} value={way} onChange={(w) => { setWay(w); setToken(null); }} options={[{ value: 'login', label: tr('Войти через CRM') }, { value: 'key', label: tr('По ключу') }]} />}
        {way === 'key' && !token ? <KeyForm data={data} onMade={setToken} /> : (
          <>
            {token && <Note kind="warn">{tr('Скопируйте сейчас: больше CRM этот ключ не покажет.')}</Note>}
            {program !== 'code' && <Address url={info.url} />}
            {way === 'login' ? (
              <ol className="agent-steps">
                {p.steps.map((s, i) => (
                  <li key={s}>
                    <span>{tr(s)}</span>
                    {program === 'code' && <Code text={i ? 'claude mcp login crm' : claudeCommand(info.url)} label={tr('Команда')} />}
                  </li>
                ))}
              </ol>
            ) : program === 'code' ? <Code text={claudeCommand(info.url, token!)} label={tr('Команда')} /> : (
              <>
                <Code text={config(info.url, token!)} label={tr('Настройка программы')} />
                <p className="hint">{tr('Если программа спрашивает заголовок отдельно: имя Authorization, значение Bearer и ключ через пробел.')}</p>
              </>
            )}
            {way === 'login' && p.note && <p className="hint">{tr(p.note)}</p>}
            {way === 'login' && p.first && <a className="btn primary" href={p.first} target="_blank" rel="noreferrer"><ExternalLink size={15} /> {tr('Открыть {name}', { name: p.name })}</a>}
            <div className="input-field">
              <span>{tr('Проверьте первой просьбой')}</span>
              <Request text={tr(EXAMPLES[4].text)} />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
