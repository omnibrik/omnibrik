// Передать диалог коллеге или команде и оставить заметку, о чём речь. Номер бывает открыт не всем: об этом говорим до передачи, а не после.
import { TriangleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useLocation } from 'wouter';
import { tr } from '@crm/shared/i18n';
import type { DialogDetail, Takers } from '@crm/shared/talk';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, Picker } from '../../ui/kit';

export function Pass({ d, onClose }: { d: DialogDetail; onClose: () => void }) {
  const dir = useDirectory();
  const [, go] = useLocation();
  const [to, setTo] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [sure, setSure] = useState(false);
  const pass = useSend((value: string | null) => {
    const [kind, id] = value?.split(':') ?? [];
    return api.post(`/inbox/${d.id}/pass`, { userId: kind === 'user' ? id : null, teamId: kind === 'team' ? id : null, note });
  }, { refresh: ['/inbox'], done: tr('Диалог передан'), onDone: () => { onClose(); go('/inbox'); } });
  // Кому «Входящие» не открыты, тому диалог не передать: такого в списке нет.
  const takers = useGet<Takers>(`/inbox/${d.id}/takers`).data;
  const shut = tr('номер не открыт');
  const mates = dir.users.filter((u) => u.active && takers?.ids.includes(u.id));
  const isOut = (id: string) => !!takers?.strangers.includes(id);
  /** Номер не открыт никому из команды: в общем списке этот диалог никто из неё не увидит. */
  const blind = (teamId: string) => { const team = mates.filter((u) => u.teamId === teamId); return team.length > 0 && team.every((u) => isOut(u.id)); };
  const options = [
    ...mates.filter((u) => u.id !== d.assigneeId).map((u) => ({ value: `user:${u.id}`, label: u.name, hint: [dir.team(u.teamId)?.name, isOut(u.id) && shut].filter(Boolean).join(', ') || undefined })),
    ...dir.teams.map((t) => ({ value: `team:${t.id}`, label: t.name, hint: blind(t.id) ? [tr('Команда: возьмёт любой'), shut].join(', ') : tr('Команда: возьмёт любой') })),
  ];
  const [kind, id = ''] = to?.split(':') ?? [];
  const warns = kind === 'user' ? isOut(id) : kind === 'team' && blind(id);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr('Передать диалог')} about={tr('Вместе с ним перейдёт вся переписка.')}>
      <form data-kept={!note.trim() || undefined} onSubmit={(e: FormEvent) => { e.preventDefault(); if (to && (!warns || sure) && !pass.isPending) pass.mutate(to); }}>
        <Picker label={tr('Кому')} placeholder={tr('Сотрудник или команда')} value={to ? [to] : []} options={options} loading={!takers} onChange={([v]) => { setTo(v ?? null); setSure(false); }} />
        {warns && (
          <>
            <p className="mail-warn" role="status"><TriangleAlert size={16} aria-hidden="true" /><span>{kind === 'user' ? tr('Этому человеку не открыт номер или ящик, на который пишет клиент. Весь диалог, вместе с прошлой перепиской и файлами, станет виден. Остальные диалоги этого номера останутся закрыты.') : tr('В этой команде номер или ящик, на который пишет клиент, никому не открыт: диалога там не увидят. Передайте его человеку или попросите администратора открыть номер команде.')}</span></p>
            <label className="toggle"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /><span>{tr('Всё равно передать')}</span></label>
          </>
        )}
        <label className="input-field"><span>{tr('Заметка, если нужна')}</span><textarea className="input" rows={3} maxLength={2000} value={note} placeholder={tr('О чём договорились и что осталось сделать')} onChange={(e) => setNote(e.target.value)} /><small className="hint">{tr('Клиент её не увидит. Она останется в переписке и придёт коллеге в уведомлении.')}</small></label>
        {pass.error && Object.keys(pass.error.fields).length > 0 && <p className="form-error" role="alert">{pass.error.message}</p>}
        <div className="dialog-actions">
          {d.assigneeId && <button type="button" className="btn" disabled={pass.isPending} onClick={() => pass.mutate(null)}>{tr('Вернуть в общие')}</button>}
          <button type="submit" className="btn primary" disabled={!to || (warns && !sure) || pass.isPending}>{tr('Передать')}</button>
        </div>
      </form>
    </Dialog>
  );
}
