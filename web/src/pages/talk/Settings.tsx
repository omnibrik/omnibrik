// Настройки «Входящих»: база клиентов, кому достаются диалоги, заготовки ответов.
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import type { FieldDef, FieldType } from '@crm/shared/fields';
import { tr } from '@crm/shared/i18n';
import type { AssignRule, InboxSettings, ReplyTemplate } from '@crm/shared/talk';
import { api, refresh, useGet, useSend } from '../../app/api';
import { useUnsaved } from '../../app/leave';
import { useCan, useDirectory } from '../../app/session';
import { Chips, Dialog, Empty, IconButton, Loading, PageHead, Radios, Select } from '../../ui/kit';
import { say } from '../../ui/toast';
import { useChannels } from './channels';

/** Слова через запятую. Пока человек печатает, текст остаётся как набран. */
export function Words({ label, value, onChange }: { label: string; value: string[]; onChange: (words: string[]) => void }) {
  const [text, setText] = useState(value.join(', '));
  return <input className="input" aria-label={label} placeholder={tr('Через запятую: цена, доставка')} value={text} onChange={(e) => { setText(e.target.value); onChange(e.target.value.split(',').map((w) => w.trim()).filter(Boolean)); }} />;
}

/** Из каких каналов: для правила раздачи и для старта процесса. Мессенджер подключают двумя способами, поэтому названы они полностью, а тот, которого здесь не подключить, виден, только если его уже выбрали. */
export function ChannelChips({ label, sends, value, onChange }: { label: string; /** Только те, в которые можно писать. */ sends?: boolean; value: string[]; onChange: (channels: string[]) => void }) {
  const { list, title } = useChannels();
  if (!list.length) return null;
  const ids = [...new Set([...list.filter((c) => value.includes(c.id) || (!c.hidden && (c.sends || !sends))).map((c) => c.id), ...value])];
  return <Chips label={label} options={ids.map((id) => ({ value: id, label: title(id) }))} value={value} onChange={onChange} />;
}

function Rules({ rules, onChange }: { rules: AssignRule[]; onChange: (rules: AssignRule[]) => void }) {
  const d = useDirectory();
  const channels = useChannels();
  /** Каналы правила, у которых нет ни одного подключения: оно не сработает, и узнать об этом больше неоткуда. */
  const idle = (r: AssignRule) => r.channels.filter((id) => !channels.find(id) || channels.find(id)!.off).map((id) => tr('«{name}»', { name: channels.title(id) })).join(', ');
  /** Меняется, когда правила меняются местами: поле со словами держит набранный текст у себя. */
  const [order, setOrder] = useState(0);
  const reorder = (next: AssignRule[]) => { setOrder(order + 1); onChange(next); };
  const set = (i: number, p: Partial<AssignRule>) => onChange(rules.map((r, k) => (k === i ? { ...r, ...p } : r)));
  const targets = [
    { value: 'owner', label: tr('Ответственному за клиента') },
    ...d.roles.map((r) => ({ value: `role:${r.id}`, label: tr('Роль «{name}», по кругу', { name: r.name }) })),
    ...d.teams.map((t) => ({ value: `team:${t.id}`, label: tr('Команда «{name}», возьмёт любой', { name: t.name }) })),
  ];
  const value = (to: AssignRule['to']) => (to.kind === 'owner' ? 'owner' : to.kind === 'role' ? `role:${to.roleId}` : `team:${to.teamId}`);
  const parse = (v: string): AssignRule['to'] => (v === 'owner' ? { kind: 'owner' } : v.startsWith('role:') ? { kind: 'role', roleId: v.slice(5) } : { kind: 'team', teamId: v.slice(5) });
  return (
    <>
      <p className="hint">{tr('Срабатывает первое подходящее правило. Если не подошло ни одно, диалог останется свободным.')}</p>
      {rules.map((r, i) => (
        <div key={i} className="inbox-rule" role="group" aria-label={tr('Правило {n}', { n: i + 1 })}>
          <header>
            <b>{tr('Правило {n}', { n: i + 1 })}</b>
            <IconButton label={tr('Выше')} disabled={!i} onClick={() => reorder(rules.map((x, k) => (k === i - 1 ? r : k === i ? rules[i - 1] : x)))}><ArrowUp size={16} /></IconButton>
            <IconButton label={tr('Убрать правило')} onClick={() => reorder(rules.filter((_, k) => k !== i))}><X size={16} /></IconButton>
          </header>
          {channels.list.length > 1 && <div className="input-field"><span>{tr('Канал. Не выбрано: любой')}</span><ChannelChips label={tr('Канал')} value={r.channels} onChange={(v) => set(i, { channels: v })} />{idle(r) && <p className="hint" role="status">{tr('Не подключено: {list}. Сообщений оттуда не будет. Подключают в «Настройках», «Каналы».', { list: idle(r) })}</p>}</div>}
          <div className="input-field"><span>{tr('Слова в сообщении. Пусто: любые')}</span><Words key={order} label={tr('Слова в сообщении')} value={r.words} onChange={(words) => set(i, { words })} /></div>
          <div className="input-field"><span>{tr('Кому отдать')}</span><Select label={tr('Кому отдать')} value={value(r.to)} options={targets} onChange={(v) => set(i, { to: parse(v) })} /></div>
        </div>
      ))}
      <button type="button" className="add" onClick={() => onChange([...rules, { channels: [], words: [], to: { kind: 'owner' } }])}><Plus size={15} /> {tr('Добавить правило')}</button>
    </>
  );
}

