// «Это тот же человек»: два диалога становятся одним, а если у них разные карточки клиентов, то и карточки.
import { useRef, useState, type FormEvent } from 'react';
import { tr } from '@crm/shared/i18n';
import type { DialogDetail, InboxList } from '@crm/shared/talk';
import { api, queryClient, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Picker, Toggle } from '../../ui/kit';
import { useChannels } from './channels';

/** with: диалог уже выбран, его подсказала система. */
export function Merge({ d, with: known, onClose }: { d: DialogDetail; with?: string; onClose: () => void }) {
  const [text, setText] = useState('');
  const [other, setOther] = useState<string | null>(known ?? null);
  const found = useGet<InboxList>(`/inbox?tab=any&search=${encodeURIComponent(text)}`);
  const [cards, setCards] = useState(true);
  const merge = useSend((rows: boolean) => api.post(`/inbox/${d.id}/merge`, { dialogId: other, rows }), { refresh: ['/inbox', ...(d.row ? [`/bases/${d.row.baseId}`, '/rows'] : [])], done: tr('Диалоги объединены'), onDone: () => { queryClient.removeQueries({ queryKey: [`/inbox/${other}`] }); onClose(); } });
  // Второй диалог при объединении исчезает: пока оно идёт и после него заново его не спрашиваем.
  const live = useGet<DialogDetail>(other && !merge.isPending && !merge.isSuccess ? `/inbox/${other}` : null).data;
  const kept = useRef<DialogDetail>(undefined);
  if (live) kept.current = live;
  const second = kept.current?.id === other ? kept.current : undefined;
  const channels = useChannels();
  const grant = useDirectory().base(d.row?.baseId)?.grant;
  // Карточки сводит тот, кому можно менять и удалять строки базы: вторая уходит в корзину.
  const twoCards = !!d.row && !!second?.row && d.row.id !== second.row.id;
  const mayCards = !!grant && grant.edit !== 'none' && grant.remove !== 'none';
  const list = (found.data?.items ?? []).filter((x) => x.id !== d.id);
  const options = [...(second && !list.some((x) => x.id === second.id) ? [second] : []), ...list].map((x) => ({ value: x.id, label: x.name, hint: channels.ways(x).map((w) => w.title).join(', ') }));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Это тот же человек')} about={tr('Выберите другой диалог этого клиента. Переписка станет общей, адреса потом можно разделить.')}>
      <form data-kept onSubmit={(e: FormEvent) => { e.preventDefault(); if (other && !merge.isPending) merge.mutate(twoCards && mayCards && cards); }}>
        <Picker label={tr('Другой диалог')} placeholder={tr('Найдите диалог')} value={other ? [other] : []} onSearch={setText} loading={found.isFetching} onChange={([v]) => setOther(v ?? null)} options={options} />
        {twoCards && (mayCards
          ? <Toggle on={cards} onChange={setCards}><b>{tr('Объединить и карточки клиентов')}</b><small>{tr('Останется «{a}», её пустые поля дополнятся из «{b}». Вторая карточка уйдёт в корзину базы, оттуда её можно вернуть.', { a: d.row!.title, b: second!.row!.title })}</small></Toggle>
          : <p className="hint">{tr('У диалогов разные карточки клиентов: «{a}» и «{b}». Объединить их может тот, кому открыто удаление строк в базе. Диалог останется связан с первой.', { a: d.row!.title, b: second!.row!.title })}</p>)}
        <div className="dialog-actions"><button type="submit" className="btn primary" disabled={!other || !second || merge.isPending}>{tr('Объединить')}</button></div>
      </form>
    </Dialog>
  );
}
