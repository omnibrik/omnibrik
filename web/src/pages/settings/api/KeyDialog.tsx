import { Plus } from 'lucide-react';
import { useState } from 'react';
import { tr } from '@crm/shared/i18n';
import { EXTRA_IDS, EXTRAS, noRights, RATE_DEFAULT, type Extra, type KeyRights, type KeyView } from '@crm/shared/operations';
import { LAST_DAY } from '@crm/shared/zone';
import { api, useSend } from '../../../app/api';
import { useCan, useDirectory, useMe } from '../../../app/session';
import { Chips, ConfirmButton, Dialog, NumberField, Radios, Select, Toggle } from '../../../ui/kit';
import { day, FieldError, isEmpty, KeyState, Note, RightsEditor, rightsText, when, type KeysReply } from './parts';

function NewAgent({ roles, onMade }: { roles: string[]; onMade: (id: string) => void }) {
  const d = useDirectory();
  const [name, setName] = useState('');
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const make = useSend(() => api.post<{ id: string }>('/keys/agents', { name, roleIds }), { refresh: ['/keys', '/directory', '/users'], done: tr('Агент создан'), onDone: (r) => onMade(r.id) });
  return (
    <div className="api-agent">
      <label className="input-field"><span>{tr('Имя агента')}</span><input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('Например, Помощник отдела продаж')} /><FieldError fields={make.error?.fields} k="name" /></label>
      <div className="input-field">
        <span>{tr('Роли')}</span>
        <Chips options={d.roles.filter((r) => roles.includes(r.id)).map((r) => ({ value: r.id, label: r.name, color: r.color }))} value={roleIds} onChange={setRoleIds} />
        <small className="hint">{tr('Как у сотрудника: роли решают, что агент видит и какие задачи получает')}</small>
        <FieldError fields={make.error?.fields} k="roleIds" />
      </div>
      <button type="button" className="btn" disabled={!name.trim() || !roleIds.length || make.isPending} onClick={() => make.mutate()}>{tr('Создать агента')}</button>
    </div>
  );
}

/** От чьего имени работать. value: null это сам вошедший, undefined: агента ещё не выбрали. */
export function Who({ data, hints, value, onChange }: { data: KeysReply; hints: { me: string; agent: string }; value: string | null | undefined; onChange: (agentId: string | null | undefined) => void }) {
  const [making, setMaking] = useState(!data.agents.length);
  const first = data.agents[0]?.id;
  return (
    <Radios label={tr('От чьего имени он работает')} value={value === null ? 'me' : 'agent'} onChange={(w) => onChange(w === 'me' ? null : making ? undefined : first)}
      options={[{ value: 'me', label: tr('От моего'), hint: hints.me }, { value: 'agent', label: tr('От отдельного сотрудника-агента'), hint: hints.agent }]}
      extra={{
        agent: (
          <>
            {data.agents.length > 0 && !making && (
              <>
                <Select label={tr('Агент')} value={value ?? null} options={data.agents.map((a) => ({ value: a.id, label: a.name }))} onChange={onChange} />
                <button type="button" className="add" onClick={() => { setMaking(true); onChange(undefined); }}><Plus size={15} /> {tr('Новый агент')}</button>
              </>
            )}
            {making && <NewAgent roles={data.roles} onMade={(id) => { onChange(id); setMaking(false); }} />}
            {making && data.agents.length > 0 && <button type="button" className="link" onClick={() => { setMaking(false); onChange(first); }}>{tr('Выбрать готового')}</button>}
          </>
        ),
      }} />
  );
}

