// Доступ к виду процессов или к одному процессу: роль × запускает, следит, меняет.
import { RotateCcw } from 'lucide-react';
import type { AccessRow } from '@crm/shared/builder';
import { tr } from '@crm/shared/i18n';
import { SCOPES, type ProcessGrant, type Scope } from '@crm/shared/rights';
import { api, useGet, useSend } from '../../app/api';
import { useDirectory } from '../../app/session';
import { Dialog, IconButton, Loading, Select } from '../../ui/kit';

const WATCH = (Object.keys(SCOPES) as Scope[]).map((s) => ({ value: s, label: { none: tr('Не следит'), own: tr('Свои заявки'), team: tr('Заявки команды'), all: tr('Все заявки') }[s] }));

export function AccessTable({ object, id }: { object: 'kind' | 'process'; id: string }) {
  const d = useDirectory();
  const url = `/${object === 'kind' ? 'kinds' : 'processes'}/${id}/access`;
  const rows = useGet<AccessRow[]>(url);
  const save = useSend((v: { roleId: string; rights: ProcessGrant | null }) => api.put('/grants', { ...v, object, objectId: id }), { refresh: [url, '/processes', '/directory'] });
  if (rows.error) return <p className="hint">{rows.error.message}</p>;
  if (!rows.data) return <Loading />;
  const from = object === 'kind' ? tr('по умолчанию') : tr('как у вида');
  return (
    <div className="access" aria-busy={save.isPending}>
      <table>
        <thead>
          <tr><th scope="col">{tr('Роль')}</th><th scope="col">{tr('Запускает')}</th><th scope="col">{tr('Следит')}</th><th scope="col">{tr('Меняет')}</th><th /></tr>
        </thead>
        <tbody>
          {rows.data.map((r) => {
            const role = d.role(r.roleId);
            const g = r.own ?? r.inherited;
            const set = (patch: Partial<ProcessGrant>) => save.mutate({ roleId: r.roleId, rights: { ...g, ...patch } });
            return (
              <tr key={r.roleId} data-own={!!r.own || undefined}>
                <th scope="row">
                  <i className="dot" data-color={role?.color} /> {role?.name ?? tr('Удалённая роль')}
                  <small>{r.admin ? tr('полный доступ') : r.own ? tr('своя настройка') : from}</small>
                </th>
                {r.admin ? <td colSpan={4} className="hint">{tr('Может всё, это не меняется')}</td> : (
                  <>
                    <td><input type="checkbox" role="switch" aria-label={tr('{name}: запускает', { name: role?.name ?? '' })} checked={g.start} onChange={(e) => set({ start: e.target.checked })} /></td>
                    <td><Select label={tr('{name}: следит', { name: role?.name ?? '' })} value={g.watch} options={WATCH} onChange={(watch) => set({ watch })} /></td>
                    <td><input type="checkbox" role="switch" aria-label={tr('{name}: меняет', { name: role?.name ?? '' })} checked={g.edit} onChange={(e) => set({ edit: e.target.checked })} /></td>
                    <td>{r.own && <IconButton label={object === 'kind' ? tr('Вернуть правило по умолчанию') : tr('Сделать как у вида')} side="left" onClick={() => save.mutate({ roleId: r.roleId, rights: null })}><RotateCcw size={15} /></IconButton>}</td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function AccessDialog({ object, id, name, open, onOpenChange }: { object: 'kind' | 'process'; id: string; name: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog wide open={open} onOpenChange={onOpenChange} title={tr('Доступ: {name}', { name })}
      about={object === 'kind' ? tr('Действует на все процессы этого вида. У отдельного процесса можно задать своё.') : tr('Пока у роли нет своей настройки, действуют права вида. Изменение сохраняется сразу.')}>
      {open && <AccessTable object={object} id={id} />}
    </Dialog>
  );
}
