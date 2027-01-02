// «Настройки → Телеграм»: боты и их меню, группы, что бот пишет и кто из сотрудников привязан.
import { Check, Plus, Send, TriangleAlert, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { locale, tr } from '@crm/shared/i18n';
import { ALWAYS, NOTICES, type NoticeKind } from '@crm/shared/notices';
import { BOT_KINDS, GROUP_EVENTS, type BotCheck, type BotView, type GroupView, type TelegramChoices, type TelegramPage, type TelegramSettings } from '@crm/shared/telegram';
import { api, useGet, useSend } from '../../../app/api';
import { useCan, useDirectory, useMe } from '../../../app/session';
import { Chips, ConfirmButton, Dialog, Empty, IconButton, Loading, Picker, Pill } from '../../../ui/kit';
import { ChoiceGroupList } from '../Choices';
import { BotDialog } from './BotDialog';
import { GroupDialog } from './GroupDialog';
import { MenuDialog } from './MenuDialog';
import './telegram.css';

const when = (at: string) => new Date(at).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function Bot({ bot, check, onEdit, onMenu }: { bot: BotView; check: { busy: boolean; result?: BotCheck; run: () => void }; onEdit: () => void; onMenu: () => void }) {
  const d = useDirectory();
  const state = !bot.hasToken ? { color: 'orange', text: tr('Нужен токен') } : bot.status === 'error' ? { color: 'red', text: tr('Не работает⟨подключение⟩') } : bot.status === 'ok' ? { color: 'green', text: tr('Работает') } : { color: 'slate', text: tr('Не проверен') };
  const { result } = check;
  return (
    <li className="tg-card">
      <div className="tg-top">
        <div><b>{bot.name}</b>{bot.username && <small><a href={`https://t.me/${bot.username}`} target="_blank" rel="noreferrer">@{bot.username}</a></small>}</div>
        <Pill color={state.color}>{state.text}</Pill>
      </div>
      <dl className="tg-facts">
        <div><dt>{tr('Для кого')}</dt><dd>{bot.teamId ? tr('Команда «{name}»', { name: d.team(bot.teamId)?.name ?? '' }) : bot.kind === 'client' ? tr('Для всех клиентов') : tr('Для всех сотрудников')}</dd></div>
        {bot.kind === 'staff' && <div><dt>{tr('Привязаны')}</dt><dd>{tr('{n} {n|сотрудник|сотрудника|сотрудников}', { n: bot.people })}</dd></div>}
        <div><dt>{tr('В меню')}</dt><dd>{bot.menu.length ? bot.menu.map((x) => x.name).join(', ') : tr('Кнопок пока нет')}</dd></div>
        {bot.seenAt && <div><dt>{tr('Последний ответ')}</dt><dd>{when(bot.seenAt)}</dd></div>}
      </dl>
      {bot.error && !result && <p className="form-error" role="alert">{bot.error}</p>}
      {result && !check.busy && <p className="tg-result" role="status" data-ok={result.ok || undefined}>{result.ok ? <Check size={16} /> : <TriangleAlert size={16} />}<span>{result.ok ? tr('Бот отвечает.') : result.error}</span></p>}
      {result && !result.joins && bot.kind === 'staff' && <p className="hint">{tr('Добавлять этого бота в группы запрещено. Разрешить можно в BotFather: Bot Settings, Allow Groups.')}</p>}
      <div className="row wrap">
        <button type="button" className="btn" onClick={onMenu}>{tr('Меню бота')}</button>
        {bot.hasToken && <button type="button" className="btn" disabled={check.busy} onClick={check.run}>{check.busy ? tr('Проверяем…') : tr('Проверить')}</button>}
        <button type="button" className={bot.hasToken ? 'btn' : 'btn primary'} onClick={onEdit}>{bot.hasToken ? tr('Изменить') : tr('Вставить токен')}</button>
      </div>
    </li>
  );
}

function Group({ g, choices, onEdit }: { g: GroupView; choices?: TelegramChoices; onEdit: () => void }) {
  const name = (id: string | null) => (id ? (choices?.processes.find((p) => p.id === id)?.name ?? tr('процесс удалён')) : tr('любой процесс'));
  return (
    <li className="tg-card">
      <div className="tg-top">
        <div><b>{g.name}</b><small>{g.chat === null ? tr('Чат ещё не выбран') : g.chat !== g.name ? tr('Чат «{name}»', { name: g.chat }) : tr('Чат в Телеграме')}</small></div>
        {g.gone ? <Pill color="red">{tr('Бота убрали из чата')}</Pill> : g.chat === null ? <Pill color="orange">{tr('Нужен чат')}</Pill> : g.rules.length ? <Pill color="green">{tr('Пишет')}</Pill> : <Pill>{tr('Молчит')}</Pill>}
      </div>
      {g.addedBy && !g.addedBy.known && !g.rules.length && <p className="tg-warn"><TriangleAlert size={16} /><span>{tr('Кто добавил бота: {name}. Такого сотрудника в CRM нет, поэтому сначала убедитесь, что это ваш чат.', { name: g.addedBy.name })}</span></p>}
      {g.rules.length > 0 && <ul className="tg-rules">{g.rules.map((r, i) => <li key={i}><b>{name(r.processId)}</b> {r.events.map((e) => tr(GROUP_EVENTS[e]).toLowerCase()).join(', ')}</li>)}</ul>}
      <div className="row wrap"><button type="button" className="btn" onClick={onEdit}>{g.rules.length ? tr('Изменить') : tr('Настроить')}</button></div>
    </li>
  );
}

/** Подробности включают по одному процессу и после предупреждения. */
function Details({ s, choices, save }: { s: TelegramSettings; choices?: TelegramChoices; save: (next: TelegramSettings) => void }) {
  const [open, setOpen] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  const free = (choices?.processes ?? []).filter((p) => p.watch && !p.closed && !s.details.includes(p.id));
  const names = s.details.map((id) => ({ id, name: choices?.processes.find((p) => p.id === id)?.name ?? '…' }));
  return (
    <>
      <p className="hint">{tr('По умолчанию бот пишет только суть: «Нужно ваше решение: „подтверждает платёж“. Заявка № 128». Без сумм, имён и текста, который вписали люди.')}</p>
      {names.length > 0 && (
        <ul className="panel tg-list">
          {names.map((p) => <li key={p.id}><span>{p.name}<small>{tr('Бот пишет поля и суммы')}</small></span><IconButton label={tr('Больше не писать подробно')} side="left" onClick={() => save({ ...s, details: s.details.filter((x) => x !== p.id) })}><X size={16} /></IconButton></li>)}
        </ul>
      )}
      <button type="button" className="btn" disabled={!free.length} onClick={() => { setIds([]); setOpen(true); }}>{tr('Писать подробно о процессе')}</button>
      {open && (
        <Dialog open onOpenChange={setOpen} title={tr('Писать подробно')}>
          <div className="tg-form">
            <p className="tg-warn"><TriangleAlert size={16} /><span>{tr('Название заявки, её поля и суммы будут храниться на серверах Телеграма и на телефонах всех, кому пишет бот, в том числе в группах. Личные и скрытые поля бот не отправляет, пока это не разрешено в разделе «Правила», а пароли и секреты не отправляет никогда.')}</span></p>
            <div className="input-field"><span>{tr('Процессы')}</span><Picker multiple label={tr('Процессы')} placeholder={tr('Не выбраны')} value={ids} options={free.map((p) => ({ value: p.id, label: p.name }))} onChange={setIds} /></div>
            <p className="hint">{tr('Процессов, где платят зарплату или меняют людей и права, в списке нет: о них бот пишет только номер заявки.')}</p>
            <div className="dialog-actions"><button type="button" className="btn primary" disabled={!ids.length} onClick={() => { save({ ...s, details: [...s.details, ...ids] }); setOpen(false); }}>{tr('Понятно, включить')}</button></div>
          </div>
        </Dialog>
      )}
    </>
  );
}

const KINDS = (Object.keys(NOTICES) as NoticeKind[]).filter((k) => !ALWAYS.includes(k));

export default function Telegram() {
  const { data, error } = useGet<TelegramPage>('/telegram');
  const { data: choices } = useGet<TelegramChoices>('/telegram/choices');
  const me = useMe();
  const users = useCan('users');
  const settings = useCan('settings');
  const [edit, setEdit] = useState<BotView | 'new' | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [group, setGroup] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, { busy: boolean; result?: BotCheck }>>({});
  const save = useSend((next: TelegramSettings) => api.put('/telegram/settings', next), { refresh: ['/telegram', '/cabinet'], done: tr('Сохранено') });
  const unlink = useSend((id: string) => api.del(`/telegram/people/${id}`), { refresh: ['/telegram'], done: tr('Телеграм отвязан') });
  const run = useSend(async (id: string) => {
    setResults((r) => ({ ...r, [id]: { busy: true } }));
    const result = await api.post<BotCheck>(`/telegram/bots/${id}/check`).catch((e: Error): BotCheck => ({ ok: false, error: e.message, joins: true }));
    setResults((r) => ({ ...r, [id]: { busy: false, result } }));
  }, { refresh: ['/telegram'] });
  if (error) return <Empty title={tr('Телеграм не загрузился')} text={error.message} />;
  if (!data) return <Loading />;
  const s = data.settings;
  const staff = data.bots.some((b) => b.kind === 'staff');
  const editing = menu && data.bots.find((b) => b.id === menu);
  const shown = group && data.groups.find((g) => g.id === group);
  return (
    <div className="settings-parts tg">
      <section>
        <h2>{tr('Боты')}</h2>
        {settings && <p className="hint">{tr('Клиенты пишут не боту, а на обычный аккаунт компании?')} <Link className="link" href="/settings/channels">{tr('Подключите его в «Каналах»')}</Link></p>}
        {data.bots.length ? (
          <ul className="tg-cards">
            {data.bots.map((b) => <Bot key={b.id} bot={b} check={{ ...(results[b.id] ?? { busy: false }), run: () => run.mutate(b.id) }} onEdit={() => setEdit(b)} onMenu={() => setMenu(b.id)} />)}
          </ul>
        ) : (
          <ul className="tg-kinds">
            {Object.values(BOT_KINDS).map((k) => <li key={k.name}><Send size={18} /><span><b>{tr(k.name)}</b><small>{tr(k.about)}.</small></span></li>)}
          </ul>
        )}
        <button type="button" className={data.bots.length ? 'btn' : 'btn primary'} onClick={() => setEdit('new')}><Plus size={16} /> {tr('Подключить бота')}</button>
      </section>
      {staff && (
        <section>
          <h2>{tr('Группы')}</h2>
          <p className="hint">{tr('Добавьте бота для сотрудников в чат в Телеграме, и чат появится здесь. Пока вы не выбрали, о чём туда писать, бот молчит.')}</p>
          {data.groups.length > 0 && <ul className="tg-cards">{data.groups.map((g) => <Group key={g.id} g={g} choices={choices} onEdit={() => setGroup(g.id)} />)}</ul>}
        </section>
      )}
      {staff && (
        <section>
          <h2>{tr('Подробности в сообщениях')}</h2>
          <Details s={s} choices={choices} save={(next) => save.mutate(next)} />
        </section>
      )}
      <section>
        <h2>{tr('Обязательные уведомления')}</h2>
        <p className="hint">{tr('От отмеченных сотрудник отказаться не может ни в CRM, ни в Телеграме. В тихие часы они приходят без звука. Остальные каждый выбирает сам.')}</p>
        <Chips options={KINDS.map((k) => ({ value: k, label: tr(NOTICES[k]) }))} value={s.must} onChange={(must) => save.mutate({ ...s, must })} />
      </section>
      <ChoiceGroupList group="tasks" only={(id) => id === 'phoneRisky'} title={tr('Что можно решать в боте')} />
      <ChoiceGroupList group="clients" only={(id) => id === 'botForms' || id === 'holdHours'} title={tr('Клиенты и боты')} />
      {data.people.length > 0 && (
        <section>
          <h2>{tr('Кто привязал Телеграм')}<small className="tg-count">{data.people.length.toLocaleString(locale())}</small></h2>
          <ul className="panel tg-list">
            {data.people.map((p) => (
              <li key={p.userId}>
                <span>{p.name}<small>{[p.username && `@${p.username}`, data.bots.find((b) => b.id === p.botId)?.name ?? tr('бот отключён'), p.stopped && tr('остановил бота, сообщения не доходят')].filter(Boolean).join(', ')}</small></span>
                {users && p.userId !== me.id && <ConfirmButton className="link" title={tr('Отвязать Телеграм: {name}?', { name: p.name })} text={tr('Бот перестанет писать сотруднику и принимать его нажатия. Привязать снова он сможет сам.')} confirm={tr('Отвязать')} disabled={unlink.isPending} onConfirm={() => unlink.mutate(p.userId)}>{tr('Отвязать')}</ConfirmButton>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {edit && <BotDialog bot={edit === 'new' ? null : edit} hooks={data.hooks} onClose={() => setEdit(null)} onSaved={(id, first) => { setEdit(null); if (first) setMenu(id); }} />}
      {editing && <MenuDialog key={editing.id} bot={editing} choices={choices} onClose={() => setMenu(null)} />}
      {shown && <GroupDialog key={shown.id} group={shown} others={data.groups} bots={data.bots} choices={choices} onClose={() => setGroup(null)} />}
    </div>
  );
}
