// Отбор диалогов: канал, наш номер, кто ведёт, новые и не ушедшие. Спрятан за кнопкой: каждый день нужен не всем.
import { ListFilter, X } from 'lucide-react';
import { Popover } from 'radix-ui';
import { tr } from '@crm/shared/i18n';
import { inboxScope } from '@crm/shared/rights';
import type { InboxFilters } from '@crm/shared/talk';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory, useMe } from '../../app/session';
import { Select, Toggle } from '../../ui/kit';

export interface Sift {
  channel?: string;
  account?: string;
  /** none: никто не взял. */
  assignee?: string;
  unread?: boolean;
  failed?: boolean;
}
export const siftQuery = (s: Sift): string => Object.entries(s).filter(([, v]) => v).map(([k, v]) => `&${k}=${v === true ? 1 : encodeURIComponent(String(v))}`).join('');
export const isSifted = (s: Sift): boolean => Object.values(s).some(Boolean);
const ANY = '-';

export function FilterButton({ value: s, onChange }: { value: Sift; onChange: (s: Sift) => void }) {
  const me = useMe();
  const d = useDirectory();
  const { data } = useGet<InboxFilters>('/inbox/filters');
  const n = [s.channel, s.assignee, s.unread, s.failed].filter(Boolean).length;
  const accounts = data?.channels.find((c) => c.id === s.channel)?.accounts ?? [];
  const people = (data?.people ?? []).filter((id) => id !== me.id).map((id) => ({ value: id, label: d.user(id)?.name ?? '…' })).sort((a, b) => a.label.localeCompare(b.label));
  const pick = (v: string) => (v === ANY ? undefined : v);
  return (
    <Popover.Root>
      <Popover.Trigger asChild><button type="button" className="icon-btn inbox-sift" data-on={n > 0 || undefined} aria-label={n ? tr('Отбор, выбрано: {n}', { n }) : tr('Отбор')} title={tr('Отбор')}><ListFilter size={18} />{n > 0 && <b>{n}</b>}</button></Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="menu inbox-sifts" align="end" sideOffset={6} collisionPadding={8}>
          {(data?.channels.length ?? 0) > 1 && <div className="input-field"><span>{tr('Канал')}</span><Select label={tr('Канал')} value={s.channel ?? ANY} onChange={(v) => onChange({ ...s, channel: pick(v), account: undefined })} options={[{ value: ANY, label: tr('Любой') }, ...data!.channels.map((c) => ({ value: c.id, label: c.name }))]} /></div>}
          {accounts.length > 0 && <div className="input-field"><span>{tr('Наш номер или ящик')}</span><Select label={tr('Наш номер или ящик')} value={s.account ?? ANY} onChange={(v) => onChange({ ...s, account: pick(v) })} options={[{ value: ANY, label: tr('Любой') }, ...accounts.map((a) => ({ value: a.account, label: a.name }))]} /></div>}
          {inboxScope(me.access) !== 'own' && <div className="input-field"><span>{tr('Кто ведёт')}</span><Select label={tr('Кто ведёт')} value={s.assignee ?? ANY} onChange={(v) => onChange({ ...s, assignee: pick(v) })} options={[{ value: ANY, label: tr('Кто угодно') }, { value: 'none', label: tr('Никто не взял') }, { value: me.id, label: tr('Я') }, ...people]} /></div>}
          <Toggle on={!!s.unread} onChange={(unread) => onChange({ ...s, unread })}>{tr('Только непрочитанные')}</Toggle>
          <Toggle on={!!s.failed} onChange={(failed) => onChange({ ...s, failed })}>{tr('Где сообщение не ушло')}</Toggle>
          {n > 0 && <button type="button" className="link" onClick={() => onChange({})}>{tr('Показать все')}</button>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Что сейчас отобрано: иначе короткий список выглядит как потерянные диалоги. */
export function FilterLine({ value: s, onChange }: { value: Sift; onChange: (s: Sift) => void }) {
  const d = useDirectory();
  const { data } = useGet<InboxFilters>('/inbox/filters');
  const readAll = useSend(() => api.post('/inbox/seen'), { refresh: ['/inbox?', '/inbox/unread'], done: tr('Всё прочитано') });
  if (!isSifted(s)) return null;
  const channel = data?.channels.find((c) => c.id === s.channel);
  const chips: { text: string; off: Partial<Sift> }[] = [
    ...(s.channel ? [{ text: [channel?.name ?? s.channel, channel?.accounts.find((a) => a.account === s.account)?.name].filter(Boolean).join(', '), off: { channel: undefined, account: undefined } }] : []),
    ...(s.assignee ? [{ text: s.assignee === 'none' ? tr('Никто не взял') : (d.user(s.assignee)?.name ?? '…'), off: { assignee: undefined } }] : []),
    ...(s.unread ? [{ text: tr('Непрочитанные'), off: { unread: false } }] : []),
    ...(s.failed ? [{ text: tr('Не ушло'), off: { failed: false } }] : []),
  ];
  return (
    <div className="inbox-sifted">
      {chips.map((c) => <button key={c.text} type="button" className="chip" aria-label={tr('Убрать отбор: {name}', { name: c.text })} onClick={() => onChange({ ...s, ...c.off })}>{c.text} <X size={13} /></button>)}
      {s.unread && <button type="button" className="link" disabled={readAll.isPending} onClick={() => readAll.mutate()}>{tr('Прочитать все')}</button>}
    </div>
  );
}
