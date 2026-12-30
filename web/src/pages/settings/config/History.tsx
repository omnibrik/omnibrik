import { ChevronRight, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { SOURCES, type HistoryItem } from '@crm/shared/config/doc';
import { locale, tr } from '@crm/shared/i18n';
import { api, useGet } from '../../../app/api';
import { useDirectory } from '../../../app/session';
import { Dialog, Empty, IconButton, Loading } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { ChangeList, PlanView } from './PlanView';

interface Page {
  items: HistoryItem[];
  more: boolean;
}

function Item({ h, onUndo }: { h: HistoryItem; onUndo: () => void }) {
  const d = useDirectory();
  const [open, setOpen] = useState(false);
  const titles = h.changes.map((c) => c.title);
  return (
    <li className="cfg-history" data-undone={h.undoneBy ? true : undefined}>
      <div className="cfg-history-row">
        <IconButton label={open ? tr('Свернуть') : tr('Показать изменения')} aria-expanded={open} onClick={() => setOpen(!open)}><ChevronRight size={17} /></IconButton>
        <div className="cfg-history-text">
          <b>{h.label || (titles.length > 3 ? tr('{list} и ещё {n}', { list: titles.slice(0, 3).join(', '), n: titles.length - 3 }) : titles.join(', '))}</b>
          <small>{[new Date(h.at).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }), d.user(h.userId)?.name, tr(SOURCES[h.source])].filter(Boolean).join(' · ')}</small>
        </div>
        {h.undoneBy ? <span className="status">{tr('Возвращено')}</span> : !h.partial && <button type="button" className="btn small" onClick={onUndo}><Undo2 size={15} /> {tr('Вернуть как было')}</button>}
      </div>
      {open && (
        <div className="cfg-history-body">
          <ChangeList past changes={h.changes} />
          {h.partial && <p className="hint">{tr('Часть изменений вам не видна: на эти разделы нет прав. Поэтому и вернуть запись целиком может только тот, у кого они есть.')}</p>}
        </div>
      )}
    </li>
  );
}

export function History() {
  const first = useGet<Page>('/config/history');
  const [older, setOlder] = useState<Page | null>(null);
  const [undo, setUndo] = useState<HistoryItem | null>(null);
  if (first.error) return <Empty title={tr('История не загрузилась')} text={first.error.message} />;
  if (!first.data) return <Loading />;
  const items = [...first.data.items, ...(older?.items ?? []).filter((x) => !first.data.items.some((y) => y.id === x.id))];
  if (!items.length) return <Empty title={tr('Изменений пока нет')} text={tr('Здесь появится каждое изменение ролей, баз, процессов и других настроек: кто его сделал и как вернуть.')} />;
  const more = async () => {
    try {
      const next = await api.get<Page>(`/config/history?before=${items.at(-1)!.id}`);
      setOlder({ items: [...(older?.items ?? []), ...next.items], more: next.more });
    } catch (e) {
      say((e as Error).message);
    }
  };
  return (
    <>
      <ul className="panel">{items.map((h) => <Item key={h.id} h={h} onUndo={() => setUndo(h)} />)}</ul>
      {(older?.more ?? first.data.more) && <button type="button" className="btn cfg-more" onClick={() => void more()}>{tr('Показать раньше')}</button>}
      {undo && (
        <Dialog open wide onOpenChange={(o) => !o && setUndo(null)} title={tr('Вернуть как было')} about={tr('Вернётся только то, что поменяло это изменение. Строки баз, заявки и сотрудники останутся как есть.')}>
          <PlanView target={{ undo: undo.id }} action={tr('Вернуть⟨отменить действие⟩')} onCancel={() => setUndo(null)} onApplied={() => { setOlder(null); setUndo(null); }} nothing={tr('Возвращать нечего.')} />
        </Dialog>
      )}
    </>
  );
}
