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
import { ConfirmButton, Empty, Icon, Loading, Pill } from '../../../ui/kit';
import { ChoiceGroupList } from '../Choices';
import { AccountDialog } from './AccountDialog';

const PAGE = ['/channels', '/inbox/channels'];
type Kind = ChannelsPage['channels'][number];
const titleOf = (c: Kind) => (c.note ? tr('{name}, {note}', { name: c.name, note: c.note }) : c.name);
const lacks = (a: AccountView, c: Kind) => c.fields.some((f) => f.secret && f.required && !a.secrets.includes(f.id));

function Account({ a, c, busy, onCheck, onEdit }: { a: AccountView; c: Kind; busy: boolean; onCheck: () => void; onEdit: () => void }) {
  const d = useDirectory();
  const turn = useSend((on: boolean) => api.post(`/channels/accounts/${a.id}/${on ? 'resume' : 'pause'}`), { refresh: PAGE });
  const open = [...a.roleIds.map((id) => d.role(id)?.name), ...a.teamIds.map((id) => d.team(id)?.name)].filter(Boolean).join(', ');
  const state = a.paused ? { color: 'amber', text: tr('Отправка остановлена') } : lacks(a, c) ? { color: 'amber', text: tr('Нужен ключ') } : a.status === 'error' ? { color: 'red', text: tr('Не работает') } : a.status === 'ok' ? { color: 'green', text: tr('Работает') } : { color: 'slate', text: tr('Не проверено') };
  return (
    <li className="mail-box">
      <div className="mail-box-top">
        <div className="channel-name"><Icon name={c.icon} size={20} /><div><b>{a.name}</b><small>{titleOf(c)}</small></div></div>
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
          ? <ConfirmButton title={tr('Включить отправку через «{name}»?', { name: a.name })} text={a.waiting ? tr('Сразу уйдёт то, что ждало: {n} {n|сообщение|сообщения|сообщений}. Убедитесь, что это не рассылка.', { n: a.waiting }) : tr('Убедитесь, что причина остановки устранена.')} confirm={tr('Включить')} onConfirm={() => turn.mutate(true)}>{tr('Включить отправку')}</ConfirmButton>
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
      <Icon name={c.icon} size={20} />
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
        <ConfirmButton title={tr('Подключить «{name}»?', { name: ask.name })} text={tr('Личные чаты этого аккаунта начнут попадать во «Входящие», и увидят их все, у кого есть этот раздел. Кому оставить доступ, выберите в следующем окне.')} confirm={tr('Подключить')} onConfirm={() => answer.mutate(true)}>{tr('Это наш аккаунт')}</ConfirmButton>
        <button type="button" className="btn" disabled={answer.isPending} onClick={() => answer.mutate(false)}>{tr('Не наш')}</button>
      </div>
    </li>
  );
}
const COLOR: Record<ChannelState['tone'], string> = { ok: 'green', warn: 'amber', bad: 'red', off: 'slate' };
/** Мессенджер и все способы его подключить рядом, чтобы разница была видна до выбора. */
function Messenger({ m, accounts, onAdd }: { m: MessengerView; accounts: AccountView[]; onAdd: (channel: string) => void }) {
  const both = m.ways.some((w) => !w.official);
  return (
    <li className="mail-box">
      <div className="channel-name"><Icon name={m.icon} size={20} /><h3>{m.name}</h3></div>
      <ul className="channel-ways">
        {m.ways.map((w) => {
          const mine = accounts.filter((a) => a.channel === w.channel).length;
          return (
            <li key={w.id}>
              <div className="channel-way">
                <b>{w.name}</b>
                {both && (w.official ? <span className="channel-mark"><BadgeCheck size={14} /> {tr('разрешено сервисом')}</span> : <span className="channel-mark" data-risk>{tr('неофициально')}</span>)}
                {w.status && <Pill color={COLOR[w.status.tone]}>{w.status.text}</Pill>}
                {mine > 0 && <Pill color="blue">{tr('Подключено: {n}', { n: mine })}</Pill>}
              </div>
              <ul className="channel-lines">{w.lines.map((x) => <li key={x}>{x}</li>)}</ul>
              {w.state === 'off' ? <p className="hint">{tr('На этом сервере разрешены только официальные подключения')}</p>
                : w.channel === null || w.state === 'soon' ? w.official ? null : <button type="button" className="btn" disabled>{tr('Ещё не готово')}</button>
                : w.page ? <Link className="btn" href={w.page}>{tr('Настроить')}</Link>
                : <button type="button" className="btn" onClick={() => onAdd(w.channel!)}><Plus size={16} /> {mine ? tr('Подключить ещё') : tr('Подключить')}</button>}
            </li>
          );
        })}
      </ul>
    </li>
  );
}