function Main({ saved }: { saved: InboxSettings }) {
  const d = useDirectory();
  const [s, setS] = useState(saved);
  const save = useSend(() => api.put('/inbox/settings', s), { refresh: ['/inbox'], done: tr('Сохранено') });
  useUnsaved(JSON.stringify(s) !== JSON.stringify(saved));
  const fields = d.base(s.baseId)?.fields ?? [];
  const pick = (types: FieldType[]) => [{ value: '-', label: tr('Нет такого поля') }, ...fields.filter((f) => types.includes(f.type)).map((f) => ({ value: f.id, label: f.name }))];
  const first = (list: FieldDef[], type: FieldType) => list.find((f) => f.type === type)?.id ?? null;
  const field = (key: 'phoneField' | 'emailField' | 'nickField', label: string, types: FieldType[]) => (
    <div className="input-field">
      <span>{label}</span>
      <Select label={label} value={s[key] ?? '-'} options={pick(types)} onChange={(v) => setS({ ...s, [key]: v === '-' ? null : v })} />
      {save.error?.fields[key] && <small className="form-error" role="alert">{save.error.fields[key]}</small>}
    </div>
  );
  return (
    <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}>
      <section className="inbox-section">
        <h2>{tr('Где лежат клиенты')}</h2>
        <div className="input-field">
          <span>{tr('База клиентов')}</span>
          <Select label={tr('База клиентов')} value={s.baseId ?? '-'} options={[{ value: '-', label: tr('Не выбрана') }, ...d.bases.map((b) => ({ value: b.id, label: b.name }))]}
            onChange={(v) => { const list = d.base(v)?.fields ?? []; setS({ ...s, baseId: v === '-' ? null : v, phoneField: first(list, 'phone'), emailField: first(list, 'email'), nickField: null }); }} />
          {save.error?.fields.baseId ? <small className="form-error" role="alert">{save.error.fields.baseId}</small> : <small className="hint">{tr('По телефону и почте система сама узнаёт клиента и собирает его переписку из разных каналов.')}</small>}
        </div>
        {s.baseId && (<>
          <div className="inbox-fields">
            {field('phoneField', tr('Телефон'), ['phone', 'text'])}
            {field('emailField', tr('Почта'), ['email', 'text'])}
            {field('nickField', tr('Ник'), ['text'])}
          </div>
          <small className="hint">{tr('По телефону и нику клиенту можно написать первыми, если подключению это разрешено. Ник в Телеграме и Instagram это @имя.')}</small>
        </>)}
      </section>
      <section className="inbox-section">
        <h2>{tr('Кому достаётся новый диалог')}</h2>
        <Radios label={tr('Кому достаётся новый диалог')} value={s.assign.mode} onChange={(mode) => setS({ ...s, assign: { ...s.assign, mode } })}
          options={[{ value: 'manual', label: tr('Сотрудники берут сами') }, { value: 'round', label: tr('По кругу'), hint: tr('Среди работающих сотрудников роли, кто не в отпуске') }, { value: 'rules', label: tr('По правилам'), hint: tr('По каналу, словам в сообщении или ответственному за клиента') }]}
          extra={{
            round: <Select label={tr('Роль')} placeholder={tr('Выберите роль')} value={s.assign.roleId} options={d.roles.map((r) => ({ value: r.id, label: r.name, color: r.color }))} onChange={(roleId) => setS({ ...s, assign: { ...s.assign, roleId } })} />,
            rules: <Rules rules={s.assign.rules} onChange={(rules) => setS({ ...s, assign: { ...s.assign, rules } })} />,
          }} />
      </section>
      <div className="row"><button type="submit" className="btn primary" disabled={save.isPending || JSON.stringify(s) === JSON.stringify(saved)}>{tr('Сохранить')}</button></div>
    </form>
  );
}

