import { ChevronRight, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import type { AgentChange } from '@crm/shared/agent';
import { tr } from '@crm/shared/i18n';
import { api, useGet } from '../../../app/api';
import { useCan } from '../../../app/session';
import { Dialog, IconButton, Loading } from '../../../ui/kit';
import { say } from '../../../ui/toast';
import { when } from '../api/parts';
import { ChangeList, PlanView } from '../config/PlanView';

interface Page {
  items: AgentChange[];
  more: boolean;
}

function Item({ c, named, onUndo }: { c: AgentChange; named: boolean; onUndo: () => void }) {
  const [open, setOpen] = useState(false);
  const h = c.history;
  return (
    <li className="cfg-history" data-undone={h?.undone || undefined}>
      <div className="cfg-history-row">
        {h ? <IconButton label={open ? tr('Свернуть') : tr('Показать изменения')} aria-expanded={open} onClick={() => setOpen(!open)}><ChevronRight size={17} /></IconButton> : <span className="agent-dot" aria-hidden="true" />}
        <div className="cfg-history-text">
          <b>{c.text}</b>
          <small>{[when(c.at), named && c.agent].filter(Boolean).join(' · ')}</small>
        </div>
        {h?.undone ? <span className="status">{tr('Возвращено')}</span> : h && !h.partial ? <button type="button" className="btn small" onClick={onUndo}><Undo2 size={15} /> {tr('Вернуть как было')}</button> : c.link && <Link className="btn small" href={c.link}>{tr('Открыть')}</Link>}
      </div>
      {open && h && <div className="cfg-history-body"><ChangeList past changes={h.changes} /></div>}
    </li>
  );
}

/** Без keyId: изменения всех подключений. */
export function Changes({ keyId }: { keyId?: string }) {
  const settings = useCan('settings');
  const query = keyId ? `?key=${keyId}&` : '?';
  const first = useGet<Page>(`/agents/changes${query}limit=20`);
  const [older, setOlder] = useState<Page | null>(null);
  const [undo, setUndo] = useState<number | null>(null);
  if (first.error) return <p className="hint">{first.error.message}</p>;
  if (!first.data) return <Loading />;
  const items = [...first.data.items, ...(older?.items ?? []).filter((x) => !first.data.items.some((y) => y.id === x.id))];
  if (!items.length) return <p className="hint">{tr('Пока ничего. Здесь появится каждое изменение и кнопка, чтобы его вернуть.')}</p>;
  const more = async () => {
    try {
      const next = await api.get<Page>(`/agents/changes${query}limit=20&before=${items.at(-1)!.id}`);
      setOlder({ items: [...(older?.items ?? []), ...next.items], more: next.more });
    } catch (e) {
      say((e as Error).message);
    }
  };
  const shown = settings ? items : items.map((c) => ({ ...c, history: c.history && { ...c.history, partial: true } }));
  return (
    <>
      <ul className="panel">{shown.map((c) => <Item key={c.id} c={c} named={!keyId} onUndo={() => setUndo(c.history!.id)} />)}</ul>
      {(older?.more ?? first.data.more) && <button type="button" className="btn cfg-more" onClick={() => void more()}>{tr('Показать раньше')}</button>}
      {undo !== null && (
        <Dialog open wide onOpenChange={(o) => !o && setUndo(null)} title={tr('Вернуть как было')} about={tr('Вернётся только то, что поменял агент этим действием. Более поздние правки останутся.')}>
          <PlanView target={{ undo }} action={tr('Вернуть⟨отменить действие⟩')} onApplied={() => setUndo(null)} onCancel={() => setUndo(null)} />
        </Dialog>
      )}
    </>
  );
}