export default function Channels() {
  const { data, error } = useGet<ChannelsPage>('/channels');
  const [edit, setEdit] = useState<{ channel: Kind; account: AccountView | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** Только что подтвердили или вернули: сразу спрашиваем, кому открыть, и просим ключи. */
  const [made, setMade] = useState<string | null>(null);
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
  const fresh = data.accounts.find((a) => a.id === made);
  // Каналы модулей: в списке мессенджеров их нет.
  const own = new Set(data.messengers.flatMap((m) => m.ways.map((w) => w.channel)));
  const adds = data.channels.filter((c) => c.connects && !own.has(c.id));
  return (
    <div className="settings-parts mail">
      {data.asks.length > 0 && <section><h2>{tr('Ждут подтверждения')}</h2><ul className="mail-boxes">{data.asks.map((x) => <Ask key={x.id} ask={x} onMade={setMade} />)}</ul></section>}
      {data.accounts.length > 0 && <section>
        <h2>{tr('Подключены')}</h2>
        <ul className="mail-boxes">{data.accounts.map((a) => <Account key={a.id ?? `${a.channel}:${a.account}`} a={a} c={kind(a.channel)} busy={busy === a.id && !!a.id} onCheck={() => check.mutate(a.id!)} onEdit={() => setEdit({ channel: kind(a.channel), account: a })} />)}</ul>
      </section>}
      {data.gone.length > 0 && <section>
        <h2>{tr('Отключены')}</h2>
        <p className="hint">{tr('Переписка с клиентами осталась. Верните подключение, впишите ключи, и она продолжится в тех же диалогах.')}</p>
        <ul className="channel-goners">{data.gone.map((g) => <Gone key={g.id} g={g} c={kind(g.channel)} onBack={setMade} />)}</ul>
      </section>}
      <section>
        <h2>{tr('Что можно подключить')}</h2>
        <p className="hint">{tr('Клиенты пишут на номера и аккаунты компании, а сотрудники отвечают прямо во «Входящих» и в заявках.')}</p>
        <ul className="mail-boxes">{data.messengers.map((m) => <Messenger key={m.id} m={m} accounts={data.accounts} onAdd={(id) => setEdit({ channel: kind(id), account: null })} />)}</ul>
        {adds.length > 0 && (
          <div className="channel-adds">
            {adds.map((c) => (
              <button key={c.id} type="button" className="channel-add" onClick={() => setEdit({ channel: c, account: null })}>
                <Icon name={c.icon} size={20} /><span><b>{c.name}</b><small>{c.oneByOne ? tr('Обычный аккаунт. Только личные сообщения, без рассылок') : c.replyHours ? tr('Официальный номер. Отвечать можно {n} {n|час|часа|часов} после сообщения клиента, дальше шаблоном', { n: c.replyHours }) : tr('Подключить номер или аккаунт')}</small></span><Plus size={18} />
              </button>
            ))}
          </div>
        )}
      </section>
      <ChoiceGroupList group="clients" only={(id) => id === 'coldDays' || id === 'clientGone' || id === 'holdHours'} title={tr('Правила переписки')} />
      {fresh && !edit && <AccountDialog channel={kind(fresh.channel)} account={fresh} onClose={() => setMade(null)} onSaved={(id, ready) => { setMade(null); if (ready && kind(fresh.channel).checks) check.mutate(id); }} />}
      {edit && <AccountDialog {...edit} onClose={() => setEdit(null)} onSaved={(id, ready) => { setEdit(null); if (ready && edit.channel.checks) check.mutate(id); }} />}
    </div>
  );
}