type Term = 'never' | '30' | '90' | '365' | 'date';
const dateOf = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};
/** Срок ключа или подключения. value: null без срока, пусто: дату ещё не выбрали. */
export function TermField({ value, year, onChange }: { value: string | null; /** Срок только что поставлен по умолчанию: год. */ year?: boolean; onChange: (iso: string | null) => void }) {
  const [term, setTerm] = useState<Term>(year ? '365' : value ? 'date' : 'never');
  const [date, setDate] = useState(value ? dateOf(value) : '');
  const pick = (t: Term, day: string) => {
    setTerm(t);
    setDate(day);
    onChange(t === 'never' ? null : t === 'date' ? (value && dateOf(value) === day ? value : day && new Date(`${day}T23:59:59`).toISOString()) : new Date(Date.now() + Number(t) * 86_400_000).toISOString());
  };
  return (
    <div className="pair">
      <Select label={tr('Срок⟨ключа⟩')} value={term} onChange={(t) => pick(t, date)} options={[
        { value: '30', label: tr('30 дней') }, { value: '90', label: tr('90 дней') }, { value: '365', label: tr('Год') }, { value: 'date', label: tr('До даты') }, { value: 'never', label: tr('Без срока') },
      ]} />
      {term === 'date' && <input type="date" max={LAST_DAY} className="input" aria-label={tr('Действует до')} value={date} onChange={(e) => pick('date', e.target.value)} />}
    </div>
  );
}
/** Новый ключ живёт год, пока человек не выбрал другое. */
export const yearAhead = (): string => new Date(Date.now() + 365 * 86_400_000).toISOString();
const CAP_OF: Partial<Record<Extra, 'personal' | 'roles' | 'code'>> = { personal: 'personal', roles: 'roles', code: 'code' };

