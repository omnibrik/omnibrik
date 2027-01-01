// «Настройки → Каналы»: все мессенджеры на одном экране. Что подключено и работает ли, какими способами можно подключить остальное и чем они отличаются.
import '../mail/mail.css';
import './channels.css';
import { BadgeCheck, Plus, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { dateText, tr } from '@crm/shared/i18n';
import type { AccountAsk, AccountView, ChannelsPage, ChannelState, GoneAccount, MessengerView } from '@crm/shared/talk';
import { api, useGet, useSend } from '../../../app/api';
import { useDirectory } from '../../../app/session';
import { Brand } from '../../../ui/Brand';
import { ConfirmButton, Empty, Loading, Pill } from '../../../ui/kit';
import { ChoiceGroupList } from '../Choices';
import { AccountDialog } from './AccountDialog';

const PAGE = ['/channels', '/inbox/channels'];
type Kind = ChannelsPage['channels'][number];
const titleOf = (c: Kind) => (c.note ? tr('{name}, {note}', { name: c.name, note: c.note }) : c.name);
const lacks = (a: AccountView, c: Kind) => c.fields.some((f) => f.secret && f.required && !a.secrets.includes(f.id));
const keyOf = (a: AccountView): string => a.id ?? `${a.channel}:${a.account}`;
const stateOf = (a: AccountView, c: Kind): { color: string; text: string } => a.paused ? { color: 'amber', text: tr('Отправка остановлена') } : lacks(a, c) ? { color: 'amber', text: tr('Нужен ключ') } : a.status === 'error' ? { color: 'red', text: tr('Не работает') } : a.status === 'ok' ? { color: 'green', text: tr('Работает') } : { color: 'slate', text: tr('Не проверено') };

function Account({ a, c, busy, onCheck, onEdit }: { a: AccountView; c: Kind; busy: boolean; onCheck: () => void; onEdit: () => void }) {
  const d = useDirectory();
  const turn = useSend((on: boolean) => api.post(`/channels/accounts/${a.id}/${on ? 'resume' : 'pause'}`), { refresh: PAGE });
  const open = [...a.roleIds.map((id) => d.role(id)?.name), ...a.teamIds.map((id) => d.team(id)?.name)].filter(Boolean).join(', ');
  const state = stateOf(a, c);
  return (
    <li className="mail-box" id={`account-${keyOf(a)}`}>
      <div className="mail-box-top">
        <div className="channel-name"><Brand channel={c.id} icon={c.icon} size={26} /><div><b>{a.name}</b><small>{titleOf(c)}</small></div></div>
        <Pill color={state.color}>{state.text}</Pill>
      </div>
      <dl className="mail-facts">
        <div><dt>{tr('Кому открыто')}</dt><dd>{open || tr('Всем, у кого есть «Входящие»')}</dd></div>
        {c.oneByOne && <div><dt>{tr('Писать первыми')}</dt><dd>{a.first ? tr('Можно, до {n} новых людей за сутки', { n: a.firstDaily }) : tr('Нельзя, только отвечать')}</dd></div>}
        {c.oneByOne && <div><dt>{tr('Процессы и ИИ')}</dt><dd>{a.robots ? tr('Отвечают тем, кто писал за последние сутки') : tr('Сюда не пишут')}</dd></div>}
        {a.facts.map((f) => <div key={f.name}><dt>{f.name}</dt><dd data-tone={f.tone}>{f.text}</dd></div>)}
        {a.waiting > 0 && <div><dt>{tr('Ждут отправки')}</dt><dd>{tr('{n} {n|сообщение|сообщения|сообщений}', { n: a.waiting })}</dd></div>}
      </dl>
      {a.error && !a.paused && <p className="form-error" role="alert">{a.error}</p>}
      {a.paused && <p className="mail-warn" role="status"><TriangleAlert size={16} /><span>{tr('{why}. Сообщения клиентов приходят, а ответы ждут.', { why: a.paused })}</span></p>}
      <div className="row wrap">
        {c.checks && <button type="button" className="btn" disabled={busy || lacks(a, c)} onClick={onCheck}>{busy ? tr('Проверяем…') : tr('Проверить')}</button>}
        <button type="button" className="btn" onClick={onEdit}>{lacks(a, c) ? tr('Вписать ключ') : tr('Изменить')}</button>
        {a.id && (a.paused
          ? <ConfirmButton calm title={tr('Включить отправку через «{name}»?', { name: a.name })} text={a.waiting ? tr('Сразу уйдёт то, что ждало: {n} {n|сообщение|сообщения|сообщений}. Убедитесь, что это не рассылка.', { n: a.waiting }) : tr('Убедитесь, что причина остановки устранена.')} confirm={tr('Включить')} onConfirm={() => turn.mutate(true)}>{tr('Включить отправку')}</ConfirmButton>
          : <button type="button" className="btn" disabled={turn.isPending} onClick={() => turn.mutate(false)}>{tr('Остановить отправку')}</button>)}
      </div>
    </li>
  );
}

/** Отключённое подключение: переписка на месте, а ключи стёрты, поэтому после возвращения их впишут заново. */
function Gone({ g, c, onBack }: { g: GoneAccount; c: Kind; onBack: (id: string) => void }) {
  const back = useSend(() => api.post(`/channels/accounts/${g.id}/restore`), { refresh: PAGE, onDone: () => onBack(g.id) });
  return (
    <li className="channel-gone">
      <Brand channel={c.id} icon={c.icon} size={26} />
      <div><b>{g.name}</b><small>{tr('{name}, отключено {date}', { name: titleOf(c), date: dateText(g.at, { day: 'numeric', month: 'long', year: 'numeric' }) })}</small></div>
      <button type="button" className="btn" disabled={back.isPending} onClick={() => back.mutate()}>{tr('Вернуть')}</button>
    </li>
  );
}

/** Аккаунт подключили у самого сервиса, и только человек знает, свой он или чужой. */
function Ask({ ask, onMade }: { ask: AccountAsk; onMade: (id: string) => void }) {
  const answer = useSend((yes: boolean) => api.post<{ id?: string }>(`/channels/asks/${encodeURIComponent(ask.channel)}/${encodeURIComponent(ask.id)}/${yes ? 'accept' : 'refuse'}`), { refresh: PAGE, onDone: (r) => r.id && onMade(r.id) });
  return (
    <li className="mail-box">
      <div><b>{ask.name}</b><p className="hint">{ask.text}</p></div>
      <div className="row wrap">
        <ConfirmButton calm title={tr('Подключить «{name}»?', { name: ask.name })} text={tr('Личные чаты этого аккаунта начнут попадать во «Входящие», и увидят их все, у кого есть этот раздел. Кому оставить доступ, выберите в следующем окне.')} confirm={tr('Подключить')} onConfirm={() => answer.mutate(true)}>{tr('Это наш аккаунт')}</ConfirmButton>
        <button type="button" className="btn" disabled={answer.isPending} onClick={() => answer.mutate(false)}>{tr('Не наш')}</button>
      </div>
    </li>
  );
}
const COLOR: Record<ChannelState['tone'], string> = { ok: 'green', warn: 'amber', bad: 'red', off: 'slate' };
/** Мессенджер и все способы его подключить рядом, чтобы разница была видна до выбора. */
function Messenger({ m, accounts, kind, onAdd }: { m: MessengerView; accounts: AccountView[]; kind: (id: string) => Kind; onAdd: (channel: string) => void }) {
  const both = m.ways.some((w) => !w.official);
  return (
    <li className="mail-box">
      <div className="channel-name"><Brand channel={m.id} icon={m.icon} size={28} /><h3>{m.name}</h3></div>
      <ul className="channel-ways">
        {m.ways.map((w) => {
          const mine = accounts.filter((a) => a.channel === w.channel);
          // Подключено ещё не значит работает: число стоит у каждого состояния отдельно.
          const states = mine.map((a) => stateOf(a, kind(a.channel)));
          const none = w.official && w.channel === null;
          return (
            <li key={w.id}>
              <div className="channel-way">
                <b>{w.name}</b>
                {none ? <Pill color="slate">{tr('Пока нет')}</Pill> : both && (w.official ? <span className="channel-mark"><BadgeCheck size={14} /> {tr('разрешено сервисом')}</span> : <span className="channel-mark" data-risk>{tr('неофициально')}</span>)}
                {w.status && <Pill color={COLOR[w.status.tone]}>{w.status.text}</Pill>}
                {states.filter((s, i) => states.findIndex((x) => x.text === s.text) === i).map((s) => <Pill key={s.text} color={s.color}>{`${s.text}: ${states.filter((x) => x.text === s.text).length}`}</Pill>)}
              </div>
              <ul className="channel-lines">{w.lines.map((x) => <li key={x}>{x}</li>)}</ul>
              {w.obstacle && w.state === 'ready' && <p className="mail-warn"><TriangleAlert size={16} /><span>{w.obstacle}</span></p>}
              {w.state === 'off' ? <p className="hint">{tr('На этом сервере разрешены только официальные подключения')}</p>
                : w.channel === null || w.state === 'soon' ? w.official ? null : <p className="hint">{tr('Ещё не готово. Появится в следующих версиях.')}</p>
                : w.page ? <Link className="btn" href={w.page}>{tr('Настроить')}</Link>
                : <button type="button" className="btn" onClick={() => onAdd(w.channel!)}><Plus size={16} /> {mine.length ? tr('Подключить ещё') : tr('Подключить')}</button>}
            </li>
          );
        })}
      </ul>
    </li>
  );
}

export default function Channels() {
  const { data, error } = useGet<ChannelsPage>('/channels');
  /** Открытое окно. key: подключение, которое в нём правят. Его нет, пока заводят новое. */
  const [edit, setEdit] = useState<{ channel: string; key: string | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const check = useSend(async (id: string) => {
    setBusy(id);
    try {
      return await api.post(`/channels/accounts/${id}/check`);
    } finally {
      setBusy(null);
    }
  }, { refresh: PAGE });
  if (error) return <Empty title={tr('Каналы не загрузились')} text={error.message} />;
  if (!data) return <Loading />;
  const kind = (id: string) => data.channels.find((c) => c.id === id)!;
  /** Только что подтвердили или вернули: сразу спрашиваем, кому открыть, и просим ключи. */
  const open = (id: string) => setEdit({ channel: '', key: id });
  const shown = edit?.key ? (data.accounts.find((a) => keyOf(a) === edit.key) ?? null) : null;
  const channel = shown?.channel ?? edit?.channel;
  const close = () => {
    const at = edit?.key;
    setEdit(null);
    // Новая карточка стоит вверху страницы, а кнопка «Подключить» далеко внизу: показываем, чем всё закончилось. Сначала окно вернёт фокус на своё место.
    // Аккаунт ждёт подтверждения: важнее карточки он.
    const first = shown?.status !== 'ok' && data.asks.some((a) => a.channel === channel);
    if (at || first) setTimeout(() => { const card = document.getElementById(first ? 'channel-asks' : `account-${at}`); const r = card?.getBoundingClientRect(); if (r && (r.top < 0 || r.bottom > innerHeight)) card!.scrollIntoView({ block: 'center' }); }, 120);
  };
  // Каналы модулей: в списке мессенджеров их нет.
  const own = new Set(data.messengers.flatMap((m) => m.ways.map((w) => w.channel)));
  const adds = data.channels.filter((c) => c.connects && !own.has(c.id));
  return (
    <div className="settings-parts mail">
      {data.asks.length > 0 && <section id="channel-asks"><h2>{tr('Ждут подтверждения')}</h2><ul className="mail-boxes">{data.asks.map((x) => <Ask key={x.id} ask={x} onMade={open} />)}</ul></section>}
      {data.accounts.length > 0 && <section>
        <h2>{tr('Подключены')}</h2>
        <ul className="mail-boxes">{data.accounts.map((a) => <Account key={keyOf(a)} a={a} c={kind(a.channel)} busy={busy === a.id && !!a.id} onCheck={() => check.mutate(a.id!)} onEdit={() => setEdit({ channel: a.channel, key: keyOf(a) })} />)}</ul>
      </section>}
      {data.gone.length > 0 && <section>
        <h2>{tr('Отключены')}</h2>
        <p className="hint">{tr('Переписка с клиентами осталась. Верните подключение, впишите ключи, и она продолжится в тех же диалогах.')}</p>
        <ul className="channel-goners">{data.gone.map((g) => <Gone key={g.id} g={g} c={kind(g.channel)} onBack={open} />)}</ul>
      </section>}
      <section>
        <h2>{tr('Что можно подключить')}</h2>
        <p className="hint">{tr('Клиенты пишут на номера и аккаунты компании, а сотрудники отвечают прямо во «Входящих» и в заявках.')}</p>
        <ul className="mail-boxes">{data.messengers.map((m) => <Messenger key={m.id} m={m} accounts={data.accounts} kind={kind} onAdd={(id) => setEdit({ channel: id, key: null })} />)}</ul>
        {adds.length > 0 && (
          <div className="channel-adds">
            {adds.map((c) => (
              <button key={c.id} type="button" className="channel-add" onClick={() => setEdit({ channel: c.id, key: null })}>
                <Brand channel={c.id} icon={c.icon} size={26} /><span><b>{c.name}</b><small>{c.oneByOne ? tr('Обычный аккаунт. Только личные сообщения, без рассылок') : c.replyHours ? tr('Официальный номер. Отвечать можно {n} {n|час|часа|часов} после сообщения клиента, дальше шаблоном', { n: c.replyHours }) : tr('Подключить номер или аккаунт')}</small></span><Plus size={18} />
              </button>
            ))}
          </div>
        )}
      </section>
      <ChoiceGroupList group="clients" only={(id) => id === 'coldDays' || id === 'clientGone' || id === 'holdHours'} title={tr('Правила переписки')} />
      {edit && channel && <AccountDialog channel={kind(channel)} account={shown} asks={data.asks.filter((a) => a.channel === channel)} onClose={close} onMade={(id) => setEdit({ channel, key: id })} />}
    </div>
  );
}
