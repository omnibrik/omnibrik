// «Забрать переписку»: человек написал впервые, а его сообщение осталось в «Запросах» на телефоне. Ищем его по @имени и берём последние сообщения. Открывается из «Входящих» и с карточки аккаунта.
import { useState, type FormEvent } from 'react';
import { useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { PullChat, PulledChat, PullPlace } from '@crm/shared/messengers';
import { BRIDGES, netOf } from '@crm/shared/upgrade/bridges';
import { api, useGet, useSend } from '../../app/api';
import { Brand } from '../../ui/Brand';
import { Dialog, Select } from '../../ui/kit';
import { say } from '../../ui/toast';
import { useChannels } from './channels';
import { clock } from './parts';

/** Аккаунты, из которых этому сотруднику есть что забрать. Таких нет: ни кнопки, ни сигнала. */
export const usePulls = (): PullPlace[] => useGet<PullPlace[]>('/messengers/pull').data ?? [];
/** Сигнал снимает человек: открыл «Запросы» на телефоне и посмотрел. */
export const useChecked = () => useSend((id: string) => api.post(`/messengers/${id}/checked`), { refresh: ['/messengers', '/channels'] });
const appOf = (channel: string): string => { const net = netOf(channel); return net ? tr(BRIDGES[net].name) : ''; };
export const missedText = (x: { channel: string; missed?: string | null }): string => tr('Похоже, в {app} написал новый человек ({time}), но сообщение не пришло. Откройте «Запросы» на телефоне, где открыт этот аккаунт', { app: appOf(x.channel), time: clock(x.missed!) });
/** Строка над диалогами. Из какого аккаунта потерялось, CRM знает не всегда: тогда отмечены все. */
export function Lost({ places, onPull }: { places: PullPlace[]; onPull: () => void }) {
  const channels = useChannels();
  const [x] = places;
  if (!x) return null;
  const text = places.length === 1 ? tr('«{name}»: похоже, написал новый человек, но сообщение не пришло', { name: x.name })
    : places.every((p) => p.channel === x.channel) ? tr('Похоже, в один из аккаунтов {app} написал новый человек, но сообщение не пришло', { app: appOf(x.channel) }) : tr('Похоже, в один из аккаунтов написал новый человек, но сообщение не пришло');
  return <button type="button" className="inbox-lost" onClick={onPull}>{[...new Set(places.map((p) => p.channel))].map((c) => <Brand key={c} channel={c} icon={channels.icon(c)} size={16} />)}<span>{text}</span></button>;
}

/** id: с какого аккаунта начать. */
export function PullDialog({ places, id, onClose }: { places: PullPlace[]; id?: string; onClose: () => void }) {
  const [, go] = useLocation();
  const [from, setFrom] = useState(id ?? (places.find((x) => x.missed) ?? places[0])?.id);
  const place = places.find((x) => x.id === from) ?? places[0];
  const [nick, setNick] = useState('');
  const checked = useChecked();
  const channels = useChannels();
  const logo = (x: PullPlace) => <Brand channel={x.channel} icon={channels.icon(x.channel)} size={18} />;
  const pull = useSend((body: PullChat) => api.post<PulledChat>(`/messengers/${place.id}/pull`, body), {
    shown: true,
    refresh: ['/inbox', '/messengers'],
    onDone: (r) => {
      say(r.known ? tr('Этот чат уже в CRM. Если сообщения в нём не видно, оно осталось в телефоне') : tr('Переписка здесь'));
      onClose();
      go(`/inbox/${r.dialogId}`);
    },
  });
  if (!place) return null;
  const wrong = pull.error?.fields.nick;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Забрать переписку')} about={tr('Человек написал, а диалога с ним нет? CRM найдёт его по @имени и возьмёт последние сообщения. Ему ничего не придёт, и запрос останется непринятым.')}>
      <form className="form" onSubmit={(e: FormEvent) => { e.preventDefault(); if (nick.trim() && !pull.isPending) pull.mutate({ nick: nick.trim() }); }}>
        {places.length > 1 && <div className="input-field"><span>{tr('Из какого аккаунта')}</span><Select label={tr('Из какого аккаунта')} value={place.id} options={places.map((x) => ({ value: x.id, label: x.name, icon: logo(x), ...(x.missed ? { hint: tr('похоже, здесь потерялось сообщение') } : {}) }))} onChange={(v) => { setFrom(v); pull.reset(); }} /></div>}
        {places.length === 1 && <p className="pull-from">{logo(place)} <span>{channels.place(place.channel, place.name)}</span></p>}
        {place.missed && (
          <div className="pull-missed" role="status">
            <p>{missedText(place)}</p>
            <button type="button" className="btn small" disabled={checked.isPending} onClick={() => checked.mutate(place.id)}>{tr('Посмотрели на телефоне')}</button>
          </div>
        )}
        <label className="input-field">
          <span>{tr('@имя человека')}</span>
          <input className="input" autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={200} disabled={pull.isPending} value={nick} onChange={(e) => { setNick(e.target.value); if (pull.error) pull.reset(); }} aria-invalid={!!wrong || undefined} />
          <small className="hint">{tr('Оно видно в «Запросах» на телефоне. Подойдёт и ссылка на его страницу. Телефон не у вас? Попросите того, у кого он, прислать @имя.')}</small>
          {wrong && <small className="form-error" role="alert">{wrong}</small>}
        </label>
        {pull.isPending && <p className="pull-busy" role="status"><span className="spinner" /> {tr('Ищем. Это занимает до минуты…')}</p>}
        {pull.error && !wrong && <p className="form-error" role="alert">{pull.error.message}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>{pull.isPending ? tr('Закрыть') : tr('Отмена')}</button>
          <button type="submit" className="btn primary" disabled={!nick.trim() || pull.isPending}>{tr('Найти и забрать')}</button>
        </div>
      </form>
    </Dialog>
  );
}
