// «Настройки → Каналы»: все мессенджеры на одном экране. Что подключено и работает ли, какими способами можно подключить остальное и чем они отличаются.
import '../mail/mail.css';
import './channels.css';
import { BadgeCheck, Plus, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { dateText, tr } from '@crm/shared/i18n';
import type { MessengersPage } from '@crm/shared/messengers';
import type { AccountAsk, AccountView, ChannelsPage, ChannelState, GoneAccount, MessengerView } from '@crm/shared/talk';
import { netOf } from '@crm/shared/upgrade/bridges';
import { api, useGet, useSend } from '../../../app/api';
import { Brand } from '../../../ui/Brand';
import { ConfirmButton, Empty, Loading, Pill } from '../../../ui/kit';
import { ChoiceGroupList, useChoices } from '../Choices';
import { Account, keyOf, PAGE, stateOf, titleOf, type Kind, type State } from './Account';
import { AccountDialog } from './AccountDialog';
import { LeftDialog, NumberCard, numberState, type Left } from './Number';
import { PersonalDialog } from './Personal';
import { Program, useBridges } from './Program';
import { isOfficial, shownWays } from './ways';
import { NumberWizard } from './Wizard';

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
const COLOR: Record<ChannelState['tone'], string> = { ok: 'green', warn: 'orange', bad: 'red', off: 'slate' };
/** Мессенджер и способы его подключить рядом, чтобы разница была видна до выбора. later: программы для этого способа ещё нет, и готовиться к нему рано. tucked: официальный способ здесь тоже есть, но компания его не показывает. */
function Messenger({ m, accounts, state, later, tucked, onAdd }: { m: MessengerView; accounts: AccountView[]; state: (a: AccountView) => State; later: (channel: string) => boolean; tucked: boolean; onAdd: (channel: string) => void }) {
  const both = m.ways.some((w) => !w.official);
  // Мессенджеры выключены на этом сервере целиком, а не только неофициальные. Бот живёт на своей странице, и его это не касается.
  const none = !m.ways.some((w) => w.page === null && w.state !== 'off');
  return (
    <li className="mail-box" id={`messenger-${m.id}`}>
      <div className="channel-name"><Brand channel={m.id} icon={m.icon} size={28} /><h3>{m.name}</h3></div>
      <ul className="channel-ways">
        {m.ways.map((w) => {
          const mine = accounts.filter((a) => a.channel === w.channel);
          // Подключено ещё не значит работает: число стоит у каждого состояния отдельно.
          const states = mine.map(state);
          const lacks = w.official && w.channel === null;
          const soon = !lacks && (w.channel === null || w.state === 'soon' || (!mine.length && later(w.channel)));
          // Мосту нужен свой сервер: там, где его не поставить, остаются причина и официальные способы рядом.
          const shut = !!w.obstacle && !!w.channel && netOf(w.channel) !== null;
          return (
            <li key={w.id}>
              <div className="channel-way">
                <b>{w.name}</b>
                {lacks ? <Pill color="slate">{tr('Пока нет')}</Pill> : soon ? <Pill color="slate">{tr('Скоро')}</Pill> : both && (!w.official || isOfficial(m, w)) && (w.official ? <span className="channel-mark"><BadgeCheck size={14} /> {tr('разрешено сервисом')}</span> : <span className="channel-mark" data-risk>{tr('неофициально')}</span>)}
                {w.status && <Pill color={COLOR[w.status.tone]}>{w.status.text}</Pill>}
                {states.filter((s, i) => states.findIndex((x) => x.text === s.text) === i).map((s) => <Pill key={s.text} color={s.color}>{`${s.text}: ${states.filter((x) => x.text === s.text).length}`}</Pill>)}
              </div>
              {(!soon || w.channel !== null) && <ul className="channel-lines">{w.lines.map((x) => <li key={x}>{x}</li>)}</ul>}
              {isOfficial(m, w) && !lacks && <p className="hint">{tr('На живых аккаунтах этот способ ещё не проверен.')}</p>}
              {w.obstacle && w.state === 'ready' && <p className="mail-warn"><TriangleAlert size={16} /><span>{w.obstacle}</span></p>}
              {w.state === 'off' ? <p className="hint">{w.official || none ? tr('На этом сервере мессенджеры выключены') : tr('На этом сервере разрешены только официальные подключения')}</p>
                : lacks ? null
                : soon ? <p className="hint">{w.channel === null || w.state === 'soon' ? tr('Ещё не готово. Появится в следующих версиях.') : tr('Программу для этого способа мы ещё проверяем. Как только проверим, здесь появится кнопка «Подключить».')}</p>
                : shut ? tucked && <p className="hint">{tr('Можно попробовать официальное подключение. Как его показать, написано внизу страницы.')}</p>
                : w.page ? <Link className="btn" href={w.page}>{tr('Настроить')}</Link>
                : <button type="button" className={w.official || mine.length ? 'btn' : 'btn primary'} onClick={() => onAdd(w.channel!)}><Plus size={16} /> {mine.length ? tr('Подключить ещё') : tr('Подключить')}</button>}
            </li>
          );
        })}
      </ul>
    </li>
  );
}

export default function Channels() {
  const { data, error } = useGet<ChannelsPage>('/channels');
  const { data: bridges } = useBridges();
  const { data: rules } = useChoices();
  const numbers = useGet<MessengersPage>('/messengers').data?.numbers ?? [];
  /** Открытое окно. key: подключение, которое в нём правят. Его нет, пока заводят новое. */
  const [edit, setEdit] = useState<{ channel: string; key: string | null } | null>(null);
  /** Мастер номера через мост. id: в какой номер входят, null: новый. */
  const [enter, setEnter] = useState<{ channel: string; id: string | null } | null>(null);
  const [personal, setPersonal] = useState<AccountView | null>(null);
  const [left, setLeft] = useState<Left | null>(null);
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
  const numberOf = (a: AccountView) => numbers.find((n) => n.id === a.id);
  const state = (a: AccountView): State => { const n = numberOf(a); return n ? numberState(n, a) : stateOf(a, kind(a.channel)); };
  /** Только что подтвердили или вернули: сразу спрашиваем, кому открыть, и просим ключи. */
  const open = (id: string) => setEdit({ channel: '', key: id });
  const add = (id: string) => (netOf(id) ? setEnter({ channel: id, id: null }) : setEdit({ channel: id, key: null }));
  const shown = edit?.key ? (data.accounts.find((a) => keyOf(a) === edit.key) ?? null) : null;
  const channel = shown?.channel ?? edit?.channel;
  /** Новая карточка стоит вверху страницы, а кнопка «Подключить» далеко внизу: показываем, чем всё закончилось. Сначала окно вернёт фокус на своё место. */
  const see = (at: string) => setTimeout(() => { const card = document.getElementById(at); const r = card?.getBoundingClientRect(); if (r && (r.top < 0 || r.bottom > innerHeight)) card!.scrollIntoView({ block: 'center' }); }, 120);
  const close = () => {
    const at = edit?.key;
    setEdit(null);
    // Аккаунт ждёт подтверждения: важнее карточки он.
    const first = shown?.status !== 'ok' && data.asks.some((a) => a.channel === channel);
    if (at || first) see(first ? 'channel-asks' : `account-${at}`);
  };
  // Каналы модулей: в списке мессенджеров их нет.
  const own = new Set(data.messengers.flatMap((m) => m.ways.map((w) => w.channel)));
  // Программа нужна, пока стоит, ставится или её ждёт номер. Ещё никто не подключал: о ней скажет мастер.
  const programs = (bridges?.bridges ?? []).filter((b) => b.version !== null || b.job || b.app || (!bridges!.off && (b.error || data.accounts.some((a) => a.channel === b.channel))));
  const adds = data.channels.filter((c) => c.connects && !own.has(c.id));
  const rule = rules?.values.officialWays === true;
  const { messengers, only, hidden, tucked } = shownWays(data, rule);
  /** Проверенной программы для этой сети ещё нет, и ключи просить рано. Список просто не скачался: об этом скажет мастер. */
  const later = (channel: string): boolean => { const b = bridges?.bridges.find((x) => x.channel === channel); return !!b && b.app !== undefined && b.version === null && !b.next && !b.job && !bridges!.off && !bridges!.list.error && bridges!.list.checkedAt !== null; };
  /** Официальный способ того же мессенджера, если его здесь видно и можно подключить. */
  const officialOf = (channel: string) => messengers.find((m) => m.ways.some((w) => w.channel === channel))?.ways.find((w) => w.official && w.channel && w.state === 'ready')?.channel ?? null;
  const official = enter && officialOf(enter.channel);
  return (
    <div className="settings-parts mail">
      {data.asks.length > 0 && <section id="channel-asks"><h2>{tr('Ждут подтверждения')}</h2><ul className="mail-boxes">{data.asks.map((x) => <Ask key={x.id} ask={x} onMade={open} />)}</ul></section>}
      {data.accounts.length > 0 && <section>
        <h2>{tr('Подключены')}</h2>
        <ul className="mail-boxes">
          {data.accounts.map((a) => {
            const c = kind(a.channel);
            const n = numberOf(a);
            const edits = () => setEdit({ channel: a.channel, key: keyOf(a) });
            return n ? <NumberCard key={a.id} a={a} c={c} n={n} b={bridges?.bridges.find((x) => x.channel === a.channel)} onEdit={edits} onEnter={() => setEnter({ channel: a.channel, id: a.id })} onPersonal={() => setPersonal(a)} onLeft={setLeft} />
              : <Account key={keyOf(a)} a={a} c={c} busy={busy === a.id && !!a.id} onCheck={() => check.mutate(a.id!)} onEdit={edits} />;
          })}
        </ul>
      </section>}
      {programs.length > 0 && <section>
        <h2>{tr('Программы мостов')}</h2>
        <ul className="mail-boxes">{programs.map((b) => <Program key={b.net} b={b} icon={kind(b.channel)?.icon} list={bridges!.list} off={bridges!.off} onConnect={data.accounts.some((a) => a.channel === b.channel) ? undefined : () => add(b.channel)} />)}</ul>
      </section>}
      {data.gone.length > 0 && <section>
        <h2>{tr('Отключены')}</h2>
        <p className="hint">{tr('Переписка с клиентами осталась. Верните подключение, впишите ключи или войдите заново, и она продолжится в тех же диалогах.')}</p>
        <ul className="channel-goners">{data.gone.map((g) => <Gone key={g.id} g={g} c={kind(g.channel)} onBack={(id) => (netOf(g.channel) ? setEnter({ channel: g.channel, id }) : open(id))} />)}</ul>
      </section>}
      <section>
        <h2>{tr('Что можно подключить')}</h2>
        <p className="hint">{tr('Клиенты пишут на номера и аккаунты компании, а сотрудники отвечают прямо во «Входящих» и в заявках.')}</p>
        <ul className="mail-boxes">{messengers.map((m) => <Messenger key={m.id} m={m} accounts={data.accounts} state={state} later={later} tucked={tucked.includes(m.id)} onAdd={add} />)}</ul>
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
      <ChoiceGroupList group="clients" only={(id) => id === 'coldDays' || id === 'clientGone' || id === 'holdHours' || (id === 'bridgeUpdates' && programs.length > 0) || (id === 'officialWays' && rule && !only)} title={tr('Правила переписки')} />
      {hidden && (
        <div className="channel-official">
          <p>{tr('Есть и официальные подключения: WhatsApp и Instagram через Meta, обычный аккаунт Телеграма через своего бота. На живых аккаунтах мы их ещё не проверяли.')}</p>
          {rules?.may.includes('officialWays') ? <Link className="link" href="/settings/choices#officialWays">{tr('Как их показать')}</Link> : <p>{tr('Показать их здесь может администратор.')}</p>}
        </div>
      )}
      {enter && <NumberWizard channel={kind(enter.channel)} id={enter.id} name={data.accounts.find((a) => a.id === enter.id)?.name} taken={data.accounts.map((a) => a.name)} onMade={(id) => setEnter({ ...enter, id })} onClose={() => { setEnter(null); if (enter.id) see(`account-${enter.id}`); }} onOfficial={official ? () => { setEnter(null); add(official); } : undefined} />}
      {personal && <PersonalDialog id={personal.id!} channel={personal.channel} name={personal.name} onClose={() => setPersonal(null)} />}
      {left && <LeftDialog left={left} onClose={() => setLeft(null)} />}
      {edit && channel && <AccountDialog channel={kind(channel)} account={shown} asks={data.asks.filter((a) => a.channel === channel)} onClose={close} onMade={(id) => setEdit({ channel, key: id })} />}
    </div>
  );
}
