import { useState } from 'react';
import type { AgentsReply } from '@crm/shared/agent';
import { tr } from '@crm/shared/i18n';
import { RATE_DEFAULT, type KeyRights, type KeyView } from '@crm/shared/operations';
import { api, useSend } from '../../../app/api';
import { useDirectory, useMe } from '../../../app/session';
import { useUnsaved } from '../../../app/leave';
import { ConfirmButton, Dialog, NumberField } from '../../../ui/kit';
import { TermField } from '../api/KeyDialog';
import { day, FieldError, KeyState, Note, when, type KeysReply } from '../api/parts';
import { Changes } from './Changes';
import { unfinished } from './Full';
import { AgentRights, agentText } from './Rights';

/** Через что подключено: программа, которая вошла сама, или ключ. */
export function Through({ k, info }: { k: KeyView; info: AgentsReply }) {
  const p = info.programs[k.id];
  if (!p) return <>{tr('По ключу')} <code>{k.hint}…</code></>;
  return <>{p.site ? tr('Вход через CRM: {name}, {site}', { name: p.name, site: p.site }) : tr('Вход через CRM: {name}', { name: p.name })}{p.asleep && k.state === 'active' && <>. {tr('Срок входа вышел, программа попросит войти снова')}</>}</>;
}

export function Connection({ k, info, data, onClose }: { k: KeyView; info: AgentsReply; data: KeysReply; onClose: () => void }) {
  const me = useMe();
  const d = useDirectory();
  const [name, setName] = useState(k.name);
  const [rights, setRights] = useState<KeyRights>(k.rights);
  const [expiresAt, setExpiresAt] = useState<string | null>(k.expiresAt);
  const [rate, setRate] = useState(k.rate || RATE_DEFAULT);
  const mine = k.ownerId === me.id && k.state !== 'revoked';
  const again = { refresh: ['/keys', '/agents'] };
  const save = useSend(() => api.patch(`/keys/${k.id}`, { name, rights, rate, ...(expiresAt !== k.expiresAt ? { expiresAt } : {}) }), { ...again, done: tr('Сохранено. Действует со следующего обращения'), onDone: onClose });
  const revoke = useSend(() => api.post(`/keys/${k.id}/revoke`), { ...again, done: tr('Подключение отозвано'), onDone: onClose });
  const take = useSend(() => api.patch(`/keys/${k.id}`, { takeOver: true }), { ...again, done: tr('Теперь за подключение отвечаете вы') });
  const error = (f: string) => <FieldError fields={save.error?.fields} k={f} />;
  const changed = name !== k.name || rate !== k.rate || expiresAt !== k.expiresAt || JSON.stringify(rights) !== JSON.stringify(k.rights);
  useUnsaved(changed);
  const stop = k.state !== 'revoked' && k.mayChange && (
    <ConfirmButton title={tr('Отозвать «{name}»?', { name: k.name })} text={tr('Программа сразу потеряет доступ. Сделанное останется, вернуть его можно по списку изменений.')} confirm={tr('Отозвать')} disabled={revoke.isPending} onConfirm={() => revoke.mutate()}>{tr('Отозвать')}</ConfirmButton>
  );
  return (
    <Dialog side open onOpenChange={(o) => !o && onClose()} title={k.name}>
      <div className="api-card agent-card">
        <div className="api-facts">
          <div className="row"><KeyState k={k} /></div>
          {k.why && <Note kind="danger">{k.why}</Note>}
          <p className="hint">
            <Through k={k} info={info} />. {k.agent ? tr('Работает сотрудник-агент {name}.', { name: d.user(k.userId)?.name ?? '' }) : k.userId === me.id ? tr('Работает от вашего имени.') : tr('Работает от имени: {name}.', { name: d.user(k.userId)?.name ?? '' })}{' '}
            {tr('Создано {when}.', { when: when(k.createdAt) })} {k.seenAt ? tr('Последнее обращение {when}.', { when: when(k.seenAt) }) : tr('Обращений ещё не было.')}
          </p>
        </div>
        {mine ? (
          <form className="form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <label className="input-field"><span>{tr('Название')}</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} />{error('name')}</label>
            <AgentRights rights={rights} scopes={data.scopes} extras={data.extras} own={k.userId === me.id} onChange={setRights} />
            <div className="input-field"><span>{rights.full ? tr('Срок самого подключения') : tr('Срок⟨сколько действует⟩')}</span><TermField value={expiresAt} onChange={setExpiresAt} />{error('expiresAt')}</div>
            <div className="input-field"><span>{tr('Обращений в минуту, не больше')}</span><NumberField label={tr('Обращений в минуту, не больше')} value={rate} max={10_000} onChange={setRate} />{error('rate')}</div>
            <div className="dialog-actions spread">{stop}<button className="btn primary" disabled={!changed || !name.trim() || expiresAt === '' || unfinished(rights) || save.isPending}>{tr('Сохранить')}</button></div>
          </form>
        ) : (
          <>
            <dl className="facts-list">
              <div><dt>{tr('Что может')}</dt><dd>{agentText(k.rights, data.scopes)}</dd></div>
              {k.ownerId !== me.id && <div><dt>{tr('Отвечает')}</dt><dd>{d.user(k.ownerId)?.name}</dd></div>}
              {k.expiresAt && <div><dt>{tr('Действует до')}</dt><dd>{day(k.expiresAt)}</dd></div>}
            </dl>
            <div className="row wrap">
              {k.agent && k.ownerId !== me.id && k.state !== 'revoked' && <button type="button" className="btn" disabled={take.isPending} onClick={() => take.mutate()}>{tr('Отвечать буду я')}</button>}
              {stop}
            </div>
          </>
        )}
        <section className="agent-log">
          <h3>{tr('Что изменил')}</h3>
          <Changes keyId={k.id} />
        </section>
      </div>
    </Dialog>
  );
}
