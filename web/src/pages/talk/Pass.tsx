// Передать диалог коллеге или команде и оставить заметку, о чём речь.
import { useState, type FormEvent } from 'react';
import { useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { DialogDetail } from '@crm/shared/talk';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Picker } from '../../ui/kit';

export function Pass({ d, onClose }: { d: DialogDetail; onClose: () => void }) {
  const dir = useDirectory();
  const [, go] = useLocation();
  const [to, setTo] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const pass = useSend((value: string | null) => {
    const [kind, id] = value?.split(':') ?? [];
    return api.post(`/inbox/${d.id}/pass`, { userId: kind === 'user' ? id : null, teamId: kind === 'team' ? id : null, note });
  }, { refresh: ['/inbox'], done: tr('Диалог передан'), onDone: () => { onClose(); go('/inbox'); } });
  // Кому «Входящие» не открыты, тому диалог не передать: такого в списке нет.
  const takers = useGet<string[]>(`/inbox/${d.id}/takers`).data;
  const options = [
    ...dir.users.filter((u) => u.active && takers?.includes(u.id) && u.id !== d.assigneeId).map((u) => ({ value: `user:${u.id}`, label: u.name, hint: dir.team(u.teamId)?.name })),
    ...dir.teams.map((t) => ({ value: `team:${t.id}`, label: t.name, hint: tr('Команда: возьмёт любой') })),
  ];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Передать диалог')} about={tr('Вместе с ним перейдёт вся переписка.')}>
      <form data-kept={!note.trim() || undefined} onSubmit={(e: FormEvent) => { e.preventDefault(); if (to && !pass.isPending) pass.mutate(to); }}>
        <Picker label={tr('Кому')} placeholder={tr('Сотрудник или команда')} value={to ? [to] : []} options={options} loading={!takers} onChange={([v]) => setTo(v ?? null)} />
        <label className="input-field"><span>{tr('Заметка, если нужна')}</span><textarea className="input" rows={3} maxLength={2000} value={note} placeholder={tr('О чём договорились и что осталось сделать')} onChange={(e) => setNote(e.target.value)} /><small className="hint">{tr('Клиент её не увидит. Она останется в переписке и придёт коллеге в уведомлении.')}</small></label>
        {pass.error && Object.keys(pass.error.fields).length > 0 && <p className="form-error" role="alert">{pass.error.message}</p>}
        <div className="dialog-actions">
          {d.assigneeId && <button type="button" className="btn" disabled={pass.isPending} onClick={() => pass.mutate(null)}>{tr('Вернуть в общие')}</button>}
          <button type="submit" className="btn primary" disabled={!to || pass.isPending}>{tr('Передать')}</button>
        </div>
      </form>
    </Dialog>
  );
}
