// Подключение канала: инструкция по шагам с полями прямо в ней, кому открыто и, если это обычный аккаунт, как через него можно писать.
import { BadgeCheck, ExternalLink, Plus, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { tr } from '@crm/shared/i18n';
import { usualRules, type AccountAsk, type AccountView, type ChannelsPage, type ConnectField, type GuideStep } from '@crm/shared/talk';
import { netOf } from '@crm/shared/upgrade/bridges';
import { api, useSend } from '../../../app/api';
import { useDirectory } from '../../../app/session';
import { Chips, ConfirmButton, Dialog, NumberField, Picker, Select, Toggle } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { Copy } from '../api/parts';
import { BotDialog } from '../telegram/BotDialog';
import { Unseen } from './Account';
import { rulesOf } from './nets';

const REFRESH = ['/channels', '/inbox/channels', '/inbox', '/messengers'];
/** Почему подключение не работает. at: поле или шаг, где это исправить. */
interface Why {
  text: string;
  at: string | null;
}
/** onMade: подключение только что завелось. Окно остаётся открытым, пока связь не проверена. asks: аккаунты этого канала, которые уже подключили и осталось подтвердить. */
export function AccountDialog({ channel, account, asks, onClose, onMade }: { channel: ChannelsPage['channels'][number]; account: AccountView | null; asks: AccountAsk[]; onClose: () => void; onMade: (id: string) => void }) {
  const d = useDirectory();
  /** Номер через мост: работает ли он, видно и без проверки, а отключает его карточка, вместе с просьбой посмотреть в телефон. */
  const bridge = netOf(channel.id) !== null;
  const checks = channel.checks && !bridge;
  const form = useRef<HTMLFormElement>(null);
  const [fault, setWhy] = useState<Why | null>(account?.status === 'error' && account.error ? { text: account.error, at: account.errorAt } : null);
  // Пока инструкция открыта, аккаунт подключили с телефона: прежняя причина уже неправда, осталось его подтвердить.
  const waits = account?.status === 'ok' ? [] : asks;
  const why = waits.length ? null : fault;
  // Новому подключению хватает названия канала, а выбор из одного варианта уже сделан.
  const [name, setName] = useState(account?.name ?? channel.name);
  /** Поправлено после ошибки: замечание у поля больше не к месту. */
  const [touched, setTouched] = useState<string[]>([]);
  /** Проверили прямо сейчас, а не когда-то раньше. */
  const [tried, setTried] = useState(false);
  const touch = (key: string) => setTouched((old) => (old.includes(key) ? old : [...old, key]));
  const [data, setData] = useState<Record<string, string>>(() => bridge ? rulesOf(channel.id, account?.data) : account?.data ?? Object.fromEntries(channel.fields.flatMap((f) => (f.options?.length === 1 && f.required ? [[f.id, f.options[0].value]] : []))));
  const [guide, setGuide] = useState(account?.status !== 'ok');
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [rules, setRules] = useState(() => { const { roleIds, teamIds, first, firstDaily, robots, perMinute, reads } = account ?? usualRules(); return { roleIds, teamIds, first, firstDaily, robots, perMinute, reads }; });
  const [closed, setClosed] = useState(rules.roleIds.length + rules.teamIds.length > 0);
  const id = account?.id ?? null;
  const set = (p: Partial<typeof rules>) => setRules({ ...rules, ...p });
  const typed = Object.fromEntries(Object.entries(secrets).filter(([, v]) => v.trim()));
  const body = { name: name.trim(), ...(channel.connects ? { data, ...(Object.keys(typed).length || !id ? { secrets: typed } : {}) } : {}), ...rules, ...(closed ? {} : { roleIds: [], teamIds: [] }) };
  const check = useSend((of: string) => api.post<{ ok: boolean; text: string; at?: string }>(`/channels/accounts/${of}/check`), {
    refresh: REFRESH,
    onDone: (r) => {
      if (r.ok) { say(tr('«{name}» работает', { name: name.trim() })); return onClose(); }
      setGuide(true);
      setTried(true);
      setWhy({ text: r.text, at: r.at ?? null });
    },
  });
  const busy = () => save.isPending || check.isPending;
  const save = useSend(() => (id ? api.patch<{ id?: string }>(`/channels/accounts/${id}`, body) : api.post<{ id?: string }>('/channels/accounts', { ...body, channel: channel.id, ...(account ? { account: account.account } : {}) })), {
    refresh: REFRESH,
    onDone: (r) => {
      const made = id ?? r.id!;
      onMade(made);
      // Ключи вписаны: сразу проверяем, и итог виден здесь же. Без ключей проверять нечего.
      if (checks && channel.fields.every((f) => !f.secret || !f.required || typed[f.id] || account?.secrets.includes(f.id))) return check.mutate(made);
      say(tr('Сохранено'));
      onClose();
    },
  });
  const off = useSend(() => api.del(`/channels/accounts/${id}`), { refresh: REFRESH, done: tr('Подключение отключено'), onDone: onClose });
  const fields = Object.fromEntries(Object.entries(save.error?.fields ?? {}).filter(([k]) => !touched.includes(k)));
  /** Ошибка у самого поля: её нашёл сервер при сохранении или проверка связи. */
  const wrong = (key: string): string | undefined => fields[key] ?? (why?.at === key && !touched.includes(key) ? why.text : undefined);
  const line = (key: string) => wrong(key) && <small className="form-error" role="alert">{wrong(key)}</small>;
  const first = Object.keys(fields)[0];
  const nameOf = (key: string): string | undefined => (key === 'name' ? tr('Название для сотрудников') : channel.fields.find((f) => f.id === key)?.name);
  // Инструкция длинная, и ошибка бывает далеко от кнопки: показываем само место.
  const target = first ?? why?.at ?? null;
  const show = () => {
    const at = target && form.current?.querySelector<HTMLElement>(`[data-place="${CSS.escape(target)}"]`);
    if (!at) return;
    at.scrollIntoView({ block: 'center' });
    // Виноват целый шаг, а не поле: курсор в случайном поле сбил бы с толку. Полезнее кнопка, которой копируют нужное значение.
    at.querySelector<HTMLElement>(at.matches('li') ? '.channel-copy button' : 'input, button.select')?.focus({ preventScroll: true });
  };
  useEffect(() => { const timer = setTimeout(show, 60); return () => clearTimeout(timer); }, [save.error, fault]);

  const [making, setMaking] = useState(false);
  /** Бота завели прямо отсюда: он уже выбран. */
  const known = useRef<Record<string, string[]>>({});
  useEffect(() => {
    for (const f of channel.fields) {
      const now = f.options?.map((o) => o.value) ?? [];
      const fresh = known.current[f.id] && f.make ? now.find((v) => !known.current[f.id].includes(v)) : undefined;
      known.current[f.id] = now;
      if (fresh) { touch(f.id); setData((old) => ({ ...old, [f.id]: fresh })); }
    }
  }, [channel.fields]);
  const input = (f: ConnectField) => {
    const kept = !!f.secret && !!account?.secrets.includes(f.id);
    const title = <span>{f.required || bridge ? f.name : tr('{name}, если нужно', { name: f.name })}</span>;
    const more = <>{f.hint && <small className="hint">{f.hint}</small>}{line(f.id)}</>;
    if (f.options) {
      return (
        <div key={f.id} className="input-field" data-place={f.id} data-wrong={!!wrong(f.id) || undefined}>
          {title}
          {f.options.length ? <Select label={f.name} value={data[f.id] ?? null} options={f.options} onChange={(v) => { touch(f.id); setData({ ...data, [f.id]: v }); }} /> : <small className="hint">{f.make === 'bot' ? tr('Ботов в CRM пока нет') : tr('Выбирать пока не из чего')}</small>}
          {f.make === 'bot' && <button type="button" className="btn small" onClick={() => setMaking(true)}><Plus size={14} /> {f.options.length ? tr('Завести другого бота') : tr('Завести бота')}</button>}
          {more}
        </div>
      );
    }
    return (
      <label key={f.id} className="input-field" data-place={f.id}>
        {title}
        <input className="input" type={f.secret ? 'password' : 'text'} autoComplete={f.secret ? 'new-password' : 'off'} spellCheck={false} required={!!f.required && !kept} placeholder={kept ? tr('Оставить прежний') : ''} value={(f.secret ? secrets : data)[f.id] ?? ''} aria-invalid={!!wrong(f.id) || undefined}
          onChange={(e) => { touch(f.id); if (f.secret) setSecrets({ ...secrets, [f.id]: e.target.value }); else setData({ ...data, [f.id]: e.target.value }); }} />
        {more}
      </label>
    );
  };
  const steps = guide ? channel.guide : [];
  const placed = new Set(steps.flatMap((s) => s.fields ?? []));
  const isHere = (s: GuideStep) => !!why?.at && (s.id === why.at || !!s.fields?.includes(why.at));
  const whyStep = steps.findIndex(isHere);
  const step = (s: GuideStep) => (
    <li key={s.title} data-place={s.id} data-wrong={isHere(s) || undefined}>
      <h3>{s.title}</h3>
      {s.id && s.id === why?.at && <p className="form-error" role="alert">{why.text}</p>}
      {s.text.map((x) => <p key={x}>{x}</p>)}
      {s.link && (s.link.url.startsWith('/') ? <Link className="link" href={s.link.url}>{s.link.name}</Link> : <a className="link" href={s.link.url} target="_blank" rel="noreferrer">{s.link.name} <ExternalLink size={14} /></a>)}
      {s.copy?.map((c) => <div key={c.name} className="channel-copy"><span>{c.name}</span><code>{c.value}</code><Copy text={c.value} /></div>)}
      {s.fields?.flatMap((id) => channel.fields.find((f) => f.id === id) ?? []).map(input)}
    </li>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={account ? account.name : tr('Подключить: {name}', { name: channel.name })} about={channel.note ? tr('{name}, {note}', { name: channel.name, note: channel.note }) : undefined}>
      <form ref={form} className="mail" onSubmit={(e: FormEvent) => { e.preventDefault(); if (busy()) return; setWhy(null); setTouched([]); save.mutate(); }}>
        {channel.obstacle && <p className="mail-warn"><TriangleAlert size={16} /><span>{channel.obstacle}</span></p>}
        {waits.length > 0 && (
          <div className="channel-why" data-good role="status">
            <BadgeCheck size={16} />
            <div><b>{waits.length > 1 ? tr('Подключились аккаунты: {n}', { n: waits.length }) : tr('Подключился аккаунт {name}', { name: waits[0].name })}</b><p>{tr('Осталось подтвердить, что он ваш.')}</p><button type="button" className="link" onClick={onClose}>{tr('Перейти к подтверждению')}</button></div>
          </div>
        )}
        {why && why.text !== channel.obstacle && (
          <div className="channel-why" role="status">
            <TriangleAlert size={16} />
            <div><b>{tr('Пока не работает')}</b><p>{why.text}</p>{whyStep >= 0 && <button type="button" className="link" onClick={show}>{tr('Показать шаг {n}', { n: whyStep + 1 })}</button>}</div>
          </div>
        )}
        <label className="input-field" data-place="name"><span>{tr('Название для сотрудников')}</span><input className="input" autoFocus={!account} required maxLength={80} placeholder={tr('Например, Отдел продаж')} value={name} onChange={(e) => { touch('name'); setName(e.target.value); }} aria-invalid={!!fields.name || undefined} />{line('name')}</label>
        {steps.length > 0 && <ol className="channel-steps">{steps.map(step)}</ol>}
        {channel.fields.filter((f) => !placed.has(f.id)).map(input)}
        {channel.fields.some((f) => f.secret) && <p className="hint">{tr('Ключи хранятся зашифрованными. Посмотреть их потом нельзя, только заменить.')}</p>}
        {channel.guide.length > 0 && !guide && <button type="button" className="link" onClick={() => setGuide(true)}>{tr('Показать инструкцию')}</button>}
        <Toggle on={closed} onChange={setClosed}>{tr('Открыть только выбранным')}</Toggle>
        {closed && (
          <>
            <div className="input-field"><span>{tr('Роли')}</span><Chips label={tr('Роли')} options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} value={rules.roleIds} onChange={(roleIds) => set({ roleIds })} />{line('roleIds')}</div>
            <div className="input-field"><span>{tr('Команды')}</span><Picker multiple label={tr('Команды')} placeholder={tr('Не выбраны')} value={rules.teamIds} options={d.teams.map((t) => ({ value: t.id, label: t.name }))} onChange={(teamIds) => set({ teamIds })} />{line('teamIds')}</div>
            <Unseen roleIds={rules.roleIds} teamIds={rules.teamIds} />
            <p className="hint">{rules.roleIds.length + rules.teamIds.length ? tr('Переписку этого подключения не увидят даже те, кому открыты все «Входящие». Администратор видит всё, а тот, кому передали диалог, увидит этот диалог целиком.') : tr('Никто не выбран: подключение останется открыто всем, у кого есть «Входящие».')}</p>
          </>
        )}
        {channel.oneByOne && (
          <>
            <p className="mail-warn"><TriangleAlert size={16} /><span>{tr('Это обычный аккаунт. За рассылки и сообщения незнакомым сервис может заблокировать его навсегда, и вернуть его мы не сможем. Поэтому рассылок здесь нет, а остальное включаете вы.')}</span></p>
            <Toggle on={rules.first} onChange={(first) => set({ first })}>{tr('Сотрудники могут писать первыми')}</Toggle>
            {rules.first && <div className="input-field"><span>{tr('Скольким новым людям за сутки')}</span><NumberField label={tr('Скольким новым людям за сутки')} min={1} max={1000} value={rules.firstDaily} onChange={(firstDaily) => set({ firstDaily })} />{line('firstDaily')}</div>}
            <Toggle on={rules.robots} onChange={(robots) => set({ robots })}>{tr('Процессы и ИИ-агенты могут отвечать')}</Toggle>
            {rules.robots && <p className="hint">{tr('Только по одному и только тем, кто писал сюда за последние сутки.')}</p>}
            <div className="input-field">
              <span>{tr('Сколько сообщений в минуту считать обычным')}</span>
              <NumberField label={tr('Сообщений в минуту')} min={1} max={1000} value={rules.perMinute} onChange={(perMinute) => set({ perMinute })} />
              <small className="hint">{tr('Напишут больше: отправка остановится, а вы получите уведомление. Ответы подождут в очереди.')}</small>
            </div>
          </>
        )}
        {channel.acts.read !== undefined && (
          <div className="input-field">
            <span>{tr('Когда клиент видит, что его прочитали')}</span>
            <Select label={tr('Когда клиент видит, что его прочитали')} value={rules.reads} options={[{ value: 'answer', label: tr('Когда ему ответили') }, { value: 'open', label: tr('Когда диалог открыли') }]} onChange={(reads) => set({ reads })} />
          </div>
        )}
        {save.error && (first || !Object.keys(save.error.fields).length) && <p className="form-error" role="alert">{first && nameOf(first) ? tr('Проверьте поле «{name}»', { name: nameOf(first)! }) : save.error.message}</p>}
        {tried && !save.error && why && <p className="form-error">{whyStep >= 0 ? tr('Сохранено, но пока не работает. Причина в шаге {n}.', { n: whyStep + 1 }) : tr('Сохранено, но пока не работает. {text}', { text: why.text })}</p>}
        <div className="dialog-actions">
          {id && !bridge && <ConfirmButton title={tr('Отключить «{name}»?', { name: account!.name })} text={tr('Сообщения перестанут приходить и уходить, ключи сотрутся. Переписка останется.')} confirm={tr('Отключить')} onConfirm={() => off.mutate()}>{tr('Отключить')}</ConfirmButton>}
          <button className="btn primary" disabled={busy() || !name.trim()}>{check.isPending ? tr('Проверяем…') : checks ? tr('Сохранить и проверить') : tr('Сохранить')}</button>
        </div>
        {off.error && <p className="form-error" role="alert">{off.error.message}</p>}
      </form>
      {making && <BotDialog bot={null} hooks={false} onClose={() => setMaking(false)} onSaved={() => setMaking(false)} />}
    </Dialog>
  );
}