function ReplyForm({ reply, fields, onClose }: { reply: ReplyTemplate | null; fields: FieldDef[]; onClose: () => void }) {
  const [name, setName] = useState(reply?.name ?? '');
  const [text, setText] = useState(reply?.text ?? '');
  const save = useSend(() => (reply ? api.patch(`/inbox/replies/${reply.id}`, { name, text }) : api.post('/inbox/replies', { name, text })), { refresh: ['/inbox/replies'], onDone: onClose });
  const tokens = [{ value: 'name', label: tr('Имя клиента') }, { value: 'me', label: tr('Ваше имя') }, ...fields.map((f) => ({ value: `client.${f.id}`, label: f.name }))];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={reply ? tr('Заготовка') : tr('Новая заготовка')}>
      <form noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}>
        <label className="input-field"><span>{tr('Название')}</span><input className="input" autoFocus={!reply} value={name} placeholder={tr('Например, приветствие')} onChange={(e) => setName(e.target.value)} />{save.error?.fields.name && <small className="form-error" role="alert">{save.error.fields.name}</small>}</label>
        <label className="input-field"><span>{tr('Текст')}</span><textarea className="input" rows={4} value={text} onChange={(e) => setText(e.target.value)} />{save.error?.fields.text && <small className="form-error" role="alert">{save.error.fields.text}</small>}</label>
        <Select label={tr('Вставить значение')} placeholder={tr('Вставить значение')} value={null} options={tokens} onChange={(v) => setText(`${text}{{${v}}}`)} />
        {/\{\{client\./.test(text) && <p className="hint">{tr('В тексте на месте кода будет значение поля')}: {fields.filter((f) => text.includes(`{{client.${f.id}}}`)).map((f) => f.name).join(', ')}</p>}
        <div className="dialog-actions"><button type="submit" className="btn primary" disabled={!name.trim() || !text.trim() || save.isPending}>{tr('Сохранить')}</button></div>
      </form>
    </Dialog>
  );
}

function Replies({ baseId }: { baseId: string | null }) {
  const fields = useDirectory().base(baseId)?.fields ?? [];
  const { data } = useGet<ReplyTemplate[]>('/inbox/replies');
  const [open, setOpen] = useState<ReplyTemplate | 'new' | null>(null);
  const order = useSend((ids: string[]) => api.put('/inbox/replies/order', { ids }), { refresh: ['/inbox/replies'] });
  const archive = useSend((t: ReplyTemplate) => api.patch(`/inbox/replies/${t.id}`, { archived: true }), {
    refresh: ['/inbox/replies'],
    onDone: (_, t) => say(tr('Заготовка «{name}» убрана', { name: t.name }), () => void api.patch(`/inbox/replies/${t.id}`, { archived: false }).then(() => refresh('/inbox/replies'), (e: Error) => say(e.message))),
  });
  const move = (i: number, by: number) => {
    const ids = data!.map((t) => t.id);
    [ids[i], ids[i + by]] = [ids[i + by], ids[i]];
    order.mutate(ids);
  };
  const words = (text: string) => text.replace(/\{\{([^}]+)\}\}/g, (_, k: string) => tr('«{name}»', { name: k === 'name' ? tr('Имя клиента') : k === 'me' ? tr('Ваше имя') : (fields.find((f) => `client.${f.id}` === k)?.name ?? '…') }));
  return (
    <section className="inbox-section">
      <h2>{tr('Заготовки ответов')}</h2>
      {!data ? <Loading /> : !data.length ? <p className="hint">{tr('Запишите ответы, которые пишете каждый день: их вставляют одной кнопкой и правят перед отправкой.')}</p> : (
        <div className="panel">
          {data.map((t, i) => (
            <div key={t.id} className="inbox-reply">
              <button type="button" onClick={() => setOpen(t)}><b>{t.name}</b><small>{words(t.text)}</small></button>
              <IconButton label={tr('Выше')} disabled={!i || order.isPending} onClick={() => move(i, -1)}><ArrowUp size={16} /></IconButton>
              <IconButton label={tr('Ниже')} disabled={i === data.length - 1 || order.isPending} onClick={() => move(i, 1)}><ArrowDown size={16} /></IconButton>
              <IconButton label={tr('Убрать')} side="left" onClick={() => archive.mutate(t)}><X size={16} /></IconButton>
            </div>
          ))}
        </div>
      )}
      <button type="button" className="add" onClick={() => setOpen('new')}><Plus size={15} /> {tr('Добавить заготовку')}</button>
      {open && <ReplyForm reply={open === 'new' ? null : open} fields={fields} onClose={() => setOpen(null)} />}
    </section>
  );
}

export function InboxSettingsPage() {
  const allowed = useCan('settings');
  const { data, error } = useGet<InboxSettings>(allowed ? '/inbox/settings' : null);
  if (!allowed) return <Empty title={tr('Настройки вам не открыты')} text={tr('Их меняет администратор.')}><Link href="/inbox" className="btn">{tr('Ко всем диалогам')}</Link></Empty>;
  if (error) return <Empty title={tr('Настройки не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  return (
    <div className="page inbox-settings">
      <PageHead title={tr('Настройки входящих')} actions={<Link href="/inbox" className="btn">{tr('Ко всем диалогам')}</Link>} />
      <Main key={JSON.stringify(data)} saved={data} />
      <Replies baseId={data.baseId} />
    </div>
  );
}