export function KeyDialog({ data, k, onClose, onToken }: { data: KeysReply; k: KeyView | null; onClose: () => void; onToken: (token: string) => void }) {
  const me = useMe();
  const d = useDirectory();
  const caps = { personal: useCan('personal'), roles: useCan('roles'), code: useCan('code') };
  const [name, setName] = useState(k?.name ?? '');
  const [agentId, setAgentId] = useState<string | null | undefined>(null);
  const [rights, setRights] = useState<KeyRights>(k?.rights ?? noRights());
  const [expiresAt, setExpiresAt] = useState<string | null>(() => (k ? k.expiresAt : yearAhead()));
  const [ips, setIps] = useState(k?.ips.join('\n') ?? '');
  const [rate, setRate] = useState(k?.rate ?? RATE_DEFAULT);

  const owner = !k || k.ownerId === me.id;
  const body = { name, rights, ips: ips.split(/[\s,;]+/).filter(Boolean), rate };
  const save = useSend(
    () => (k ? api.patch<{ token?: string }>(`/keys/${k.id}`, { ...body, ...(expiresAt !== k.expiresAt ? { expiresAt } : {}) }) : api.post<{ token?: string }>('/keys', { ...body, expiresAt, agentId })),
    { refresh: ['/keys'], onDone: (r) => (r.token ? onToken(r.token) : onClose()), ...(k ? { done: tr('Сохранено') } : {}) },
  );
  const revoke = useSend(() => api.post(`/keys/${k!.id}/revoke`), { refresh: ['/keys'], done: tr('Ключ отозван'), onDone: onClose });
  const take = useSend(() => api.patch(`/keys/${k!.id}`, { takeOver: true }), { refresh: ['/keys'], done: tr('Теперь за ключ отвечаете вы') });
  const error = (f: string) => <FieldError fields={save.error?.fields} k={f} />;
  const bothLimits = agentId !== null || k?.agent ? tr('Сверх ролей агента ключ не получит ничего.') : tr('Сверх ваших собственных прав ключ не получит ничего.');
  const extras = EXTRA_IDS.filter((x) => rights.extras.includes(x) || (data.extras.includes(x) && (!CAP_OF[x] || caps[CAP_OF[x]])));

  const facts = k && (
    <div className="api-facts">
      <div className="row"><KeyState k={k} /><code>{k.hint}…</code></div>
      {k.why && <Note kind="danger">{k.why}</Note>}
      <p className="hint">
        {k.agent ? tr('Работает агент {name}.', { name: d.user(k.userId)?.name ?? '' }) : tr('Работает от имени: {name}.', { name: d.user(k.userId)?.name ?? '' })} {tr('Создан {when}.', { when: when(k.createdAt) })}{' '}
        {k.seenAt ? (k.seenIp ? tr('Последний запрос {when} с адреса {ip}.', { when: when(k.seenAt), ip: k.seenIp }) : tr('Последний запрос {when}.', { when: when(k.seenAt) })) : tr('Запросов ещё не было.')}
      </p>
    </div>
  );
  const stop = k && k.state !== 'revoked' && k.mayChange && (
    <ConfirmButton title={tr('Отозвать «{name}»?', { name: k.name })} text={tr('Программа с этим ключом сразу потеряет доступ. Вернуть ключ нельзя, только создать новый.')} confirm={tr('Отозвать ключ')} disabled={revoke.isPending} onConfirm={() => revoke.mutate()}>{tr('Отозвать ключ')}</ConfirmButton>
  );
  if (k && (!owner || k.state === 'revoked')) {
    return (
      <Dialog side open onOpenChange={(o) => !o && onClose()} title={k.name}>
        <div className="api-card">
          {facts}
          <dl className="facts-list">
            <div><dt>{tr('Что может')}</dt><dd>{rightsText(k.rights, data.scopes)}</dd></div>
            {k.rights.extras.length > 0 && <div><dt>{tr('Отдельные разрешения')}</dt><dd>{k.rights.extras.map((x) => tr(EXTRAS[x].name)).join(', ')}</dd></div>}
            {!owner && <div><dt>{tr('Отвечает')}</dt><dd>{d.user(k.ownerId)?.name}</dd></div>}
            {k.expiresAt && <div><dt>{tr('Действует до')}</dt><dd>{day(k.expiresAt)}</dd></div>}
          </dl>
          {k.state !== 'revoked' && !owner && <p className="hint">{k.agent ? tr('Чтобы менять этот ключ, возьмите его под свою ответственность.') : tr('Это личный ключ другого сотрудника: его можно только отозвать.')}</p>}
          <div className="row wrap">
            {k.agent && !owner && k.state !== 'revoked' && <button type="button" className="btn" disabled={take.isPending} onClick={() => take.mutate()}>{tr('Отвечать буду я')}</button>}
            {stop}
          </div>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog side open onOpenChange={(o) => !o && onClose()} title={k ? k.name : tr('Новый ключ')}>
      <form className="form api-card" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {facts}
        <label className="input-field"><span>{tr('Для чего ключ')}</span><input className="input" autoFocus={!k} value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('Например, Заявки с сайта')} />{error('name')}</label>
        {!k && (
          <div className="input-field">
            <span>{tr('От чьего имени он работает')}</span>
            <Who data={data} value={agentId} onChange={setAgentId} hints={{ me: tr('В истории и журнале будете вы. Для своих программ и сайта'), agent: tr('У него своё имя и роли, и видно, что сделал именно он') }} />
          </div>
        )}
        <div className="input-field">
          <span>{tr('Что разрешено')}</span>
          <small className="hint">{bothLimits}</small>
          <RightsEditor rights={rights} scopes={data.scopes} onChange={setRights} />
          {error('rights')}
        </div>
        <div className="input-field">
          <span>{tr('Отдельные разрешения')}</span>
          <div className="api-extras">
            {extras.map((x) => (
              <Toggle key={x} on={rights.extras.includes(x)} onChange={(on) => setRights({ ...rights, extras: on ? [...rights.extras, x] : rights.extras.filter((y) => y !== x) })}>
                {tr(EXTRAS[x].name)}<small>{tr(EXTRAS[x].about)}</small>
              </Toggle>
            ))}
          </div>
          {rights.extras.length > 0 && <Note kind="warn">{tr('Давайте эти разрешения только программам, которым доверяете: ключ может попасть в чужие руки.')}</Note>}
        </div>
        <div className="input-field">
          <span>{tr('Срок⟨ключа⟩')}</span>
          <TermField value={expiresAt} year={!k} onChange={setExpiresAt} />
          {error('expiresAt')}
        </div>
        <label className="input-field">
          <span>{tr('С каких адресов сети')}</span>
          <textarea className="input" rows={2} spellCheck={false} value={ips} onChange={(e) => setIps(e.target.value)} placeholder="203.0.113.7" />
          <small className="hint">{tr('Адреса или сети, каждый с новой строки. Пусто: с любых. С остальных ключ работать не будет.')}</small>
          {error('ips')}
        </label>
        <div className="input-field">
          <span>{tr('Запросов в минуту')}</span>
          <NumberField label={tr('Запросов в минуту')} value={rate} max={10_000} onChange={setRate} />
          {error('rate')}
        </div>
        {isEmpty(rights, data.scopes) && <p className="hint">{tr('Разделы не выбраны. С таким ключом можно только проверить связь.')}</p>}
        <div className="dialog-actions spread">
          {stop}
          <button className="btn primary" disabled={!name.trim() || save.isPending || expiresAt === '' || agentId === undefined}>{k ? tr('Сохранить') : tr('Создать ключ')}</button>
        </div>
      </form>
    </Dialog>
  );
}
