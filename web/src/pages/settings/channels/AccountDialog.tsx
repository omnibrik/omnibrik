// Подключение канала: инструкция по шагам с полями прямо в ней, кому открыто и, если это обычный аккаунт, как через него можно писать.
import { ExternalLink, TriangleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { usualRules, type AccountView, type ChannelsPage, type ConnectField, type GuideStep } from '@crm/shared/talk';
import { api, useSend } from '../../../app/api';
import { useDirectory } from '../../../app/session';
import { Chips, ConfirmButton, Dialog, NumberField, Picker, Select, Toggle } from '../../../ui/kit';
import { Copy } from '../api/parts';

const REFRESH = ['/channels', '/inbox/channels', '/inbox'];
export function AccountDialog({ channel, account, onClose, onSaved }: { channel: ChannelsPage['channels'][number]; account: AccountView | null; onClose: () => void; onSaved: (id: string, ready: boolean) => void }) {
  const d = useDirectory();
  // Новому подключению хватает названия канала, а выбор из одного варианта уже сделан.
  const [name, setName] = useState(account?.name ?? channel.name);
  const [data, setData] = useState<Record<string, string>>(() => account?.data ?? Object.fromEntries(channel.fields.flatMap((f) => (f.options?.length === 1 && f.required ? [[f.id, f.options[0].value]] : []))));
  const [guide, setGuide] = useState(account?.status !== 'ok');
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [rules, setRules] = useState(() => { const { roleIds, teamIds, first, firstDaily, robots, perMinute, reads } = account ?? usualRules(); return { roleIds, teamIds, first, firstDaily, robots, perMinute, reads }; });
  const [closed, setClosed] = useState(rules.roleIds.length + rules.teamIds.length > 0);
  const id = account?.id ?? null;
  const set = (p: Partial<typeof rules>) => setRules({ ...rules, ...p });
  const typed = Object.fromEntries(Object.entries(secrets).filter(([, v]) => v.trim()));
  const body = { name: name.trim(), ...(channel.connects ? { data, ...(Object.keys(typed).length || !id ? { secrets: typed } : {}) } : {}), ...rules, ...(closed ? {} : { roleIds: [], teamIds: [] }) };
  const save = useSend(() => (id ? api.patch<{ id?: string }>(`/channels/accounts/${id}`, body) : api.post<{ id?: string }>('/channels/accounts', { ...body, channel: channel.id, ...(account ? { account: account.account } : {}) })), {
    refresh: REFRESH, done: tr('Сохранено'), onDone: (r) => onSaved(id ?? r.id!, channel.fields.every((f) => !f.secret || !f.required || typed[f.id] || account?.secrets.includes(f.id))),
  });
  const off = useSend(() => api.del(`/channels/accounts/${id}`), { refresh: REFRESH, done: tr('Подключение отключено'), onDone: onClose });
  const fields = save.error?.fields ?? {};
  const line = (key: string) => fields[key] && <small className="form-error" role="alert">{fields[key]}</small>;
  const input = (f: ConnectField) => {
    const kept = !!f.secret && !!account?.secrets.includes(f.id);
    const title = <span>{f.required ? f.name : tr('{name}, если нужно', { name: f.name })}</span>;
    const more = <>{f.hint && <small className="hint">{f.hint}</small>}{line(f.id)}</>;
    if (f.options) {
      return (
        <div key={f.id} className="input-field">
          {title}
          {f.options.length ? <Select label={f.name} value={data[f.id] ?? null} options={f.options} onChange={(v) => setData({ ...data, [f.id]: v })} /> : <small className="hint">{tr('Выбирать пока не из чего')}</small>}
          {more}
        </div>
      );
    }
    return (
      <label key={f.id} className="input-field">
        {title}
        <input className="input" type={f.secret ? 'password' : 'text'} autoComplete={f.secret ? 'new-password' : 'off'} spellCheck={false} required={!!f.required && !kept} placeholder={kept ? tr('Оставить прежний') : ''} value={(f.secret ? secrets : data)[f.id] ?? ''} aria-invalid={!!fields[f.id] || undefined}
          onChange={(e) => (f.secret ? setSecrets({ ...secrets, [f.id]: e.target.value }) : setData({ ...data, [f.id]: e.target.value }))} />
        {more}
      </label>
    );
  };
  const steps = guide ? channel.guide : [];
  const placed = new Set(steps.flatMap((s) => s.fields ?? []));
  const step = (s: GuideStep) => (
    <li key={s.title}>
      <h3>{s.title}</h3>
      {s.text.map((x) => <p key={x}>{x}</p>)}
      {s.link && (s.link.url.startsWith('/') ? <Link className="link" href={s.link.url}>{s.link.name}</Link> : <a className="link" href={s.link.url} target="_blank" rel="noreferrer">{s.link.name} <ExternalLink size={14} /></a>)}
      {s.copy?.map((c) => <div key={c.name} className="channel-copy"><span>{c.name}</span><code>{c.value}</code><Copy text={c.value} /></div>)}
      {s.fields?.flatMap((id) => channel.fields.find((f) => f.id === id) ?? []).map(input)}
    </li>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={account ? account.name : tr('Подключить: {name}', { name: channel.name })} about={channel.note ? tr('{name}, {note}', { name: channel.name, note: channel.note }) : undefined}>
      <form className="mail" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}>
        <label className="input-field"><span>{tr('Название для сотрудников')}</span><input className="input" autoFocus={!account} required maxLength={80} placeholder={tr('Например, Отдел продаж')} value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!fields.name || undefined} />{line('name')}</label>
        {steps.length > 0 && <ol className="channel-steps">{steps.map(step)}</ol>}
        {channel.fields.filter((f) => !placed.has(f.id)).map(input)}
        {channel.fields.some((f) => f.secret) && <p className="hint">{tr('Ключи хранятся зашифрованными. Посмотреть их потом нельзя, только заменить.')}</p>}
        {channel.guide.length > 0 && !guide && <button type="button" className="link" onClick={() => setGuide(true)}>{tr('Показать инструкцию')}</button>}
        <Toggle on={closed} onChange={setClosed}>{tr('Открыть только выбранным')}</Toggle>
        {closed && (
          <>
            <div className="input-field"><span>{tr('Роли')}</span><Chips options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} value={rules.roleIds} onChange={(roleIds) => set({ roleIds })} />{line('roleIds')}</div>
            <div className="input-field"><span>{tr('Команды')}</span><Picker multiple label={tr('Команды')} placeholder={tr('Не выбраны')} value={rules.teamIds} options={d.teams.map((t) => ({ value: t.id, label: t.name }))} onChange={(teamIds) => set({ teamIds })} />{line('teamIds')}</div>
            <p className="hint">{rules.roleIds.length + rules.teamIds.length ? tr('Переписку этого подключения не увидят даже те, кому открыты все «Входящие». Администратор видит всё.') : tr('Никто не выбран: подключение останется открыто всем, у кого есть «Входящие».')}</p>
          </>
        )}
        {channel.oneByOne && (
          <>
            <p className="mail-warn"><TriangleAlert size={16} /><span>{tr('Это обычный аккаунт. За рассылки и сообщения незнакомым сервис может заблокировать номер навсегда, и вернуть его мы не сможем. Поэтому рассылок здесь нет, а остальное включаете вы.')}</span></p>
            <Toggle on={rules.first} onChange={(first) => set({ first })}>{tr('Сотрудники могут писать первыми')}</Toggle>
            {rules.first && <div className="input-field"><span>{tr('Скольким новым людям за сутки')}</span><NumberField label={tr('Скольким новым людям за сутки')} min={1} max={1000} value={rules.firstDaily} onChange={(firstDaily) => set({ firstDaily })} />{line('firstDaily')}</div>}
            <Toggle on={rules.robots} onChange={(robots) => set({ robots })}>{tr('Процессы и ИИ-агенты могут отвечать')}</Toggle>
            {rules.robots && <p className="hint">{tr('Только по одному и только тем, кто писал сюда за последние сутки.')}</p>}
            <div className="input-field">
              <span>{tr('Сколько сообщений в минуту считать обычным')}</span>
              <NumberField label={tr('Сообщений в минуту')} min={1} max={1000} value={rules.perMinute} onChange={(perMinute) => set({ perMinute })} />
              <small className="hint">{tr('Уйдёт больше: отправка остановится, а вы получите уведомление. Ответы подождут в очереди.')}</small>
            </div>
          </>
        )}
        {channel.acts.read !== undefined && (
          <div className="input-field">
            <span>{tr('Когда клиент видит, что его прочитали')}</span>
            <Select label={tr('Когда клиент видит, что его прочитали')} value={rules.reads} options={[{ value: 'answer', label: tr('Когда ему ответили') }, { value: 'open', label: tr('Когда диалог открыли') }]} onChange={(reads) => set({ reads })} />
          </div>
        )}
        {save.error && !channel.fields.some((f) => fields[f.id]) && !fields.name && <p className="form-error" role="alert">{save.error.message}</p>}
        <div className="dialog-actions">
          {id && <ConfirmButton title={tr('Отключить «{name}»?', { name: account!.name })} text={tr('Сообщения перестанут приходить и уходить, ключи сотрутся. Переписка останется.')} confirm={tr('Отключить')} onConfirm={() => off.mutate()}>{tr('Отключить')}</ConfirmButton>}
          <button className="btn primary" disabled={save.isPending || !name.trim()}>{channel.checks ? tr('Сохранить и проверить') : tr('Сохранить')}</button>
        </div>
        {off.error && <p className="form-error" role="alert">{off.error.message}</p>}
      </form>
    </Dialog>
  );
}
