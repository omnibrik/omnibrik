// Личный кабинет, «Уведомления»: привязать свой Телеграм, выбрать, о чём писать и когда молчать. Пока ботов нет, блок не виден.
import { ExternalLink, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { locale, tr } from '@crm/shared/i18n';
import { NOTICES, type NoticeKind } from '@crm/shared/notices';
import type { LinkedPerson, MyTelegram, TelegramLink } from '@crm/shared/telegram';
import { api, useGet, useSend } from '../../../app/api';
import { useCan, useDirectory, useMe } from '../../../app/session';
import { Chips, ConfirmButton, Dialog, Segmented, Toggle } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import './telegram.css';

const KINDS = Object.keys(NOTICES) as NoticeKind[];
const MINE = ['/telegram/mine', '/signin'];
const clock = (at: string) => new Date(at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });

function Connect({ data, onClose }: { data: MyTelegram; onClose: () => void }) {
  const [botId, setBotId] = useState(data.bots[0].id);
  const [link, setLink] = useState<TelegramLink | null>(null);
  const get = useSend((id: string) => api.post<TelegramLink>('/telegram/link', { botId: id }), { onDone: setLink });
  const bot = data.bots.find((b) => b.id === botId);
  const since = useRef(data.link?.since);
  // Ссылку берём сразу, как открыли окно: лишний шаг тут не нужен.
  useEffect(() => get.mutate(botId), [botId]);
  useEffect(() => {
    if (!data.link || data.link.since === since.current) return;
    say(tr('Телеграм подключён'));
    onClose();
  }, [data.link?.since]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Подключить Телеграм')}>
      <div className="tg-form tg-connect">
        {data.bots.length > 1 && <Segmented label={tr('Какой бот')} value={botId} options={data.bots.map((b) => ({ value: b.id, label: b.name }))} onChange={(id) => { setLink(null); setBotId(id); }} />}
        {get.error && <p className="form-error" role="alert">{get.error.message}</p>}
        {link && (
          <>
            <p>{tr('Откройте бота @{name} и нажмите «Старт».', { name: bot?.username ?? '' })}</p>
            <a className="btn primary" href={link.url} target="_blank" rel="noreferrer"><Send size={16} /> {tr('Открыть Телеграм')}</a>
            <p className="hint">{tr('Телеграм на телефоне? Наведите на код камеру:')}</p>
            <img className="tg-qr" alt={tr('QR-код со ссылкой на бота')} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(link.qr)}`} />
            <p className="hint" role="status">{tr('Ссылка только для вас, сработает один раз и до {time}. Когда бот ответит, это окно закроется само.', { time: clock(link.until) })}</p>
            <button type="button" className="link" disabled={get.isPending} onClick={() => get.mutate(botId)}>{tr('Получить новую ссылку')}</button>
          </>
        )}
      </div>
    </Dialog>
  );
}

function Linked({ data, onOther }: { data: MyTelegram; onOther: () => void }) {
  const mine = data.link!;
  const [draft, setDraft] = useState<NoticeKind[] | null>(null);
  const [quiet, setQuiet] = useState(mine.quiet);
  const put = useSend((b: { kinds?: NoticeKind[]; quiet?: MyTelegram['link'] extends infer L ? L extends { quiet: infer Q } ? Q : never : never }) => api.put('/telegram/mine', b), { refresh: ['/telegram/mine'] });
  const off = useSend(() => api.del('/telegram/mine'), { refresh: MINE, done: tr('Телеграм отвязан') });
  // Несколько быстрых нажатий уходят по очереди, чтобы последнее не обогнало предыдущее.
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const kinds = draft ?? mine.kinds;
  const choose = (next: NoticeKind[]) => {
    setDraft(next);
    line.current = line.current.then(() => put.mutateAsync({ kinds: next })).catch(() => setDraft(null));
  };
  const silence = (next: typeof quiet) => {
    setQuiet(next);
    if (!next || (next.from && next.to && next.from !== next.to)) line.current = line.current.then(() => put.mutateAsync({ quiet: next })).catch(() => setQuiet(mine.quiet));
  };
  const bot = data.bots.find((b) => b.id === mine.botId);
  const free = KINDS.filter((k) => !data.must.includes(k));
  return (
    <>
      <div className="tg-top">
        <div><b>{tr('Телеграм подключён')}</b><small>{[mine.username ? `@${mine.username}` : mine.name, bot && tr('бот @{name}', { name: bot.username })].filter(Boolean).join(', ')}</small></div>
        <div className="row wrap">
          {data.bots.length > 0 && (!bot || data.bots.length > 1) && <button type="button" className="btn" onClick={onOther}>{bot ? tr('Другой бот') : tr('Подключить')}</button>}
          <ConfirmButton title={tr('Отвязать Телеграм?')} text={tr('Уведомления туда больше не придут, а кнопки под старыми сообщениями перестанут работать. Если вы входите с кодом из Телеграма, этот способ тоже отключится.')} confirm={tr('Отвязать')} disabled={off.isPending} onConfirm={() => off.mutate()}>{tr('Отвязать')}</ConfirmButton>
        </div>
      </div>
      {!bot && <p className="tg-warn"><span>{tr('Бота, который вам писал, отключили. Подключите другого.')}</span></p>}
      {bot && mine.stopped && <p className="tg-warn"><span>{tr('Вы остановили бота, поэтому сообщения не доходят.')} <a href={`https://t.me/${bot.username}`} target="_blank" rel="noreferrer">{tr('Откройте его и нажмите «Старт»')} <ExternalLink size={13} /></a></span></p>}
      <div className="input-field"><span>{tr('О чём писать в Телеграм')}</span><Chips options={free.map((k) => ({ value: k, label: tr(NOTICES[k]) }))} value={kinds.filter((k) => free.includes(k))} onChange={(v) => choose([...v, ...kinds.filter((k) => !free.includes(k))])} /></div>
      {data.must.length > 0 && <p className="hint">{tr('Приходят всегда, так решил администратор: {names}.', { names: data.must.map((k) => tr(NOTICES[k]).toLowerCase()).join(', ') })}</p>}
      <Toggle on={!!quiet} onChange={(on) => silence(on ? { from: '22:00', to: '08:00' } : null)}>{tr('Не беспокоить по часам')}</Toggle>
      {quiet && (
        <div className="tg-quiet">
          <label><span>{tr('с')}</span><input className="input" type="time" required value={quiet.from} onChange={(e) => silence({ ...quiet, from: e.target.value })} /></label>
          <label><span>{tr('до')}</span><input className="input" type="time" required value={quiet.to} onChange={(e) => silence({ ...quiet, to: e.target.value })} /></label>
          <small className="hint">{tr('По часам компании. Накопившееся придёт, когда тихое время закончится.')}</small>
        </div>
      )}
      {(put.error ?? off.error) && <p className="form-error" role="alert">{(put.error ?? off.error)!.message}</p>}
    </>
  );
}

export function TelegramMine() {
  const { data } = useGet<MyTelegram>('/telegram/mine');
  const [open, setOpen] = useState(false);
  if (!data || (!data.link && !data.bots.length)) return null;
  return (
    <section className="panel tg-mine">
      {data.link ? <Linked key={data.link.since} data={data} onOther={() => setOpen(true)} /> : (
        <div className="tg-top">
          <div><b>{tr('Телеграм')}</b><small>{tr('Уведомления придут в чат с ботом. Там же можно взять задачу, подтвердить или отказать.')}</small></div>
          <button type="button" className="btn primary" onClick={() => setOpen(true)}><Send size={16} /> {tr('Подключить Телеграм')}</button>
        </div>
      )}
      {open && data.bots.length > 0 && <Connect data={data} onClose={() => setOpen(false)} />}
    </section>
  );
}

/** Блок на карточке сотрудника: привязан ли Телеграм, и кнопка, если телефон потерян. */
export function TelegramUserBlock({ userId }: { userId: string }) {
  const me = useMe();
  const d = useDirectory();
  const may = useCan('users') && me.id !== userId;
  const url = `/telegram/people/${userId}`;
  const { data } = useGet<{ person: LinkedPerson | null }>(may ? url : null);
  const off = useSend(() => api.del(url), { refresh: ['/telegram', `/users/${userId}/signin`], done: tr('Телеграм отвязан') });
  const p = data?.person;
  if (!p) return null;
  return (
    <section className="card-block">
      <h3>{tr('Телеграм')}</h3>
      <p className="hint">{[p.username && `@${p.username}`, p.stopped ? tr('бот остановлен, сообщения не доходят') : tr('уведомления приходят')].filter(Boolean).join(', ')}</p>
      <ConfirmButton title={tr('Отвязать Телеграм: {name}?', { name: d.user(userId)?.name ?? '' })} text={tr('Бот перестанет писать сотруднику и принимать его нажатия. Привязать снова он сможет сам.')} confirm={tr('Отвязать')} disabled={off.isPending} onConfirm={() => off.mutate()}>{tr('Отвязать Телеграм')}</ConfirmButton>
    </section>
  );
}
